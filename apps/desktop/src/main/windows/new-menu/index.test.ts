import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CHANNELS } from "@mains/contracts/channels";

const mock = vi.hoisted(() => ({
  handle: vi.fn(),
  remove: vi.fn(),
  getWindow: vi.fn(),
  show: vi.fn(),
  close: vi.fn(),
}));
vi.mock("electron", () => ({ ipcMain: { handle: mock.handle, removeHandler: mock.remove } }));
vi.mock("../mainWindow", () => ({ getMainWindow: mock.getWindow }));
vi.mock("node:module", async original => ({
  ...await original<typeof import("node:module")>(),
  createRequire: () => () => ({ show: mock.show, close: mock.close }),
}));

import { registerNewMenuIpc, unregisterNewMenuIpc } from "./index";

const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
const contents = Object.assign(new EventEmitter(), { getZoomFactor: () => 1.25, mainFrame: {} });
const window = Object.assign(new EventEmitter(), {
  isDestroyed: () => false, getContentBounds: () => ({ width: 900, height: 700 }),
  webContents: contents, getNativeWindowHandle: () => Buffer.alloc(8),
});
const sender = { sender: contents, senderFrame: contents.mainFrame };
const request = { x: 680, y: 40, recents: [0], items: [{ kind: "mate", title: "Mika", id: "private" }] };

beforeEach(() => {
  Object.defineProperty(process, "platform", { value: "darwin" });
  mock.getWindow.mockReturnValue(window);
  registerNewMenuIpc();
});
afterEach(() => {
  unregisterNewMenuIpc();
  Object.defineProperty(process, "platform", platform);
  vi.clearAllMocks();
});

describe("native New menu", () => {
  it("returns a Terminal shortcut index without sending workspace data to AppKit", async () => {
    const [, handle] = mock.handle.mock.calls[0];
    const result = handle(sender, { ...request, items: [...request.items,
      { kind: "terminal", title: "New terminal", create: true, cwd: "/private" }] });
    const [, bytes, choose] = mock.show.mock.calls[0];
    expect(JSON.parse(bytes.toString()).items[1]).toEqual({ kind: "terminal", title: "New terminal", create: true });
    choose(1);
    await expect(result).resolves.toEqual({ success: true, data: 1 });
  });

  it("projects labels and zoomed coordinates, then releases the host listeners", async () => {
    const [channel, handle] = mock.handle.mock.calls[0];
    expect(channel).toBe(CHANNELS.app.showNewMenu);
    const result = handle(sender, request);
    const [handleBytes, bytes, choose] = mock.show.mock.calls[0];
    expect(handleBytes).toEqual(window.getNativeWindowHandle());
    expect(JSON.parse(bytes.toString())).toEqual({
      x: 850, y: 50, recents: [0], icons: {}, items: [{ kind: "mate", title: "Mika", create: false }],
    });
    choose(0);
    await expect(result).resolves.toEqual({ success: true, data: 0 });
    expect(contents.listenerCount("did-start-loading")).toBe(0);
    expect(contents.listenerCount("render-process-gone")).toBe(0);
    expect(window.listenerCount("close")).toBe(0);
  });

  it("limits native images to menu PNG thumbnails and rejects invalid recent indices", async () => {
    const [, handle] = mock.handle.mock.calls[0];
    const invalid = await handle(sender, { ...request, recents: [1] });
    expect(invalid.success).toBe(false);
    expect(mock.show).not.toHaveBeenCalled();
    const image = "iVBORw0KGgoAAAANSUhEUgAAAEAAAABA";
    const result = handle(sender, { ...request, icons: { mate: image, browser: "file:///tmp/page" },
      currentWorkspace: 4, items: [
        { ...request.items[0], avatar: image },
        { kind: "page", title: "Guide", icon: image },
        { kind: "page", title: "Other page", icon: "file:///tmp/page" },
        { kind: "page", title: "New Atlas page", create: true, icon: image },
        { kind: "workspace", title: "Website", branch: "feature/work", path: "/private/website" },
        { kind: "chat", title: "New chat", workspaceIndex: 4, create: true },
      ] });
    const [, bytes, choose] = mock.show.mock.calls[0];
    choose(-1);
    await result;
    const payload = JSON.parse(bytes.toString());
    expect(payload).toMatchObject({
      icons: { mate: image }, recents: [0], currentWorkspace: 4, items: [
        { kind: "mate", title: "Mika", avatar: image },
        { kind: "page", title: "Guide", icon: image },
        { kind: "page", title: "Other page" },
        { kind: "page", title: "New Atlas page" },
        { kind: "workspace", title: "Website", branch: "feature/work", create: false },
        { kind: "chat", title: "New chat", workspaceIndex: 4, create: true },
      ],
    });
    expect(payload.items[2]).not.toHaveProperty("icon");
    expect(payload.items[3]).not.toHaveProperty("icon");
    expect(payload.items[4]).not.toHaveProperty("path");
    expect(bytes.toString()).not.toContain("file:");
  });

  it("denies subframes and other windows before calling AppKit", async () => {
    const [, handle] = mock.handle.mock.calls[0];
    expect((await handle({ ...sender, sender: {} }, request)).success).toBe(false);
    expect((await handle({ ...sender, senderFrame: {} }, request)).success).toBe(false);
    expect(mock.show).not.toHaveBeenCalled();
  });

  it("closes the native popover on renderer reload and returns no selection", async () => {
    const [, handle] = mock.handle.mock.calls[0];
    const result = handle(sender, request);
    contents.emit("did-start-loading");
    expect(mock.close).toHaveBeenCalledOnce();
    mock.show.mock.calls[0][2](-1);
    await expect(result).resolves.toEqual({ success: true, data: null });
  });
});
