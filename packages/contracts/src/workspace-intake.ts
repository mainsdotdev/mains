export const CHAT_WORKTREE_CAPABILITY = "workspace.chatWorktree";
export const WORKTREE_LOG_SOURCE = "chat_worktree";
export const WORKTREE_CANCELED = "Worktree preparation canceled";

/** Safe, durable facts for the originating chat's log artifact. An absent
 * result means completion wasn't recorded, never proof a process is running. */
export interface WorktreeSummary {
  workspaceId: string;
  baseBranch: string;
  includeChanges: boolean;
  head?: string;
  branch?: string;
  setup?: "none" | "parallel" | "wait";
  result?: "ready" | "failed" | "canceled";
  durationMs?: number;
}

/** Only returned by the backend doing the work. Output is an opt-in tail. */
export interface WorktreeProgress extends WorktreeSummary {
  attemptId: string;
  stage: "preparing" | "checkout" | "setup" | "finished";
  canceling?: boolean;
  rootPath?: string;
  output?: string;
}

export interface WorktreeProgressRequest {
  accountId: string;
  workspaceId: string;
  details?: boolean;
}

export interface CancelWorktreePayload {
  accountId: string;
  workspaceId: string;
  attemptId: string;
}

/** A single new Code draft. Retries keep the same destination UUID. */
export interface ChatWorktreeSource {
  kind: "chat-worktree";
  projectId: string;
  workspaceId: string;
  expectedBranch: string;
  includeChanges: boolean;
  operationId: string;
}

/** Acquiring a repository and importing it into a Developer Project/Workspace. */
export type WorkspaceIntakeSource =
  | { kind: "folder"; path: string }
  | { kind: "clone"; url: string; targetPath: string; cloneId?: string; attemptId?: string }
  | { kind: "init"; name: string; parentPath?: string }
  | { kind: "worktree"; projectId: string }
  | ChatWorktreeSource;

export interface WorkspaceIntakePayload {
  accountId: string;
  source: WorkspaceIntakeSource;
}

/** Only the backend running setup owns this transient state. */
export interface WorkspaceSetupStatus {
  state: "running" | "failed";
  attemptId: string;
}

export interface RetryWorkspaceSetupPayload {
  workspaceId: string;
  attemptId: string;
}

export interface CancelWorkspaceClonePayload {
  accountId: string;
  cloneId: string;
  /** Distinguishes retries of the same sidebar job; older callers omit it. */
  attemptId?: string;
}

export const WORKSPACE_CLONE_CANCELED = "Repository clone canceled";

/** The same repository name is used for the clone directory and its pending row. */
export function cloneRepositoryName(url: string): string {
  const name = url.replace(/[?#].*$/, "").replace(/\/+$/, "").split(/[/:]/).pop()?.replace(/\.git$/i, "");
  return !name || name === "." || name === ".." ? "repo" : name;
}
