import { EventEmitter } from "node:events";
import { CHANNELS } from "@mains/contracts/channels";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NativeCommandMenuRequest } from "../../shared/native-command-menu";

const mock = vi.hoisted(() => ({
  handle: vi.fn(),
  removeHandler: vi.fn(),
  getWindow: vi.fn(),
  show: vi.fn((_window: Buffer, _payload: Buffer, _reply: (event: string) => void) => true),
  update: vi.fn(() => true),
  close: vi.fn(),
}));

vi.mock("electron", () => ({
  ipcMain: { handle: mock.handle, removeHandler: mock.removeHandler },
  nativeTheme: { shouldUseDarkColors: true },
}));
vi.mock("./mainWindow", () => ({ getMainWindow: mock.getWindow }));
vi.mock("../modules/keyboardShortcuts/keyboardShortcuts.service", () => ({
  keyboardShortcutsService: { getBinding: () => "Command+Option+K" },
}));
vi.mock("node:module", async original => ({
  ...await original<typeof import("node:module")>(),
  createRequire: () => () => ({
    showCommandMenu: mock.show,
    updateCommandMenu: mock.update,
    closeCommandMenu: mock.close,
  }),
}));

import { registerCommandMenuIpc, unregisterCommandMenuIpc } from "./command-menu";

const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
const contents = Object.assign(new EventEmitter(), { isDestroyed: () => false, mainFrame: {}, send: vi.fn() });
const window = Object.assign(new EventEmitter(), {
  isDestroyed: () => false, webContents: contents, getNativeWindowHandle: () => Buffer.alloc(8),
});
const sender = { sender: contents, senderFrame: contents.mainFrame };
const snapshot = { rows: [], revision: 0, busy: false, searchError: false };
const open = (session: number): NativeCommandMenuRequest => ({ session, kind: "open", snapshot });
const handler = () => mock.handle.mock.calls[0][1];

beforeEach(() => {
  Object.defineProperty(process, "platform", { value: "darwin" });
  mock.getWindow.mockReturnValue(window);
  registerCommandMenuIpc();
});
afterEach(() => {
  unregisterCommandMenuIpc();
  Object.defineProperty(process, "platform", platform);
  vi.clearAllMocks();
});

describe("native search panel IPC", () => {
  it("accepts the main frame only", async () => {
    expect(mock.handle.mock.calls[0][0]).toBe(CHANNELS.app.commandMenu);
    expect(await handler()({ ...sender, senderFrame: {} }, open(1))).toMatchObject({ success: false });
    expect(mock.show).not.toHaveBeenCalled();
  });

  it("passes validated artwork for rows and actions to the native panel", async () => {
    const iconPng = "iVBORw0KGgoAAAANSUhEUgAAAEAAAABA";
    const rows = [
      {
        id: "settings:appearance", title: "Appearance", symbol: "sun.max", iconPng,
        actions: [
          { id: "copy-title", title: "Copy title", symbol: "clipboard", iconPng, dismiss: true },
          { id: "open", title: "Open", symbol: "return", iconPng: "invalid-image" },
        ],
      },
      { id: "settings:atlas", title: "Atlas", symbol: "gearshape", iconPng: "invalid-image" },
      { id: "result:run:1", title: "Chat", symbol: "bubble", meta: "Approval needed", status: "waiting" },
    ];
    await handler()(sender, { kind: "open", session: 1, snapshot: { ...snapshot, rows } });
    const [, payload] = mock.show.mock.calls[0];
    expect(JSON.parse(payload.toString()).snapshot.rows).toEqual([
      {
        ...rows[0],
        actions: [
          { id: "copy-title", title: "Copy title", symbol: "clipboard", iconPng, dismiss: true },
          { id: "open", title: "Open", symbol: "return", dismiss: false },
        ],
      },
      { id: "settings:atlas", title: "Atlas", symbol: "gearshape", actions: [] },
      { id: "result:run:1", title: "Chat", symbol: "bubble", meta: "Approval needed", status: "waiting", actions: [] },
    ]);
  });

  it("retires stale native callbacks and stale renderer requests when reopening", async () => {
    expect(await handler()(sender, open(1))).toEqual({ success: true, data: true });
    expect(await handler()(sender, open(2))).toEqual({ success: true, data: true });
    const [, , staleReply] = mock.show.mock.calls[0] as unknown[];
    const [, , currentReply] = mock.show.mock.calls[1] as unknown[];
    const selection = { kind: "select", revision: 0, id: "settings:appearance" };

    expect(await handler()(sender, { session: 1, kind: "close" })).toEqual({ success: true, data: false });
    expect(await handler()(sender, { session: 1, kind: "update", snapshot })).toEqual({ success: true, data: false });
    expect(mock.update).not.toHaveBeenCalled();
    (staleReply as (event: string) => void)(JSON.stringify(selection));
    expect(contents.send).not.toHaveBeenCalled();
    (currentReply as (event: string) => void)(JSON.stringify(selection));
    expect(contents.send).toHaveBeenCalledExactlyOnceWith(CHANNELS.app.commandMenuEvent, { ...selection, session: 2 });
    expect(window.listenerCount("minimize")).toBe(0);
  });

  it("dismisses and clears the renderer's open state when the main window minimizes", async () => {
    await handler()(sender, open(1));
    mock.close.mockClear();
    window.emit("minimize");
    expect(mock.close).toHaveBeenCalledOnce();
    expect(contents.send).toHaveBeenCalledExactlyOnceWith(CHANNELS.app.commandMenuEvent, { kind: "closed", session: 1 });
    expect(contents.listenerCount("did-start-loading")).toBe(0);
  });

  it("publishes updated rows after a native pin action and retires a dismissing action", async () => {
    await handler()(sender, open(1));
    const [, , reply] = mock.show.mock.calls[0] as unknown[];
    const emit = reply as (event: string) => void;
    const event = { kind: "action", revision: 0, id: "settings:appearance", actionId: "pin" };
    emit(JSON.stringify(event));
    expect(contents.send).toHaveBeenCalledWith(CHANNELS.app.commandMenuEvent, { ...event, session: 1 });
    expect(await handler()(sender, { session: 1, kind: "update", snapshot })).toEqual({ success: true, data: true });
    emit(JSON.stringify({ ...event, actionId: "open", dismiss: true }));
    expect(await handler()(sender, { session: 1, kind: "update", snapshot })).toEqual({ success: true, data: false });
  });
});
