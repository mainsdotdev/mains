// @vitest-environment jsdom

import { configureStore } from "@reduxjs/toolkit";
import { Provider } from "react-redux";
import { MemoryRouter, useLocation } from "react-router-dom";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CHANNELS } from "@mains/contracts/channels";
import type { ChatSection } from "@mains/contracts/chat-sections";
import { setTransport, resetTransport } from "@/lib/transport";
import type { Project, RecentRun, Workspace } from "@/lib/redux/api";
import { baseApi } from "@/lib/redux/api/baseApi";
import workspaceReducer from "@/lib/redux/slices/workspaceSlice";
import appSettingsReducer from "@/lib/redux/slices/appSettingsSlice";

const state = vi.hoisted(() => ({
  projects: [] as Project[], chats: [] as RecentRun[], sections: [] as ChatSection[], sectionChats: [] as RecentRun[],
  jump: vi.fn(), refetch: vi.fn(), createWorkspace: vi.fn(), toggleChatPin: vi.fn(),
  createSection: vi.fn(), renameSection: vi.fn(), deleteSection: vi.fn(), setChatSection: vi.fn(), fetchNextPage: vi.fn(),
}));
vi.mock("@/lib/redux/api", () => ({
  useListProjectsQuery: () => ({ data: state.projects }),
  useGetAccountQuery: () => ({ data: { id: "account" } }),
  useCreateWorkspaceFromSourceMutation: () => [state.createWorkspace, { isLoading: false }],
  useListChatSectionsQuery: () => ({ currentData: state.sections }),
  useListChatSectionChatsInfiniteQuery: ({ sectionId }: { sectionId: string }) => ({
    currentData: { pages: [{ chats: state.sectionChats.filter((chat) => chat.chatSectionId === sectionId) }] },
    isFetching: false, hasNextPage: true, fetchNextPage: state.fetchNextPage }),
  useCreateChatSectionMutation: () => [state.createSection],
  useRenameChatSectionMutation: () => [state.renameSection],
  useDeleteChatSectionMutation: () => [state.deleteSection, { isLoading: false }],
  useSetChatSectionMutation: () => [state.setChatSection],
}));
vi.mock("./use-recent-chats", () => ({ useRecentChats: () => ({ data: state.chats, isLoading: false, isFetching: false, refetch: state.refetch }) }));
vi.mock("@/hooks/use-active-space", () => ({ useActiveSpace: () => ({ activeSpaceId: "codex-space", activeSpace: { id: "codex-space", providerId: "codex" } }) }));
vi.mock("@/features/workspace/hooks/use-jump-to-run", () => ({ useJumpToRun: () => state.jump }));
vi.mock("@/features/workspace/hooks/use-chat-actions", () => ({ useChatActions: () => ({
  renameChat: vi.fn(), toggleChatPin: state.toggleChatPin, archiveChat: vi.fn(), deleteChat: vi.fn(),
}) }));
vi.mock("@/features/bridge/hooks/use-bridge", () => ({ useBridgeStatus: () => ({}) }));
import { DeveloperChatList } from "./developer-chat-list";

const local = { id: "local", projectId: "mains", name: "Local", rootPath: "/repo", metadata: null } as Workspace;
const worktree = { id: "tree", projectId: "mains", name: "Login", rootPath: "/trees/login", metadata: { worktree: { enabled: true } } } as Workspace;
const makeChat = (id: string, title: string, workspaceId: string): RecentRun => ({
  id, title, goal: title, workspaceId, spaceId: "codex-space", providerId: "codex", mode: "developer",
  collectionId: null, status: "succeeded", pinnedAt: null, isArchived: false, updatedAt: Date.now(),
} as RecentRun);
const gitStates = new Map([["local", { workspaceId: "local", branch: "main", pathExists: true }],
  ["tree", { workspaceId: "tree", branch: "codex/login", pathExists: true }]]);
const scrollIntoView = Element.prototype.scrollIntoView;
beforeEach(() => {
  setTransport({ kind: "test", invoke: vi.fn(), status: () => "connected", onStatusChange: () => () => {}, subscribe: () => () => {} });
  state.projects = [{ id: "mains", name: "mains", rootPath: "/repo", icon: null, sortOrder: 0, isArchived: false } as Project];
  state.chats = [makeChat("review", "Review changes", "local"), makeChat("fix", "Fix login", "tree")];
  state.sections = [];
  state.sectionChats = [];
  state.fetchNextPage.mockReset();
  for (const mutation of [state.createSection, state.renameSection, state.deleteSection, state.setChatSection]) {
    mutation.mockReset().mockReturnValue({ unwrap: async () => undefined });
  }
  state.jump.mockReset();
  state.toggleChatPin.mockReset();
  state.createWorkspace.mockReset().mockReturnValue({ unwrap: async () => ({ ...worktree, id: "created-tree" }) });
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal("requestAnimationFrame", () => 1);
  vi.stubGlobal("cancelAnimationFrame", () => {});
});
afterEach(() => {
  cleanup();
  resetTransport();
  Element.prototype.scrollIntoView = scrollIntoView;
  vi.unstubAllGlobals();
});

