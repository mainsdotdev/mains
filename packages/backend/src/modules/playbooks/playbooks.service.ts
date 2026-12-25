import { randomUUID } from "node:crypto";
import { CHANNELS } from "@mains/contracts/channels";
import { acceptsPlaybookInput, automaticSteps, checkPlaybookStep, isPlaybookFile, isPlaybookTask, taskInputs,
  playbookPath, samePlaybookAutomation, type Playbook, type PlaybookDecision, type PlaybookDraft,
  type PlaybookIdentity, type PlaybookListOptions, type PlaybookRun, type PlaybookStep, type PlaybookWebhook,
  type SavePlaybook, type StartPlaybook } from "@mains/contracts/playbooks";
import { registerEventSink } from "../../ipc-kit/event-bus";
import { createSchedulerLifecycle } from "../../runtime/scheduler-lifecycle";
import { ACCOUNT_ID } from "../account";
import { assistantsService } from "../assistants";
import { computeRoutineNextRunAt, playbookWebhooks } from "../pulse";
import { advance, begin, cancel, changed, decide, retry, stopDecisions } from "./playbook-execution";
import { taskPrompt } from "./playbook-data";
import { checkFile, collectFiles, fileIds, historyFileIds, readFile, readUndoFileIds, releaseUndoFiles, retainUndoFiles, uploadFile } from "./playbook-files";
import { attemptDto, runSummary, summary, type BookRow } from "./playbooks.dto";
import { playbooksRepo as repo } from "./playbooks.repo";
import { identifier, identity, readDraft, readStart, webhookTarget } from "./playbooks.validation";

function owned(input: PlaybookIdentity) {
  const { id, revision } = identity(input);
  const row = repo.book(id);
  if (!row) throw new Error("Playbook not found");
  if (row.revision !== revision) throw new Error("This playbook changed elsewhere. Reload it before making changes.");
  return row;
}

function webhookIds(steps: PlaybookStep[] = []) {
  return steps.filter(step => step.kind === "entry" && step.webhook).map(step => step.id);
}

// A published Entry keeps its URL until the user updates or pauses that
// version. Draft edits alone cannot change what a sender can run.
function releaseUnused(row: BookRow, updated?: BookRow, history: string[] = []) {
  const previousFiles = [...fileIds(row.steps), ...fileIds(row.scheduled?.steps ?? []), ...history];
  const keepFiles = new Set([...fileIds(updated?.steps ?? []), ...fileIds(updated?.scheduled?.steps ?? [])]);
  collectFiles(previousFiles.filter(id => !keepFiles.has(id)));
  const previous = new Set([...webhookIds(row.steps), ...webhookIds(row.scheduled?.steps)]);
  const keep = new Set([...webhookIds(updated?.steps), ...webhookIds(updated?.scheduled?.steps)]);
  const removed = [...previous].filter(id => !keep.has(id)).map(entryId => ({ playbookId: row.id, entryId }));
  if (removed.length) void playbookWebhooks.revokeDeleted(removed);
}

function details(row: BookRow): Playbook {
  const history = repo.history(row.id);
  const webhookEntryIds = webhookIds(row.steps).filter(entryId => playbookWebhooks.registered({ playbookId: row.id, entryId }));
  return { ...summary(row, history[0] ?? null), steps: row.steps, annotations: row.annotations, groups: row.groups, lockedIds: row.lockedIds, history,
    hasUnpublishedChanges: !!row.scheduled && row.revision !== row.scheduled.revision && !samePlaybookAutomation(row, row.scheduled),
    webhookEntryIds, liveWebhookEntryIds: webhookIds(row.scheduled?.steps) };
}

function checkReferences(steps: PlaybookStep[], forRun = false) {
  for (const step of steps) {
    if (isPlaybookFile(step)) checkFile(step);
    if (!isPlaybookTask(step)) continue;
    if (step.kind === "mate" && step.assistantId) {
      if (forRun) assistantsService.requireForWork(step.assistantId, ACCOUNT_ID);
      else if (!assistantsService.get(step.assistantId, ACCOUNT_ID)) throw new Error("Mate not found");
    }
    if (step.workspaceId && !repo.hasWorkspace(step.workspaceId)) throw new Error("Choose an available workspace");
  }
}

function nextSlot(entry: PlaybookStep, now: Date) {
  if (entry.kind !== "entry" || !entry.timing) throw new Error("Choose a schedule on an Entry");
  return { entryId: entry.id, at: computeRoutineNextRunAt(entry.timing, now).getTime() };
}

