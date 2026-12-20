import { ipcMain, type BrowserWindow } from "electron";
import { createRequire } from "node:module";
import { handle } from "@mains/backend/ipc-kit";
import { CHANNELS } from "@mains/contracts/channels";
import type { NewMenuKind, NewMenuRequest } from "../../../shared/new-menu";
import { getMainWindow } from "../mainWindow";
import { menuImage } from "../menu-image";

interface NativeNewMenu {
  show(window: Buffer, request: Buffer, reply: (index: number) => void): void;
  close(): void;
}

let native: NativeNewMenu | undefined;
const dismiss = () => native?.close();

const kinds: NewMenuKind[] = ["mate", "playbook", "page", "browser", "terminal", "chat", "workspace"];

function present(window: BrowserWindow, request: NewMenuRequest | null) {
  if (!request) {
    dismiss();
    return null;
  }
  const { x, y, items, recents, currentWorkspace } = request;
  const isWorkspaceIndex = (index: number) => Number.isInteger(index) && items[index]?.kind === "workspace";
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Array.isArray(items) ||
      !Array.isArray(recents) || !recents.every(index => Number.isInteger(index) && items[index] && !items[index].create && items[index].kind !== "workspace") ||
      (currentWorkspace !== undefined && !isWorkspaceIndex(currentWorkspace)) ||
      !items.every(item => item && kinds.includes(item.kind) &&
        typeof item.title === "string" && (item.create == null || typeof item.create === "boolean") &&
        (item.kind !== "workspace" || (!item.create && (item.branch === undefined || typeof item.branch === "string"))) &&
        (item.kind !== "chat" || (item.workspaceIndex !== undefined && isWorkspaceIndex(item.workspaceIndex))))) {
    throw new Error("Invalid New menu request");
  }
  const zoom = window.webContents.getZoomFactor();
  const bounds = window.getContentBounds();
  if (x < 0 || y < 0 || x * zoom > bounds.width || y * zoom > bounds.height) return null;
  const payload = Buffer.from(JSON.stringify({
    x: x * zoom, y: y * zoom,
    recents, currentWorkspace,
    icons: Object.fromEntries(kinds.map(kind => [kind, menuImage(request.icons?.[kind])])),
    items: items.map(({ kind, title, branch, workspaceIndex, create, avatar, icon }) => ({
      branch: kind === "workspace" ? branch : undefined,
      workspaceIndex: kind === "chat" ? workspaceIndex : undefined,
      kind, title, create: !!create, avatar: kind === "mate" && !create ? menuImage(avatar) : undefined,
      icon: kind === "page" && !create ? menuImage(icon) : undefined,
    })),
  }));
  const addon: NativeNewMenu = native ??= createRequire(__filename)("./new-menu.node");
  const contents = window.webContents;
  window.once("close", dismiss);
  contents.once("render-process-gone", dismiss);
  contents.once("did-start-loading", dismiss);
  return new Promise<number | null>(resolve => {
    addon.show(window.getNativeWindowHandle(), payload, index => {
      resolve(Number.isInteger(index) && index >= 0 && index < items.length ? index : null);
    });
  }).finally(() => {
    window.removeListener("close", dismiss);
    contents.removeListener("render-process-gone", dismiss);
    contents.removeListener("did-start-loading", dismiss);
  });
}

export function registerNewMenuIpc() {
  ipcMain.handle(CHANNELS.app.showNewMenu, (event, request: NewMenuRequest | null) => {
    const window = getMainWindow();
    if (process.platform !== "darwin" || !window || window.isDestroyed() ||
        event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame) {
      return { success: false, error: "Only the main macOS window can show the New menu" };
    }
    return handle(present)(event, window, request);
  });
}

export function unregisterNewMenuIpc() {
  dismiss();
  ipcMain.removeHandler(CHANNELS.app.showNewMenu);
}
