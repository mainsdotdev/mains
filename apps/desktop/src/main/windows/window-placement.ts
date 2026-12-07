import { app, BaseWindow, screen, type BrowserWindow, type Rectangle } from "electron";
import fs from "node:fs";
import path from "node:path";

const WORKSPACE_WINDOW_NAME = "mains-main-window";
export const MAIN_WINDOW_MIN_SIZE = { minWidth: 800, minHeight: 600 };

interface LegacyWindowState extends Partial<Rectangle> {
  isMaximized?: boolean;
}

function loadLegacyWindowState(file: string): LegacyWindowState {
  try {
    const saved: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
    if (saved && typeof saved === "object") return saved;
  } catch {
    // A new profile starts at the primary display's default size.
  }
  return {};
}

function coordinate(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= -0x80000000 && value <= 0x7fffffff;
}

function initialBounds({ x, y, width, height }: LegacyWindowState): Partial<Rectangle> {
  const defaults = screen.getPrimaryDisplay().workAreaSize;
  if (!coordinate(width) || !coordinate(height) || width <= 0 || height <= 0) return defaults;
  if (x === undefined && y === undefined) return { width, height };
  if (!coordinate(x) || !coordinate(y)) return defaults;
  const visible = screen.getAllDisplays().some(({ bounds }) =>
    x >= bounds.x - 100 && y >= bounds.y - 100 &&
    x < bounds.x + bounds.width + 100 && y < bounds.y + bounds.height + 100);
  return visible ? { x, y, width, height } : defaults;
}

/** Stores workspace geometry while the visible window can temporarily resize for onboarding. */
export function createWindowPlacement() {
  const statePath = path.join(app.getPath("userData"), "window-state.json");
  const legacy = loadLegacyWindowState(statePath);
  const stateWindow = new BaseWindow({
    ...initialBounds(legacy),
    ...MAIN_WINDOW_MIN_SIZE,
    name: WORKSPACE_WINDOW_NAME,
    show: false,
    focusable: false,
    skipTaskbar: true,
    windowStatePersistence: { bounds: true, displayMode: false },
  });
  let bounds = stateWindow.getBounds();
  let maximized = legacy.isMaximized === true;

  return {
    bounds,
    maximized,
    save(window: BrowserWindow) {
      const next = window.getNormalBounds();
      if (!stateWindow.isDestroyed() && (next.x !== bounds.x || next.y !== bounds.y ||
          next.width !== bounds.width || next.height !== bounds.height)) {
        stateWindow.setBounds(next);
        bounds = next;
      }

      // Maximization is applied by the onboarding handoff, once the workspace is ready.
      const isMaximized = window.isMaximized();
      if (isMaximized === maximized) return;
      const temporary = `${statePath}.tmp`;
      try {
        fs.writeFileSync(temporary, JSON.stringify({ ...legacy, isMaximized }), { mode: 0o600 });
        fs.renameSync(temporary, statePath);
        maximized = isMaximized;
      } catch (error) {
        console.warn("[window] Could not save maximization:", error);
      }
    },
    close() {
      if (!stateWindow.isDestroyed()) stateWindow.destroy();
    },
  };
}
