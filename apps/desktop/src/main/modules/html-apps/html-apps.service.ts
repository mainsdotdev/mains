import { app, BrowserWindow, dialog, screen, session, shell, type AppShimHost, type Event, type Rectangle } from "electron";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { join } from "node:path";
import { CHANNELS } from "@mains/contracts/channels";
import type { HtmlAppSetupReview, HtmlAppUpdateTarget } from "@mains/contracts/html-apps";
import { HTML_APP_SCHEME, type HtmlAppAppearance, type InstalledHtmlApp } from "../../../shared/html-apps";
import { getMainWindow } from "../../windows/mainWindow";
import { localHtmlResponse } from "../browser/browser-preview";
import { htmlAppSourceName, htmlAppStore, type AppRecord, type HtmlAppSource, type HtmlAppSourceIdentity } from "./html-apps.store";
import { defaultHtmlAppIcon } from "./mac-html-app-icon";
import { createMacHtmlAppLauncher, createMacHtmlAppShim, macHtmlAppShimOptions, removeMacHtmlAppLaunchers, verifyMacHtmlAppShim } from "./mac-html-app-launcher";

interface OpenHtmlApp {
  window: BrowserWindow;
  shim?: AppShimHost;
  html: Buffer;
  revision: string;
  loaded: Promise<void>;
  notifications: boolean;
}

const MIN_APP_WINDOW_WIDTH = 320;
const MIN_APP_WINDOW_HEIGHT = 240;
const SAVE_WINDOW_BOUNDS_DELAY_MS = 250;
const windows = new Map<string, OpenHtmlApp>();
const shims = new Map<string, AppShimHost>();
const openingShims = new Map<string, { promise: Promise<void>; finish: (error?: Error) => void }>();
const uninstalling = new Set<string>();
let shimOptions: ReturnType<typeof macHtmlAppShimOptions>;

function appStorePath(): string {
  return join(app.getPath("userData"), "html-apps");
}

function htmlAppUrl(id: string): string {
  return `${HTML_APP_SCHEME}://${id}/`;
}

function htmlAppSession(id: string): Electron.Session {
  return session.fromPartition(`persist:mains-html-app-${id}`);
}

function requireAppAvailable(id: string): void {
  if (uninstalling.has(id)) throw new Error("This app is being uninstalled.");
}

function installedApp({ id, name, icon, originalRevision, alwaysOnTop, notifications }: AppRecord): InstalledHtmlApp {
  return { id, name, icon, alwaysOnTop, notifications, defaultIcon: defaultHtmlAppIcon(originalRevision ?? id) };
}

function restoreAppWindowBounds(saved: Rectangle): Rectangle {
  const area = screen.getDisplayMatching(saved).workArea;
  const width = Math.min(area.width, Math.max(MIN_APP_WINDOW_WIDTH, saved.width));
  const height = Math.min(area.height, Math.max(MIN_APP_WINDOW_HEIGHT, saved.height));
  return {
    x: Math.max(area.x, Math.min(saved.x, area.x + area.width - width)),
    y: Math.max(area.y, Math.min(saved.y, area.y + area.height - height)),
    width,
    height,
  };
}

function rememberAppWindowBounds(root: string, id: string, window: BrowserWindow): void {
  let pending: Rectangle | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  function save() {
    clearTimeout(timer);
    const bounds = pending;
    pending = undefined;
    if (!bounds || uninstalling.has(id)) return;
    try { htmlAppStore.saveWindowBounds(root, id, bounds); }
    catch (error) { console.warn("[html-apps] Could not save app window bounds:", error); }
  }
  function track() {
    pending = window.getNormalBounds();
    clearTimeout(timer);
    timer = setTimeout(save, SAVE_WINDOW_BOUNDS_DELAY_MS);
  }
  window.on("move", track);
  window.on("resize", track);
  window.on("close", () => {
    pending = window.getNormalBounds();
    save();
  });
  window.once("closed", save);
}

function notifyIconsChanged(): void {
  const window = getMainWindow();
  if (window && !window.isDestroyed()) window.webContents.send(CHANNELS.htmlApps.iconsChanged);
}

function refreshLaunchers(installed: AppRecord): void {
  createMacHtmlAppLauncher(installed);
  if (shimOptions) createMacHtmlAppShim(installed, shimOptions);
}

