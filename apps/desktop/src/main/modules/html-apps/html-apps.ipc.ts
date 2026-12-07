import { dialog, ipcMain, type WebContents } from "electron";
import { CHANNELS } from "@mains/contracts/channels";
import type { PreviewHtmlAppPayload } from "@mains/contracts/html-apps";
import { PROVIDER_IDS } from "@mains/contracts/provider-ids";
import { handle } from "@mains/backend/ipc-kit";
import { runsService } from "@mains/backend/modules/runs";
import { basename } from "node:path";
import { getMainWindow } from "../../windows/mainWindow";
import { requestWindow } from "../../windows/window-requests";
import { browserService } from "../browser/browser.service";
import { htmlAppsService } from "./html-apps.service";
import { isNormalizedHtmlAppIcon, readHtmlAppIcon } from "./mac-html-app-icon";
import type { HtmlAppAppearance } from "../../../shared/html-apps";

function requireMainRenderer(sender: WebContents): void {
  if (sender !== getMainWindow()?.webContents) {
    throw new Error("Open Installed apps from the Mains window.");
  }
}

export function registerHtmlAppsIpc(): void {
  const list = handle((sender: WebContents) => {
    requireMainRenderer(sender);
    return htmlAppsService.list();
  });
  const getIcon = handle(async (target: unknown, sender: WebContents) => {
    requireMainRenderer(sender);
    if (!target || typeof target !== "object") throw new Error("Invalid app icon reference.");
    if ("tabId" in target) {
      if (typeof target.tabId !== "string") throw new Error("Invalid app preview reference.");
      const source = browserService.getHtmlAppIconSource(target.tabId);
      return source ? htmlAppsService.iconForSource(source) : null;
    }
    const { entry, ...source } = await runsService.describeRegisteredApp(target as PreviewHtmlAppPayload);
    return htmlAppsService.iconForSource({ ...source, fileName: basename(entry) });
  });
  const open = handle(async (id: unknown, sender: WebContents) => {
    requireMainRenderer(sender);
    if (typeof id !== "string") throw new Error("Select an installed app.");
    await htmlAppsService.open(id);
    return null;
  });
  const edit = handle(async (id: unknown, provider: unknown, sender: WebContents) => {
    requireMainRenderer(sender);
    if (typeof id !== "string") throw new Error("Select an installed app.");
    if (provider !== PROVIDER_IDS.claude && provider !== PROVIDER_IDS.codex) {
      throw new Error("Select Claude or Codex to edit the app.");
    }
    const run = await runsService.createHtmlAppEdit(provider, htmlAppsService.readForEdit(id));
    requestWindow({ kind: "openRun", run, localBackend: true, animateAppEditWelcome: true });
    return null;
  });
  const uninstall = handle(async (id: unknown, sender: WebContents) => {
    requireMainRenderer(sender);
    if (typeof id !== "string") throw new Error("Select an installed app.");
    await htmlAppsService.uninstall(id);
    return null;
  });
  const chooseIcon = handle(async (sender: WebContents) => {
    requireMainRenderer(sender);
    const window = getMainWindow();
    if (!window) throw new Error("Open Installed apps from the Mains window.");
    const selected = await dialog.showOpenDialog(window, {
      title: "Choose an app icon",
      properties: ["openFile"],
      filters: [{ name: "Images", extensions: ["png", "jpg", "jpeg"] }],
    });
    return selected.canceled || !selected.filePaths[0] ? null : readHtmlAppIcon(selected.filePaths[0]);
  });
  const saveAppearance = handle((id: unknown, input: unknown, sender: WebContents) => {
    requireMainRenderer(sender);
    if (typeof id !== "string" || !input || typeof input !== "object") throw new Error("Select an installed app.");
    const { name, icon, alwaysOnTop, notifications } = input as Partial<HtmlAppAppearance>;
    if (typeof name !== "string") throw new Error("Enter an app name.");
    if (icon !== null && !isNormalizedHtmlAppIcon(icon)) throw new Error("Choose a PNG or JPEG app icon.");
    if ((alwaysOnTop !== undefined && typeof alwaysOnTop !== "boolean") ||
        (notifications !== undefined && typeof notifications !== "boolean")) {
      throw new Error("Invalid desktop app settings.");
    }
    return htmlAppsService.saveAppearance(id, { name, icon, alwaysOnTop, notifications });
  });
  ipcMain.handle(CHANNELS.htmlApps.list, (event) => list(event, event.sender));
  ipcMain.handle(CHANNELS.htmlApps.getIcon, (event, target: unknown) => getIcon(event, target, event.sender));
  ipcMain.handle(CHANNELS.htmlApps.open, (event, id: unknown) => open(event, id, event.sender));
  ipcMain.handle(CHANNELS.htmlApps.edit, (event, id: unknown, provider: unknown) => edit(event, id, provider, event.sender));
  ipcMain.handle(CHANNELS.htmlApps.uninstall, (event, id: unknown) => uninstall(event, id, event.sender));
  ipcMain.handle(CHANNELS.htmlApps.chooseIcon, (event) => chooseIcon(event, event.sender));
  ipcMain.handle(CHANNELS.htmlApps.saveAppearance, (event, id: unknown, input: unknown) => saveAppearance(event, id, input, event.sender));
}

export function unregisterHtmlAppsIpc(): void {
  ipcMain.removeHandler(CHANNELS.htmlApps.list);
  ipcMain.removeHandler(CHANNELS.htmlApps.getIcon);
  ipcMain.removeHandler(CHANNELS.htmlApps.open);
  ipcMain.removeHandler(CHANNELS.htmlApps.edit);
  ipcMain.removeHandler(CHANNELS.htmlApps.uninstall);
  ipcMain.removeHandler(CHANNELS.htmlApps.chooseIcon);
  ipcMain.removeHandler(CHANNELS.htmlApps.saveAppearance);
}
