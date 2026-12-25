import { randomUUID } from "node:crypto";
import { conflicts, enqueue, groupMerge, inputHistory, latest, pathTo, reconcileGroup } from "./playbook-branches";
import { chooseExit, InvalidTaskInput, taskPrompt } from "./playbook-data";
import { taskAttachments } from "./playbook-files";
import { CHANNELS } from "@mains/contracts/channels";
import { isPlaybookTask, playbookInProgress, reachable, type PlaybookChange, type PlaybookDecision, type PlaybookSource,
  type PlaybookStatus, type PlaybookStep, type PlaybookVersion } from "@mains/contracts/playbooks";
import { emit } from "../../ipc-kit/event-bus";
import { ACCOUNT_ID } from "../account";
import { assistantWork, assistantsService } from "../assistants";
import { playbooksRepo as repo } from "./playbooks.repo";
import { runSummary, type AttemptRow, type RunRow } from "./playbooks.dto";
import { cancelDirectRun, directRun } from "./playbook-run";
import { identifier } from "./playbooks.validation";

export function changed(playbookId: string, runId?: string, notice?: PlaybookChange["notice"]) {
  emit(CHANNELS.playbooks.changed, { playbookId, runId, notice } satisfies PlaybookChange, { excludeDevices: true });
}

export function begin(playbookId: string, snapshot: PlaybookVersion, source: PlaybookSource, requestKey: string, input = "") {
  return repo.transaction(() => {
    const prior = repo.byRequest(playbookId, requestKey);
    if (prior) {
      if (prior.source !== source || prior.snapshot.revision !== snapshot.revision ||
        prior.snapshot.steps[0].id !== snapshot.steps[0].id || repo.attempts(prior.id)[0]?.input !== input) {
        throw new Error("Start a new run for different work");
      }
      return runSummary(prior, prior.snapshot.revision);
    }
    if (repo.active(playbookId)) throw new Error("Finish or cancel the current playbook run first");
    const run: RunRow = { id: randomUUID(), playbookId, source, status: "running", snapshot: { ...snapshot, sourceStepId: snapshot.steps[0].id },
      requestKey, startedAt: new Date(), finishedAt: null };
    repo.insertRun(run);
    enqueue(run.id, snapshot.steps[0].id, input);
    return runSummary(run, snapshot.revision);
  });
}

const decisions = new Map<string, AbortController>();
export function stopDecisions() {
  for (const controller of decisions.values()) controller.abort();
}

function decisionTarget(input: PlaybookDecision, status: PlaybookStatus) {
  const run = repo.run(identifier(input?.runId));
  const attempt = repo.attempt(identifier(input?.attemptId));
  if (!run || !attempt || attempt.runId !== run.id || attempt.status !== status ||
      (run.status !== status && !(status === "failed" && run.status === "partial")) ||
      latest(run.id).get(attempt.stepId)?.id !== attempt.id || attempt.trace?.late) {
    throw new Error("This step has already changed. Refresh the run.");
  }
  return { run, attempt, step: run.snapshot.steps.find(item => item.id === attempt.stepId)! };
}

/** Materialize the decision and its successors together. No lost/duplicated work on restart. */
function finish(run: RunRow, attempt: AttemptRow, step: PlaybookStep, result: string,
  evidence: string[] = [], port = "next", note?: string) {
  const rejected = step.kind === "approval" && port === "reject";
  const fallback = isPlaybookTask(step) && port === "fallback";
  const trace = { ...attempt.trace!, port, ...(note && { note }) };
  const targets = step.links.filter(e => e.port === port);
  const status = rejected ? "rejected" : fallback ? "failed" : "completed";
  repo.transaction(() => {
    repo.patchAttempt(attempt.id, { trace, status, result, evidence, error: fallback ? attempt.error : null, finishedAt: new Date() });
    if (trace.group || step.kind === "output") return;
    const value = step.kind === "entry" || step.kind === "condition" ? attempt.input :
      note ? JSON.stringify({ report: result, rejectionReason: note }) : result;
    for (const edge of targets) enqueue(run.id, edge.to, value, { path: pathTo(attempt) });
    if (step.kind === "condition" || step.kind === "approval" || isPlaybookTask(step) && step.fallback) {
      const { steps } = run.snapshot;
      const follow = (id: string) => reachable(steps, steps.find(item => item.id === id)!);
      const kept = new Set(targets.flatMap(e => follow(e.to)));
      for (const card of new Set(step.links.filter(e => e.port !== port).flatMap(e => follow(e.to)))) {
        if (!kept.has(card)) repo.insertAttempt({ id: randomUUID(), runId: run.id, stepId: card.id,
          input: "", evidence: [], startedAt: new Date(), finishedAt: new Date(), status: "skipped" });
      }
    }
    if (!targets.length) repo.setStatus(run.id, rejected ? "rejected" : "completed", new Date());
    else if (run.status !== "running") repo.setStatus(run.id, "running", null);
  });
}

