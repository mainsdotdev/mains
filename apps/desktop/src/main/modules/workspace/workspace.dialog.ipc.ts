import { app, BrowserWindow, dialog } from "electron";
import type { OpenDialogOptions } from "electron";
import { randomUUID } from "node:crypto";
import { renameSync, rmSync, writeFileSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { ok } from "@mains/contracts/service-response";
import { CHANNELS } from "@mains/contracts/channels";
import { ipcMain } from "@mains/backend/ipc-kit/ipc-main";

async function defaultDirectory(stateFile: string): Promise<string> {
  try {
    const directory: unknown = JSON.parse(await readFile(stateFile, "utf8"));
    if (typeof directory === "string" && path.isAbsolute(directory) && (await stat(directory)).isDirectory()) {
      return directory;
    }
  } catch {
    // A new profile or an unavailable directory uses the home folder.
  }
  return app.getPath("home");
}

function rememberDirectory(stateFile: string, directory: string): void {
  const temporary = `${stateFile}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, JSON.stringify(directory), { flag: "wx", mode: 0o600 });
    renameSync(temporary, stateFile);
  } catch (error) {
    try { rmSync(temporary, { force: true }); } catch { /* Best-effort cleanup. */ }
    console.warn("[workspace] Could not remember the selected folder:", error);
  }
}

/** Desktop-only directory picker. It is intentionally absent from the server. */
export function registerWorkspaceDialogIpc(): void {
  ipcMain.handle(CHANNELS.workspace.selectDirectory, async () => {
    const stateFile = path.join(app.getPath("userData"), "workspace-picker.json");
    const options: OpenDialogOptions = {
      properties: ["openDirectory"],
      title: "Select Folder",
      buttonLabel: "Select",
      defaultPath: await defaultDirectory(stateFile),
    };
    const window = BrowserWindow.getFocusedWindow();
    const result = window
      ? await dialog.showOpenDialog(window, options)
      : await dialog.showOpenDialog(options);

    const directory = result.filePaths[0];
    if (result.canceled || !directory) return ok(null);
    rememberDirectory(stateFile, directory);
    return ok(directory);
  });
}

export function unregisterWorkspaceDialogIpc(): void {
  ipcMain.removeHandler(CHANNELS.workspace.selectDirectory);
}
