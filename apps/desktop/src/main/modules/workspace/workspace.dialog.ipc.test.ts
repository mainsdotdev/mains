import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { invokeHandler } from "@mains/backend/ipc-kit/handler-registry";
import { CHANNELS } from "@mains/contracts/channels";
import { ok } from "@mains/contracts/service-response";
import { registerWorkspaceDialogIpc, unregisterWorkspaceDialogIpc } from "./workspace.dialog.ipc";

const mocks = vi.hoisted(() => ({
  home: "",
  userData: "",
  getFocusedWindow: vi.fn(),
  showOpenDialog: vi.fn(),
}));

vi.mock("electron", () => ({
  app: { getPath: (name: "home" | "userData") => mocks[name] },
  BrowserWindow: { getFocusedWindow: mocks.getFocusedWindow },
  dialog: { showOpenDialog: mocks.showOpenDialog },
}));

const selectDirectory = () => invokeHandler(CHANNELS.workspace.selectDirectory, []);
const cancel = { canceled: true, filePaths: [] };
let profileRoot: string;
let project: string;

beforeEach(() => {
  profileRoot = mkdtempSync(path.join(tmpdir(), "mains-workspace-picker-"));
  mocks.home = path.join(profileRoot, "home");
  mocks.userData = path.join(profileRoot, "profile");
  project = path.join(mocks.home, "Örnek proje");
  mkdirSync(project, { recursive: true });
  mkdirSync(mocks.userData);
  mocks.getFocusedWindow.mockReset().mockReturnValue(null);
  mocks.showOpenDialog.mockReset().mockResolvedValue(cancel);
  registerWorkspaceDialogIpc();
});

afterEach(() => {
  unregisterWorkspaceDialogIpc();
  rmSync(profileRoot, { recursive: true, force: true });
});

it("opens in the home folder and remembers the selected directory across registrations", async () => {
  mocks.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [project] });
  await expect(selectDirectory()).resolves.toEqual(ok(project));
  expect(mocks.showOpenDialog).toHaveBeenLastCalledWith(expect.objectContaining({ defaultPath: mocks.home }));

  unregisterWorkspaceDialogIpc();
  registerWorkspaceDialogIpc();
  const focusedWindow = {};
  mocks.getFocusedWindow.mockReturnValue(focusedWindow);
  await expect(selectDirectory()).resolves.toEqual(ok(null));
  expect(mocks.showOpenDialog).toHaveBeenLastCalledWith(focusedWindow, expect.objectContaining({ defaultPath: project }));
  await expect(selectDirectory()).resolves.toEqual(ok(null));
  expect(mocks.showOpenDialog).toHaveBeenLastCalledWith(focusedWindow, expect.objectContaining({ defaultPath: project }));
});

it.each(["deleted directory", "file", "invalid preference"])("opens in the home folder for a %s", async (caseName) => {
  if (caseName === "invalid preference") {
    writeFileSync(path.join(mocks.userData, "workspace-picker.json"), "{");
  } else {
    mocks.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [project] });
    await expect(selectDirectory()).resolves.toEqual(ok(project));
    rmSync(project, { recursive: true });
    if (caseName === "file") writeFileSync(project, "");
  }

  await expect(selectDirectory()).resolves.toEqual(ok(null));
  expect(mocks.showOpenDialog).toHaveBeenLastCalledWith(expect.objectContaining({ defaultPath: mocks.home }));
});

it("returns the selected directory when saving the preference fails", async () => {
  mkdirSync(path.join(mocks.userData, "workspace-picker.json"));
  mocks.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [project] });
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    await expect(selectDirectory()).resolves.toEqual(ok(project));
    expect(warn).toHaveBeenCalledWith("[workspace] Could not remember the selected folder:", expect.any(Error));
    expect(readdirSync(mocks.userData)).toEqual(["workspace-picker.json"]);
  } finally {
    warn.mockRestore();
  }
});
