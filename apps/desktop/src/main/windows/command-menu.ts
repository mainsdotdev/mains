import { ipcMain, nativeTheme, type BrowserWindow } from "electron";
import { createRequire } from "node:module";
import { handle } from "@mains/backend/ipc-kit";
import { CHANNELS } from "@mains/contracts/channels";
import type { NativeCommandMenuAction, NativeCommandMenuEvent, NativeCommandMenuRequest, NativeCommandMenuSnapshot } from "../../shared/native-command-menu";
import { keyboardShortcutsService } from "../modules/keyboardShortcuts/keyboardShortcuts.service";
import { getMainWindow } from "./mainWindow";
import { menuImage } from "./menu-image";

interface NativeCommandMenu {
  showCommandMenu(window: Buffer, payload: Buffer, callback: (event: string) => void): boolean;
  updateCommandMenu(payload: Buffer): boolean;
  closeCommandMenu(): void;
}

interface Presentation {
  window: BrowserWindow;
  session: number;
  dispose(): void;
}

let native: NativeCommandMenu | undefined;
let active: Presentation | undefined;

function dismiss() {
  active?.dispose();
  active = undefined;
  native?.closeCommandMenu();
}

function encodeSnapshot(snapshot: NativeCommandMenuSnapshot) {
  if (!snapshot || !Number.isSafeInteger(snapshot.revision) || snapshot.revision < 0 ||
      !Array.isArray(snapshot.rows) || snapshot.rows.length > 4096) {
    throw new Error("Invalid search panel results");
  }
  const text = (value: unknown, limit: number) =>
    typeof value === "string" ? value.slice(0, limit).replace(/[\uD800-\uDBFF]$/, "") : undefined;
  return {
    revision: snapshot.revision,
    busy: snapshot.busy === true,
    searchError: snapshot.searchError === true,
    rows: snapshot.rows.map(row => {
      if (!row || typeof row !== "object") throw new Error("Invalid search panel row");
      if ("heading" in row) return { heading: text(row.heading, 60) ?? "" };
      if (typeof row.id !== "string" || row.id.length > 512 || typeof row.title !== "string") {
        throw new Error("Invalid search panel item");
      }
      return {
        id: row.id,
        title: text(row.title, 600),
        subtitle: text(row.subtitle, 240),
        detail: text(row.detail, 600),
        meta: text(row.meta, 140),
        status: text(row.status, 12),
        shortcut: text(row.shortcut, 20),
        symbol: text(row.symbol, 60),
        iconPng: menuImage(row.iconPng),
        badgePng: menuImage(row.badgePng),
        iconLabel: text(row.iconLabel, 60),
        tone: text(row.tone, 12),
        actions: Array.isArray(row.actions) ? row.actions.slice(0, 10).map(action => ({
          id: text(action?.id, 30),
          title: text(action?.title, 100),
          symbol: text(action?.symbol, 60),
          iconPng: menuImage(action?.iconPng),
          dismiss: action?.dismiss === true,
        })).filter(action => action.id && action.title) : [],
      };
    }),
  };
}

function present(window: BrowserWindow, request: NativeCommandMenuRequest): boolean {
  if (!request || !Number.isSafeInteger(request.session) || request.session < 1) {
    throw new Error("Invalid search panel session");
  }
  const { session, kind } = request;
  if (kind === "close" || kind === "update") {
    if (active?.window !== window || active.session !== session) return false;
    if (kind === "update") return native!.updateCommandMenu(Buffer.from(JSON.stringify(encodeSnapshot(request.snapshot))));
    dismiss();
    return true;
  }
  if (kind !== "open") throw new Error("Invalid search panel operation");
  const addon = native ?? createRequire(__filename)("./new-menu.node") as NativeCommandMenu;
  if (typeof addon.showCommandMenu !== "function" ||
      typeof addon.updateCommandMenu !== "function" ||
      typeof addon.closeCommandMenu !== "function") return false;
  native = addon;
  const payload = Buffer.from(JSON.stringify({
    snapshot: encodeSnapshot(request.snapshot),
    logo: menuImage(request.logo),
    dark: nativeTheme.shouldUseDarkColors,
    shortcut: keyboardShortcutsService.getBinding("app.commandMenu"),
  }));
  dismiss();

  const contents = window.webContents;
  const notify = (event: NativeCommandMenuAction) => {
    if (!contents.isDestroyed()) {
      contents.send(CHANNELS.app.commandMenuEvent, { ...event, session } satisfies NativeCommandMenuEvent);
    }
  };
  const hide = () => {
    notify({ kind: "closed" });
    dismiss();
  };
  const presentation: Presentation = {
    window,
    session,
    dispose() {
      window.removeListener("closed", dismiss);
      window.removeListener("hide", hide);
      window.removeListener("minimize", hide);
      contents.removeListener("render-process-gone", dismiss);
      contents.removeListener("did-start-loading", dismiss);
    },
  };
  active = presentation;
  window.once("closed", dismiss);
  window.once("hide", hide);
  window.once("minimize", hide);
  contents.once("render-process-gone", dismiss);
  contents.once("did-start-loading", dismiss);
  let shown = false;
  try {
    shown = addon.showCommandMenu(window.getNativeWindowHandle(), payload, (encoded: string) => {
      if (active !== presentation) return;
      const event = JSON.parse(encoded) as NativeCommandMenuAction;
      if (event.kind === "closed" || event.kind === "select" || (event.kind === "action" && event.dismiss)) {
        presentation.dispose();
        active = undefined;
      }
      notify(event);
    });
    return shown;
  } finally {
    if (!shown) dismiss();
  }
}

export function registerCommandMenuIpc() {
  ipcMain.handle(CHANNELS.app.commandMenu, (event, request: NativeCommandMenuRequest) => {
    const window = getMainWindow();
    if (process.platform !== "darwin" || !window || window.isDestroyed() ||
        event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame) {
      return { success: false, error: "Only the main macOS window can show Search Mains" };
    }
    return handle(present)(event, window, request);
  });
}

export function unregisterCommandMenuIpc() {
  dismiss();
  ipcMain.removeHandler(CHANNELS.app.commandMenu);
}
