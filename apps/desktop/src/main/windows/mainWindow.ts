import { app, BrowserWindow, shell, type BrowserWindowConstructorOptions } from "electron";
import path from "path";
import { CHANNELS } from "@mains/contracts/channels";
import { attachCrashRecovery } from "./crash-recovery";
import { getAppIconPath, getSavedDockIcon } from "./dock-icon";
import { createOnboardingWindowState } from "./onboarding-window";
import { prepareOnboardingIntro } from "./onboarding-intro";
import { createOnboardingStartupState } from "./onboarding-startup";
import { attachWindowAppearance, windowsWindowAppearanceOptions } from "./window-appearance";
import { createWindowPlacement, MAIN_WINDOW_MIN_SIZE } from "./window-placement";

let mainWindow: BrowserWindow | null = null;
let onboardingWindow: ReturnType<typeof createOnboardingWindowState> | null = null;
let onboardingStartup: ReturnType<typeof createOnboardingStartupState> | null = null;
let resolveWindowPresentation: (() => void) | null = null;
/** Whether this process has ever shown a main window (false under `--serve`). */
let hasOpenedMainWindow = false;
let hostingInstalledAppsOnly = false;

/** The shims provide the Dock entries while Mains hosts just installed apps. */
export function enterInstalledAppHostMode(): void {
  app.setActivationPolicy("accessory");
  hostingInstalledAppsOnly = true;
}

export interface MainWindowOptions {
  show?: boolean;
  showStartupSplash?: boolean;
  onReadyToShow?: (window: BrowserWindow) => void;
}