/** Keep the starting step first. Capture only inputs used by tasks on this path. */
function runSteps(steps: PlaybookStep[], entryId?: string, test?: StartPlaybook["test"]) {
  let path: PlaybookStep[];
  if (test) {
    const selected = steps.find(item => item.id === test.stepId);
    if (!selected) throw new Error("Step not found");
    if (isPlaybookFile(selected)) throw new Error("Test the Mate or Run connected to this file");
    checkPlaybookStep(selected, steps);
    if (selected.kind === "merge" || selected.kind === "parallel") throw new Error("Test parallel branches with Run");
    if (!acceptsPlaybookInput(selected.kind) && test.input) {
      throw new Error("Entry and Prompt steps do not accept sample input");
    }
    if ((selected.kind === "approval" || selected.kind === "output") && !test.input.trim()) {
      throw new Error("Add sample input to test this step");
    }
    path = [{ ...selected, links: [] }];
  } else path = playbookPath(steps, entryId);
  const tasks = new Set<string>();
  for (const step of path) {
    if (!isPlaybookTask(step)) continue;
    taskPrompt(steps, step, test?.input);
    tasks.add(step.id);
  }
  return [...path, ...taskInputs(steps, tasks)];
}

function publishSchedule(row: BookRow, revision: number) {
  const now = new Date();
  const entries = row.steps.filter(step => step.kind === "entry");
  const slots = entries.flatMap((entry, index) => {
    if (!entry.timing && !entry.webhook) return [];
    try {
      if (entry.webhook && !playbookWebhooks.registered({ playbookId: row.id, entryId: entry.id })) {
        throw new Error("Expand the Entry and register its webhook first.");
      }
      runSteps(row.steps, entry.id);
      return entry.webhook ? [] : [nextSlot(entry, now)];
    } catch (error) {
      if (entries.length === 1 || !(error instanceof Error)) throw error;
      throw new Error(`Entry ${index + 1} · ${error.message}`);
    }
  }).sort((a, b) => a.at - b.at);
  const steps = automaticSteps(row.steps);
  if (!steps.length) throw new Error("Set up a schedule or webhook on an Entry");
  checkReferences(steps, true);
  return { title: row.title, revision, steps, slots };
}

const lifecycle = createSchedulerLifecycle<void>();
let unsubscribe: (() => void) | undefined;
let stopWebhooks: (() => void) | undefined;
let requested = false;
const DRAIN = "playbooks";

function arm() {
  if (!lifecycle.running) return;
  const now = Date.now();
  const due = requested ? now : Math.min(repo.nextTime() ?? Infinity, repo.nextRetry() ?? Infinity, repo.pending().length ? now + 15_000 : Infinity);
  lifecycle.schedule(DRAIN, due, () => {
    void playbooksService.tick().catch(error => console.error("[Playbooks] Could not advance runs", error));
  });
}

function wake() {
  if (!lifecycle.running) return;
  requested = true;
  if (!lifecycle.hasPending(DRAIN)) arm();
}

function listenForWebhooks() {
  return playbookWebhooks.listen({
    state({ playbookId, entryId }) {
      const row = repo.book(playbookId);
      if (!row) return null;
      const inDraft = webhookIds(row.steps).includes(entryId);
      const active = webhookIds(row.scheduled?.steps).includes(entryId);
      return inDraft || active ? { inDraft, active } : null;
    },
    launch({ playbookId, entryId }, event) {
      if (!lifecycle.running || repo.active(playbookId)) return false;
      const row = repo.book(playbookId);
      const version = event.isTest ? row : row?.scheduled;
      const entry = version?.steps.find(step => step.id === entryId);
      if (!version || entry?.kind !== "entry" || !entry.webhook) throw new Error("Webhook Entry unavailable");
      const steps = event.isTest ? [{ ...entry, links: [] }] : runSteps(version.steps, entryId);
      checkReferences(steps, true);
      const snapshot = { title: version.title, revision: version.revision, steps };
      const run = repo.transaction(() => {
        const started = begin(playbookId, snapshot, event.isTest ? "test" : "webhook", `webhook:${event.id}`, event.content);
        event.confirm(started.id);
        return started;
      });
      changed(playbookId, run.id);
      wake();
      return true;
    },
  });
}

function claimSchedules(now: Date) {
  for (const row of repo.due(now)) {
    try {
      const { title, revision, steps, slots: [due, ...rest] } = row.scheduled!;
      const path = runSteps(steps, due.entryId);
      const upcoming = [...rest, nextSlot(path[0], now)].sort((a, b) => a.at - b.at);
      const nextRunAt = new Date(upcoming[0].at);
      const run = repo.transaction(() => {
        // Missed slots collapse to one run per Entry. Never queue repeats of an open run.
        const busy = repo.active(row.id);
        repo.patch(row.id, { scheduled: { title, revision, steps, slots: upcoming }, nextRunAt,
          scheduleError: busy ? "Skipped a scheduled run while another run was open" : null });
        return busy ? null : begin(row.id, { title, revision, steps: path }, "schedule", `schedule:${due.entryId}:${due.at}`);
      });
      changed(row.id, run?.id);
    } catch (error) {
      repo.patch(row.id, { nextRunAt: null, scheduled: null, scheduleError: error instanceof Error ? error.message : "Schedule failed" });
      changed(row.id);
    }
  }
}

