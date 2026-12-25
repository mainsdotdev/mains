import type { ChatMessageSearchQuery, GlobalSearchQuery, ConversationSearchQuery, WorkspaceFileSearchQuery } from "@mains/contracts/search";
import { CHANNELS } from "@mains/contracts/channels";
import { handle } from "../../ipc-kit/handle";
import type { IpcInvokeContext } from "../../ipc-kit/handler-registry";
import { ipcMain } from "../../ipc-kit/ipc-main";
import { searchService } from "./search.service";

export function registerSearchIpc(): void {
  ipcMain.handle(CHANNELS.search.conversations, (ctx: IpcInvokeContext, input: ConversationSearchQuery) =>
    handle(() => searchService.conversations(input, ctx?.hiddenProviderId))(ctx));
  ipcMain.handle(CHANNELS.search.chatMessages, (ctx: IpcInvokeContext, input: ChatMessageSearchQuery) =>
    handle(() => searchService.chatMessages(input, ctx?.hiddenProviderId))(ctx));
  ipcMain.handle(CHANNELS.search.workspaceFiles, handle((input: WorkspaceFileSearchQuery) => searchService.workspaceFiles(input)));
  ipcMain.handle(
    CHANNELS.search.query,
    handle((input: GlobalSearchQuery) => searchService.query(input)),
  );
}

export function unregisterSearchIpc(): void {
  ipcMain.removeHandler(CHANNELS.search.conversations);
  ipcMain.removeHandler(CHANNELS.search.chatMessages);
  ipcMain.removeHandler(CHANNELS.search.workspaceFiles);
  ipcMain.removeHandler(CHANNELS.search.query);
}
