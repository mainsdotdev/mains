import { randomUUID } from "node:crypto";
import { branchSteps, isPlaybookTask, playbookInProgress, type PlaybookTaskStep, type PlaybookStep, type PlaybookTrace } from "@mains/contracts/playbooks";
import { ACCOUNT_ID } from "../account";
import { assistantsService } from "../assistants";
import { playbooksRepo as repo } from "./playbooks.repo";
import type { AttemptRow, RunRow } from "./playbooks.dto";

type Fork = Extract<PlaybookStep, { kind: "parallel" }>;

export function enqueue(runId: string, stepId: string, input: string, trace: PlaybookTrace = { path: [] },
  attempt = 1, evidence: string[] = []) {
  repo.insertAttempt({ id: randomUUID(), runId, stepId, input, attempt, trace, evidence, startedAt: new Date(), status: "running" });
}

export function latest(runId: string) {
  return new Map(repo.attempts(runId).map(a => [a.stepId, a]));
}

export function pathTo(row: AttemptRow) {
  return [...(row.trace?.path ?? []), row.stepId];
}

export function inputHistory(attempt: AttemptRow) {
  const records = latest(attempt.runId);
  return (attempt.trace?.path ?? []).flatMap(id => records.get(id) ?? []);
}

export function groupMerge(steps: PlaybookStep[], group?: string) {
  const fork = steps.find(step => step.id === group);
  const merge = fork?.kind === "parallel" && steps.find(step => step.id === fork.mergeId);
  return merge && merge.kind === "merge" ? merge : undefined;
}

export function conflicts(a: PlaybookTaskStep, b: PlaybookStep) {
  return isPlaybookTask(b) && (
    a.kind === "mate" && b.kind === "mate" && a.assistantId === b.assistantId ||
    !!a.workspaceId && a.workspaceId === b.workspaceId
  );
}

/** Called inside one transaction. Saved attempts are the queue, including across restarts. */
export function reconcileGroup(run: RunRow, root: AttemptRow, fork: Fork, records: Map<string, AttemptRow>) {
  const { steps } = run.snapshot;
  const merge = groupMerge(steps, fork.id)!;
  const lanes = fork.branches.map(branch => {
    const cards = branchSteps(steps, fork, branch);
    const last = cards.flatMap(card => records.get(card.id) ?? []).at(-1);
    const next = cards.find(card => !records.has(card.id));
    return { branch, cards, last, next };
  });
  const blocked = lanes.some(({last}) => last?.status === "blocked");
  const failed = lanes.filter(({last}) => last?.status === "failed" || last?.status === "canceled");
  const successes = lanes.flatMap(({last, next}) => last?.status === "completed" && !next ? [last] : []);
  const pending = lanes.filter(({last}) => last && playbookInProgress(last.status));
  if (blocked) return;
  const stop = failed.length > 0 && (merge.failure !== "continue" || failed.some(lane => lane.last?.trace?.invalidInput));
  const threshold = merge.threshold ?? lanes.length;
  const impossible = merge.threshold === null ? failed.length + successes.length === lanes.length :
    lanes.length - failed.length < threshold;
  const ready = successes.length >= threshold || (impossible && merge.failure === "continue" && successes.length > 0);
  if (stop || failed.length === lanes.length) {
    // Drain already accepted tasks. Never release the active run with an unobserved task.
    for (const {last} of pending) {
      if (!last!.assignmentId && !last!.workerRunId && last!.trace?.automatic !== 0) {
        repo.patchAttempt(last!.id, { status: "skipped", finishedAt: new Date() });
      }
    }
    // Let the user recover each failed branch separately, even if several failed together.
    if (pending.some(({last}) => last?.assignmentId || last?.workerRunId || last?.trace?.automatic === 0)) return;
    const error = successes.length ? "A parallel branch failed" : "No successful result for Merge";
    repo.setStatus(run.id, "failed", new Date());
    repo.patchAttempt(root.id, { status: "failed", error, finishedAt: new Date() });
    if (failed.length === lanes.length) {
      repo.insertAttempt({ id: randomUUID(), runId: run.id, stepId: merge.id, input: "", status: "failed",
        attempt: (records.get(merge.id)?.attempt ?? 0) + 1, error, startedAt: new Date(), finishedAt: new Date(), evidence: [] });
    }
    return;
  }
  if (ready) {
    for (const {cards, last, branch} of lanes) {
      for (const step of cards) {
        const record = records.get(step.id);
        if (!record) {
          repo.insertAttempt({ id: randomUUID(), runId: run.id, stepId: step.id, input: "", evidence: [],
            trace: { path: [], group: fork.id, branch },
            status: "skipped", startedAt: new Date(), finishedAt: new Date() });
        } else if (record === last && playbookInProgress(record.status)) {
          if (record.assignmentId || record.workerRunId) repo.patchAttempt(record.id, { trace: { ...record.trace!, late: true } });
          else repo.patchAttempt(record.id, { status: "skipped", finishedAt: new Date() });
        }
      }
    }
    const results = successes.map(item => {
      const card = steps.find(step => step.id === item.stepId) as PlaybookTaskStep;
      const name = card.kind === "run" ? card.model ?? "Run" : assistantsService.get(card.assistantId!, ACCOUNT_ID)?.name ?? "Mate";
      return { stepId: card.id, name, result: item.result!, sources: item.evidence };
    });
    const input = merge.format === "json" ? JSON.stringify(results) :
      results.map(item => merge.format === "sections" ? `## ${item.name}\n\n${item.result}` : item.result).join("\n\n");
    const path = [...new Set(successes.flatMap(pathTo))];
    repo.patchAttempt(root.id, { status: "completed", result: root.input, finishedAt: new Date() });
    enqueue(run.id, merge.id, input, { path, merged: successes.map(item => item.stepId) },
      (records.get(merge.id)?.attempt ?? 0) + 1, [...new Set(successes.flatMap(item => item.evidence))]);
    return;
  }

  const busy = [...records.values()].filter(a => playbookInProgress(a.status) && a.trace?.group)
    .map(a => steps.find(s => s.id === a.stepId)!);
  let capacity = (fork.limit === "all" ? lanes.length : fork.limit) - pending.length;
  for (const {branch, last, next} of lanes) {
    if (!capacity || !next || (last && last.status !== "completed") || busy.some(other => conflicts(next, other))) continue;
    busy.push(next);
    capacity--;
    enqueue(run.id, next.id, last?.result ?? root.input, { group: fork.id, branch, path: pathTo(last ?? root) });
  }
}
