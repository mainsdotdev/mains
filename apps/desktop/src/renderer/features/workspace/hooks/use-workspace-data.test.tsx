// @vitest-environment jsdom

import { act, cleanup, renderHook } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useNavigate } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AppNavigationProvider, useAppNavigation } from "@/hooks/use-app-navigation";
import { useWorkspaceData } from "./use-workspace-data";

const fixture = vi.hoisted(() => ({
  workspaces: [{ id: "bridge-workspace", isReplica: true }],
}));
vi.mock("@/lib/redux/hooks", () => ({
  useAppSelector: (select: (state: unknown) => unknown) =>
    select({ backends: { activeBackendId: null }, workspace: { activeWorkspaceIdByProvider: { codex: "bridge-workspace" } } }),
}));
vi.mock("@/lib/redux/api/workspaceApi", () => ({
  useListWorkspacesQuery: () => ({ data: fixture.workspaces }),
  useGetWorkspaceQuery: () => ({}),
}));
vi.mock("@/lib/redux/api/providersApi", () => ({ useGetProvidersByKindQuery: () => ({}) }));

function open(path: string, paneWorkspaceId?: string) {
  return renderHook(() => useWorkspaceData("codex", "developer", paneWorkspaceId), {
    wrapper: ({ children }) => <MemoryRouter initialEntries={[path]}>
      <Routes><Route path="/code/:workspaceId?" element={children} /></Routes>
    </MemoryRouter>,
  });
}

afterEach(() => cleanup());

describe("Code workspace selection", () => {
  it("resolves each companion from its workspace while the route keeps its own", () => {
    fixture.workspaces = [{ id: "a", isReplica: false }, { id: "b", isReplica: false }, { id: "c", isReplica: false }];
    expect(open("/code/a").result.current.currentWorkspace?.id).toBe("a");
    expect(open("/code/a", "b").result.current.currentWorkspace?.id).toBe("b");
    expect(open("/code/a", "c").result.current.currentWorkspace?.id).toBe("c");
  });

  it("restores the original workspace when going back to a bare Code home route", () => {
    fixture.workspaces = [{ id: "a", isReplica: false }, { id: "b", isReplica: false }];
    const view = renderHook(() => ({
      workspace: useWorkspaceData("codex", "developer"),
      history: useAppNavigation(),
      navigate: useNavigate(),
    }), { wrapper: ({ children }) => <MemoryRouter initialEntries={["/code"]}>
      <AppNavigationProvider>
        <Routes><Route path="/code/:workspaceId?" element={children} /></Routes>
      </AppNavigationProvider>
    </MemoryRouter> });
    expect(view.result.current.workspace.workspaceId).toBe("a");
    act(() => view.result.current.history.remember!({ workspaceId: "a" }));
    act(() => view.result.current.navigate("/code/b"));
    expect(view.result.current.workspace.workspaceId).toBe("b");
    fixture.workspaces = [...fixture.workspaces].reverse();
    act(() => view.result.current.history.back!());
    expect(view.result.current.workspace.workspaceId).toBe("a");
  });

  it("opens only an owned workspace by default, even with a saved Bridge workspace", () => {
    fixture.workspaces = [{ id: "bridge-workspace", isReplica: true }, { id: "local-workspace", isReplica: false }];
    expect(open("/code").result.current.workspaceId).toBe("local-workspace");
  });

  it("keeps Code home empty with only Bridge workspaces and still opens an explicitly selected replica", () => {
    fixture.workspaces = [{ id: "bridge-workspace", isReplica: true }];
    expect(open("/code").result.current.currentWorkspace).toBeNull();
    expect(open("/code/bridge-workspace").result.current.currentWorkspace?.isReplica).toBe(true);
  });
});