export function createMainWindow(options: MainWindowOptions = {}): BrowserWindow {
  const { show = true, showStartupSplash = false, onReadyToShow } = options;

  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.focus();
    return mainWindow;
  }

  if (hostingInstalledAppsOnly) {
    app.setActivationPolicy("regular");
    hostingInstalledAppsOnly = false;
  }

  const iconPath = getAppIconPath(getSavedDockIcon());
  const placement = createWindowPlacement();

  hasOpenedMainWindow = true;
  const windowOptions: BrowserWindowConstructorOptions = {
    ...placement.bounds,
    ...MAIN_WINDOW_MIN_SIZE,
    title: "Mains",
    icon: iconPath,
    show: false, // Always create hidden, control visibility via ready-to-show
    ...windowsWindowAppearanceOptions(),
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      devTools: !app.isPackaged,
      // Throttle timers/rAF when the window is hidden/occluded — saves
      // significant CPU and GPU when the user switches away. Streaming IPC
      // events still arrive via `webContents.send` regardless of throttling.
      backgroundThrottling: true,
      // Electron ships this off. The same switch gates Chromium's elastic
      // overscroll for nested scrollers, so sidebar, settings and lists
      // hard-stop at the edge until it is on. Do not set overscroll-behavior
      // to none or contain on these scrollers: Chromium then reports the
      // gesture as having no local edge effect and the rubber band never runs.
      ...(process.platform === "darwin" ? { scrollBounce: true } : {}),
    },
    ...(process.platform === "darwin" ? {
      titleBarStyle: "hiddenInset" as const,
      // The 14pt circles share the shell header's center (5pt inset + 46pt / 2).
      trafficLightPosition: { x: 16, y: 21 },
      transparent: true,
      vibrancy: "fullscreen-ui" as const,
      visualEffectState: "active" as const,
    } : {}),
  };
  try {
    mainWindow = new BrowserWindow(windowOptions);
  } catch (error) {
    placement.close();
    throw error;
  }

  const window = mainWindow;
  attachWindowAppearance(window);
  const presentation = createOnboardingWindowState(window, placement.maximized);
  onboardingWindow = presentation;
  const startup = createOnboardingStartupState(showStartupSplash);
  onboardingStartup = startup;
  let resolvePresentation!: () => void;
  const presentationReady = new Promise<void>((resolve) => { resolvePresentation = resolve; });
  resolveWindowPresentation = resolvePresentation;

  // Only mirror the workspace's normal bounds to Electron's persistence window.
  const persistState = () => {
    if (!window.isDestroyed() && !presentation.isTemporary()) {
      placement.save(window);
    }
  };
  mainWindow.on("resize", persistState);
  mainWindow.on("move", persistState);
  mainWindow.on("maximize", persistState);
  mainWindow.on("unmaximize", persistState);
  mainWindow.on("close", persistState);

  // Handle ready-to-show event
  mainWindow.once("ready-to-show", async () => {
    // Wait for the rehydrated onboarding flag before exposing the window. A
    // broken renderer still gets a visible window for the recovery UI.
    const fallback = setTimeout(() => {
      void presentation.setOnboarding(startup.needsOnboarding()).then(resolvePresentation, (error) => {
        console.error("Unable to initialize window presentation", error);
        resolvePresentation();
      });
    }, 3000);
    await presentationReady;
    clearTimeout(fallback);
    if (window.isDestroyed()) return;
    try {
      // Only play at cold startup, never on a reload, Back or recovery timeout.
      const playIntro = showStartupSplash && startup.hasMountedOnboarding()
        ? await prepareOnboardingIntro(window, devServerUrl)
        : undefined;
      if (window.isDestroyed()) return;
      if (onReadyToShow) {
        onReadyToShow(window);
      } else if (show) {
        window.show();
      }
      playIntro?.();
    } finally {
      // Show the prepared main window before removing the splash; otherwise
      // the desktop is exposed between the two native windows.
      startup.finish();
    }
  });

  // Disable Cmd/Ctrl+R reload
  mainWindow.webContents.on("before-input-event", (event, input) => {
    if ((input.meta || input.control) && input.key === "r") {
      event.preventDefault();
    }
  });

  // Handle load failures
  mainWindow.webContents.on("did-fail-load", (_event, errorCode, errorDescription) => {
    console.error(`Failed to load: ${errorDescription} (${errorCode})`);
  });

  // A crashed or hung renderer must not leave an empty window behind.
  attachCrashRecovery(mainWindow);

  // Load the app
  // In development, Electron Forge's Vite plugin injects the dev server URL
  // via compile-time define (process.env.RENDERER_VITE_DEV_SERVER_URL)
  const devServerUrl =
    process.env.VITE_DEV_SERVER_URL ||
    process.env.RENDERER_VITE_DEV_SERVER_URL ||
    "http://localhost:5173";

  // Same allowlist as `shell:openExternal` IPC handler in main/index.ts —
  // restricts which URL schemes can hand off to the OS.
  const ALLOWED_EXTERNAL = new Set(["https:", "http:", "mailto:"]);
  const openExternalSafe = (url: string) => {
    try {
      const parsed = new URL(url);
      if (ALLOWED_EXTERNAL.has(parsed.protocol)) {
        shell.openExternal(url).catch(() => { /* user-cancelled / no handler */ });
      }
    } catch { /* invalid URL */ }
  };

  // Route all popup attempts (window.open, target="_blank") to the user's
  // default browser. Denies in-app popups inheriting webPreferences/preload.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    openExternalSafe(url);
    return { action: "deny" };
  });

  // Block the renderer from navigating the main window off the app shell.
  // Permits the Vite dev server (dev) and file:// (packaged). Anything else
  // — typically an external link clicked inside the renderer — is routed
  // to the system browser instead of replacing the app UI.
  mainWindow.webContents.on("will-navigate", (event, url) => {
    const isDev = !app.isPackaged && url.startsWith(devServerUrl);
    const isFile = url.startsWith("file://");
    if (isDev || isFile) return;
    event.preventDefault();
    openExternalSafe(url);
  });

  if (!app.isPackaged) {
    // Development mode - load from Vite dev server
    mainWindow.loadURL(devServerUrl);
  } else {
    // Production mode - load from built files
    mainWindow.loadFile(path.join(__dirname, "../renderer/index.html"));
  }

  mainWindow.on("enter-full-screen", () => {
    mainWindow?.webContents.send(CHANNELS.app.fullscreenChange, true);
  });
  mainWindow.on("leave-full-screen", () => {
    mainWindow?.webContents.send(CHANNELS.app.fullscreenChange, false);
  });

  mainWindow.on("closed", () => {
    startup.finish();
    resolvePresentation();
    onboardingWindow = null;
    onboardingStartup = null;
    resolveWindowPresentation = null;
    mainWindow = null;
    placement.close();
  });

  return mainWindow;
}

export function getMainWindow(): BrowserWindow | null {
  return mainWindow;
}

/** Only the main renderer controls its temporary onboarding presentation. */
export async function setMainWindowOnboarding(onboarding: boolean, contentReady = true): Promise<void> {
  const presentation = onboardingWindow;
  const startup = onboardingStartup;
  const ready = resolveWindowPresentation;
  if (!presentation || !startup) throw new Error("Main window is not available");
  if (!startup.update(onboarding, contentReady)) return;
  try {
    await presentation.setOnboarding(onboarding);
  } finally {
    // The boot announcement prepares bounds/splash, but only mounted content
    // releases the hidden main window.
    if (contentReady) ready?.();
  }
}

/**
 * Bring the main window to the front, re-creating it if the user closed it
 * (macOS keeps the app running with no window). An installed-app host can
 * open its first main window here, while a headless `--serve` backend cannot.
 */
export function reopenMainWindow(): BrowserWindow | null {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return hasOpenedMainWindow || hostingInstalledAppsOnly ? createMainWindow({ show: true }) : null;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
  return mainWindow;
}
