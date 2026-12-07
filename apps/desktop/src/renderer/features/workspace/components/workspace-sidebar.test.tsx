// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { configureStore } from "@reduxjs/toolkit";
import { Provider } from "react-redux";
import { expect, it, vi } from "vitest";
import { CHANNELS } from "@mains/contracts/channels";
import { workspaceApi } from "@/lib/redux/api/workspaceApi";
import appSettingsReducer, { setRightPanelOpen } from "@/lib/redux/slices/appSettingsSlice";
import workspaceReducer, { activateWorkspaceView } from "@/lib/redux/slices/workspaceSlice";
import { resetTransport, setTransport } from "@/lib/transport/registry";
import type { Transport } from "@/lib/transport/types";
import { WorkspaceSidebar } from "./workspace-sidebar";

vi.mock("@/hooks/use-active-space", () => ({
  useActiveSpace: () => ({ activeSpaceId: "space", activeSpace: { mode: "developer" } }),
}));
vi.mock("./file-explorer", () => ({ FileExplorer: () => null }));
vi.mock("./activity-section", () => ({ ActivitySection: () => null }));

it("resyncs the active workspace each time Changes opens and updates its file list and count", async () => {
  const workingTrees = new Map([["one", "external.ts"], ["two", "other.ts"]]);
  const recordedDiffs = new Map<string, string>();
  const refreshedWorkspaces: string[] = [];
  const invoke: Transport["invoke"] = async (channel, [id] = []) => {
    const workspaceId = String(id);
    const recordedFile = recordedDiffs.get(workspaceId);
    switch (channel) {
      case CHANNELS.workspace.get:
        return { success: true, data: { id: workspaceId, rootPath: `/repo/${workspaceId}` } };
      case CHANNELS.workspace.getLatestDiff:
        return { success: true, data: recordedFile ? { files: [recordedFile], diffText: "" } : null };
      case CHANNELS.workspace.getLatestDiffSummary:
        return { success: true, data: recordedFile ? { files: [recordedFile] } : null };
      case CHANNELS.workspace.resyncDiff: {
        refreshedWorkspaces.push(workspaceId);
        const file = workingTrees.get(workspaceId);
        if (file) recordedDiffs.set(workspaceId, file);
        else recordedDiffs.delete(workspaceId);
        return { success: true, data: file ? { files: [file] } : null };
      }
      case CHANNELS.workspace.listFindingsByWorkspace:
        return { success: true, data: [] };
      default:
        throw new Error(`Unexpected channel ${channel}`);
    }
  };
  const store = configureStore({
    reducer: {
      [workspaceApi.reducerPath]: workspaceApi.reducer,
      appSettings: appSettingsReducer,
      workspace: workspaceReducer,
    },
    middleware: (defaults) => defaults().concat(workspaceApi.middleware),
  });
  const selectWorkspace = (workspaceId: string) => {
    store.dispatch(activateWorkspaceView({ key: workspaceId, workspaceId, providerId: "codex" }));
  };

  setTransport({ kind: "ipc", invoke, status: () => "connected", subscribe: () => () => {}, onStatusChange: () => () => {} });
  try {
    selectWorkspace("one");
    store.dispatch(setRightPanelOpen(true));
    render(<Provider store={store}><WorkspaceSidebar /></Provider>, { reactStrictMode: true });
    const changes = await screen.findByRole("button", { name: "Changes" });
    expect(refreshedWorkspaces).toEqual([]);

    fireEvent.click(changes);
    expect(await screen.findByText("external.ts")).toBeTruthy();
    expect(await within(changes).findByText("(1)")).toBeTruthy();
    expect(refreshedWorkspaces).toEqual(["one"]);

    fireEvent.click(screen.getByRole("button", { name: "Activity" }));
    expect(refreshedWorkspaces).toEqual(["one"]);
    workingTrees.delete("one");
    fireEvent.click(changes);
    expect(await screen.findByText("No changes detected.")).toBeTruthy();
    expect(await screen.findByRole("button", { name: "Changes" })).toBe(changes);
    expect(refreshedWorkspaces).toEqual(["one", "one"]);

    // Reopen the panel while its closing animation still retains the tab.
    act(() => { store.dispatch(setRightPanelOpen(false)); });
    workingTrees.set("one", "new.ts");
    act(() => { store.dispatch(setRightPanelOpen(true)); });
    expect(await screen.findByText("new.ts")).toBeTruthy();
    expect(refreshedWorkspaces).toEqual(["one", "one", "one"]);

    act(() => selectWorkspace("two"));
    const otherChanges = await screen.findByRole("button", { name: "Changes" });
    expect(refreshedWorkspaces).toEqual(["one", "one", "one"]);
    fireEvent.click(otherChanges);
    expect(await screen.findByText("other.ts")).toBeTruthy();
    workingTrees.set("one", "restored.ts");
    act(() => selectWorkspace("one"));
    expect(await screen.findByText("restored.ts")).toBeTruthy();
    expect(refreshedWorkspaces).toEqual(["one", "one", "one", "two", "one"]);
  } finally {
    cleanup();
    store.dispatch(workspaceApi.util.resetApiState());
    resetTransport();
  }
});
