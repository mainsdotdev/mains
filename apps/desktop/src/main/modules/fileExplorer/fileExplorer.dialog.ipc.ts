import { copyFile, lstat, realpath } from "node:fs/promises";
import path from "node:path";
import { BrowserWindow, dialog, ipcMain as nativeIpcMain, type SaveDialogOptions } from "electron";
import { CHANNELS } from "@mains/contracts/channels";
import { fail, ok } from "@mains/contracts/service-response";
import { isArchiveFilePath } from "@mains/contracts/output-files";
import { ipcMain } from "@mains/backend/ipc-kit/ipc-main";
import { fileExplorerService } from "@mains/backend/modules/fileExplorer";

async function selectSaveDestination(window: BrowserWindow | null, options: SaveDialogOptions): Promise<string | null> {
  const result = window ? await dialog.showSaveDialog(window, options) : await dialog.showSaveDialog(options);
  return result.canceled ? null : result.filePath ?? null;
}

/** Desktop-only Save As dialog. It is intentionally absent from the server. */
export function registerFileExplorerDialogIpc(): void {
  ipcMain.handle(
    CHANNELS.fileExplorer.saveFileAs,
    async (_, sourcePath: string, suggestedName?: string) => {
      try {
        const destination = await selectSaveDestination(BrowserWindow.getFocusedWindow(), {
          title: "Save File",
          buttonLabel: "Save",
          defaultPath: suggestedName || path.basename(sourcePath),
        });
        if (!destination) return ok(null);
        await fileExplorerService.saveFileAs(sourcePath, destination);
        return ok(destination);
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "Failed to save file";
        console.error("[FileExplorer] saveFileAs failed:", error);
        return fail(message);
      }
    },
  );

  // The local save dialog authorizes this copy without granting general read access.
  nativeIpcMain.handle(CHANNELS.fileExplorer.saveExternalArchiveAs, async (event, sourcePath: unknown) => {
    if (typeof sourcePath !== "string" || sourcePath.includes("\0") || !path.isAbsolute(sourcePath)) {
      return fail("Invalid local file path");
    }
    if (!isArchiveFilePath(sourcePath)) return fail("Choose an archive file");
    try {
      const source = await realpath(sourcePath);
      const original = await lstat(source);
      if (!original.isFile() || !isArchiveFilePath(source)) return fail("Choose a regular archive file");

      const window = BrowserWindow.fromWebContents(event.sender) ?? BrowserWindow.getFocusedWindow();
      const destination = await selectSaveDestination(window, {
        title: `Save a copy of ${source}`,
        message: `Save a copy of this archive\n${source}`,
        buttonLabel: "Save",
        defaultPath: path.basename(sourcePath),
      });
      if (!destination) return ok(null);

      const current = await lstat(source);
      if (!current.isFile() || current.dev !== original.dev || current.ino !== original.ino ||
        current.size !== original.size || current.ctimeMs !== original.ctimeMs) {
        return fail("The source archive changed. Open the link again.");
      }
      await copyFile(source, destination);
      return ok(destination);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return fail(`Could not find ${path.basename(sourcePath)}`);
      console.error("[FileExplorer] saveExternalArchiveAs failed:", error);
      return fail("Failed to save file");
    }
  });
}

export function unregisterFileExplorerDialogIpc(): void {
  ipcMain.removeHandler(CHANNELS.fileExplorer.saveFileAs);
  nativeIpcMain.removeHandler(CHANNELS.fileExplorer.saveExternalArchiveAs);
}
