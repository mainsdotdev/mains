import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { BaseWindowConstructorOptions, BrowserWindow, BrowserWindowConstructorOptions, Rectangle } from "electron";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CHANNELS } from "@mains/contracts/channels";

const mocks = vi.hoisted(() => ({
  userData: "",
  workArea: { x: 1440, y: 24, width: 1280, height: 776 },
  nativeBounds: undefined as Rectangle | undefined,
  placementWindows: [] as { options: BaseWindowConstructorOptions; window: ReturnType<typeof fakeWindow> }[],
  overlays: [] as ReturnType<typeof fakeWindow>[],
  draw: vi.fn(),
  play: vi.fn(),
  covered: vi.fn(),
  revealing: vi.fn(),
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  reducedMotion: false,
  deferResize: false,
  createSplashWindow: vi.fn(),
  closeSplashWindow: vi.fn(),
  setActivationPolicy: vi.fn(),
}));

function fakeWindow(options: BrowserWindowConstructorOptions) {
  let bounds: Rectangle = { x: options.x ?? 0, y: options.y ?? 0, width: options.width!, height: options.height! };
  let normal = { ...bounds };
  let maximized = false;
  let fullscreen = false;
  let destroyed = false;
  let visible = false;
  let resizable = true;
  let maximizable = true;
  let fullscreenable = true;
  const events = new EventEmitter();
  const webContents = Object.assign(new EventEmitter(), {
    setWindowOpenHandler: vi.fn(), send: vi.fn(),
    executeJavaScript: vi.fn(async (source: string) => {
      if (!options.parent) return mocks.reducedMotion ? null : {
        dark: true, ink: "#efefef",
        title: { x: 0.5, y: 0.5, width: 384 / 984, text: "A home for agents." },
      };
      if (source === "window.introCovered") return mocks.covered();
      if (source === "window.introRevealing") return mocks.revealing();
      return source === "window.playIntro()" ? mocks.play() : mocks.draw(source);
    }),
  });
  return Object.assign(events, {
    webContents,
    show: vi.fn(() => { visible = true; }), focus: vi.fn(), loadURL: vi.fn(), loadFile: vi.fn(),
    showInactive: vi.fn(() => { visible = true; }),
    getOpacity: () => 1, setOpacity: vi.fn(),
    setIgnoreMouseEvents: vi.fn(),
    isDestroyed: () => destroyed,
    isVisible: () => visible,
    getBounds: () => ({ ...bounds }),
    getContentBounds: () => ({ ...bounds }),
    getNormalBounds: () => ({ ...normal }),
    isMaximized: () => maximized,
    isFullScreen: () => fullscreen,
    isResizable: () => resizable,
    isMaximizable: () => maximizable,
    isFullScreenable: () => fullscreenable,
    setResizable: vi.fn((value: boolean) => { resizable = value; }),
    setMaximizable: vi.fn((value: boolean) => { maximizable = value; }),
    setFullScreenable: vi.fn((value: boolean) => { fullscreenable = value; }),
    setBounds: vi.fn((value: Rectangle, animate = false) => {
      bounds = { ...value };
      normal = { ...value };
      events.emit("resize");
      events.emit("move");
      if (animate && !mocks.deferResize) events.emit("resized");
    }),
    maximize: vi.fn(() => {
      maximized = true;
      bounds = { ...mocks.workArea };
      events.emit("maximize");
    }),
    unmaximize: vi.fn(() => {
      maximized = false;
      bounds = { ...normal };
      events.emit("unmaximize");
    }),
    // macOS reports completion later, rather than inside setFullScreen.
    setFullScreen: vi.fn(),
    completeFullscreen: (value: boolean) => {
      fullscreen = value;
      bounds = value ? { ...mocks.workArea } : { ...normal };
      events.emit(value ? "enter-full-screen" : "leave-full-screen");
    },
    destroy: () => { destroyed = true; events.emit("closed"); },
  });
}

