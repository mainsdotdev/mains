import { EventEmitter } from "node:events";
import { mkdtempSync, mkdirSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CHANNELS } from "@mains/contracts/channels";
import { localHtmlRevision } from "../browser/browser-preview";
import { htmlAppsService } from "./html-apps.service";
import { htmlAppStore } from "./html-apps.store";

const electron = vi.hoisted(() => ({
  getPath: vi.fn(), getDisplayMatching: vi.fn(), fromPartition: vi.fn(), trashItem: vi.fn(), send: vi.fn(), window: vi.fn(),
}));
const launchers = vi.hoisted(() => ({ create: vi.fn(), remove: vi.fn() }));
vi.mock("electron", () => ({
  app: { getPath: electron.getPath },
  BrowserWindow: electron.window,
  screen: { getDisplayMatching: electron.getDisplayMatching },
  session: { fromPartition: electron.fromPartition },
  shell: { trashItem: electron.trashItem },
}));
vi.mock("../../windows/mainWindow", () => ({
  getMainWindow: () => ({ isDestroyed: () => false, webContents: { send: electron.send } }),
}));
vi.mock("./mac-html-app-icon", () => ({ defaultHtmlAppIcon: () => "default-icon" }));
vi.mock("./mac-html-app-launcher", () => ({
  createMacHtmlAppLauncher: launchers.create,
  removeMacHtmlAppLaunchers: launchers.remove,
}));

const html = Buffer.from("<!doctype html><title>Installed app</title>");
const source = { fileName: "focus.html", html, revision: localHtmlRevision(html) };
let profile: string;
let root: string;

function appWindow() {
  let destroyed = false;
  const window = new EventEmitter();
  return Object.assign(window, {
    isDestroyed: () => destroyed,
    destroy: vi.fn(() => { destroyed = true; window.emit("closed"); }),
    webContents: Object.assign(new EventEmitter(), { setWindowOpenHandler: vi.fn() }),
    loadURL: vi.fn(), removeMenu: vi.fn(), isMinimized: () => false, show: vi.fn(), focus: vi.fn(),
    getNormalBounds: vi.fn(() => ({ x: 50, y: 50, width: 700, height: 500 })), setAlwaysOnTop: vi.fn(),
  });
}

function appSession() {
  return Object.assign(new EventEmitter(), {
    setPermissionRequestHandler: vi.fn(), setPermissionCheckHandler: vi.fn(), flushStorageData: vi.fn(),
    webRequest: { onBeforeRequest: vi.fn() }, protocol: { handle: vi.fn(), unhandle: vi.fn() },
  });
}

beforeEach(() => {
  profile = mkdtempSync(join(tmpdir(), "mains-uninstall-test-"));
  root = join(profile, "html-apps");
  mkdirSync(join(profile, "trash"));
  electron.getPath.mockReturnValue(profile);
  electron.trashItem.mockImplementation(async (path: string) => renameSync(path, join(profile, "trash", basename(path))));
});

afterEach(() => {
  htmlAppsService.closeWindows();
  rmSync(profile, { recursive: true, force: true });
  vi.resetAllMocks();
});

it("restores the normal window bounds within the current display and keeps Always on top across opens", async () => {
  const installed = htmlAppStore.install(root, source);
  const window = appWindow();
  const reopenedWindow = appWindow();
  const saved = { x: -2000, y: 900, width: 1000, height: 740 };
  const workArea = { x: 0, y: 25, width: 800, height: 600 };
  htmlAppStore.saveWindowBounds(root, installed.id, saved);
  electron.getDisplayMatching.mockReturnValue({ workArea });
  electron.fromPartition.mockReturnValue(appSession());
  electron.window.mockImplementationOnce(function () { return window; });
  electron.window.mockImplementationOnce(function () { return reopenedWindow; });

  await htmlAppsService.open(installed.id);
  expect(electron.getDisplayMatching).toHaveBeenCalledExactlyOnceWith(saved);
  expect(electron.window).toHaveBeenNthCalledWith(1, expect.objectContaining({ ...workArea, alwaysOnTop: false }));
  htmlAppsService.saveAppearance(installed.id, { name: installed.name, icon: null, alwaysOnTop: true });
  expect(window.setAlwaysOnTop).toHaveBeenCalledExactlyOnceWith(true);
  expect(launchers.create).not.toHaveBeenCalled();

  window.emit("resize");
  window.destroy();
  const normalBounds = window.getNormalBounds();
  expect(htmlAppStore.get(root, installed.id).windowBounds).toEqual(normalBounds);
  await htmlAppsService.open(installed.id);
  expect(electron.window).toHaveBeenNthCalledWith(2, expect.objectContaining({ ...normalBounds, alwaysOnTop: true }));
});

