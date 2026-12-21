import { EventEmitter } from "node:events";
import type { MenuItemConstructorOptions, PopupOptions } from "electron";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CHANNELS } from "@mains/contracts/channels";
import { registerNativeDropdownIpc, unregisterNativeDropdownIpc } from "./native-dropdown";

const mock = vi.hoisted(() => ({
  handle: vi.fn(), remove: vi.fn(), getWindow: vi.fn(), menu: vi.fn(), symbol: vi.fn(), fromBuffer: vi.fn(),
}));
vi.mock("electron", () => ({
  ipcMain: { handle: mock.handle, removeHandler: mock.remove },
  Menu: { buildFromTemplate: mock.menu },
  nativeImage: { createMenuSymbol: mock.symbol, createFromBuffer: mock.fromBuffer },
}));
vi.mock("./mainWindow", () => ({ getMainWindow: mock.getWindow }));

const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
const contents = Object.assign(new EventEmitter(), { getZoomFactor: () => 1.25, mainFrame: {} });
const window = Object.assign(new EventEmitter(), {
  isDestroyed: () => false, getContentBounds: () => ({ width: 960, height: 720 }), webContents: contents,
});
const sender = { sender: contents, senderFrame: contents.mainFrame };
const request = {
  id: "one", x: 121, y: 48, items: [
    { label: "Notes", selected: true, symbol: "doc.text", choice: 0, role: "quit", icon: "/some/path" },
    { separator: true },
    { label: "Move", submenu: [{ label: "Ideas", choice: 1 }] },
  ],
};
const popup = vi.fn<(options: PopupOptions) => void>();
const closePopup = vi.fn();
beforeEach(() => {
  Object.defineProperty(process, "platform", { value: "darwin" });
  mock.getWindow.mockReturnValue(window);
  mock.menu.mockReturnValue({ popup, closePopup });
  mock.symbol.mockReturnValue("local-symbol");
  registerNativeDropdownIpc();
});
afterEach(() => {
  unregisterNativeDropdownIpc();
  Object.defineProperty(process, "platform", platform);
  vi.clearAllMocks();
});