export function decide(input: PlaybookDecision & { approved: boolean }) {
  if (typeof input?.approved !== "boolean") throw new Error("Choose approve or reject");
  if (input.note != null && (typeof input.note !== "string" || input.note.length > 2000)) throw new Error("Use a shorter rejection reason");
  const { run, attempt, step } = decisionTarget(input, "waiting");
  finish(run, attempt, step, attempt.input, [], input.approved ? "next" : "reject", input.approved ? undefined : input.note?.trim());
  changed(run.playbookId, run.id);
}

export function retry(input: PlaybookDecision) {
  const { run, attempt, step } = decisionTarget(input, "failed");
  const delivery = step.kind === "output";
  const group = attempt.trace?.group;
  if (step.kind === "parallel" || step.kind === "merge" || isPlaybookTask(step) && attempt.trace?.port === "fallback" ||
      (group && latest(run.id).get(group)?.status !== "failed")) throw new Error("Retry the failed task in its branch");
  if (!delivery && repo.active(run.playbookId)) throw new Error("Finish or cancel the current playbook run first");
  repo.transaction(() => {
    if (group) {
      const records = latest(run.id);
      repo.patchAttempt(records.get(group)!.id, { status: "running", finishedAt: null, error: null });
      for (const row of records.values()) if (row.trace?.group === group && row.status === "skipped") {
        repo.patchAttempt(row.id, { status: "running", finishedAt: null, trace: { ...row.trace, retryAt: undefined } });
      }
    }
    enqueue(run.id, attempt.stepId, attempt.input, { ...attempt.trace!, automatic: 0, retryAt: undefined }, attempt.attempt + 1);
    // An independent redelivery never reclaims the run slot. A null finish time
    // also lets startup settle a receipt committed just before a shutdown.
    const independent = delivery && (run.status === "partial" || !!repo.active(run.playbookId));
    repo.setStatus(run.id, independent ? run.status : "running", null);
  });
  changed(run.playbookId, run.id);
}

export async function cancel(runId: string) {
  const run = repo.run(identifier(runId));
  if (!run || !playbookInProgress(run.status)) throw new Error("This run is no longer active");
  const active = repo.attempts(run.id).filter(a => playbookInProgress(a.status));
  repo.transaction(() => {
    repo.setStatus(run.id, "canceled", new Date());
    for (const a of active) repo.patchAttempt(a.id, { status: "canceled", finishedAt: new Date() });
  });
  decisions.get(run.id)?.abort();
  changed(run.playbookId, run.id);
  await Promise.all(active.map(a => {
    if (a.assignmentId && assistantsService.assignment(ACCOUNT_ID, a.assignmentId)) return assistantWork.cancel(ACCOUNT_ID, a.assignmentId);
    return a.workerRunId === a.id ? cancelDirectRun(a.id) : undefined;
  }));
}

type MateStep = Extract<PlaybookStep, { kind: "mate" }>;

async function work(run: RunRow, attempt: AttemptRow, step: MateStep, current: () => boolean) {
  if (!attempt.assignmentId) {
    const key = `playbook:${attempt.id}`;
    const attachments = taskAttachments(run.snapshot.steps, step.id);
    const task = await assistantWork.assign({
      accountId: ACCOUNT_ID, toAssistantId: step.assistantId, taskKey: key,
      title: run.snapshot.title, prompt: taskPrompt(run.snapshot.steps, step, attempt.input, inputHistory(attempt)),
      execution: step.workspaceId ? { mode: "developer", workspaceId: step.workspaceId } : { mode: "work" },
    }, undefined, () => { if (!current()) throw new Error("Playbook stopped"); },
    attachments.length ? { kind: "playbook", context: { attachments } } : undefined);
    if (!current()) {
      if (repo.run(run.id)?.status === "canceled" || !repo.run(run.id)) await assistantWork.cancel(ACCOUNT_ID, task.id);
      return;
    }
    repo.patchAttempt(attempt.id, { assignmentId: task.id, workerRunId: task.workerRunId,
      trace: { ...attempt.trace!, retryAt: undefined } });
    attempt.assignmentId = task.id;
    changed(run.playbookId, run.id);
  }
  const task = assistantsService.assignment(ACCOUNT_ID, attempt.assignmentId);
  if (task?.status === "completed") {
    if (!task.result || !task.evidence.length) throw new Error("Mate did not report a result and evidence");
    finish(run, attempt, step, task.result, task.evidence);
    changed(run.playbookId, run.id);
    return;
  }
  if (task?.status === "failed") throw new Error(task.error || task.result || "Mate task failed");
  const blocked = !task || task.status === "blocked" || task.status === "uncertain";
  observeTask(run, attempt, task?.status === "canceled", blocked ? task?.error || task?.result || "Check the Mate task before continuing" : null);
}

