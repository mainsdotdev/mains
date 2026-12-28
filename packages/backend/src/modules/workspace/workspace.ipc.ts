import { openWorkspaceDiffs } from "./workspace-diff-lifecycle";
import { ipcMain } from "../../ipc-kit/ipc-main";
import { handle } from "../../ipc-kit/handle";
import { workspaceService } from "./workspace.service";
import { worktreeProgress, cancelWorktree } from "./worktree-progress";
import { openWorkspaceIntakes } from "./workspace-intake-lifecycle";
import { openRecordLifecycles } from "../../runtime/record-lifecycle";
import { CHANNELS } from "@mains/contracts/channels";
import type { CancelWorkspaceClonePayload, RetryWorkspaceSetupPayload } from "@mains/contracts/workspace-intake";
import type {
  CreateWorkspacePayload,
  DeleteWorkspaceOptions,
  WorkspaceIntakePayload,
  UpdateWorkspacePayload,
} from "./workspace.dto";

// ─────────────────────────────────────────────────────────────
// Workspace aggregate IPC handlers — throw-style service, envelope
// applied by handle().
// ─────────────────────────────────────────────────────────────
export function registerWorkspaceIpc(): void {
  openWorkspaceDiffs();
  openRecordLifecycles();
  ipcMain.handle(CHANNELS.workspace.worktreeProgress, handle(worktreeProgress));
  ipcMain.handle(CHANNELS.workspace.cancelWorktree, handle(cancelWorktree));
  openWorkspaceIntakes();
  ipcMain.handle(CHANNELS.workspace.mobileManage,
    handle((workspaceId: string, change: unknown) => workspaceService.manageMobileWorkspace(workspaceId, change)));
  // ── lifecycle ──
  ipcMain.handle(
    CHANNELS.workspace.list,
    handle(() => workspaceService.list()),
  );

  ipcMain.handle(
    CHANNELS.workspace.listArchived,
    handle(() => workspaceService.listArchived()),
  );

  ipcMain.handle(
    CHANNELS.workspace.get,
    handle((id: string) => workspaceService.get(id)),
  );

  ipcMain.handle(
    CHANNELS.workspace.listByAccount,
    handle((accountId: string) => workspaceService.listByAccount(accountId)),
  );

  ipcMain.handle(
    CHANNELS.workspace.reorder,
    handle((payload: { accountId: string; orderedIds: string[] }) => workspaceService.reorder(payload)),
  );

  ipcMain.handle(
    CHANNELS.workspace.setPinned,
    handle((payload: { id: string; accountId: string; pinned: boolean }) => workspaceService.setPinned(payload)),
  );

  ipcMain.handle(
    CHANNELS.workspace.listGitStates,
    handle(() => workspaceService.listGitStates()),
  );

  ipcMain.handle(
    CHANNELS.workspace.getByRootPath,
    handle((accountId: string, rootPath: string) =>
      workspaceService.getByRootPath(accountId, rootPath),
    ),
  );

  ipcMain.handle(
    CHANNELS.workspace.create,
    handle((payload: CreateWorkspacePayload) =>
      workspaceService.create(payload),
    ),
  );

  ipcMain.handle(
    CHANNELS.workspace.createFromSource,
    handle((payload: WorkspaceIntakePayload) =>
      workspaceService.createFromSource(payload),
    ),
  );

  ipcMain.handle(
    CHANNELS.workspace.update,
    handle((id: string, payload: UpdateWorkspacePayload) =>
      workspaceService.update(id, payload),
    ),
  );

  ipcMain.handle(
    CHANNELS.workspace.delete,
    handle((id: string, options?: DeleteWorkspaceOptions) =>
      workspaceService.delete(id, options),
    ),
  );

  ipcMain.handle(
    CHANNELS.workspace.retrySetup,
    handle((payload: RetryWorkspaceSetupPayload) => workspaceService.retrySetup(payload)),
  );
  ipcMain.handle(
    CHANNELS.workspace.cancelClone,
    handle((payload: CancelWorkspaceClonePayload) => workspaceService.cancelClone(payload)),
  );

  ipcMain.handle(
    CHANNELS.workspace.archive,
    handle((id: string) => workspaceService.archive(id)),
  );

  ipcMain.handle(
    CHANNELS.workspace.unarchive,
    handle((id: string) => workspaceService.unarchive(id)),
  );

  // ── git operations (see CONTEXT.md "Workspace git operations") ──
  ipcMain.handle(
    CHANNELS.workspace.createBranch,
    handle((id: string, branch: string) =>
      workspaceService.createBranch(id, branch),
    ),
  );

  ipcMain.handle(
    CHANNELS.workspace.renameBranch,
    handle((id: string, newBranchName: string) =>
      workspaceService.renameBranch(id, newBranchName),
    ),
  );

  ipcMain.handle(
    CHANNELS.workspace.switchBranch,
    handle((id: string, branch: string) =>
      workspaceService.switchBranch(id, branch),
    ),
  );

  ipcMain.handle(
    CHANNELS.workspace.discardPaths,
    handle((id: string, paths: string[]) =>
      workspaceService.discardPaths(id, paths),
    ),
  );

  // ── diffs ──
  ipcMain.handle(
    CHANNELS.workspace.listDiffs,
    handle((workspaceId: string, limit?: number) =>
      workspaceService.listDiffs(workspaceId, limit),
    ),
  );

  ipcMain.handle(
    CHANNELS.workspace.getLatestDiff,
    handle((workspaceId: string) =>
      workspaceService.getLatestDiff(workspaceId),
    ),
  );

  ipcMain.handle(
    CHANNELS.workspace.getLatestDiffSummary,
    handle((workspaceId: string) =>
      workspaceService.getLatestDiffSummary(workspaceId),
    ),
  );

  ipcMain.handle(
    CHANNELS.workspace.getDiffByRun,
    handle((runId: string) => workspaceService.getDiffByRun(runId)),
  );

  ipcMain.handle(
    CHANNELS.workspace.deleteLatestDiff,
    handle((workspaceId: string) =>
      workspaceService.deleteLatestDiff(workspaceId),
    ),
  );

  ipcMain.handle(
    CHANNELS.workspace.resyncDiff,
    handle((workspaceId: string) => workspaceService.resyncDiff(workspaceId)),
  );


}

