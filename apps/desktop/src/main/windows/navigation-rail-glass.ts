import { ipcMain, type BrowserWindow, type WebContents } from "electron";
import { createRequire } from "node:module";
import { handle } from "@mains/backend/ipc-kit";
import { CHANNELS } from "@mains/contracts/channels";
import { fail } from "@mains/contracts/service-response";
import type { NavigationRailGlassFrame } from "../../shared/navigation-rail-glass";
import { getMainWindow } from "./mainWindow";

interface NativeRailGlass {
  updateRailGlass(window: Buffer, x: number, y: number, width: number, height: number, controls: Buffer): boolean;
  closeRailGlass(): void;
}

let native: NativeRailGlass | undefined;
let owner: { window: BrowserWindow; contents: WebContents } | undefined;

function closeRailGlass(): void {
  if (!owner) return;
  owner.window.removeListener("closed", closeRailGlass);
  owner.contents.removeListener("did-navigate", closeRailGlass);
  owner.contents.removeListener("render-process-gone", closeRailGlass);
  owner = undefined;
  native?.closeRailGlass();
}

function present(window: BrowserWindow, frame: NavigationRailGlassFrame | null): boolean {
  if (!frame || !window.isVisible() || window.isMinimized()) {
    closeRailGlass();
    return false;
  }
  const { x, y, width, height, controls } = frame;
  const zoom = window.webContents.getZoomFactor();
  const bounds = window.getContentBounds();
  if (![x, y, width, height].every(Number.isFinite) || x < 0 || y < 0 || width <= 0 || height <= 0 ||
      width > 80 || height > 2048 || (x + width) * zoom > bounds.width || (y + height) * zoom > bounds.height ||
      typeof controls !== "string" || controls.length > 512_000 || !controls.startsWith("iVBORw0KGgo")) {
    closeRailGlass();
    return false;
  }
  const png = Buffer.from(controls, "base64");
  if (png.length < 24 || png.toString("ascii", 12, 16) !== "IHDR" ||
      png.readUInt32BE(16) !== Math.round(width * 2) || png.readUInt32BE(20) !== Math.round(height * 2)) {
    closeRailGlass();
    return false;
  }

  if (owner?.window !== window) closeRailGlass();
  native ??= createRequire(__filename)("./new-menu.node") as NativeRailGlass;
  const shown = native.updateRailGlass(window.getNativeWindowHandle(), x * zoom, y * zoom, width * zoom, height * zoom, png);
  if (!shown) closeRailGlass();
  else if (owner?.window !== window) {
    owner = { window, contents: window.webContents };
    window.once("closed", closeRailGlass);
    // HashRouter changes and subframe loads also emit did-start-loading.
    // Only a new main document replaces the renderer that owns this panel.
    window.webContents.once("did-navigate", closeRailGlass);
    window.webContents.once("render-process-gone", closeRailGlass);
  }
  return shown;
}

export function registerNavigationRailGlassIpc(): void {
  ipcMain.handle(CHANNELS.app.setNavigationRailGlass, (event, frame: NavigationRailGlassFrame | null) => {
    const window = getMainWindow();
    if (process.platform !== "darwin" || !window || window.isDestroyed() ||
        event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame) {
      return fail("Only the main macOS window can present the navigation rail glass");
    }
    return handle(present)(event, window, frame);
  });
}

export function unregisterNavigationRailGlassIpc(): void {
  closeRailGlass();
  ipcMain.removeHandler(CHANNELS.app.setNavigationRailGlass);
}
