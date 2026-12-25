import { and, asc, desc, eq, inArray, isNotNull, lte, notExists, sql } from "drizzle-orm";
import { getDb } from "../../db/client";
import { workspaces, runs as chats, playbooks, playbookRuns as runs, playbookAttempts as attempts, playbookDeliveries as deliveries } from "../../db/schema";
import type { AttemptRow, BookRow, RunRow } from "./playbooks.dto";
import { runSummary, summary } from "./playbooks.dto";
import { ownedHere } from "../bridge";
import { ACCOUNT_ID } from "../account";

const local = eq(playbooks.accountId, ACCOUNT_ID);
const active = inArray(runs.status, ["running", "waiting", "blocked"]);

// Another Entry may be due at the same time. Leave its slot intact until the
// current path finishes, without repeatedly arming a timer for a past date.
function availableSchedule() {
  const otherEntry = getDb().select({ id: runs.id }).from(runs).where(and(
    eq(runs.playbookId, playbooks.id), active,
    sql`json_extract(${runs.snapshot}, '$.sourceStepId') != json_extract(${playbooks.scheduled}, '$.slots[0].entryId')`,
  ));
  return and(local, isNotNull(playbooks.nextRunAt), notExists(otherEntry));
}

const runFields = {
  id: runs.id, playbookId: runs.playbookId, status: runs.status, source: runs.source,
  startedAt: runs.startedAt, finishedAt: runs.finishedAt, revision: sql<number>`json_extract(${runs.snapshot}, '$.revision')`,
};

