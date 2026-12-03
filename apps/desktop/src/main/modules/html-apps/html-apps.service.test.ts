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
  getPath: vi.fn(), fromPartition: vi.fn(), trashItem: vi.fn(), send: vi.fn(), window: vi.fn(),
}));
const launchers = vi.hoisted(() => ({ create: vi.fn(), remove: vi.fn() }));
vi.mock("electron", () => ({
  app: { getPath: electron.getPath },
  BrowserWindow: electron.window,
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
  electron.fromPartition.mockImplementation(() => Object.assign(new EventEmitter(), {
    setPermissionRequestHandler: vi.fn(), setPermissionCheckHandler: vi.fn(), flushStorageData: vi.fn(),
    webRequest: { onBeforeRequest: vi.fn() }, protocol: { handle: vi.fn(), unhandle: vi.fn() },
  }));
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
