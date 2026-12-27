import { ipcMain } from "../../ipc-kit/ipc-main";
import { handle } from "../../ipc-kit/handle";
import { projectsService } from "./projects.service";
import { validateCreateProject, validateUpdateProject } from "./projects.validation";
import { CHANNELS } from "@mains/contracts/channels";

// ─────────────────────────────────────────────────────────────
// Projects IPC Handlers
// ─────────────────────────────────────────────────────────────
function projectInput<T>(result: { valid: true; data: T } | { valid: false; error: string }): T {
  if (!result.valid) throw new Error(result.error);
  return result.data;
}

export function registerProjectsIpc(): void {
  // ── lifecycle ──
  ipcMain.handle(
    CHANNELS.projects.list,
    handle(() => projectsService.list()),
  );

  ipcMain.handle(
    CHANNELS.projects.get,
    handle((id: string) => projectsService.get(id)),
  );

  ipcMain.handle(
    CHANNELS.projects.listByAccount,
    handle((accountId: string) => projectsService.listByAccount(accountId)),
  );

  ipcMain.handle(
    CHANNELS.projects.reorder,
    handle((payload: { accountId: string; orderedIds: string[] }) => projectsService.reorder(payload)),
  );

  ipcMain.handle(
    CHANNELS.projects.findByRemoteOrigin,
    handle((accountId: string, remoteOrigin: string) => projectsService.findByRemoteOrigin(accountId, remoteOrigin)),
  );

  ipcMain.handle(
    CHANNELS.projects.findOrCreate,
    handle((payload: unknown) => projectsService.findOrCreate(projectInput(validateCreateProject(payload)))),
  );

  ipcMain.handle(
    CHANNELS.projects.create,
    handle((payload: unknown) => projectsService.create(projectInput(validateCreateProject(payload)))),
  );

  ipcMain.handle(
    CHANNELS.projects.update,
    handle((id: string, payload: unknown) => projectsService.update(id, projectInput(validateUpdateProject(payload)))),
  );

  ipcMain.handle(
    CHANNELS.projects.remove,
    handle((id: string) => projectsService.remove(id)),
  );

  ipcMain.handle(
    CHANNELS.projects.delete,
    handle((id: string) => projectsService.delete(id)),
  );

  ipcMain.handle(
    CHANNELS.projects.listBranches,
    handle((id: string) => projectsService.listBranchNames(id)),
  );

  ipcMain.handle(
    CHANNELS.projects.archive,
    handle((id: string) => projectsService.archive(id)),
  );
}

export function unregisterProjectsIpc(): void {
  [
    CHANNELS.projects.list,
    CHANNELS.projects.get,
    CHANNELS.projects.listByAccount,
    CHANNELS.projects.reorder,
    CHANNELS.projects.findByRemoteOrigin,
    CHANNELS.projects.findOrCreate,
    CHANNELS.projects.create,
    CHANNELS.projects.update,
    CHANNELS.projects.remove,
    CHANNELS.projects.delete,
    CHANNELS.projects.listBranches,
    CHANNELS.projects.archive,
  ].forEach((channel) => ipcMain.removeHandler(channel));
}