function observeTask(run: RunRow, attempt: AttemptRow, canceled: boolean, message: string | null) {
  if (canceled) {
    repo.patchAttempt(attempt.id, { status: "canceled", finishedAt: new Date() });
    if (!attempt.trace?.group) repo.setStatus(run.id, "canceled", new Date());
    changed(run.playbookId, run.id);
    return;
  }
  const status = message ? "blocked" : "running";
  if (attempt.status !== status || attempt.error !== message) {
    repo.patchAttempt(attempt.id, { status, error: message });
    changed(run.playbookId, run.id, message && !attempt.trace?.late ? { kind: "run", title: run.snapshot.title, body: attempt.assignmentId ? "A Mate needs your attention." : "A Run needs your attention." } : undefined);
  }
}

function failed(run: RunRow, a: AttemptRow, step: PlaybookStep, error: unknown) {
  const reason = error instanceof Error ? error.message : "This step could not be completed";
  const trace = a.trace!;
  const merge = groupMerge(run.snapshot.steps, trace.group);
  const canRoute = isPlaybookTask(step) && !trace.late && !(error instanceof InvalidTaskInput);
  if (canRoute && step.kind === "mate" && !a.assignmentId) {
    // A throw after durable admission is not evidence of a failed send. Observe that same assignment.
    const existing = assistantsService.userAssignmentByKey(ACCOUNT_ID, step.assistantId!, `playbook:${a.id}`);
    if (existing) {
      repo.patchAttempt(a.id, { assignmentId: existing.id, workerRunId: existing.workerRunId });
      return;
    }
  }
  const transient = /^(?:ECONNRESET|ETIMEDOUT|EAI_AGAIN|EBUSY|SQLITE_BUSY|ECONNREFUSED|ENETUNREACH)$/.test(
    String((error as NodeJS.ErrnoException)?.code)) || /temporar(?:ily|y) unavailable|timeout|timed out|rate limit|network error/i.test(reason);
  const count = trace.automatic ?? 0;
  const limit = !canRoute ? 0 : merge ? (merge.failure === "retry" ? 2 : 0) : step.retries ?? 0;
  repo.transaction(() => {
    repo.patchAttempt(a.id, { status: "failed", error: reason, finishedAt: new Date(),
      ...(error instanceof InvalidTaskInput && { trace: { ...trace, invalidInput: true } }) });
    if (!a.assignmentId && !a.workerRunId && transient && count < limit) {
      enqueue(run.id, a.stepId, a.input, { ...trace, automatic: count + 1, retryAt: Date.now() + [5000, 15000][count] }, a.attempt + 1);
    } else if (canRoute && !merge && step.fallback && step.links.some(e => e.port === "fallback")) {
      finish(run, { ...a, error: reason }, step, JSON.stringify({ input: a.input, error: reason.slice(0, 500) }), [], "fallback");
    } else if (!merge && step.kind !== "output") repo.setStatus(run.id, "failed", new Date());
  });
  changed(run.playbookId, run.id, step.kind !== "output" && !trace.late && repo.run(run.id)?.status === "failed"
    ? { kind: "run", title: run.snapshot.title, body: "A playbook step failed." } : undefined);
}

async function deliver(run: RunRow, attempt: AttemptRow, step: Extract<PlaybookStep, {kind: "output"}>, current: () => boolean) {
  const title = step.title.trim() || run.snapshot.title;
  const commit = (pageId: string | null) => {
    if (!current()) throw new Error("Playbook stopped before delivery");
    if (run.source !== "test") repo.recordDelivery({ runId: run.id, stepId: step.id, destination: step.destination, title, pageId });
    finish(run, attempt, step, attempt.input);
  };
  if (step.destination === "atlas" && run.source !== "test") {
    const { atlasService } = await import("../atlas");
    if (!current()) return;
    const source = inputHistory(attempt).reverse().find(item => item.status === "completed" && item.workerRunId);
    // Atlas commits the page and receipt inside the same database transaction.
    await atlasService.createPage({ accountId: ACCOUNT_ID, title, markdown: attempt.input }, "agent", source?.workerRunId ?? null, commit);
  } else repo.transaction(() => commit(null));
}

