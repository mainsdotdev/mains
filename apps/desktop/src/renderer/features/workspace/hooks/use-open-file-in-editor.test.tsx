// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { localFileReference } from "@mains/contracts/local-file-reference";
import { useOpenFileInEditor } from "./use-open-file-in-editor";

const mocks = vi.hoisted(() => ({
  open: vi.fn(), dispatch: vi.fn(), searchFiles: vi.fn(),
  readTextFile: vi.fn(), getPathInfo: vi.fn(), saveFileAs: vi.fn(),
  saveExternalArchiveAs: vi.fn(),
  error: vi.fn(), success: vi.fn(),
  transport: { kind: "ipc" },
  selectedFile: null as { fullPath: string; extension?: string } | null,
}));

vi.mock("react-redux", async (importOriginal) => ({
  ...await importOriginal<typeof import("react-redux")>(),
  useStore: () => ({ getState: () => ({ workspace: { selectedFile: mocks.selectedFile } }) }),
}));
vi.mock("@/lib/redux/hooks", () => ({
  useAppDispatch: () => mocks.dispatch,
  useAppSelector: (select: (state: unknown) => unknown) =>
    select({ workspace: { activeWorkspaceId: "workspace", activeTab: "gemini-run", previousNonEditorTab: null } }),
}));
vi.mock("@/lib/redux/api", () => ({ useGetWorkspaceQuery: () => ({ data: { rootPath: "/worktree" } }) }));
vi.mock("@/hooks/use-mode-config", () => ({ useModeConfig: () => ({ showTabs: true }) }));
vi.mock("@/hooks/use-document-viewer", () => ({ useDocumentViewer: () => ({ open: mocks.open }) }));
vi.mock("@/hooks/use-replica-view", () => ({ useReplicaView: () => null }));
vi.mock("@/lib/platform", () => ({ useCapabilities: () => ({ nativeDialogs: true }) }));
vi.mock("@/components/ui", () => ({ toast: { error: mocks.error, success: mocks.success } }));
vi.mock("@/lib/transport", () => ({
  getTransport: () => mocks.transport,
  appApi: {
    runs: { readTextFile: mocks.readTextFile },
    fileExplorer: { getPathInfo: mocks.getPathInfo, searchFiles: mocks.searchFiles, saveFileAs: mocks.saveFileAs },
  },
}));

beforeEach(() => {
  vi.resetAllMocks();
  mocks.selectedFile = null;
  mocks.transport = { kind: "ipc" };
});

afterEach(() => vi.unstubAllGlobals());

it.each(["/Users/test", "/C:/Users/test"])("opens a Gemini plan from %s without a workspace probe", async (home) => {
  const url = `file://${home}/.gemini/antigravity-cli/brain/8cd364e0-0fed-4a99-a6ad-3c67c7c409f4/implementation_plan.md`;
  const { path: filePath } = localFileReference(url)!;
  mocks.getPathInfo.mockResolvedValue({ success: false, error: "Outside the workspace" });
  mocks.readTextFile.mockResolvedValue({ success: true, data: { fileName: "implementation_plan.md", content: "# Plan" } });
  const { result } = renderHook(useOpenFileInEditor);

  await act(() => result.current(filePath));

  const source = { runId: "gemini-run", filePath };
  expect(mocks.readTextFile).toHaveBeenCalledExactlyOnceWith(source);
  expect(mocks.open).toHaveBeenCalledExactlyOnceWith({
    path: filePath, fileName: "implementation_plan.md", docType: "md", runTextFile: source,
  });
  expect(mocks.getPathInfo).not.toHaveBeenCalled();
  expect(mocks.searchFiles).not.toHaveBeenCalled();
  expect(mocks.error).not.toHaveBeenCalled();
});

it("opens workspace Markdown in the editor through the workspace reader", async () => {
  mocks.getPathInfo.mockResolvedValue({ success: true, data: { isFile: true } });
  const { result } = renderHook(useOpenFileInEditor);

  await act(() => result.current("notes.md"));

  expect(mocks.getPathInfo).toHaveBeenCalledExactlyOnceWith("/worktree/notes.md");
  expect(mocks.dispatch).toHaveBeenCalledWith({ type: "workspace/setActiveTab", payload: "editor" });
  expect(mocks.readTextFile).not.toHaveBeenCalled();
  expect(mocks.open).not.toHaveBeenCalled();
});

it("saves a linked archive from its resolved path without opening a preview", async () => {
  mocks.getPathInfo.mockResolvedValue({ success: true, data: { isFile: true } });
  const target = "/Downloads/Mains Logolar.ZIP";
  mocks.saveFileAs.mockResolvedValue({ success: true, data: target });
  const { result } = renderHook(() => useOpenFileInEditor({ downloadArchives: true }));

  await act(() => result.current("output/Mains Logolar.ZIP"));

  expect(mocks.getPathInfo).toHaveBeenCalledExactlyOnceWith("/worktree/output/Mains Logolar.ZIP");
  expect(mocks.saveFileAs).toHaveBeenCalledExactlyOnceWith("/worktree/output/Mains Logolar.ZIP", "Mains Logolar.ZIP");
  expect(mocks.open).not.toHaveBeenCalled();
  expect(mocks.dispatch).not.toHaveBeenCalled();
  expect(mocks.success).toHaveBeenCalledExactlyOnceWith(`Saved to ${target}`);
});

