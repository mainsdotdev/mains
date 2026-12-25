import { access, mkdtemp, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { hasHandler } from "@mains/backend/ipc-kit/handler-registry";
import { CHANNELS } from "@mains/contracts/channels";
import { TEXT_PREVIEW_MAX_BYTES } from "@mains/contracts/output-files";
import { fail, ok } from "@mains/contracts/service-response";
import { registerFileExplorerDialogIpc, unregisterFileExplorerDialogIpc } from "./fileExplorer.dialog.ipc";

const mocks = vi.hoisted(() => ({
  handle: vi.fn(),
  removeHandler: vi.fn(),
  fromWebContents: vi.fn(),
  getFocusedWindow: vi.fn(),
  showOpenDialog: vi.fn(),
  showSaveDialog: vi.fn(),
}));

vi.mock("electron", () => ({
  BrowserWindow: { fromWebContents: mocks.fromWebContents, getFocusedWindow: mocks.getFocusedWindow },
  dialog: { showOpenDialog: mocks.showOpenDialog, showSaveDialog: mocks.showSaveDialog },
  ipcMain: { handle: mocks.handle, removeHandler: mocks.removeHandler },
}));
vi.mock("@mains/backend/modules/fileExplorer", () => ({ fileExplorerService: {} }));

const sender = {};
const window = {};
let directory: string;
let source: string;
let destination: string;

function saveExternalArchive(sourcePath = source) {
  const [, handler] = mocks.handle.mock.calls.find(([channel]) => channel === CHANNELS.fileExplorer.saveExternalArchiveAs)!;
  return handler({ sender }, sourcePath);
}

beforeEach(async () => {
  vi.resetAllMocks();
  directory = await mkdtemp(path.join(tmpdir(), "mains-save-external-"));
  source = path.join(directory, "Mains GitHub CLI.zip");
  destination = path.join(directory, "copy.zip");
  mocks.fromWebContents.mockReturnValue(window);
  registerFileExplorerDialogIpc();
});

afterEach(async () => {
  unregisterFileExplorerDialogIpc();
  await rm(directory, { recursive: true, force: true });
});

it("shows the source in a single Save As dialog and copies the archive", async () => {
  const content = Buffer.alloc(TEXT_PREVIEW_MAX_BYTES + 1, 0xa5);
  await writeFile(source, content);
  mocks.showSaveDialog.mockResolvedValue({ canceled: false, filePath: destination });

  expect(hasHandler(CHANNELS.fileExplorer.saveExternalArchiveAs)).toBe(false);
  await expect(saveExternalArchive()).resolves.toEqual(ok(destination));
  expect(mocks.fromWebContents).toHaveBeenCalledWith(sender);
  expect(mocks.showOpenDialog).not.toHaveBeenCalled();
  const canonicalSource = await realpath(source);
  expect(mocks.showSaveDialog).toHaveBeenCalledExactlyOnceWith(window, {
    defaultPath: path.basename(source),
    title: `Save a copy of ${canonicalSource}`,
    message: `Save a copy of this archive\n${canonicalSource}`,
    buttonLabel: "Save",
  });
  expect((await readFile(destination)).equals(content)).toBe(true);
});

it("does not copy when Save As is canceled", async () => {
  await writeFile(source, "archive");
  mocks.showSaveDialog.mockResolvedValue({ canceled: true, filePath: destination });

  await expect(saveExternalArchive()).resolves.toEqual(ok(null));
  await expect(access(destination)).rejects.toMatchObject({ code: "ENOENT" });
});

it("does not copy if the source is replaced while Save As is open", async () => {
  await writeFile(source, "linked");
  mocks.showSaveDialog.mockImplementation(async () => {
    await rename(source, path.join(directory, "Original.zip"));
    await writeFile(source, "different");
    return { canceled: false, filePath: destination };
  });

  await expect(saveExternalArchive()).resolves.toEqual(fail("The source archive changed. Open the link again."));
  await expect(access(destination)).rejects.toMatchObject({ code: "ENOENT" });
});

it("does not open Save As for an arbitrary file outside the workspace", async () => {
  const otherFile = path.join(directory, "Notes.txt");
  await writeFile(otherFile, "notes");

  await expect(saveExternalArchive(otherFile)).resolves.toEqual(fail("Choose an archive file"));
  expect(mocks.showSaveDialog).not.toHaveBeenCalled();
});