export const playbooksRepo = {
  transaction<T>(work: () => T) {
    return getDb().transaction(work);
  },
  hasWorkspace(id: string) {
    return !!getDb().select({ id: workspaces.id }).from(workspaces)
      .where(and(eq(workspaces.id, id), eq(workspaces.accountId, ACCOUNT_ID), ownedHere(workspaces.ownerBackendId), eq(workspaces.isArchived, false))).get();
  },
  list(includePreview: boolean) {
    // The navigation rail also reads this directory. Keep drafts and run snapshots out of it.
    const db = getDb();
    const belongsToBook = eq(runs.playbookId, playbooks.id);
    const open = db.select({ id: runs.id }).from(runs).where(and(belongsToBook, active)).limit(1);
    const recent = db.select({ id: runs.id }).from(runs).where(belongsToBook)
      .orderBy(desc(runs.startedAt), sql`rowid DESC`).limit(1);
    return db.select({
      id: playbooks.id, title: playbooks.title, revision: playbooks.revision, nextRunAt: playbooks.nextRunAt,
      scheduleError: playbooks.scheduleError, stepCount: sql<number>`json_array_length(${playbooks.steps})`,
      ...(includePreview && { previewSteps: playbooks.steps }),
      scheduledRevision: sql<number | null>`json_extract(${playbooks.scheduled}, '$.revision')`, latest: runFields,
    }).from(playbooks).leftJoin(runs, eq(runs.id, sql`coalesce(${open}, ${recent})`))
      .where(local).orderBy(desc(playbooks.updatedAt), sql`${playbooks}.rowid DESC`).all()
      .map(row => summary(row, row.latest?.id ? runSummary(row.latest, row.latest.revision) : null));
  },
  book(id: string) {
    return getDb().select().from(playbooks).where(and(local, eq(playbooks.id, id))).get() ?? null;
  },
  create(row: typeof playbooks.$inferInsert) {
    getDb().insert(playbooks).values(row).run();
  },
  patch(id: string, values: Partial<Pick<BookRow, "title" | "steps" | "annotations" | "groups" | "lockedIds" | "revision" | "scheduled" | "nextRunAt" | "scheduleError">>) {
    getDb().update(playbooks).set({ ...values, updatedAt: sql`(unixepoch())` }).where(and(local, eq(playbooks.id, id))).run();
  },
  delete(id: string) {
    getDb().delete(playbooks).where(and(local, eq(playbooks.id, id))).run();
  },
  due(now: Date) {
    return getDb().select().from(playbooks).where(and(availableSchedule(), lte(playbooks.nextRunAt, now))).all();
  },
  nextTime() {
    return getDb().select({ at: playbooks.nextRunAt }).from(playbooks).where(availableSchedule())
      .orderBy(asc(playbooks.nextRunAt)).limit(1).get()?.at?.getTime();
  },
  history(playbookId: string) {
    return getDb().select(runFields)
      .from(runs).where(eq(runs.playbookId, playbookId)).orderBy(desc(active), desc(runs.startedAt), sql`rowid DESC`)
      .limit(50).all().map(row => runSummary(row, row.revision));
  },
  active(playbookId: string) {
    return getDb().select({ id: runs.id }).from(runs).where(and(eq(runs.playbookId, playbookId), active)).get();
  },
  pending() {
    return getDb().select({ id: runs.id }).from(runs).innerJoin(playbooks, eq(runs.playbookId, playbooks.id))
      .where(and(local, sql`(${runs.status} in ('running','blocked') or
        (${runs.status} in ('partial','failed') and ${runs.finishedAt} is null) or exists (select 1 from ${attempts}
        where ${attempts.runId} = ${runs.id} and ${attempts.status} in ('running', 'blocked')))`)).all();
  },
  byRequest(playbookId: string, key: string) {
    return getDb().select().from(runs).where(and(eq(runs.playbookId, playbookId), eq(runs.requestKey, key))).get();
  },
  run(id: string) {
    return getDb().select({ run: runs }).from(runs).innerJoin(playbooks, eq(runs.playbookId, playbooks.id))
      .where(and(local, eq(runs.id, id))).get()?.run ?? null;
  },
  insertRun(row: typeof runs.$inferInsert) {
    getDb().insert(runs).values(row).run();
  },
  setStatus(id: string, status: RunRow["status"], finishedAt: Date | null) {
    getDb().update(runs).set({ status, finishedAt }).where(eq(runs.id, id)).run();
  },
  attempts(runId: string) {
    return getDb().select().from(attempts).where(eq(attempts.runId, runId)).orderBy(sql`rowid ASC`).all();
  },
  attemptsWithChats(runId: string) {
    // Assignment ids reserve a future chat. Link only once the chat actually exists.
    return getDb().select({ attempt: attempts, chat: chats.id }).from(attempts)
      .leftJoin(chats, and(eq(chats.id, attempts.workerRunId), eq(chats.accountId, ACCOUNT_ID), eq(chats.isArchived, false)))
      .where(eq(attempts.runId, runId)).orderBy(sql`${attempts}.rowid ASC`).all()
      .map(({ attempt, chat }) => ({ ...attempt, workerRunId: chat }));
  },
  attempt(id: string) {
    return getDb().select().from(attempts).where(eq(attempts.id, id)).get();
  },
  nextRetry() {
    return getDb().select({ at: sql<number | null>`min(json_extract(${attempts.trace}, '$.retryAt'))` })
      .from(attempts).where(and(eq(attempts.status, "running"),
        sql`json_extract(${attempts.trace}, '$.retryAt') > ${Date.now()}`)).get()?.at;
  },
  insertAttempt(row: typeof attempts.$inferInsert) {
    getDb().insert(attempts).values(row).run();
  },
  patchAttempt(id: string, patch: Partial<Pick<AttemptRow, "result" | "status" | "error" | "evidence" | "assignmentId" | "workerRunId" | "finishedAt" | "trace">>) {
    getDb().update(attempts).set(patch).where(eq(attempts.id, id)).run();
  },
  recordDelivery(row: typeof deliveries.$inferInsert) {
    getDb().insert(deliveries).values(row).run();
  },
  deliveries(runId: string) {
    return getDb().select({ stepId: deliveries.stepId, pageId: deliveries.pageId }).from(deliveries)
      .where(eq(deliveries.runId, runId)).all();
  },
  pageId(runId: string) {
    return getDb().select({ pageId: deliveries.pageId }).from(deliveries).where(and(eq(deliveries.runId, runId), isNotNull(deliveries.pageId))).get()?.pageId ?? null;
  },
};