it("opens Save As for an archive outside the workspace", async () => {
  const source = "/Users/test/Desktop/Mains-GitHub-CLI.zip";
  const target = "/Users/test/Downloads/Mains-GitHub-CLI.zip";
  vi.stubGlobal("api", { fileExplorer: { saveExternalArchiveAs: mocks.saveExternalArchiveAs } });
  mocks.getPathInfo.mockResolvedValue({ success: false, error: "Path is outside your workspaces" });
  mocks.saveExternalArchiveAs.mockResolvedValue({ success: true, data: target });
  const { result } = renderHook(() => useOpenFileInEditor({ downloadArchives: true }));

  await act(() => result.current(`file://${source}`));

  expect(mocks.saveExternalArchiveAs).toHaveBeenCalledExactlyOnceWith(source);
  expect(mocks.saveFileAs).not.toHaveBeenCalled();
  expect(mocks.searchFiles).not.toHaveBeenCalled();
  expect(mocks.success).toHaveBeenCalledExactlyOnceWith(`Saved to ${target}`);
  expect(mocks.error).not.toHaveBeenCalled();
});

it("reports a missing archive without opening Save As", async () => {
  vi.stubGlobal("api", { fileExplorer: { saveExternalArchiveAs: mocks.saveExternalArchiveAs } });
  mocks.getPathInfo.mockResolvedValue({ success: true, data: { exists: false, isFile: false } });
  const { result } = renderHook(() => useOpenFileInEditor({ downloadArchives: true }));

  await act(() => result.current("/Users/test/Desktop/missing.zip"));

  expect(mocks.saveExternalArchiveAs).not.toHaveBeenCalled();
  expect(mocks.saveFileAs).not.toHaveBeenCalled();
  expect(mocks.error).toHaveBeenCalledExactlyOnceWith("File not found: missing.zip");
});

it("keeps one dialog open per link and lets the user retry after canceling", async () => {
  mocks.getPathInfo.mockResolvedValue({ success: true, data: { isFile: true } });
  let cancel!: () => void;
  mocks.saveFileAs.mockReturnValueOnce(new Promise((resolve) => {
    cancel = () => resolve({ success: true, data: null });
  })).mockResolvedValueOnce({ success: false, error: "Failed to save file" });
  const { result } = renderHook(() => useOpenFileInEditor({ downloadArchives: true }));

  const firstClick = result.current("logos.zip");
  await waitFor(() => expect(mocks.saveFileAs).toHaveBeenCalledTimes(1));
  await act(() => result.current("logos.zip"));
  expect(mocks.saveFileAs).toHaveBeenCalledTimes(1);
  cancel();
  await firstClick;
  expect(mocks.success).not.toHaveBeenCalled();
  expect(mocks.error).not.toHaveBeenCalled();

  await act(() => result.current("logos.zip"));
  expect(mocks.saveFileAs).toHaveBeenCalledTimes(2);
  expect(mocks.error).toHaveBeenCalledOnce();
});

it("does not request a native save dialog from a remote backend", async () => {
  mocks.getPathInfo.mockResolvedValue({ success: true, data: { isFile: true } });
  mocks.transport = { kind: "ws" };
  const { result } = renderHook(() => useOpenFileInEditor({ downloadArchives: true }));

  await act(() => result.current("logos.zip"));

  expect(mocks.saveFileAs).not.toHaveBeenCalled();
  expect(mocks.dispatch).toHaveBeenCalledWith({ type: "workspace/setActiveTab", payload: "editor" });
});

it("reveals the requested line after resolving the actual workspace file", async () => {
  mocks.getPathInfo.mockResolvedValue({ success: false, error: "Not found" });
  const fullPath = "/worktree/packages/backend/src/db/schema.ts";
  mocks.searchFiles.mockResolvedValue({ success: true, data: [{ name: "schema.ts", fullPath }] });
  const { result } = renderHook(useOpenFileInEditor);

  await act(() => result.current("schema.ts", 1750));

  expect(mocks.dispatch.mock.calls.map(([action]) => action)).toEqual([
    { type: "workspace/setSelectedFile", payload: { name: "schema.ts", fullPath, type: "file", extension: "ts" } },
    { type: "workspace/revealInEditor", payload: { fullPath, line: 1750, start: 0, end: 0 } },
    { type: "workspace/setActiveTab", payload: "editor" },
  ]);
});

it("moves to another line in an open file without reloading it", async () => {
  const fullPath = "/worktree/schema.ts";
  mocks.selectedFile = { fullPath, extension: "ts" };
  mocks.getPathInfo.mockResolvedValue({ success: true, data: { isFile: true } });
  const { result } = renderHook(useOpenFileInEditor);

  await act(() => result.current(fullPath, 18));

  expect(mocks.dispatch.mock.calls.map(([action]) => action)).toEqual([
    { type: "workspace/revealInEditor", payload: { fullPath, line: 18, start: 0, end: 0 } },
    { type: "workspace/setActiveTab", payload: "editor" },
  ]);
});