it("grants notifications only to the open, opted-in app and applies revocation immediately", async () => {
  const installed = htmlAppStore.install(root, source);
  const window = appWindow();
  const session = appSession();
  electron.fromPartition.mockReturnValue(session);
  electron.window.mockImplementationOnce(function () { return window; });
  await htmlAppsService.open(installed.id);
  const [[url]] = window.loadURL.mock.calls;
  const origin = url.slice(0, -1);
  const [[check]] = session.setPermissionCheckHandler.mock.calls;
  const [[request]] = session.setPermissionRequestHandler.mock.calls;
  const respond = vi.fn();
  const details = { isMainFrame: true, requestingUrl: url };

  expect(check(window.webContents, "notifications", origin, details)).toBe(false);
  request(window.webContents, "notifications", respond, details);
  expect(respond).toHaveBeenLastCalledWith(false);
  htmlAppsService.saveAppearance(installed.id, { name: installed.name, icon: null, notifications: true });
  expect(check(window.webContents, "notifications", origin, details)).toBe(true);
  expect(check(null, "notifications", origin, { isMainFrame: false })).toBe(true);
  expect(check(null, "notifications", `${origin}0`, details)).toBe(false);
  expect(check(window.webContents, "notifications", origin, { ...details, isMainFrame: false })).toBe(false);
  expect(check(window.webContents, "media", origin, details)).toBe(false);
  request(window.webContents, "notifications", respond, details);
  expect(respond).toHaveBeenLastCalledWith(true);
  request({}, "notifications", respond, details);
  expect(respond).toHaveBeenLastCalledWith(false);

  htmlAppsService.saveAppearance(installed.id, { name: installed.name, icon: null, notifications: false });
  expect(check(null, "notifications", origin, details)).toBe(false);
  htmlAppsService.saveAppearance(installed.id, { name: installed.name, icon: null, notifications: true });
  window.destroy();
  expect(check(null, "notifications", origin, details)).toBe(false);
});

it("clears only the selected app's storage before removing its installed files", async () => {
  const target = htmlAppStore.install(root, source);
  const other = htmlAppStore.install(root, { ...source, fileName: "plants.html" });
  const targetWindow = appWindow();
  const otherWindow = appWindow();
  electron.window.mockImplementationOnce(function () { return targetWindow; });
  electron.window.mockImplementationOnce(function () { return otherWindow; });
  let finishStorage!: () => void;
  const storage = new Promise<void>((resolve) => { finishStorage = resolve; });
  const clearData = vi.fn(() => storage);
  electron.fromPartition.mockImplementation(appSession);
  await htmlAppsService.open(target.id);
  await htmlAppsService.open(other.id);
  electron.fromPartition.mockClear().mockReturnValue({ clearData });

  const removal = htmlAppsService.uninstall(target.id);
  await vi.waitFor(() => expect(clearData).toHaveBeenCalledOnce());
  expect(targetWindow.destroy).toHaveBeenCalledOnce();
  expect(otherWindow.destroy).not.toHaveBeenCalled();
  expect(launchers.remove).toHaveBeenCalledExactlyOnceWith(target.id);
  expect(electron.fromPartition).toHaveBeenCalledExactlyOnceWith(`persist:mains-html-app-${target.id}`);
  expect(electron.trashItem).not.toHaveBeenCalled();
  await expect(htmlAppsService.open(target.id)).rejects.toThrow("being uninstalled");
  expect(htmlAppsService.readForEdit(other.id).html).toEqual(html);

  finishStorage();
  await removal;
  expect(electron.trashItem).toHaveBeenCalledExactlyOnceWith(join(root, target.id));
  expect(htmlAppsService.list().map(({ id }) => id)).toEqual([other.id]);
  expect(electron.send).toHaveBeenCalledExactlyOnceWith(CHANNELS.htmlApps.iconsChanged);
  expect(htmlAppStore.install(root, source).id).not.toBe(target.id);
});

it("leaves the installed app available for retry if storage cleanup fails", async () => {
  const target = htmlAppStore.install(root, source);
  const clearData = vi.fn().mockRejectedValueOnce(new Error("Storage is in use")).mockResolvedValue(undefined);
  electron.fromPartition.mockReturnValue({ clearData });

  await expect(htmlAppsService.uninstall(target.id)).rejects.toThrow("Storage is in use");
  expect(electron.trashItem).not.toHaveBeenCalled();
  expect(launchers.create).toHaveBeenCalledExactlyOnceWith(target);
  expect(htmlAppsService.readForEdit(target.id).html).toEqual(html);
  expect(electron.send).not.toHaveBeenCalled();
  await htmlAppsService.uninstall(target.id);
  expect(htmlAppsService.list()).toEqual([]);
});
