import { ipcMain, type BrowserWindow, type Rectangle } from "electron";
import { handle } from "@mains/backend/ipc-kit";
import { CHANNELS } from "@mains/contracts/channels";
import { fail } from "@mains/contracts/service-response";
import { getMainWindow } from "./mainWindow";

// Only read the requesting renderer's own surface. A frame lives in memory
// for the lifetime of a minimized pane, so bound its size even on Retina.
const capture = handle(async (window: BrowserWindow, rect: Rectangle) => {
  if (!rect || ![rect.x, rect.y, rect.width, rect.height].every(Number.isFinite)) return null;
  const zoom = window.webContents.getZoomFactor();
  const bounds = window.getContentBounds();
  const x = Math.round(rect.x * zoom);
  const y = Math.round(rect.y * zoom);
  const width = Math.round((rect.x + rect.width) * zoom) - x;
  const height = Math.round((rect.y + rect.height) * zoom) - y;
  if (x < 0 || y < 0 || width <= 0 || height <= 0 || x + width > bounds.width || y + height > bounds.height) return null;

  const image = await window.webContents.capturePage({ x, y, width, height });
  if (image.isEmpty()) return null;
  const size = image.getSize();
  const scale = Math.min(1, 1280 / Math.max(size.width, size.height));
  const frame = image.resize({ width: Math.max(1, Math.round(size.width * scale)), quality: "better" });
  return "data:image/jpeg;base64," + frame.toJPEG(90).toString("base64");
});

export function registerPaneCaptureIpc() {
  ipcMain.handle(CHANNELS.app.capturePane, (event, rect: Rectangle) => {
    const window = getMainWindow();
    if (!window || window.isDestroyed() || event.sender !== window.webContents ||
        event.senderFrame !== window.webContents.mainFrame) {
      return fail("Only the main window can capture its own panes");
    }
    return capture(event, window, rect);
  });
}

export function unregisterPaneCaptureIpc() {
  ipcMain.removeHandler(CHANNELS.app.capturePane);
}