vi.mock("electron", () => ({
  app: { getPath: () => mocks.userData, isPackaged: false, setActivationPolicy: mocks.setActivationPolicy },
  BaseWindow: vi.fn(function (options: BaseWindowConstructorOptions) {
    const window = fakeWindow({ ...options, ...mocks.nativeBounds });
    mocks.placementWindows.push({ options, window });
    window.once("closed", () => { mocks.nativeBounds = window.getBounds(); });
    return window;
  }),
  BrowserWindow: vi.fn(function (options: BrowserWindowConstructorOptions) {
    const window = fakeWindow(options);
    if (options.parent) mocks.overlays.push(window);
    return window;
  }),
  screen: {
    getPrimaryDisplay: () => ({ workAreaSize: { width: mocks.workArea.width, height: mocks.workArea.height } }),
    getAllDisplays: () => [{ bounds: { x: 0, y: 0, width: 3000, height: 1200 } }],
    getDisplayMatching: () => ({ workArea: mocks.workArea, bounds: { x: 1440, y: 0, width: 1280, height: 800 } }),
  },
  shell: { openExternal: vi.fn() },
  systemPreferences: { getAnimationSettings: () => ({ prefersReducedMotion: mocks.reducedMotion }) },
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) => mocks.handlers.set(channel, handler),
    removeHandler: (channel: string) => mocks.handlers.delete(channel),
  },
}));
vi.mock("./crash-recovery", () => ({ attachCrashRecovery: vi.fn() }));
vi.mock("./window-appearance", () => ({ attachWindowAppearance: vi.fn(), windowsWindowAppearanceOptions: () => ({}) }));
vi.mock("./dock-icon", () => ({ getAppIconPath: () => "icon.png", getSavedDockIcon: () => "default" }));
vi.mock("./splashWindow", () => ({ createSplashWindow: mocks.createSplashWindow, closeSplashWindow: mocks.closeSplashWindow }));

import { createMainWindow, enterInstalledAppHostMode, getMainWindow, reopenMainWindow, setMainWindowOnboarding } from "./mainWindow";
import { registerOnboardingWindowIpc, unregisterOnboardingWindowIpc } from "./onboarding-window.ipc";

const workspaceBounds = { x: 100, y: 80, width: 1280, height: 880 };
const savedState = { ...workspaceBounds, isMaximized: false };
const statePath = () => path.join(mocks.userData, "window-state.json");
const readState = () => JSON.parse(fs.readFileSync(statePath(), "utf8"));
const createWindow = (options = {}) => createMainWindow(options) as BrowserWindow & ReturnType<typeof fakeWindow>;
// The window only animates its bounds on macOS; pin the platform so CI's
// Linux runner exercises the same path the app ships with.
const hostPlatform = Object.getOwnPropertyDescriptor(process, "platform")!;

beforeEach(() => {
  Object.defineProperty(process, "platform", { ...hostPlatform, value: "darwin" });
  mocks.userData = fs.mkdtempSync(path.join(os.tmpdir(), "mains-onboarding-window-"));
  mocks.workArea = { x: 1440, y: 24, width: 1280, height: 776 };
  mocks.nativeBounds = undefined;
  mocks.placementWindows = [];
  mocks.overlays = [];
  mocks.draw.mockReset().mockResolvedValue(true);
  mocks.play.mockReset().mockResolvedValue(undefined);
  mocks.covered.mockReset().mockResolvedValue(undefined);
  mocks.revealing.mockReset().mockReturnValue(new Promise(() => {}));
  mocks.reducedMotion = false;
  mocks.deferResize = false;
  mocks.createSplashWindow.mockClear();
  mocks.closeSplashWindow.mockReset();
  mocks.setActivationPolicy.mockClear();
  fs.writeFileSync(statePath(), JSON.stringify(savedState));
});
afterEach(() => {
  getMainWindow()?.destroy();
  unregisterOnboardingWindowIpc();
  fs.rmSync(mocks.userData, { recursive: true, force: true });
  vi.restoreAllMocks();
  vi.useRealTimers();
  Object.defineProperty(process, "platform", hostPlatform);
});

