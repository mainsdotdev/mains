// @vitest-environment jsdom

import { configureStore } from "@reduxjs/toolkit";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Provider } from "react-redux";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MainHeaderProvider, useMainHeader } from "@/hooks/use-main-header";
import type { Run, Workspace } from "@/lib/redux/api";
import workspaceReducer, { setPendingRunId } from "@/lib/redux/slices/workspaceSlice";
import { ReplicaWorkspaceView } from "./replica-workspace-view";

const fixture = vi.hoisted(() => ({ runs: [] as Run[], list: vi.fn(), children: vi.fn(), watch: vi.fn() }));
vi.mock("@/lib/redux/api", () => ({
  useGetRunByIdQuery: (id: string) => ({ currentData: fixture.runs.find((run) => run.id === id) }),
  useListRecentRunsQuery: (args: unknown, options: { skip: boolean }) => {
    if (!options.skip) fixture.children(args);
    return { currentData: options.skip ? undefined : fixture.runs };
  },
  useGetRunsByWorkspaceQuery: (args: unknown, options: { skip: boolean }) => {
    fixture.list(args, options);
    return { currentData: options.skip ? undefined : fixture.runs };
  },
}));
vi.mock("@/hooks/use-active-space", () => ({ useActiveSpace: () => ({ activeSpaceId: "codex-space" }) }));
vi.mock("../hooks/use-bridge", () => ({ useBridgeRun: (id: string, replica: boolean) => { fixture.watch(id, replica); return {}; } }));
vi.mock("@/features/workspace/hooks/use-run-event-refetch", () => ({ useRunEventRefetch: () => {} }));
vi.mock("@/features/workspace/hooks/use-run-history", () => ({
  useRunHistory: () => ({ load: () => {}, runTurns: {}, runEvents: {} }),
}));
vi.mock("@/features/workspace/components/workspace-events", () => ({
  WorkspaceEvents: ({ activeTab }: { activeTab: string }) => <output aria-label="Transcript">{activeTab}</output>,
}));
vi.mock("@/features/workspace/components/todo-summary-bar", () => ({
  TodoSummaryBar: () => null, parseStructuralPlanSnapshot: () => null,
}));

const replica = { id: "source-workspace", name: "Source workspace", isReplica: true, ownerBackendId: "source" } as Workspace;
const chat = (id: string, title: string, mode: Run["mode"]): Run => ({
  id, title, mode, accountId: "account", workspaceId: replica.id, providerId: "codex", isReplica: true, ownerBackendId: "source", status: "succeeded",
} as Run);

function Header() {
  const { header } = useMainHeader();
  return <header aria-label="Main header">{header}</header>;
}

function open(mode: "developer" | "work", initialRun?: Run, historyOnly = false) {
  const store = configureStore({ reducer: {
    workspace: workspaceReducer, backends: () => ({ activeBackendId: null }),
    appSettings: () => ({ sidebarCollapsed: false }),
  } });
  render(<Provider store={store}>
    <MemoryRouter initialEntries={[initialRun ? `/code/runs/${initialRun.id}` : "/code/source-workspace"]}>
      <MainHeaderProvider>
        <Header />
        <Routes><Route path={initialRun ? "/code/runs/:runId" : "/code/:workspaceId"} element={
          <ReplicaWorkspaceView workspace={historyOnly ? { ...replica, isReplica: false } : replica} initialRun={initialRun}
            mode={mode} providerId={historyOnly ? "copilot_cli" : "codex"} variant={historyOnly ? "history" : "codex"} />
        } /></Routes>
      </MainHeaderProvider>
    </MemoryRouter>
  </Provider>);
  return store;
}

afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe("Bridge conversation navigation", () => {
  it("keeps local Copilot history selectable without a remote-control prompt", () => {
    const saved = (id: string) => ({ ...chat(id, id, "developer"), providerId: "copilot_cli", isReplica: false });
    fixture.runs = [chat("other", "Codex", "developer"), saved("one"), saved("two")];
    const store = open("developer", undefined, true);
    expect(screen.getByLabelText("Transcript").textContent).toBe("one");
    expect(screen.getByText(/Copilot history is read-only/)).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
    act(() => { store.dispatch(setPendingRunId("two")); });
    expect(screen.getByLabelText("Transcript").textContent).toBe("two");
  });

  it("follows the sidebar's Code chat selection without rendering a workspace picker", () => {
    fixture.runs = [chat("work", "Work chat", "work"), chat("one", "First Code chat", "developer"), chat("two", "Second Code chat", "developer")];
    const store = open("developer");
    expect(screen.getByRole("banner", { name: "Main header" }).textContent).toBe("First Code chat");
    expect(screen.getByLabelText("Transcript").textContent).toBe("one");
    expect(screen.queryByRole("button", { name: "Workspace conversations" })).toBeNull();

    act(() => { store.dispatch(setPendingRunId("two")); });
    expect(screen.getByLabelText("Transcript").textContent).toBe("two");
    expect(screen.getByRole("banner", { name: "Main header" }).textContent).toBe("Second Code chat");
  });

  it("opens a Work replica without loading a Code workspace list or adding a header tab", () => {
    const work = chat("work", "Work chat", "work");
    fixture.runs = [work, chat("code", "Code chat", "developer")];
    open("work", work);
    expect(fixture.list).toHaveBeenCalledWith(expect.objectContaining({ mode: "work" }), { skip: true });
    expect(screen.getByRole("banner", { name: "Main header" }).textContent).toBe("");
    expect(screen.getByLabelText("Transcript").textContent).toBe("work");
    expect(screen.queryByRole("button", { name: "Workspace conversations" })).toBeNull();
  });

  it("opens only the linked replica stream and returns to the main chat without changing the primary tab", async () => {
    const user = userEvent.setup();
    const main = chat("main", "Synced chat", "developer");
    const side = { ...chat("side", "Explain this", "developer"), sideChatParentId: main.id };
    fixture.runs = [
      side, main,
      { ...side, id: "unrelated", sideChatParentId: "other" },
      { ...side, id: "archived", isArchived: true },
      { ...side, id: "elsewhere", workspaceId: "workspace-2" },
      { ...side, id: "local", isReplica: false },
      { ...side, id: "other-owner", ownerBackendId: "other" },
    ];
    const store = open("developer", main);
    expect(fixture.children).toHaveBeenCalledWith({ accountId: "account", mode: "developer", sideChatParentId: "main" });
    await user.click(screen.getByRole("button", { name: "Side chats (1)" }));
    await user.click(screen.getByRole("menuitem", { name: "Explain this" }));
    expect(screen.getByLabelText("Transcript").textContent).toBe("side");
    expect(fixture.watch).toHaveBeenLastCalledWith("side", true);
    expect(store.getState().workspace.activeTab).toBe("main");
    expect(screen.queryByRole("button", { name: "Chat options" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Back to main chat" }));
    expect(screen.getByLabelText("Transcript").textContent).toBe("main");
    expect(fixture.watch).toHaveBeenLastCalledWith("main", true);
  });

  it("shows the title of a synced project chat without mutation actions", () => {
    const synced = chat("code", "Synced chat", "developer");
    fixture.runs = [synced];
    open("developer", synced);
    expect(screen.getByRole("banner", { name: "Main header" }).textContent).toBe("Synced chat");
    expect(screen.queryByRole("button", { name: "Chat options" })).toBeNull();
  });
});
