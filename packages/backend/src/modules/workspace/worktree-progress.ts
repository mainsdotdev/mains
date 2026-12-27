import { randomUUID } from "node:crypto";
import { z } from "zod";
import { WORKTREE_CANCELED, type CancelWorktreePayload, type ChatWorktreeSource,
  type WorktreeProgress, type WorktreeProgressRequest, type WorktreeSummary } from "@mains/contracts/workspace-intake";
import { runWorktreeSetup, displaySetupOutput } from "./worktree-process";

// A chat operation owns exactly one checkout. Keep the live state on the host
// across renderer switches. Only the summary crosses into the run's history.
const jobs = new Map<string, WorktreeJob>();

export class WorktreeJob {
  attemptId = randomUUID();
  stage: WorktreeProgress["stage"] = "preparing";
  summary: WorktreeSummary;
  rootPath?: string;
  admitted = false;
  onChange?: (summary: WorktreeSummary) => void;
  private controller = new AbortController();
  private startedAt = Date.now();
  private output = "";
  private expiry?: NodeJS.Timeout;

  constructor(readonly accountId: string, source: ChatWorktreeSource) {
    this.summary = { workspaceId: source.operationId, baseBranch: source.expectedBranch, includeChanges: source.includeChanges };
  }

  checkpoint() {
    if (this.controller.signal.aborted) throw new Error(WORKTREE_CANCELED);
  }

  checkout() {
    this.checkpoint();
    this.stage = "checkout";
  }

  prepared(branch: string, head: string, rootPath: string) {
    if (this.admitted) return;
    this.rootPath = rootPath;
    this.summary = { ...this.summary, branch, head };
  }

  cancel() {
    if (this.stage === "finished" || this.controller.signal.aborted) return false;
    this.controller.abort();
    return true;
  }

  progress(details: boolean): WorktreeProgress {
    return {
      ...this.summary, stage: this.stage, attemptId: this.attemptId,
      canceling: this.stage !== "finished" && this.controller.signal.aborted,
      ...(details && { rootPath: this.rootPath, output: displaySetupOutput(this.output) }),
    };
  }

  async setup(script: string, cwd: string, blocking: boolean) {
    this.checkpoint();
    this.stage = "setup";
    this.summary = { ...this.summary, setup: blocking ? "wait" : "parallel" };
    try {
      await runWorktreeSetup(script, cwd, this.controller.signal, (chunk) => {
        this.output = (this.output + chunk).slice(-16_384);
      });
      // Blocking intake still has to verify the branch and initial diff.
      if (!blocking || this.admitted) this.finish("ready");
    } catch (error) {
      this.finish("failed");
      throw error;
    }
  }

  retry(setup: NonNullable<WorktreeSummary["setup"]>) {
    this.attemptId = randomUUID();
    this.controller = new AbortController();
    this.startedAt = Date.now();
    clearTimeout(this.expiry);
    this.output = "";
    this.stage = "setup";
    const { result: _result, durationMs: _duration, ...summary } = this.summary;
    this.summary = { ...summary, setup };
    if (setup === "none") this.finish("ready");
    else this.onChange?.(this.summary);
  }

  finish(result: "ready" | "failed") {
    if (this.stage === "finished") return;
    this.stage = "finished";
    this.summary = { ...this.summary, setup: this.summary.setup ?? "none",
      result: this.controller.signal.aborted ? "canceled" : result, durationMs: Date.now() - this.startedAt };
    this.expiry = setTimeout(() => { this.output = ""; }, 300_000);
    this.expiry.unref();
    this.onChange?.(this.summary);
  }

  dispose() {
    clearTimeout(this.expiry);
    this.output = "";
    this.onChange = undefined;
  }
}

export async function withWorktreeProgress<T>(accountId: string, source: ChatWorktreeSource, work: (job: WorktreeJob) => Promise<T>) {
  const previous = jobs.get(source.operationId);
  if (previous?.accountId === accountId && previous.admitted) return work(previous);
  previous?.dispose();
  const job = new WorktreeJob(accountId, source);
  jobs.set(source.operationId, job);
  try {
    const value = await work(job);
    job.admitted = true;
    if (job.summary.setup !== "parallel") job.finish("ready");
    return value;
  } catch (error) {
    job.finish("failed");
    job.checkpoint();
    throw error;
  }
}

export function getWorktreeJob(workspaceId: string, accountId: string) {
  const job = jobs.get(workspaceId);
  return job?.accountId === accountId ? job : undefined;
}

/** A second conversation in the same checkout must not inherit the log. */
export function attachWorktreeLog(
  workspace: { accountId: string; id: string; rootPath: string }, attemptId: string,
  write: (summary: WorktreeSummary) => void,
) {
  const job = getWorktreeJob(workspace.id, workspace.accountId);
  if (!job?.admitted || job.attemptId !== attemptId || job.rootPath !== workspace.rootPath || job.onChange) return;
  job.onChange = write;
  write(job.summary);
}

const target = z.object({ workspaceId: z.string().uuid(), accountId: z.string().min(1) });

export function worktreeProgress(input: WorktreeProgressRequest) {
  const { workspaceId, accountId, details } = target.extend({ details: z.boolean().optional() }).strict().parse(input);
  return getWorktreeJob(workspaceId, accountId)?.progress(!!details) ?? null;
}

export function cancelWorktree(input: CancelWorktreePayload) {
  const { workspaceId, accountId, attemptId } = target.extend({ attemptId: z.string().uuid() }).strict().parse(input);
  const job = getWorktreeJob(workspaceId, accountId);
  return job?.attemptId === attemptId && job.cancel();
}

export function forgetWorktreeProgress(workspaceId: string) {
  jobs.get(workspaceId)?.dispose();
  jobs.delete(workspaceId);
}

export function clearWorktreeProgress() {
  for (const job of jobs.values()) job.dispose();
  jobs.clear();
}
