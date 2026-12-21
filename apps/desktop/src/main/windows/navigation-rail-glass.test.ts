import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CHANNELS } from "@mains/contracts/channels";

const mock = vi.hoisted(() => ({
  handle: vi.fn(), remove: vi.fn(), getWindow: vi.fn(), update: vi.fn(), close: vi.fn(),
}));
vi.mock("electron", () => ({ ipcMain: { handle: mock.handle, removeHandler: mock.remove } }));
vi.mock("./mainWindow", () => ({ getMainWindow: mock.getWindow }));
vi.mock("node:module", async original => ({
  ...await original<typeof import("node:module")>(),
  createRequire: () => () => ({ updateRailGlass: mock.update, closeRailGlass: mock.close }),
}));

import { registerNavigationRailGlassIpc, unregisterNavigationRailGlassIpc } from "./navigation-rail-glass";

const contents = Object.assign(new EventEmitter(), { getZoomFactor: () => 1.25, mainFrame: {} });
const host = Object.assign(new EventEmitter(), {
  isDestroyed: () => false, isVisible: () => true, isMinimized: () => false,
  getContentBounds: () => ({ width: 900, height: 700 }),
  webContents: contents, getNativeWindowHandle: () => Buffer.alloc(8),
});
const sender = { sender: contents, senderFrame: contents.mainFrame };
const pngHeader = Buffer.from("89504e470d0a1a0a0000000d494844520000006000000320", "hex");
const frame = { x: 5, y: 70, width: 48, height: 400, controls: pngHeader.toString("base64") };

beforeEach(() => {
  vi.stubGlobal("process", Object.create(process, { platform: { value: "darwin" } }));
  mock.getWindow.mockReturnValue(host);
  mock.update.mockReturnValue(true);
  registerNavigationRailGlassIpc();
});
afterEach(() => {
  unregisterNavigationRailGlassIpc();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("native navigation rail glass", () => {
  it("keeps the panel across hash routes and subframe loads until the main document changes", async () => {
    const [channel, setGlass] = mock.handle.mock.calls[0];
    expect(channel).toBe(CHANNELS.app.setNavigationRailGlass);
    await expect(setGlass(sender, frame)).resolves.toEqual({ success: true, data: true });
    expect(mock.update).toHaveBeenCalledWith(host.getNativeWindowHandle(), 6.25, 87.5, 60, 500, pngHeader);
    contents.emit("did-start-loading");
    contents.emit("did-navigate-in-page", {}, "app://mains/#/plugins", true);
    expect(mock.close).not.toHaveBeenCalled();
    await setGlass(sender, frame);
    contents.emit("did-start-loading");
    contents.emit("did-frame-navigate", {}, "about:srcdoc", -1, "", false);
    expect(mock.close).not.toHaveBeenCalled();
    expect(contents.listenerCount("did-navigate")).toBe(1);

    contents.emit("did-navigate", {}, "app://mains/#/plugins");
    expect(mock.close).toHaveBeenCalledOnce();
    expect(contents.listenerCount("did-navigate")).toBe(0);
    expect(contents.listenerCount("render-process-gone")).toBe(0);
    expect(host.listenerCount("closed")).toBe(0);
  });

  it("releases the navigation listener when the rail hides", async () => {
    const [, setGlass] = mock.handle.mock.calls[0];
    await setGlass(sender, frame);
    await setGlass(sender, null);
    expect(mock.close).toHaveBeenCalledOnce();
    expect(contents.listenerCount("did-navigate")).toBe(0);
  });

  it("rejects subframes, misplaced frames and controls with mismatched dimensions", async () => {
    const [, setGlass] = mock.handle.mock.calls[0];
    expect((await setGlass({ ...sender, senderFrame: {} }, frame)).success).toBe(false);
    expect((await setGlass(sender, { ...frame, x: -1 })).data).toBe(false);
    expect((await setGlass(sender, { ...frame, width: 47 })).data).toBe(false);
    expect(mock.update).not.toHaveBeenCalled();
  });
});