function openShim(id: string, bundle: string): Promise<void> {
  let finish!: (error?: Error) => void;
  const promise = new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => finish(new Error("The installed app did not connect to Mains.")), 15_000);
    finish = (error) => {
      if (openingShims.get(id)?.finish !== finish) return;
      clearTimeout(timeout);
      openingShims.delete(id);
      if (error) reject(error);
      else resolve();
    };
  });
  openingShims.set(id, { promise, finish });
  // A disconnected shim can still be exiting. Launch Services otherwise
  // reuses that process for a reopen, without creating a new connection.
  execFile("/usr/bin/open", ["-n", bundle], { timeout: 5_000 }, (error) => {
    if (error) finish(error);
  });
  return promise;
}

function identifyShim(shim: AppShimHost): string | null {
  if (!shimOptions) return null;
  try {
    return verifyMacHtmlAppShim(shim, new Set(htmlAppStore.list(appStorePath()).map((app) => app.id)));
  } catch (error) {
    console.warn("[html-apps] Could not verify a macOS app shim:", error);
    return null;
  }
}

function onShimConnected(_event: Event, shim: AppShimHost): void {
  const id = identifyShim(shim);
  if (!id || uninstalling.has(id) || shims.get(id)?.isConnected()) {
    shim.quit();
    return;
  }
  shims.set(id, shim);
  const open = () => {
    if (shims.get(id) !== shim || !shim.isConnected()) return;
    void htmlAppsService.openWindow(id, shim).then(
      () => { if (shims.get(id) === shim) openingShims.get(id)?.finish(); },
      (error) => {
        if (shims.get(id) !== shim) return;
        const failure = error instanceof Error ? error : new Error(String(error));
        const launch = openingShims.get(id);
        if (launch) launch.finish(failure);
        else dialog.showErrorBox("Could not open installed app", failure.message);
        shim.quit();
      },
    );
  };
  shim.on("activate", open);
  shim.once("disconnected", () => {
    if (shims.get(id) === shim) shims.delete(id);
  });
  open();
}

