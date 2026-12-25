// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { configureStore } from "@reduxjs/toolkit";
import { Provider } from "react-redux";
import { expect, it, vi } from "vitest";
import { CHANNELS } from "@mains/contracts/channels";
import { OpenWorkspaceEditorPaneContext } from "@/components/layout/split/context";
import { workspaceApi } from "@/lib/redux/api/workspaceApi";
import backendsReducer from "@/lib/redux/slices/backendsSlice";
import workspaceReducer, { activateWorkspaceView } from "@/lib/redux/slices/workspaceSlice";
import { resetTransport, setTransport } from "@/lib/transport/registry";
import type { Transport } from "@/lib/transport/types";
import { GitActionsSection } from "./index";

vi.mock("./pr-section", () => ({ PrSection: () => null }));
vi.mock("@/features/workspace/hooks/use-open-file-in-editor", () => ({
  useOpenFileInEditor: () => vi.fn(),
}));

it("opens Files above Changes on a clean worktree and shares the workspace explorer actions", async () => {
  const rootPath = "/repo/feature";
  const src = { name: "src", fullPath: rootPath + "/src", type: "directory", hasChildren: true };
  const file = { name: "code.ts", fullPath: src.fullPath + "/code.ts", type: "file" };
  const listings: string[] = [];
  const invoke: Transport["invoke"] = async (channel, [arg] = []) => {
    switch (channel) {
      case CHANNELS.appSettings.get:
        return { success: true, data: { accountId: "account" } };
      case CHANNELS.workspace.get:
        return { success: true, data: { id: arg, rootPath: "/repo/" + arg } };
      case CHANNELS.gitFlow.getStatus:
        return { success: true, data: { branch: "feature", changedFiles: 0 } };
      case CHANNELS.fileExplorer.listDir: {
        const { dirPath } = arg as { dirPath: string };
        listings.push(dirPath);
        return { success: true, data: dirPath === rootPath ? [src] : [file] };
      }
      case CHANNELS.fileExplorer.searchFiles:
        expect(arg).toMatchObject({ rootPath, query: "code" });
        return { success: true, data: [file] };
      case CHANNELS.fileExplorer.searchText:
        expect(arg).toMatchObject({ rootPath, query: "code", caseSensitive: true });
        return { success: true, data: {
          files: [{ fullPath: file.fullPath, relativePath: "src/code.ts", lines: [{
            line: 7, preview: "code", previewStart: 0, previewClipped: false, ranges: [{ start: 0, end: 4 }],
          }] }],
          matchCount: 1, truncated: false,
        } };
      default:
        throw new Error(`Unexpected channel ${channel}`);
    }
  };
  const store = configureStore({
    reducer: {
      [workspaceApi.reducerPath]: workspaceApi.reducer,
      workspace: workspaceReducer,
      backends: backendsReducer,
    },
    middleware: (defaults) => defaults().concat(workspaceApi.middleware),
  });
  const select = (workspaceId: string) =>
    store.dispatch(activateWorkspaceView({ key: workspaceId, workspaceId, providerId: "codex" }));
  const openEditor = vi.fn();
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  setTransport({ kind: "ipc", invoke, status: () => "connected", subscribe: () => () => {}, onStatusChange: () => () => {} });
  try {
    select("feature");
    render(
      <Provider store={store}>
        <OpenWorkspaceEditorPaneContext.Provider value={openEditor}>
          <GitActionsSection onClose={vi.fn()} onPrEditorOpenChange={vi.fn()} onPrEditorTransitionEnd={vi.fn()} />
        </OpenWorkspaceEditorPaneContext.Provider>
      </Provider>,
    );
    const files = () => screen.getByRole("button", { name: "Files" });
    await waitFor(() => expect(files().hasAttribute("disabled")).toBe(false));
    const branch = await screen.findByRole("button", { name: "feature", expanded: false });
    const changes = screen.getByRole("button", { name: "Changes" });
    expect(branch.compareDocumentPosition(files()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(files().compareDocumentPosition(changes) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(changes.hasAttribute("disabled")).toBe(true);
    expect(listings).toEqual([]);

    fireEvent.click(files());
    fireEvent.click(await screen.findByText("src"));
    expect(await screen.findByText("code.ts")).toBeTruthy();
    expect(listings).toEqual([rootPath, src.fullPath]);
    expect(store.getState().workspace.explorerExpandedPaths).toEqual([src.fullPath]);
    fireEvent.click(screen.getByTitle("Add to context"));
    expect(store.getState().workspace.contextItems).toMatchObject([{ kind: "file", fullPath: file.fullPath }]);
    fireEvent.click(screen.getByTitle("Collapse all folders"));
    expect(store.getState().workspace.explorerExpandedPaths).toEqual([]);
    fireEvent.click(screen.getByTitle("Refresh explorer"));
    const search = await screen.findByLabelText("Search files");
    expect(listings.at(-1)).toBe(rootPath);

    fireEvent.change(search, { target: { value: "code" } });
    fireEvent.click(await screen.findByRole("option", { name: /code.ts/ }));
    expect(openEditor).toHaveBeenCalledWith({ kind: "editor", id: "feature", title: file.name });
    expect(store.getState().workspace.explorerExpandedPaths).toEqual([src.fullPath]);
    fireEvent.click(screen.getByText("Text"));
    fireEvent.click(screen.getByTitle("Match case"));
    fireEvent.click(await screen.findByTitle("Line 7"));
    expect(store.getState().workspace.editorRevealTarget).toMatchObject({
      fullPath: file.fullPath, line: 7, start: 0, end: 4,
    });

    fireEvent.click(files());
    expect(files().getAttribute("aria-expanded")).toBe("false");
    await waitFor(() => expect(screen.queryByLabelText("Search files")).toBeNull());
    act(() => { select("other"); });
    await waitFor(() => expect(files().hasAttribute("disabled")).toBe(false));
    fireEvent.click(files());
    await screen.findByRole("tree", { name: "File explorer" });
    expect(listings.at(-1)).toBe("/repo/other");
  } finally {
    cleanup();
    store.dispatch(workspaceApi.util.resetApiState());
    resetTransport();
    vi.unstubAllGlobals();
  }
});
