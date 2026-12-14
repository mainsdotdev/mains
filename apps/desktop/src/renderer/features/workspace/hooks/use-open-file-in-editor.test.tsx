// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { localFileReference } from "@mains/contracts/local-file-reference";
import { useOpenFileInEditor } from "./use-open-file-in-editor";

const mocks = vi.hoisted(() => ({
  open: vi.fn(), dispatch: vi.fn(), searchFiles: vi.fn(),
  readTextFile: vi.fn(), getPathInfo: vi.fn(), error: vi.fn(),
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
vi.mock("@/components/ui", () => ({ toast: { error: mocks.error } }));
vi.mock("@/lib/transport", () => ({
  appApi: {
    runs: { readTextFile: mocks.readTextFile },
    fileExplorer: { getPathInfo: mocks.getPathInfo, searchFiles: mocks.searchFiles },
  },
}));

beforeEach(() => {
  vi.resetAllMocks();
  mocks.selectedFile = null;
});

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
