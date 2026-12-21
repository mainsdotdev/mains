import type { PlaybookAttempt, PlaybookRunSummary, PlaybookSummary } from "@mains/contracts/playbooks";
import type { playbookAttempts, playbookRuns, playbooks } from "../../db/schema";

export type BookRow = typeof playbooks.$inferSelect;
export type RunRow = typeof playbookRuns.$inferSelect;
export type AttemptRow = typeof playbookAttempts.$inferSelect;

type DirectoryRow = Pick<BookRow, "id" | "title" | "revision" | "nextRunAt" | "scheduleError">
  & { stepCount: number; scheduledRevision: number | null; previewSteps?: BookRow["steps"] };

export function summary(row: BookRow | DirectoryRow, latest: PlaybookRunSummary | null): PlaybookSummary {
  return { id: row.id, title: row.title, revision: row.revision,
    stepCount: "steps" in row ? row.steps.length : row.stepCount,
    ...("previewSteps" in row && row.previewSteps && {
      preview: row.previewSteps.map(({ id, kind, x, y, links }) => ({ id, kind, x, y, links })),
    }),
    nextRunAt: row.nextRunAt?.getTime() ?? null,
    scheduledRevision: "scheduled" in row ? row.scheduled?.revision ?? null : row.scheduledRevision,
    scheduleError: row.scheduleError, latest };
}

export function runSummary(row: Pick<RunRow, "id" | "playbookId" | "source" | "status" | "startedAt" | "finishedAt">,
  revision: number): PlaybookRunSummary {
  return { id: row.id, playbookId: row.playbookId, revision, source: row.source, status: row.status,
    startedAt: row.startedAt.getTime(), finishedAt: row.finishedAt?.getTime() ?? null };
}

export function attemptDto(row: AttemptRow): PlaybookAttempt {
  const { runId: _runId, startedAt, finishedAt, ...values } = row;
  return { ...values, startedAt: startedAt.getTime(), finishedAt: finishedAt?.getTime() ?? null };
}