export function unregisterWorkspaceIpc(): void {
  [
    // lifecycle
    CHANNELS.workspace.mobileManage,
    CHANNELS.workspace.list,
    CHANNELS.workspace.listArchived,
    CHANNELS.workspace.get,
    CHANNELS.workspace.listByAccount,
    CHANNELS.workspace.reorder,
    CHANNELS.workspace.setPinned,
    CHANNELS.workspace.listGitStates,
    CHANNELS.workspace.getByRootPath,
    CHANNELS.workspace.create,
    CHANNELS.workspace.createFromSource,
    CHANNELS.workspace.cancelClone,
    CHANNELS.workspace.retrySetup,
    CHANNELS.workspace.worktreeProgress,
    CHANNELS.workspace.cancelWorktree,
    CHANNELS.workspace.update,
    CHANNELS.workspace.delete,
    CHANNELS.workspace.archive,
    CHANNELS.workspace.unarchive,
    CHANNELS.workspace.createBranch,
    CHANNELS.workspace.renameBranch,
    CHANNELS.workspace.switchBranch,
    CHANNELS.workspace.discardPaths,
    // diffs
    CHANNELS.workspace.listDiffs,
    CHANNELS.workspace.getLatestDiff,
    CHANNELS.workspace.getLatestDiffSummary,
    CHANNELS.workspace.getDiffByRun,
    CHANNELS.workspace.deleteLatestDiff,
    CHANNELS.workspace.resyncDiff,
  ].forEach((channel) => ipcMain.removeHandler(channel));
  workspaceService.stopGitStateWatchers();
}