export const htmlAppsService = {
  startMacAppShims(): boolean {
    if (shimOptions) return true;
    const options = macHtmlAppShimOptions();
    if (!options) return false;
    app.on("app-shim-connected", onShimConnected);
    try {
      app.startAppShimServer({ name: options.serverName });
      shimOptions = options;
      return true;
    } catch (error) {
      app.removeListener("app-shim-connected", onShimConnected);
      console.warn("[html-apps] Could not start the macOS app shim server:", error);
      return false;
    }
  },

  ownsWindow(candidate: BrowserWindow): boolean {
    return [...windows.values()].some(({ window }) => window === candidate);
  },

  closeWindows(): void {
    if (shimOptions) {
      app.removeListener("app-shim-connected", onShimConnected);
      app.stopAppShimServer();
      shimOptions = undefined;
    }
    for (const launch of openingShims.values()) launch.finish(new Error("Mains is closing."));
    for (const { window } of windows.values()) {
      if (!window.isDestroyed()) window.destroy();
    }
    for (const shim of shims.values()) if (shim.isConnected()) shim.quit();
    shims.clear();
  },

  list(): InstalledHtmlApp[] {
    return htmlAppStore.list(appStorePath()).map(installedApp);
  },

  iconForSource(source: HtmlAppSourceIdentity): string {
    const record = htmlAppStore.findForSource(appStorePath(), source);
    return record?.icon ?? defaultHtmlAppIcon(record?.originalRevision ?? record?.id ?? source.revision);
  },

  saveAppearance(id: string, appearance: HtmlAppAppearance): InstalledHtmlApp {
    requireAppAvailable(id);
    const root = appStorePath();
    const previous = htmlAppStore.get(root, id);
    const record = htmlAppStore.saveAppearance(root, id, appearance);
    if (record.name !== previous.name || record.icon !== previous.icon) {
      try {
        refreshLaunchers(record);
      } catch (error) {
        htmlAppStore.saveAppearance(root, id, {
          name: previous.name, icon: previous.icon ?? null,
          alwaysOnTop: previous.alwaysOnTop ?? false, notifications: previous.notifications ?? false,
        });
        try { refreshLaunchers(previous); }
        catch (recoveryError) { console.warn("[html-apps] Could not restore app launchers:", recoveryError); }
        throw error;
      }
    }
    const instance = windows.get(id);
    if (instance && !instance.window.isDestroyed()) {
      if (record.name !== previous.name) instance.window.setTitle(record.name);
      if ((record.alwaysOnTop ?? false) !== (previous.alwaysOnTop ?? false)) {
        instance.window.setAlwaysOnTop(record.alwaysOnTop === true);
      }
      instance.notifications = record.notifications === true;
    }
    notifyIconsChanged();
    return installedApp(record);
  },

  readForEdit(id: string) {
    requireAppAvailable(id);
    const { record, html } = htmlAppStore.read(appStorePath(), id);
    return { appId: record.id, name: record.name, baseRevision: record.revision, html };
  },

  reviewSetup(source: HtmlAppSource): HtmlAppSetupReview {
    const { fileName, revision, update } = source;
    if (update) requireAppAvailable(update.appId);
    return {
      action: update ? "update" : "install",
      name: update ? htmlAppStore.checkUpdate(appStorePath(), update, revision).name : htmlAppSourceName(source),
      fileName,
      revision,
    };
  },

  async update(target: HtmlAppUpdateTarget, source: HtmlAppSource): Promise<void> {
    requireAppAvailable(target.appId);
    const record = htmlAppStore.update(appStorePath(), target, source);
    const instance = windows.get(record.id);
    if (instance && !instance.window.isDestroyed() && instance.revision !== record.revision) {
      instance.html = source.html;
      instance.revision = record.revision;
      instance.loaded = instance.loaded.then(() => {
        if (instance.window.isDestroyed()) throw new Error("The app window closed.");
        instance.window.webContents.session.flushStorageData();
        return instance.window.loadURL(htmlAppUrl(record.id));
      });
    }
    try {
      await this.open(record.id);
    } catch (error) {
      console.warn("[html-apps] Failed to open updated app:", error);
      throw new Error(`${record.name} was updated. Try opening it from Installed apps.`);
    }
  },

  syncLaunchers(): void {
    if (process.platform !== "darwin") return;
    for (const installed of htmlAppStore.list(appStorePath())) {
      if (uninstalling.has(installed.id)) continue;
      try {
        refreshLaunchers(installed);
      } catch (error) {
        console.warn(`[html-apps] Could not create a launcher for ${installed.name}:`, error);
      }
    }
  },

  async install(source: HtmlAppSource): Promise<void> {
    const installed = htmlAppStore.install(appStorePath(), source);
    requireAppAvailable(installed.id);
    notifyIconsChanged();
    const { id, name } = installed;
    let launcherCreated = true;
    try {
      refreshLaunchers(installed);
    } catch (error) {
      launcherCreated = false;
      console.warn("[html-apps] Could not create macOS launcher:", error);
    }
    try {
      await this.open(id);
    } catch (error) {
      console.warn("[html-apps] Failed to open installed app:", error);
      throw new Error(`${name} was installed. Try opening it from Installed apps.`);
    }
    if (!launcherCreated) throw new Error(`${name} was installed. Its Finder launcher could not be created.`);
  },

  async uninstall(id: string): Promise<void> {
    requireAppAvailable(id);
    const root = appStorePath();
    const installed = htmlAppStore.get(root, id);
    uninstalling.add(id);
    try {
      const shim = shims.get(id);
      shims.delete(id);
      openingShims.get(id)?.finish(new Error("This app is being uninstalled."));
      const window = windows.get(id)?.window;
      try {
        if (window && !window.isDestroyed()) {
          const closed = once(window, "closed");
          window.destroy();
          await closed;
        }
      } finally {
        if (shim?.isConnected()) shim.quit();
      }
      removeMacHtmlAppLaunchers(id);
      await htmlAppSession(id).clearData();
      // Move the installed copy as a unit. Failed cleanup leaves its catalog
      // entry available so the user can retry.
      await shell.trashItem(join(root, installed.id));
    } catch (error) {
      try { refreshLaunchers(htmlAppStore.get(root, id)); }
      catch (recoveryError) { console.warn("[html-apps] Could not restore app launchers:", recoveryError); }
      throw error;
    } finally {
      uninstalling.delete(id);
    }
    notifyIconsChanged();
  },

  async open(id: string): Promise<void> {
    requireAppAvailable(id);
    const shim = shims.get(id);
    if (!shimOptions || shim?.isConnected()) return this.openWindow(id, shim);
    const pending = openingShims.get(id);
    if (pending) return pending.promise;
    const bundle = createMacHtmlAppShim(htmlAppStore.get(appStorePath(), id), shimOptions);
    return openShim(id, bundle);
  },

  async openWindow(id: string, shim?: AppShimHost): Promise<void> {
    requireAppAvailable(id);
    let instance = windows.get(id);
    if (instance && instance.shim !== shim && !instance.window.isDestroyed()) {
      const closed = once(instance.window, "closed");
      instance.window.destroy();
      await closed;
      requireAppAvailable(id);
      instance = windows.get(id);
    }
    if (!instance || instance.window.isDestroyed()) {
      const root = appStorePath();
      const { record, html } = htmlAppStore.read(root, id);
      const appUrl = htmlAppUrl(record.id);
      const appOrigin = appUrl.slice(0, -1);
      const isAppUrl = (url: string) => url === appUrl || url.startsWith(`${appUrl}#`);
      const appSession = htmlAppSession(record.id);
      appSession.webRequest.onBeforeRequest(({ url }, respond) => respond({
        cancel: !isAppUrl(url) && !url.startsWith("data:") && !url.startsWith("blob:"),
      }));

      const appWindow = new BrowserWindow({
        ...(shim ? { appShim: shim } : {}),
        title: record.name,
        ...(record.windowBounds ? restoreAppWindowBounds(record.windowBounds) : { width: 1000, height: 740 }),
        minWidth: MIN_APP_WINDOW_WIDTH,
        minHeight: MIN_APP_WINDOW_HEIGHT,
        alwaysOnTop: record.alwaysOnTop === true,
        show: false,
        webPreferences: {
          session: appSession,
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
          devTools: false,
        },
      });
      rememberAppWindowBounds(root, record.id, appWindow);
      const mayNotify = () => {
        const current = windows.get(id);
        return current?.window === appWindow && current.notifications && !uninstalling.has(id) && !appWindow.isDestroyed();
      };
      appSession.setPermissionRequestHandler((contents, permission, respond, details) => respond(
        permission === "notifications" && mayNotify() && contents === appWindow.webContents &&
        details.isMainFrame && isAppUrl(details.requestingUrl),
      ));
      // Chromium can check notifications by origin without providing a WebContents.
      appSession.setPermissionCheckHandler((contents, permission, origin, details) =>
        permission === "notifications" && mayNotify() && (origin === appOrigin || origin === appUrl) &&
        (contents === null || (contents === appWindow.webContents && details.isMainFrame &&
          (!details.requestingUrl || isAppUrl(details.requestingUrl)))),
      );
      if (process.platform !== "darwin") appWindow.removeMenu();
      appWindow.on("page-title-updated", (event) => event.preventDefault());
      appWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
      appWindow.webContents.on("will-navigate", (event, url) => {
        if (!isAppUrl(url)) event.preventDefault();
      });
      const blockDownload = (event: Electron.Event) => event.preventDefault();
      appSession.on("will-download", blockDownload);
      let handlesProtocol = false;
      appWindow.once("closed", () => {
        if (windows.get(id)?.window === appWindow) {
          windows.delete(id);
          appSession.setPermissionRequestHandler((_contents, _permission, respond) => respond(false));
          appSession.setPermissionCheckHandler(() => false);
        }
        if (handlesProtocol) appSession.protocol.unhandle(HTML_APP_SCHEME);
        appSession.removeListener("will-download", blockDownload);
        appSession.flushStorageData();
      });

      const opened: OpenHtmlApp = {
        window: appWindow,
        shim,
        html,
        revision: record.revision,
        notifications: record.notifications === true,
        loaded: Promise.resolve().then(() => {
          if (appWindow.isDestroyed()) throw new Error("The app window closed.");
          appSession.protocol.handle(HTML_APP_SCHEME, (request) =>
            request.method === "GET" && isAppUrl(request.url)
              ? localHtmlResponse(opened.html)
              : new Response("Not found", { status: 404 }),
          );
          handlesProtocol = true;
          return appWindow.loadURL(appUrl);
        }),
      };
      instance = opened;
      windows.set(id, instance);
    }

    try {
      await instance.loaded;
      if (instance.window.isDestroyed()) throw new Error("The app window closed.");
      if (instance.window.isMinimized()) instance.window.restore();
      instance.window.show();
      instance.window.focus();
    } catch (error) {
      if (!instance.window.isDestroyed()) instance.window.destroy();
      throw error;
    }
  },
};