describe("native action dropdown", () => {
  it("only accepts display data from the main frame, scales the anchor and returns submenu choices", async () => {
    const [channel, invoke] = mock.handle.mock.calls[0];
    expect(channel).toBe(CHANNELS.app.showDropdown);
    const result = invoke(sender, request);
    const menu: MenuItemConstructorOptions[] = mock.menu.mock.calls[0][0];
    expect(menu[0]).toEqual({ label: "Notes", icon: "local-symbol", checked: true, type: "checkbox", click: expect.any(Function) });
    expect(mock.symbol).toHaveBeenCalledWith("doc.text");
    expect(menu[1]).toEqual({ type: "separator" });
    expect(popup).toHaveBeenCalledWith({ window, x: 151, y: 60, callback: expect.any(Function) });
    popup.mock.calls[0][0].callback!();
    (menu[2].submenu as MenuItemConstructorOptions[])[0].click!({} as never, undefined, {} as never);
    await expect(result).resolves.toEqual({ success: true, data: 1 });
    expect(contents.listenerCount("did-start-loading")).toBe(0);
    expect(window.listenerCount("close")).toBe(0);
  });

  it.each([[512, 611], [8, 0]])("places the last native row above the scaled upward anchor at y=%i", async (y, top) => {
    const [, invoke] = mock.handle.mock.calls[0];
    const pending = invoke(sender, { ...request, x: 16, y, openUpward: true, items: [
      { label: "Profile", disabled: true, choice: 0 },
      { separator: true },
      { label: "Settings", symbol: "gearshape", choice: 1 },
    ] });
    expect(popup.mock.calls[0][0]).toMatchObject({ x: 20, y: top, positioningItem: 2 });
    popup.mock.calls[0][0].callback!();
    await expect(pending).resolves.toEqual({ success: true, data: null });
  });

  it.each([[400, 385], [60, 0]])("fits the menu to the right edge at x=%i after page zoom", async (x, left) => {
    const [, invoke] = mock.handle.mock.calls[0];
    const pending = invoke(sender, { ...request, x, rightAlignedWidth: 115 });
    expect(popup.mock.calls[0][0]).toMatchObject({ x: left, y: 60 });
    popup.mock.calls[0][0].callback!();
    await expect(pending).resolves.toEqual({ success: true, data: null });
  });

  it("keeps disabled actions inert and accepts only display metadata on submenus", async () => {
    const [, invoke] = mock.handle.mock.calls[0];
    const image = { isEmpty: () => false };
    mock.fromBuffer.mockReturnValueOnce(image);
    const result = invoke(sender, { ...request, openUpward: true, items: [{
      label: "Timer", iconPng: "iVBORw0KGgoAAAANSUhEUgAAACAAAAAg", sublabel: "Work\napp",
      submenu: [{ label: "Pin", choice: 0, disabled: true, role: "quit" }, { label: "Open", choice: 1 }],
    }] });
    expect(popup.mock.calls[0][0].positioningItem).toBe(0);
    const [row] = mock.menu.mock.calls[0][0] as MenuItemConstructorOptions[];
    expect(row).toMatchObject({ label: "Timer", icon: image, sublabel: "Work app" });
    const submenu = row.submenu as MenuItemConstructorOptions[];
    expect(submenu[0]).toEqual({ label: "Pin", enabled: false });
    submenu[1].click!({} as never, undefined, {} as never);
    await expect(result).resolves.toEqual({ success: true, data: 1 });
  });

  it("uses a Retina pane icon and falls back per row for invalid or unreadable images", async () => {
    const [, invoke] = mock.handle.mock.calls[0];
    const image = { isEmpty: () => false };
    mock.fromBuffer.mockReturnValueOnce(image).mockReturnValueOnce({ isEmpty: () => true });
    const png = "iVBORw0KGgoAAAANSUhEUgAAACAAAAAg";
    const icons = [png, "file:///tmp/icon.png", "iVBORw0KGgoAAAANSUhEUgAAAEAAAABA", png + "A".repeat(32768), png];
    const pending = invoke(sender, { ...request, items: icons.map((iconPng, choice) =>
      ({ label: "Pane", choice, iconPng, symbol: "globe", selected: choice === 0 })) });
    const rows = mock.menu.mock.calls[0][0] as MenuItemConstructorOptions[];
    expect(mock.fromBuffer).toHaveBeenCalledTimes(2);
    expect(mock.fromBuffer).toHaveBeenCalledWith(Buffer.from(png, "base64"), { scaleFactor: 2 });
    expect(rows[0]).toMatchObject({ icon: image, checked: true, type: "checkbox" });
    expect(rows.slice(1).map(row => row.icon)).toEqual(Array(4).fill("local-symbol"));
    expect(mock.symbol).toHaveBeenCalledTimes(4);
    rows[0].click!({} as never, undefined, {} as never);
    await expect(pending).resolves.toEqual({ success: true, data: 0 });
  });

  it("rejects subframes, other windows and file paths before building menus", async () => {
    const [, invoke] = mock.handle.mock.calls[0];
    expect((await invoke({ ...sender, senderFrame: {} }, request)).success).toBe(false);
    expect((await invoke({ ...sender, sender: {} }, request)).success).toBe(false);
    vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const bad = { ...request, items: [{ label: "Notes", symbol: "/tmp/file", choice: 0 }] };
      expect((await invoke(sender, bad)).success).toBe(false);
      expect((await invoke(sender, { ...request, x: Infinity })).success).toBe(false);
    } finally { vi.restoreAllMocks(); }
    expect(mock.menu).not.toHaveBeenCalled();
    expect(mock.symbol).not.toHaveBeenCalled();
  });

  it("closes the previous session and ignores late cancellation from its component", async () => {
    const [, invoke] = mock.handle.mock.calls[0];
    const first = invoke(sender, request);
    const second = invoke(sender, { ...request, id: "two" });
    await expect(first).resolves.toEqual({ success: true, data: null });
    await invoke(sender, { id: "one", dismiss: true });
    expect(closePopup).toHaveBeenCalledOnce();
    contents.emit("did-start-loading");
    await expect(second).resolves.toEqual({ success: true, data: null });
    expect(closePopup).toHaveBeenCalledTimes(2);
    expect(contents.listenerCount("render-process-gone")).toBe(0);
  });

  it("treats closing without choosing as cancellation", async () => {
    const [, invoke] = mock.handle.mock.calls[0];
    const pending = invoke(sender, request);
    popup.mock.calls[0][0].callback!();
    await expect(pending).resolves.toEqual({ success: true, data: null });
  });
});
