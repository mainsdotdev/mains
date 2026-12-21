import { ipcMain } from "../../ipc-kit/ipc-main";
import { handle } from "../../ipc-kit/handle";
import { entitiesService } from "./entities.service";
import { CHANNELS } from "@mains/contracts/channels";
import type {
  CreateEntityPayload,
  UpdateEntityPayload,
  CreateIssuePayload,
  UpdateIssuePayload,
  EntityQueryOptions,
  IssueQueryOptions,
  SearchOptions,
} from "./entities.dto";

// ─────────────────────────────────────────────────────────────
// IPC Channel Constants
// ─────────────────────────────────────────────────────────────
// Register Handlers
// ─────────────────────────────────────────────────────────────
export function registerEntitiesHandlers(): void {
  // Entity handlers
  ipcMain.handle(
    CHANNELS.entities.getAll,
    handle((options: EntityQueryOptions = {}) => entitiesService.getAll(options)),
  );

  ipcMain.handle(
    CHANNELS.entities.getById,
    handle((id: string) => entitiesService.getById(id)),
  );

  ipcMain.handle(
    CHANNELS.entities.create,
    handle((payload: CreateEntityPayload) => entitiesService.create(payload)),
  );

  ipcMain.handle(
    CHANNELS.entities.update,
    handle((id: string, payload: UpdateEntityPayload) => entitiesService.update(id, payload)),
  );

  ipcMain.handle(
    CHANNELS.entities.delete,
    handle((id: string) => entitiesService.delete(id)),
  );

  ipcMain.handle(
    CHANNELS.entities.search,
    handle((query: string, options: SearchOptions = {}) => entitiesService.search(query, options)),
  );

  // Issue handlers
  ipcMain.handle(
    CHANNELS.issues.getAll,
    handle((options: IssueQueryOptions = {}) => entitiesService.getAllIssues(options)),
  );

  ipcMain.handle(
    CHANNELS.issues.listStatuses,
    handle(() => entitiesService.listIssueStatuses()),
  );

  ipcMain.handle(
    CHANNELS.issues.getById,
    handle((entityId: string) => entitiesService.getIssueById(entityId)),
  );

  ipcMain.handle(
    CHANNELS.issues.getDetail,
    handle((entityId: string) => entitiesService.getIssueDetail(entityId)),
  );

  ipcMain.handle(
    CHANNELS.issues.create,
    handle((payload: CreateIssuePayload) => entitiesService.createIssue(payload)),
  );

  ipcMain.handle(
    CHANNELS.issues.update,
    handle((entityId: string, payload: UpdateIssuePayload) => entitiesService.updateIssue(entityId, payload)),
  );

  ipcMain.handle(
    CHANNELS.issues.delete,
    handle((entityId: string) => entitiesService.deleteIssue(entityId)),
  );
}

// ─────────────────────────────────────────────────────────────
// Unregister Handlers
// ─────────────────────────────────────────────────────────────
export function unregisterEntitiesHandlers(): void {
  [
    CHANNELS.entities.getAll,
    CHANNELS.entities.getById,
    CHANNELS.entities.create,
    CHANNELS.entities.update,
    CHANNELS.entities.delete,
    CHANNELS.entities.search,
    CHANNELS.issues.getAll,
    CHANNELS.issues.listStatuses,
    CHANNELS.issues.getById,
    CHANNELS.issues.getDetail,
    CHANNELS.issues.create,
    CHANNELS.issues.update,
    CHANNELS.issues.delete,
  ].forEach((channel) => ipcMain.removeHandler(channel));
  console.log("Entities IPC handlers unregistered");
}