function settleOutputs(run: RunRow, records: Map<string, AttemptRow>) {
  const outputs = run.snapshot.steps.filter(step => step.kind === "output")
    .filter(step => records.has(step.id) && records.get(step.id)?.status !== "skipped");
  if (!outputs.length) return false;
  if (outputs.some(step => records.get(step.id)?.status === "running")) return true;
  const sent = outputs.filter(step => records.get(step.id)?.status === "completed");
  const status = !sent.length ? "failed" : sent.length < outputs.length ? "partial" : "completed";
  repo.setStatus(run.id, status, new Date());
  if (run.source === "test") {
    changed(run.playbookId, run.id);
    return true;
  }
  const result = sent.find(step => step.destination === "notification");
  const pageId = repo.pageId(run.id);
  if (result) {
    changed(run.playbookId, run.id, { kind: "result", title: result.title.trim() || run.snapshot.title,
      ...(outputs.length > 1 && { stepId: result.id, ...(pageId && { pageId }),
        ...(outputs.some(s => s.destination === "atlas" && records.get(s.id)!.attempt > 1) && { update: true }) }) });
  } else changed(run.playbookId, run.id, { kind: "run", title: run.snapshot.title,
    body: status === "completed" ? "Saved to Atlas" : "Check failed deliveries." });
  return true;
}

async function processStep(run: RunRow, a: AttemptRow, step: PlaybookStep, live: () => boolean) {
  const current = () => live() && ["running", "blocked"].includes(repo.attempt(a.id)?.status ?? "");
  if (!current()) return;
  try {
    switch (step.kind) {
      case "entry": finish(run, a, step, a.input || run.startedAt.toISOString()); break;
      case "prompt": finish(run, a, step, step.text.trim()); break;
      case "approval":
        repo.transaction(() => {
          repo.patchAttempt(a.id, { status: "waiting" });
          repo.setStatus(run.id, "waiting", null);
        });
        changed(run.playbookId, run.id, { kind: "run", title: run.snapshot.title, body: step.question });
        return;
      case "condition": {
        const controller = new AbortController();
        decisions.set(run.id, controller);
        try {
          const exit = await chooseExit(step, a.input, controller.signal);
          if (current()) finish(run, a, step, a.input, [], exit.id);
        } finally { decisions.delete(run.id); }
        break;
      }
      case "merge": finish(run, a, step, a.input, a.evidence); break;
      case "mate": await work(run, a, step, current); return;
      case "run": {
        const admitted = !!a.workerRunId;
        const state = await directRun(run, a, step, current);
        if (!state || !current()) return;
        if (state.status === "succeeded") {
          finish(run, a, step, state.reply);
          break;
        }
        if (!admitted) changed(run.playbookId, run.id);
        observeTask(run, a, state.status === "canceled", state.message);
        return;
      }
      case "output": await deliver(run, a, step, current); return;
    }
    changed(run.playbookId, run.id);
  } catch (error) {
    if (current()) failed(run, a, step, error);
  }
}

/** Poll each accepted task once per tick. Reduce every group before admitting more work. */
export async function advance(runId: string, live: () => boolean) {
  const checked = new Set<string>();
  while (live()) {
    const run = repo.run(runId);
    if (!run || run.status === "canceled") return;
    const { steps } = run.snapshot;
    const byId = new Map(steps.map(step => [step.id, step]));
    let records = latest(run.id);
    for (const a of records.values()) {
      const step = byId.get(a.stepId)!;
      if (step.kind === "parallel" && a.status === "running") {
        repo.transaction(() => reconcileGroup(run, a, step, records));
        records = latest(run.id);
        if (records.get(step.id)?.status === "failed") {
          changed(run.playbookId, run.id, { kind: "run", title: run.snapshot.title, body: "A parallel branch failed." });
          return;
        }
      }
    }
    const active = [...records.values()].filter(a => a.status === "running" || a.status === "blocked");
    const blocked = active.some(a => a.status === "blocked" && !a.trace?.late);
    if ((run.status === "running" && blocked) || (run.status === "blocked" && !blocked)) {
      repo.setStatus(run.id, blocked ? "blocked" : "running", null);
      changed(run.playbookId, run.id);
    }
    const late = active.filter(a => a.trace?.late).map(a => byId.get(a.stepId)!);
    const ready = active.filter(a => {
      const step = byId.get(a.stepId)!;
      if (checked.has(a.id) || step.kind === "parallel" || (a.trace?.retryAt && a.trace.retryAt > Date.now())) return false;
      if (a.assignmentId || a.workerRunId) return true;
      return !blocked && !(isPlaybookTask(step) && late.some(other => conflicts(step, other)));
    });
    if (!ready.length) {
      if (run.finishedAt === null) settleOutputs(run, records);
      return;
    }
    await Promise.all(ready.map(a => {
      checked.add(a.id);
      return processStep(run, a, byId.get(a.stepId)!, live);
    }));
  }
}
