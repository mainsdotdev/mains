import { randomUUID } from "node:crypto";
import { lstatSync } from "node:fs";
import { CHANNELS } from "@mains/contracts/channels";
import type { WorkspaceSetupStatus } from "@mains/contracts/workspace-intake";
import { emit } from "../../ipc-kit";
import { clearWorktreeProgress, forgetWorktreeProgress } from "./worktree-progress";
import type { ScriptCompleteEvent, UpdateWorkspacePayload, WorkspaceResponse } from "./workspace.dto";

interface SetupAttempt {
  status: WorkspaceSetupStatus;
  projectId: string;
  accountId: string;
  rootPath: string;
  directory: string | null;
  blocking: boolean;
  finished: Promise<void>;
}

// The backend that launched the child owns its state across renderer reloads.
// Never put commands, output or stale "running" flags in SQLite or Bridge.
const attempts = new Map<string, SetupAttempt>();

function directoryIdentity(root: string): string | null {
  try {
    const stat = lstatSync(root, { bigint: true });
    return stat.isDirectory() ? `${stat.dev}:${stat.ino}` : null;
  } catch {
    return null;
  }
}

export function withWorkspaceSetup(workspace: WorkspaceResponse): WorkspaceResponse {
  const attempt = attempts.get(workspace.id);
  if (attempt && !workspace.isReplica && workspace.projectId === attempt.projectId &&
      workspace.accountId === attempt.accountId && workspace.rootPath === attempt.rootPath) {
    return { ...workspace, setup: attempt.status };
  }
  // A short manual setup can finish between registration and the initial diff.
  if (workspace.setup) {
    const { setup: _setup, ...current } = workspace;
    return current;
  }
  return workspace;
}

export function changesSetupLocation(id: string, payload: UpdateWorkspacePayload): boolean {
  const attempt = attempts.get(id);
  return !!attempt && ((payload.rootPath !== undefined && payload.rootPath !== attempt.rootPath) ||
    (payload.projectId !== undefined && payload.projectId !== attempt.projectId));
}

export function assertSetupAllowsExecution(id: string): void {
  const attempt = attempts.get(id);
  if (attempt?.blocking) throw new Error(attempt.status.state === "running"
    ? "Wait for workspace setup to finish before starting a response."
    : "Retry workspace setup before starting a response.");
}

export function assertRetryableSetup(workspace: WorkspaceResponse, attemptId: string): void {
  const attempt = attempts.get(workspace.id);
  if (attempt?.status.state !== "failed" || attempt.status.attemptId !== attemptId) {
    throw new Error("This setup attempt is no longer available to retry.");
  }
  if (workspace.projectId !== attempt.projectId || workspace.accountId !== attempt.accountId ||
      workspace.rootPath !== attempt.rootPath || !attempt.directory || directoryIdentity(workspace.rootPath) !== attempt.directory) {
    throw new Error("The workspace directory or project changed since setup failed.");
  }
}

/** Publish before spawning. Completion updates the projection before notifying
 * clients, even for an immediate spawn error or a very short script. */
export function startWorkspaceSetup(workspace: WorkspaceResponse, run: () => Promise<unknown>, blocking: boolean, attemptId = randomUUID()): void {
  const workspaceId = workspace.id;
  if (attempts.get(workspaceId)?.status.state === "running") throw new Error("Workspace setup is already running.");
  const attempt: SetupAttempt = {
    status: { state: "running", attemptId },
    projectId: workspace.projectId, accountId: workspace.accountId, rootPath: workspace.rootPath,
    directory: directoryIdentity(workspace.rootPath), blocking,
    finished: Promise.resolve(),
  };
  attempts.set(workspaceId, attempt);
  attempt.finished = (async () => {
    let event: ScriptCompleteEvent;
    try {
      await run();
      attempts.delete(workspaceId);
      event = { workspaceId, script: "setup", success: true };
    } catch (error) {
      attempt.status = { ...attempt.status, state: "failed" };
      event = { workspaceId, script: "setup", success: false, error: error instanceof Error ? error.message : String(error) };
    }
    emit(CHANNELS.workspace.scriptComplete, event);
  })().catch((error) => console.error("[Workspace] Could not deliver setup completion", error));
}

/** Bound each tool call below provider timeouts. A subsequent call joins the
 * same child. The agent can only see its own workspace's state. */
export async function waitForWorkspaceSetup(id: string): Promise<"ready" | "running" | "failed"> {
  const current = attempts.get(id);
  if (current?.status.state === "running") {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([current.finished, new Promise<void>((resolve) => { timer = setTimeout(resolve, 15_000); })]);
    } finally {
      clearTimeout(timer);
    }
  }
  return attempts.get(id)?.status.state ?? "ready";
}

export function waitForSetupExit(id: string): Promise<void> | undefined {
  return attempts.get(id)?.finished;
}

export function clearWorkspaceSetupAttempt(id: string): void {
  attempts.delete(id);
}

export function forgetWorkspaceSetup(id: string): void {
  clearWorkspaceSetupAttempt(id);
  forgetWorktreeProgress(id);
}

export async function drainWorkspaceSetups(): Promise<void> {
  await Promise.all([...attempts.values()].map((attempt) => attempt.finished));
  attempts.clear();
  clearWorktreeProgress();
}