export const playbooksService = {
  uploadFile,
  readFile,
  getAll(options?: PlaybookListOptions) {
    return repo.list(options?.includePreview === true);
  },
  getById(id: string) {
    const row = repo.book(identifier(id));
    return row ? details(row) : null;
  },
  create(input: PlaybookDraft) {
    const draft = readDraft(input);
    checkReferences(draft.steps);
    const id = randomUUID();
    repo.create({ ...draft, id, accountId: ACCOUNT_ID });
    changed(id);
    return details(repo.book(id)!);
  },
  update(input: SavePlaybook, undoFileIds: string[] = []) {
    const row = owned(input);
    const { id, revision } = row;
    const draft = readDraft(input, row);
    const retained = readUndoFileIds(undoFileIds);
    checkReferences(draft.steps);
    repo.patch(id, { ...draft, revision: revision + 1 });
    const updated = repo.book(id)!;
    releaseUnused(row, updated, retainUndoFiles(id, row.steps, retained));
    changed(id);
    return details(updated);
  },
  releaseUndoFiles(input: PlaybookIdentity) {
    // A delayed tab close must not discard another editor's newer undo stack.
    const { id, revision } = identity(input);
    if (repo.book(id)?.revision === revision) releaseUndoFiles(id);
  },
  delete(input: PlaybookIdentity) {
    const row = owned(input);
    const { id } = row;
    if (repo.active(id)) throw new Error("Cancel the active run before deleting this playbook");
    const history = historyFileIds(id);
    repo.delete(id);
    releaseUndoFiles(id);
    releaseUnused(row, undefined, history);
    changed(id);
    wake();
  },
  setSchedule(input: PlaybookIdentity & { enabled: boolean }) {
    const row = owned(input);
    if (typeof input.enabled !== "boolean") throw new Error("Choose whether to run on a schedule");
    const revision = row.revision + 1;
    const scheduled = input.enabled ? publishSchedule(row, revision) : null;
    const nextRunAt = scheduled?.slots.length ? new Date(scheduled.slots[0].at) : null;
    repo.transaction(() => {
      repo.patch(row.id, { scheduled, revision, nextRunAt, scheduleError: null });
      // Events received before this publication must never run a newer path.
      for (const entryId of webhookIds(scheduled?.steps)) playbookWebhooks.updateAdmission({ playbookId: row.id, entryId });
    });
    const updated = repo.book(row.id)!;
    releaseUnused(row, updated);
    changed(row.id);
    wake();
    return details(updated);
  },
  webhookSettings(input: PlaybookWebhook) {
    return playbookWebhooks.settings(webhookTarget(input));
  },
  async configureWebhook(input: PlaybookWebhook, enabled: boolean) {
    const target = webhookTarget(input);
    try { return await playbookWebhooks.configure(target, enabled); }
    finally { changed(target.playbookId); }
  },
  sendWebhookTest(input: PlaybookWebhook) {
    return playbookWebhooks.sendTestEvent(webhookTarget(input));
  },
  githubWebhook(input: PlaybookWebhook, request: unknown) {
    return playbookWebhooks.githubWebhook(webhookTarget(input), request);
  },
  runNow(input: StartPlaybook) {
    const start = readStart(input);
    const row = owned(start);
    const { test } = start;
    const steps = runSteps(row.steps, start.entryId, test);
    checkReferences(steps, true);
    const run = begin(row.id, { title: row.title, revision: row.revision, steps },
      test ? "test" : "manual", `request:${start.requestId}`, test?.input);
    changed(row.id, run.id);
    wake();
    return run;
  },
  getRun(id: string): PlaybookRun | null {
    const run = repo.run(identifier(id));
    if (!run) return null;
    return { ...runSummary(run, run.snapshot.revision), snapshot: run.snapshot,
      attempts: repo.attemptsWithChats(id).map(attemptDto), deliveries: repo.deliveries(id), pageId: repo.pageId(id) };
  },
  decide(input: PlaybookDecision & { approved: boolean }) { decide(input); wake(); },
  retry(input: PlaybookDecision) { retry(input); wake(); },
  async cancel(id: string) {
    try { await cancel(id); } finally { wake(); }
  },
  start() {
    if (!lifecycle.start()) return;
    collectFiles();
    stopWebhooks = listenForWebhooks();
    unsubscribe = registerEventSink({
      kind: "playbooks",
      send(channel, payload, scope) {
        if (channel === CHANNELS.assistants.changed) return wake();
        if (channel !== CHANNELS.runs.statusChanged && channel !== CHANNELS.runs.toolApprovalRequest &&
            channel !== CHANNELS.runs.toolApprovalResolved) return;
        const id = scope?.runId ?? (payload as { runId?: string })?.runId;
        if (id && repo.attempt(id)?.workerRunId === id) wake();
      },
    });
    wake();
  },
  stop() {
    stopDecisions();
    stopWebhooks?.();
    stopWebhooks = undefined;
    unsubscribe?.();
    unsubscribe = undefined;
    requested = false;
    return lifecycle.stop();
  },
  async tick() {
    if (!lifecycle.running) return;
    await lifecycle.run(DRAIN, async live => {
      requested = false;
      claimSchedules(new Date());
      const result = await Promise.allSettled(repo.pending().map(row => advance(row.id, live)));
      const failed = result.find(item => item.status === "rejected");
      if (failed) throw failed.reason;
    }, arm);
  },
};
