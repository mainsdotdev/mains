export { captureWorkspaceDiff, createWorkspaceDiffScheduler, shutdownWorkspaceDiffs } from "./workspace-diff-lifecycle";
export { registerWorkspaceIpc, unregisterWorkspaceIpc } from "./workspace.ipc";
export { waitForWorkspaceSetup } from "./workspace-setup";
export { attachWorktreeLog } from "./worktree-progress";
export { shutdownWorkspaceIntakes } from "./workspace-intake-lifecycle";
export {
  workspaceService,
  workspacePathExists,
  assertWorkspacePathExists,
  assertWorkspaceCanExecute,
  recordWorkspaceDiff,
  clearWorkspaceDiff,
} from "./workspace.service";
export type {
  // workspace
  WorkspaceMetadata,
  WorktreeMetadata,
  NoWorktreeMetadata,
  OriginMetadata,
  WorkspaceStatus,
  CreateWorkspacePayload,
  UpdateWorkspacePayload,
  WorkspaceIntakeSource,
  WorkspaceIntakePayload,
  WorkspaceResponse,
  WorkspaceListResponse,
  WorkspaceGitState,
  ScriptCompleteEvent,
  // diffs
  WorkspaceDiffResponse,
  WorkspaceDiffSummaryResponse,
  CreateDiffPayload,
  UpdateDiffPayload,
} from "./workspace.dto";