describe("native onboarding window", () => {
  it("lands one intro on the real secondary-display welcome and removes only the child", async () => {
    const window = createWindow({ showStartupSplash: true });
    await setMainWindowOnboarding(true, false);
    expect(mocks.overlays).toHaveLength(0);
    await setMainWindowOnboarding(true);
    window.emit("ready-to-show");
    await vi.waitFor(() => expect(mocks.play).toHaveBeenCalledOnce());
    await setMainWindowOnboarding(true);
    expect(mocks.overlays).toHaveLength(1);
    const [intro] = mocks.overlays;
    expect(intro.getBounds()).toEqual({ x: 1440, y: 0, width: 1280, height: 800 });
    const source = mocks.draw.mock.calls[0][0];
    expect(JSON.parse(source.slice("window.prepareIntro(".length, -1))).toMatchObject({
      dark: true, ink: "#efefef",
      frame: { x: 148, y: 90, width: 984, height: 644 },
      title: { x: 640, y: 412, width: 384, text: "A home for agents." },
    });
    expect(mocks.draw.mock.invocationCallOrder[0]).toBeLessThan(window.show.mock.invocationCallOrder[0]);
    expect(intro.showInactive).toHaveBeenCalledOnce();
    expect(intro.isDestroyed()).toBe(true);
    expect(window.isVisible()).toBe(true);
    expect(window.webContents.listenerCount("before-input-event")).toBe(1);
    expect(readState()).toEqual(savedState);
  });

  it("reveals the owner under the glow and passes input through as soon as the arrow appears", async () => {
    vi.useFakeTimers();
    mocks.play.mockReturnValue(new Promise(() => {}));
    let reveal!: () => void;
    mocks.revealing.mockReturnValue(new Promise<void>((resolve) => { reveal = resolve; }));
    const window = createWindow({ showStartupSplash: true });
    await setMainWindowOnboarding(true);
    window.emit("ready-to-show");
    await vi.advanceTimersByTimeAsync(0);
    const [intro] = mocks.overlays;
    expect(window.setOpacity.mock.invocationCallOrder[0]).toBeLessThan(window.show.mock.invocationCallOrder[0]);
    expect(window.setOpacity).toHaveBeenLastCalledWith(1);
    expect(intro.setIgnoreMouseEvents).not.toHaveBeenCalled();
    reveal();
    await vi.advanceTimersByTimeAsync(0);
    expect(intro.setIgnoreMouseEvents).toHaveBeenCalledWith(true);
    const preventDefault = vi.fn();
    window.webContents.emit("before-input-event", { preventDefault }, { type: "keyDown", key: "Enter" });
    expect(preventDefault).not.toHaveBeenCalled();
    expect(intro.isDestroyed()).toBe(true);
  });

  it.each(["Escape", "Enter", "timeout", "closed"])("cleans up an active intro on %s", async (action) => {
    vi.useFakeTimers();
    mocks.covered.mockReturnValue(new Promise(() => {}));
    mocks.play.mockReturnValue(new Promise(() => {}));
    const window = createWindow({ showStartupSplash: true });
    await setMainWindowOnboarding(true);
    window.emit("ready-to-show");
    await vi.advanceTimersByTimeAsync(0);
    const [intro] = mocks.overlays;
    expect(intro.isVisible()).toBe(true);
    expect(window.setOpacity).toHaveBeenLastCalledWith(0);
    if (action === "closed") window.destroy();
    else if (action === "timeout") {
      await vi.advanceTimersByTimeAsync(6000);
      expect(intro.isVisible()).toBe(true);
      await vi.advanceTimersByTimeAsync(600);
    } else {
      const preventDefault = vi.fn();
      window.webContents.emit("before-input-event", { preventDefault }, { type: "keyDown", key: action });
      expect(preventDefault).toHaveBeenCalledOnce();
    }
    expect(intro.isDestroyed()).toBe(true);
    expect(window.isDestroyed()).toBe(action === "closed");
    if (action !== "closed") expect(window.setOpacity).toHaveBeenLastCalledWith(1);
  });

  it.each(["reduced motion", "no WebGL", "stalled renderer", "recovery"])("shows the welcome directly with %s", async (reason) => {
    vi.useFakeTimers();
    mocks.reducedMotion = reason === "reduced motion";
    if (reason === "no WebGL") mocks.draw.mockResolvedValue(false);
    if (reason === "stalled renderer") mocks.draw.mockReturnValue(new Promise(() => {}));
    const window = createWindow({ showStartupSplash: true });
    await setMainWindowOnboarding(true, reason !== "recovery");
    window.emit("ready-to-show");
    await vi.advanceTimersByTimeAsync(reason === "recovery" ? 3000 : 1500);
    expect(window.isVisible()).toBe(true);
    expect(mocks.play).not.toHaveBeenCalled();
    expect(window.setOpacity).not.toHaveBeenCalled();
    expect(mocks.overlays.every((intro) => intro.isDestroyed())).toBe(true);
    if (reason === "reduced motion" || reason === "recovery") expect(mocks.overlays).toHaveLength(0);
  });

  it("reveals the main Dock entry when the user opens Mains from an installed-app session", () => {
    enterInstalledAppHostMode();
    expect(getMainWindow()).toBeNull();
    expect(mocks.setActivationPolicy.mock.calls).toEqual([["accessory"]]);

    const window = reopenMainWindow();
    expect(window).not.toBeNull();
    expect(window).toBe(getMainWindow());
    expect(mocks.setActivationPolicy.mock.calls).toEqual([["accessory"], ["regular"]]);
  });

  it.each(["fullscreen", "resize"])("releases native %s waiters when the OS operation throws", async (operation) => {
    const window = createWindow();
    if (operation === "fullscreen") {
      await setMainWindowOnboarding(false);
      window.completeFullscreen(true);
      window.setFullScreen.mockImplementationOnce(() => { throw new Error("Native transition failed"); });
      await expect(setMainWindowOnboarding(true)).rejects.toThrow("Native transition failed");
      expect(window.listenerCount("leave-full-screen")).toBe(1);
    } else {
      await setMainWindowOnboarding(true);
      window.show();
      window.setBounds.mockImplementationOnce(() => { throw new Error("Native transition failed"); });
      await expect(setMainWindowOnboarding(false)).rejects.toThrow("Native transition failed");
      expect(window.listenerCount("resized")).toBe(0);
    }
  });
  it("retries a failed compact presentation without replacing the original workspace snapshot", async () => {
    const window = createWindow();
    window.setBounds.mockImplementationOnce(() => { throw new Error("Native resize failed"); });
    await expect(setMainWindowOnboarding(true)).rejects.toThrow("Native resize failed");
    await setMainWindowOnboarding(true);
    expect(window.getBounds().width).toBe(984);
    await setMainWindowOnboarding(false);
    expect(window.getNormalBounds()).toEqual(workspaceBounds);
    expect(window.isResizable()).toBe(true);
  });
  it.each(["darwin", "win32"])("keeps the splash until the main window is shown on %s", async (platform) => {
    Object.defineProperty(process, "platform", { ...hostPlatform, value: platform });
    const transitions: string[] = [];
    const window = createWindow({
      showStartupSplash: true,
      onReadyToShow: (readyWindow: BrowserWindow) => {
        transitions.push("show main");
        readyWindow.show();
      },
    });
    mocks.closeSplashWindow.mockImplementation(() => {
      transitions.push(window.isVisible() ? "close splash" : "close splash while main hidden");
    });
    await setMainWindowOnboarding(false, false);
    window.emit("ready-to-show");
    await setMainWindowOnboarding(false);
    await vi.waitFor(() => expect(window.show).toHaveBeenCalledOnce());
    expect(transitions).toEqual(["show main", "close splash"]);
  });

  it("retains the splash when React mounts before the native first paint", async () => {
    const window = createWindow({ showStartupSplash: true });
    await setMainWindowOnboarding(false, false);
    await setMainWindowOnboarding(false);
    expect(mocks.closeSplashWindow).not.toHaveBeenCalled();
    expect(window.show).not.toHaveBeenCalled();
    window.emit("ready-to-show");
    await vi.waitFor(() => expect(window.show).toHaveBeenCalledOnce());
    expect(window.show.mock.invocationCallOrder[0]).toBeLessThan(mocks.closeSplashWindow.mock.invocationCallOrder[0]);
  });

  it("shows the recovery window before dismissing a splash on the readiness timeout", async () => {
    vi.useFakeTimers();
    const window = createWindow({ showStartupSplash: true });
    await setMainWindowOnboarding(false, false);
    window.emit("ready-to-show");
    await vi.advanceTimersByTimeAsync(3000);
    expect(window.show).toHaveBeenCalledOnce();
    expect(window.show.mock.invocationCallOrder[0]).toBeLessThan(mocks.closeSplashWindow.mock.invocationCallOrder[0]);
  });

  it("ignores stale completion hints and waits for mounted onboarding without creating a splash", async () => {
    fs.writeFileSync(path.join(mocks.userData, "onboarding-startup.json"), JSON.stringify({ completed: true }));
    const onReadyToShow = vi.fn();
    const window = createWindow({ showStartupSplash: true, onReadyToShow });
    window.emit("ready-to-show");
    expect(mocks.createSplashWindow).not.toHaveBeenCalled();
    await setMainWindowOnboarding(true, false);
    expect(onReadyToShow).not.toHaveBeenCalled();
    expect(window.getBounds().width).toBe(984);
    await setMainWindowOnboarding(true);
    await vi.waitFor(() => expect(onReadyToShow).toHaveBeenCalledWith(window));
    expect(mocks.createSplashWindow).not.toHaveBeenCalled();
    expect(readState()).toEqual(savedState);
  });

  it("shows the regular splash only after current storage confirms completion, keeping the main window hidden until mounted", async () => {
    const onReadyToShow = vi.fn();
    const window = createWindow({ showStartupSplash: true, onReadyToShow });
    window.emit("ready-to-show");
    expect(mocks.createSplashWindow).not.toHaveBeenCalled();
    await setMainWindowOnboarding(false, false);
    expect(mocks.createSplashWindow).toHaveBeenCalledOnce();
    expect(onReadyToShow).not.toHaveBeenCalled();
    await setMainWindowOnboarding(false);
    await vi.waitFor(() => expect(onReadyToShow).toHaveBeenCalledWith(window));
    expect(window.getBounds()).toEqual(workspaceBounds);
    expect(mocks.closeSplashWindow).toHaveBeenCalled();
    expect(mocks.overlays).toHaveLength(0);
  });

  it("does not resize mounted onboarding or show a splash for a late boot announcement", async () => {
    const window = createWindow({ showStartupSplash: true });
    await setMainWindowOnboarding(true);
    await setMainWindowOnboarding(false, false);
    expect(window.getBounds().width).toBe(984);
    expect(mocks.createSplashWindow).not.toHaveBeenCalled();
  });

  it("first exposes the compact window, centered on its display", async () => {
    const onReadyToShow = vi.fn();
    const window = createWindow({ onReadyToShow });
    window.emit("ready-to-show");
    expect(onReadyToShow).not.toHaveBeenCalled();
    await setMainWindowOnboarding(true);
    await vi.waitFor(() => expect(onReadyToShow).toHaveBeenCalledWith(window));
    expect(window.getBounds()).toEqual({ x: 1588, y: 90, width: 984, height: 644 });
    expect(window.isResizable()).toBe(false);
    expect(window.isFullScreenable()).toBe(false);
  });

  it("keeps the first visible window compact when the renderer is slow to announce its state", async () => {
    vi.useFakeTimers();
    fs.writeFileSync(path.join(mocks.userData, "onboarding-startup.json"), JSON.stringify({ completed: true }));
    const onReadyToShow = vi.fn();
    const window = createWindow({ onReadyToShow });
    window.emit("ready-to-show");
    await vi.advanceTimersByTimeAsync(3000);
    expect(onReadyToShow).toHaveBeenCalledWith(window);
    expect(window.getBounds()).toEqual({ x: 1588, y: 90, width: 984, height: 644 });
    expect(readState()).toEqual(savedState);
    await setMainWindowOnboarding(false);
    expect(window.getBounds()).toEqual(workspaceBounds);
  });

  it("seeds Electron from the legacy bounds and persists only workspace geometry across opens", async () => {
    const window = createWindow();
    const [placement] = mocks.placementWindows;
    expect(placement.options).toMatchObject({
      ...workspaceBounds, name: "mains-main-window", show: false,
      windowStatePersistence: { bounds: true, displayMode: false },
    });
    await setMainWindowOnboarding(true);
    window.setBounds({ ...window.getBounds(), x: 1500 });
    expect(placement.window.getBounds()).toEqual(workspaceBounds);
    await setMainWindowOnboarding(false);
    expect(window.getBounds()).toEqual(workspaceBounds);
    expect(window.isResizable()).toBe(true);
    expect(window.isFullScreenable()).toBe(true);
    const resized = { ...workspaceBounds, x: 130, width: 1400 };
    window.setBounds(resized);
    expect(placement.window.getBounds()).toEqual(resized);
    expect(readState()).toEqual(savedState);

    await setMainWindowOnboarding(true);
    window.destroy();
    expect(placement.window.isDestroyed()).toBe(true);
    expect(createWindow().getBounds()).toEqual(resized);
  });

  it("preserves workspace maximization when closing during onboarding", async () => {
    const window = createWindow();
    await setMainWindowOnboarding(false);
    window.maximize();
    expect(readState().isMaximized).toBe(true);
    expect(mocks.placementWindows[0].window.getBounds()).toEqual(workspaceBounds);

    await setMainWindowOnboarding(true);
    window.destroy();
    const reopened = createWindow();
    await setMainWindowOnboarding(false);
    expect(reopened.isMaximized()).toBe(true);
    expect(reopened.getNormalBounds()).toEqual(workspaceBounds);
  });

  it("keeps the original snapshot through duplicate requests and renderer reloads", async () => {
    const window = createWindow();
    await Promise.all([setMainWindowOnboarding(true), setMainWindowOnboarding(true)]);
    window.setBounds({ ...window.getBounds(), x: 1700 });
    await setMainWindowOnboarding(true);
    await setMainWindowOnboarding(false);
    expect(window.getBounds()).toEqual(workspaceBounds);
  });

  it("restores a saved maximized workspace without maximizing before onboarding", async () => {
    fs.writeFileSync(statePath(), JSON.stringify({ ...savedState, isMaximized: true }));
    const window = createWindow();
    await setMainWindowOnboarding(true);
    expect(window.maximize).not.toHaveBeenCalled();
    expect(readState().isMaximized).toBe(true);
    await setMainWindowOnboarding(false);
    expect(window.isMaximized()).toBe(true);
    expect(window.getNormalBounds()).toEqual(workspaceBounds);
  });

  it("restores maximization immediately for users who already completed onboarding", async () => {
    fs.writeFileSync(statePath(), JSON.stringify({ ...savedState, isMaximized: true }));
    const window = createWindow();
    await setMainWindowOnboarding(false);
    expect(window.isMaximized()).toBe(true);
    expect(window.setBounds).not.toHaveBeenCalled();
  });

  it("waits for macOS to leave fullscreen and serializes completion behind it", async () => {
    const window = createWindow();
    await setMainWindowOnboarding(false);
    window.completeFullscreen(true);
    const enter = setMainWindowOnboarding(true);
    const finish = setMainWindowOnboarding(false);
    await vi.waitFor(() => expect(window.setFullScreen).toHaveBeenCalledWith(false));
    expect(window.setBounds).not.toHaveBeenCalled();
    window.completeFullscreen(false);
    await enter;
    await vi.waitFor(() => expect(window.setFullScreen).toHaveBeenCalledWith(true));
    window.completeFullscreen(true);
    await finish;
    expect(window.getNormalBounds()).toEqual(workspaceBounds);
    expect(window.isFullScreen()).toBe(true);
    expect(readState()).toEqual(savedState);
  });

  it("resolves an in-progress fullscreen transition if the window closes", async () => {
    const window = createWindow();
    await setMainWindowOnboarding(false);
    window.completeFullscreen(true);
    const enter = setMainWindowOnboarding(true);
    await vi.waitFor(() => expect(window.setFullScreen).toHaveBeenCalled());
    window.destroy();
    await enter;
    expect(window.setBounds).not.toHaveBeenCalled();
    expect(window.listenerCount("leave-full-screen")).toBe(1); // Main's notification listener only.
  });

  it("fits the available work area on smaller displays", async () => {
    mocks.workArea = { x: 0, y: 24, width: 864, height: 600 };
    const window = createWindow();
    await setMainWindowOnboarding(true);
    expect(window.getBounds()).toEqual(mocks.workArea);
  });

  it("waits for the visible workspace expansion to finish before completing", async () => {
    const window = createWindow();
    await setMainWindowOnboarding(true);
    window.show();
    mocks.deferResize = true;
    const finished = vi.fn();
    const restoring = setMainWindowOnboarding(false).then(finished);
    await vi.waitFor(() => expect(window.setBounds).toHaveBeenLastCalledWith(workspaceBounds, true));
    expect(finished).not.toHaveBeenCalled();
    expect(window.listenerCount("resized")).toBe(1);
    window.emit("resized");
    await restoring;
    expect(finished).toHaveBeenCalledOnce();
    expect(window.listenerCount("resized")).toBe(0);
  });

  it("restores without native motion when the OS requests reduced motion", async () => {
    const window = createWindow();
    await setMainWindowOnboarding(true);
    window.show();
    mocks.reducedMotion = true;
    await setMainWindowOnboarding(false);
    expect(window.setBounds).toHaveBeenLastCalledWith(workspaceBounds, false);
    expect(window.listenerCount("resized")).toBe(0);
  });

  it("releases an animated restore when the window closes", async () => {
    const window = createWindow();
    await setMainWindowOnboarding(true);
    window.show();
    mocks.deferResize = true;
    const restoring = setMainWindowOnboarding(false);
    await vi.waitFor(() => expect(window.listenerCount("resized")).toBe(1));
    window.destroy();
    await restoring;
    expect(window.listenerCount("resized")).toBe(0);
  });

  it("accepts local main-window IPC and rejects invalid state or another window", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const window = createWindow();
    registerOnboardingWindowIpc();
    const invoke = mocks.handlers.get(CHANNELS.app.setOnboardingWindow)!;
    await expect(invoke({ sender: window.webContents }, true)).resolves.toEqual({ success: true, data: null });
    await expect(invoke({ sender: window.webContents }, "true")).resolves.toMatchObject({ success: false });
    await expect(invoke({ sender: window.webContents }, false, "ready")).resolves.toMatchObject({ success: false });
    await expect(invoke({ sender: {} }, false)).resolves.toMatchObject({ success: false });
    await expect(invoke({ sender: {} }, false, false)).resolves.toMatchObject({ success: false });
    expect(window.getBounds().width).toBe(984);
    unregisterOnboardingWindowIpc();
    expect(mocks.handlers.has(CHANNELS.app.setOnboardingWindow)).toBe(false);
  });
});
