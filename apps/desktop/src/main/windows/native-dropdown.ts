import { ipcMain, Menu, nativeImage, type BrowserWindow, type MenuItemConstructorOptions } from "electron";
import { handle } from "@mains/backend/ipc-kit";
import { CHANNELS } from "@mains/contracts/channels";
import { fail } from "@mains/contracts/service-response";
import { nativeDropdownText, type NativeDropdownItem, type NativeDropdownRequest } from "../../shared/native-dropdown";
import { getMainWindow } from "./mainWindow";
import { menuImage } from "./menu-image";

// AppKit anchors the top of the positioning item. The last standard row and
// the bottom inset occupy 24 + 5 native points, independent of page zoom.
const LAST_ROW_TO_MENU_BOTTOM = 24 + 5;

let current: { id: string; dismiss(): void } | undefined;

function menuIcon(item: Exclude<NativeDropdownItem, { separator: true }>) {
  const png = menuImage(item.iconPng, 32);
  if (png) {
    const image = nativeImage.createFromBuffer(Buffer.from(png, "base64"), { scaleFactor: 2 });
    if (!image.isEmpty()) return image;
  }
  return item.symbol ? nativeImage.createMenuSymbol(item.symbol) : undefined;
}

function buildMenu(items: NativeDropdownItem[], choose: (index: number) => void) {
  let remaining = 1024;
  function template(rows: NativeDropdownItem[], depth: number): MenuItemConstructorOptions[] {
    if (depth > 2 || !Array.isArray(rows) || !rows.length || (remaining -= rows.length) < 0) {
      throw new Error("Invalid dropdown size");
    }
    return rows.map((item): MenuItemConstructorOptions => {
      if ("separator" in item) return { type: "separator" };
      if (typeof item.label !== "string" || !item.label.trim() ||
          (item.sublabel !== undefined && typeof item.sublabel !== "string") ||
          (item.symbol !== undefined && (typeof item.symbol !== "string" || !/^[a-z0-9.]{1,64}$/.test(item.symbol)))) {
        throw new Error("Invalid dropdown label or symbol");
      }
      const display = {
        label: nativeDropdownText(item.label), icon: menuIcon(item),
        ...(item.sublabel ? { sublabel: nativeDropdownText(item.sublabel) } : {}),
      };
      if ("submenu" in item) return { ...display, submenu: template(item.submenu, depth + 1) };
      const { choice, selected, disabled } = item;
      if (!Number.isSafeInteger(choice) || choice < 0 || (selected !== undefined && typeof selected !== "boolean") ||
          (disabled !== undefined && typeof disabled !== "boolean")) {
        throw new Error("Invalid dropdown choice");
      }
      return {
        ...display, ...(disabled ? { enabled: false } : { click: () => choose(choice) }),
        ...(selected === undefined ? {} : { type: "checkbox", checked: selected }),
      };
    });
  }
  return Menu.buildFromTemplate(template(items, 0));
}

function present(window: BrowserWindow, request: NativeDropdownRequest) {
  const { id } = request;
  if (typeof id !== "string" || !id || id.length > 64) throw new Error("Invalid dropdown session");
  if ("dismiss" in request) {
    if (current?.id === id) current.dismiss();
    return null;
  }

  const contents = window.webContents;
  const zoom = contents.getZoomFactor();
  const bounds = window.getContentBounds();
  const anchorX = Math.round(request.x * zoom);
  const y = Math.round(request.y * zoom);
  if (!Number.isFinite(request.x) || !Number.isFinite(request.y) ||
      anchorX < 0 || y < 0 || anchorX > bounds.width || y > bounds.height) {
    throw new Error("Invalid dropdown position");
  }
  const width = request.rightAlignedWidth ?? 0;
  if (!Number.isFinite(width) || width < 0) throw new Error("Invalid dropdown width");
  const x = Math.max(0, Math.round(anchorX - width));

  return new Promise<number | null>((resolve, reject) => {
    const menu = buildMenu(request.items, finish);
    current?.dismiss();
    let settled = false;
    function finish(choice: number | null) {
      if (settled) return;
      settled = true;
      if (current?.dismiss === dismiss) current = undefined;
      window.removeListener("close", dismiss);
      contents.removeListener("render-process-gone", dismiss);
      contents.removeListener("did-start-loading", dismiss);
      resolve(choice);
    }
    function dismiss() {
      finish(null);
      if (!window.isDestroyed()) menu.closePopup(window);
    }
    current = { id, dismiss };
    window.once("close", dismiss);
    contents.once("render-process-gone", dismiss);
    contents.once("did-start-loading", dismiss);
    try {
      // AppKit can send the close notification before dispatching the item.
      menu.popup({
        window, x,
        ...(request.openUpward === true
          ? { y: Math.max(0, y - LAST_ROW_TO_MENU_BOTTOM), positioningItem: request.items.length - 1 }
          : { y }),
        callback: () => setImmediate(() => finish(null)),
      });
    } catch (error) {
      reject(error);
      finish(null);
    }
  });
}

export function registerNativeDropdownIpc() {
  ipcMain.handle(CHANNELS.app.showDropdown, (event, request: NativeDropdownRequest) => {
    const window = getMainWindow();
    if (process.platform !== "darwin" || !window || window.isDestroyed() ||
        event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame) {
      return fail("Only the main macOS window can show a native dropdown");
    }
    return handle(present)(event, window, request);
  });
}

export function unregisterNativeDropdownIpc() {
  current?.dismiss();
  ipcMain.removeHandler(CHANNELS.app.showDropdown);
}