function setup(searchQuery = "") {
  const store = configureStore({ reducer: { workspace: workspaceReducer, appSettings: appSettingsReducer,
    backends: () => ({ activeBackendId: null }), [baseApi.reducerPath]: baseApi.reducer },
    middleware: (getDefaultMiddleware) => getDefaultMiddleware().concat(baseApi.middleware) });
  function Location() {
    const location = useLocation();
    return <output aria-label="Location">{location.pathname}{location.search}</output>;
  }
  const onAddProject = vi.fn();
  const view = (workspaces: Workspace[]) => <Provider store={store}><MemoryRouter initialEntries={["/code/local"]}>
    <DeveloperChatList workspaces={workspaces} gitStateByWorkspaceId={gitStates} searchQuery={searchQuery}
      onAddProject={onAddProject} pendingClones={[]} onCancelClone={vi.fn()} onRetryClone={vi.fn()} onDismissClone={vi.fn()} />
    <Location />
  </MemoryRouter></Provider>;
  const { rerender } = render(view([local, worktree]));
  return { store, onAddProject, updateWorkspaces: (workspaces: Workspace[]) => rerender(view(workspaces)) };
}

describe("developer project chat sidebar", () => {
  it("offers Add project before the sidebar view control", () => {
    const { onAddProject } = setup();
    const addProject = screen.getByRole("button", { name: "Add project" });
    const sidebarView = screen.getByRole("button", { name: "Sidebar view" });
    expect(addProject.compareDocumentPosition(sidebarView) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    fireEvent.click(addProject);
    expect(onAddProject).toHaveBeenCalledOnce();
  });

  it("shows section members once and opens an older chat in its own workspace", () => {
    const section = { id: "fixes", name: "Fixes" };
    state.sections = [section];
    const pinned = { ...state.chats[0], chatSectionId: section.id, pinnedAt: Date.now() };
    const grouped = { ...state.chats[1], chatSectionId: section.id };
    const older = { ...makeChat("older", "Older fix", "local"), chatSectionId: section.id };
    state.chats = [pinned, grouped];
    state.sectionChats = [pinned, grouped, older];
    const { updateWorkspaces } = setup();
    const heading = screen.getByRole("button", { name: "Fixes" });
    const contents = within(document.getElementById(heading.getAttribute("aria-controls")!)!);
    expect(contents.queryByRole("button", { name: /^Review changes/ })).toBeNull();
    expect(screen.getAllByRole("button", { name: /^Fix login/ })).toHaveLength(1);
    fireEvent.click(contents.getByRole("button", { name: /^Older fix/ }));
    expect(state.jump).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: "older", workspaceId: "local" }));
    fireEvent.click(contents.getByRole("button", { name: "Show more" }));
    expect(state.fetchNextPage).toHaveBeenCalledOnce();

    state.chats = [{ ...pinned, pinnedAt: null }, grouped];
    updateWorkspaces([local, worktree]);
    expect(contents.getByRole("button", { name: /^Review changes/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Pinned" })).toBeNull();
  });

  it("creates and assigns a section from the chat submenu", async () => {
    setup();
    const row = screen.getByRole("button", { name: /^Review changes/ });
    fireEvent.click(within(row).getByRole("button", { name: "Chat options" }));
    fireEvent.keyDown(screen.getByRole("menuitem", { name: "Section" }), { key: "ArrowRight" });
    expect(within(screen.getByRole("menu", { name: "Section" })).queryByRole("separator")).toBeNull();
    fireEvent.click(await screen.findByRole("menuitem", { name: "New section…" }));
    const dialog = screen.getByRole("dialog", { name: "New section" });
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Section name" }), { target: { value: "Features" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Create section" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "New section" })).toBeNull());
    expect(state.createSection).toHaveBeenCalledExactlyOnceWith({ accountId: "account", runId: "review", name: "Features" });
  });

  it("places removal after the section choices and separates creation below it", () => {
    state.sections = [{ id: "features", name: "Features" }, { id: "fixes", name: "Fixes" }];
    state.chats[0].chatSectionId = "fixes";
    state.sectionChats = [state.chats[0]];
    setup();
    const row = screen.getByRole("button", { name: /^Review changes/ });
    fireEvent.click(within(row).getByRole("button", { name: "Chat options" }));
    fireEvent.keyDown(screen.getByRole("menuitem", { name: "Section" }), { key: "ArrowRight" });

    const menu = screen.getByRole("menu", { name: "Section" });
    const items = within(menu);
    const remove = items.getByRole("menuitem", { name: "Remove from Fixes" });
    expect([...menu.children]).toEqual([
      items.getByRole("menuitemradio", { name: "Features", checked: false }),
      items.getByRole("menuitemradio", { name: "Fixes", checked: true }),
      remove,
      items.getByRole("separator"),
      items.getByRole("menuitem", { name: "New section…" }),
    ]);
    fireEvent.click(remove);
    expect(state.setChatSection).toHaveBeenCalledExactlyOnceWith({ accountId: "account", runId: "review", sectionId: null });
  });

  it("shows a pinned chat once above the projects and returns it to its project when unpinned", () => {
    state.chats[0].pinnedAt = Date.now();
    const { updateWorkspaces } = setup();
    const header = screen.getByRole("button", { name: "Pinned" });
    const pinned = document.getElementById(header.getAttribute("aria-controls")!)!;
    const row = within(pinned).getByRole("button", { name: /^Review changes/ });
    const group = screen.getByText("mains").parentElement!.parentElement!;
    expect(within(group).queryByRole("button", { name: /^Review changes/ })).toBeNull();
    fireEvent.click(row);
    expect(state.jump).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: "review", workspaceId: "local" }));
    fireEvent.click(within(row).getByRole("button", { name: "Unpin chat" }));
    expect(state.toggleChatPin).toHaveBeenCalledExactlyOnceWith(state.chats[0]);

    state.chats = [{ ...state.chats[0], pinnedAt: null }, state.chats[1]];
    updateWorkspaces([local, worktree]);
    expect(within(group).getByRole("button", { name: /^Review changes/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Pinned" })).toBeNull();
  });

  it("renders chat titles directly under the project, marks worktrees, and opens the owning chat", () => {
    setup();
    const group = screen.getByText("mains").parentElement!.parentElement!;
    expect(within(group).getByRole("button", { name: /^Review changes/ })).toBeTruthy();
    const fix = within(group).getByRole("button", { name: /^Fix login/ });
    expect(within(fix).getByRole("img", { name: "Worktree: codex/login" })).toBeTruthy();
    expect(screen.queryByText("Local")).toBeNull();
    fireEvent.click(fix);
    expect(state.jump).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: "fix", workspaceId: "tree" }));
    expect(screen.queryByRole("button", { name: "Workspace chats" })).toBeNull();
  });

  it("shows five chats initially and reveals older project chats with Show more", () => {
    state.chats = Array.from({ length: 6 }, (_, index) => makeChat(`chat-${index}`, `Chat ${index}`, "local"));
    setup();
    expect(screen.queryByRole("button", { name: /^Chat 5/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show more" }));
    expect(screen.getByRole("button", { name: /^Chat 5/ })).toBeTruthy();
  });

  it("removes an archived workspace's chats instead of moving them to Recents, and restores them with the workspace", () => {
    const { updateWorkspaces } = setup();
    expect(screen.getByRole("button", { name: /^Fix login/ })).toBeTruthy();

    updateWorkspaces([local]);
    expect(screen.queryByRole("button", { name: /^Fix login/ })).toBeNull();
    expect(screen.queryByText("Recents")).toBeNull();
    expect(screen.getByRole("button", { name: /^Review changes/ })).toBeTruthy();

    updateWorkspaces([local, worktree]);
    expect(screen.getByRole("button", { name: /^Fix login/ })).toBeTruthy();
  });

  it("starts a new conversation in the project's existing checkout", () => {
    const { store } = setup();
    fireEvent.click(screen.getByRole("button", { name: "New chat in mains" }));
    expect(store.getState().workspace.activeWorkspaceId).toBe("local");
    expect(store.getState().workspace.activeTab).toBe("new-run");
    expect(screen.getByRole("status", { name: "Location" }).textContent).toBe("/code/local");
  });

  it("selects the target model and effort and recovers the new chat in the same worktree", async () => {
    let starts = 0;
    const invoke = vi.fn().mockImplementation(async (channel: string) => {
      if (channel === CHANNELS.runs.previewHandoff) return { success: true, data: {
        sourceTitle: "Fix login", workspaceName: "Login", branch: "codex/login",
        revision: "revision",
        targets: [{ providerId: "opencode", spaceId: "opencode-space", model: null }],
      } };
      if (channel === CHANNELS.providers.getModels) return { success: true, data: [
        { id: "opencode/first", displayName: "First" },
        { id: "opencode/second", displayName: "Second", supportedEffortLevels: ["low", "medium", "high", "xhigh", "max"] },
      ] };
      if (++starts === 1) throw new Error("The socket closed before replying");
      return { success: true, data: { runId: "new-chat", workspaceId: "tree", providerId: "opencode", spaceId: "opencode-space" } };
    });
    setTransport({ kind: "test", invoke, status: () => "connected", onStatusChange: () => () => {}, subscribe: () => () => {} });
    setup();
    const row = screen.getByRole("button", { name: /^Fix login/ });
    fireEvent.click(within(row).getByRole("button", { name: "Chat options" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Handoff" }));
    const target = await screen.findByRole("button", { name: "Target agent" });
    expect(screen.queryByRole("textbox", { name: "Context to send" })).toBeNull();
    expect(invoke).toHaveBeenCalledExactlyOnceWith(CHANNELS.runs.previewHandoff, ["fix"]);
    expect(target.textContent).toContain("Choose an agent");
    fireEvent.click(target);
    fireEvent.click(screen.getByRole("option", { name: "OpenCode" }));
    const model = screen.getByRole("button", { name: "Model" });
    await waitFor(() => expect((model as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(model);
    fireEvent.click(screen.getByRole("option", { name: /Second/i }));
    fireEvent.click(screen.getByRole("button", { name: "Effort" }));
    expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual(["Low", "Medium", "High", "Extra High", "Max"]);
    fireEvent.click(screen.getByRole("option", { name: "High" }));
    expect(screen.getByRole("textbox", { name: "Next instruction (optional)" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Continue in new chat" }));
    const check = await screen.findByRole("button", { name: "Check handoff" });
    expect(state.jump).not.toHaveBeenCalled();
    const firstStart = invoke.mock.calls.at(-1);
    fireEvent.click(check);
    await waitFor(() => expect(state.jump).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      id: "new-chat", workspaceId: "tree", providerId: "opencode", mode: "developer",
    })));
    expect(invoke).toHaveBeenLastCalledWith(CHANNELS.runs.startHandoff, [expect.objectContaining({
      sourceRunId: "fix", targetSpaceId: "opencode-space", revision: "revision",
      model: "opencode/second", effort: "high",
    })]);
    expect(invoke.mock.calls.at(-1)?.[1][0]).not.toHaveProperty("context");
    expect(invoke.mock.calls.at(-1)?.[1][0]).not.toHaveProperty("message");
    expect(invoke.mock.calls.at(-1)).toEqual(firstStart);
  });

  it("places project options before New chat and opens the project's settings without collapsing it", () => {
    setup();
    const header = screen.getByText("mains").parentElement!;
    const options = screen.getByRole("button", { name: "Project options" });
    expect(within(header).getAllByRole("button")).toEqual([
      options, screen.getByRole("button", { name: "New chat in mains" }),
    ]);
    fireEvent.click(options);
    expect(header.getAttribute("aria-expanded")).toBe("true");
    expect(options.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByRole("menuitem", { name: "New worktree" })).toBeTruthy();
    fireEvent.click(screen.getByRole("menuitem", { name: "Project settings" }));
    expect(screen.getByRole("status", { name: "Location" }).textContent).toBe("/settings?section=projects&kind=code&id=mains");
    expect(screen.queryByRole("menu", { name: "Project actions" })).toBeNull();
  });

  it("creates and opens a worktree for the selected project", async () => {
    setup();
    fireEvent.click(screen.getByRole("button", { name: "Project options" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "New worktree" }));
    expect(state.createWorkspace).toHaveBeenCalledExactlyOnceWith({
      accountId: "account", source: { kind: "worktree", projectId: "mains" },
    });
    await waitFor(() => expect(screen.getByRole("status", { name: "Location" }).textContent).toBe("/code/created-tree"));
  });

  it("keeps local project options available when there is no local checkout for a new chat", () => {
    const { updateWorkspaces } = setup();
    updateWorkspaces([{ ...local, isReplica: true }]);
    expect(screen.queryByRole("button", { name: "New chat in mains" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Project options" }));
    expect(screen.getByRole("menuitem", { name: "Project settings" })).toBeTruthy();
  });

  it("keeps the original workspace view accessible from the sidebar menu", () => {
    const { store } = setup();
    fireEvent.click(screen.getByRole("button", { name: "Sidebar view" }));
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Chats by project" }));
    expect(store.getState().appSettings.developerSidebarView).toBe("chats");
    fireEvent.click(screen.getByRole("button", { name: "Sidebar view" }));
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Workspaces" }));
    expect(store.getState().appSettings.developerSidebarView).toBe("workspaces");
  });

  it("filters by chat title while preserving the correct project heading", () => {
    setup("login");
    expect(screen.getByText("mains")).toBeTruthy();
    expect(screen.getByRole("button", { name: /^Fix login/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Review changes/ })).toBeNull();
  });
});
