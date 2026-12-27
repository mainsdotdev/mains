// @vitest-environment jsdom

import { configureStore } from "@reduxjs/toolkit";
import { Provider } from "react-redux";
import { MemoryRouter, useLocation } from "react-router-dom";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BridgeAuthStatus } from "@mains/contracts/bridge-auth";
import type { ChatSection } from "@mains/contracts/chat-sections";
import { CHANNELS } from "@mains/contracts/channels";
import * as nativeImages from "@/lib/native-control-image";
import * as platform from "@/lib/platform";
import { setTransport, resetTransport } from "@/lib/transport";
import type { Project, RecentRun, Workspace } from "@/lib/redux/api";
import { baseApi } from "@/lib/redux/api/baseApi";
import workspaceReducer, { setActiveTab } from "@/lib/redux/slices/workspaceSlice";
import appSettingsReducer, { setWorkspaceListSourceVisible } from "@/lib/redux/slices/appSettingsSlice";

const state = vi.hoisted(() => ({
  projects: [] as Project[], chats: [] as RecentRun[], sections: [] as ChatSection[], sectionChats: [] as RecentRun[],
  bridgeAuth: undefined as Pick<BridgeAuthStatus, "state" | "logoutPending"> | undefined,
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
vi.mock("@/hooks/use-active-space", () => ({ useActiveSpace: () => ({ activeSpace: { id: "codex-space", providerId: "codex", mode: "developer" } }) }));
vi.mock("@/features/workspace/hooks/use-jump-to-run", () => ({ useJumpToRun: () => state.jump }));
vi.mock("@/features/workspace/hooks/use-chat-actions", () => ({ useChatActions: () => ({
  renameChat: vi.fn(), toggleChatPin: state.toggleChatPin, archiveChat: vi.fn(), deleteChat: vi.fn(),
}) }));
vi.mock("@/features/bridge/hooks/use-bridge", () => ({ useBridgeStatus: () => ({}) }));
vi.mock("@/lib/redux/api/bridgeApi", () => ({ useGetBridgeAuthStatusQuery: () => ({ currentData: state.bridgeAuth }) }));
import { SidebarContent } from "./sidebar-content";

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
  state.bridgeAuth = { state: "signed-out" };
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
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function setup(searchQuery = "", workspaceStates = gitStates) {
  const store = configureStore({ reducer: { workspace: workspaceReducer, appSettings: appSettingsReducer,
    backends: () => ({ activeBackendId: null }), [baseApi.reducerPath]: baseApi.reducer },
    middleware: (getDefaultMiddleware) => getDefaultMiddleware().concat(baseApi.middleware) });
  function Location() {
    const location = useLocation();
    return <output aria-label="Location">{location.pathname}{location.search}</output>;
  }
  const onAddProject = vi.fn();
  const view = (workspaces: Workspace[]) => <Provider store={store}><MemoryRouter initialEntries={["/code/local"]}>
    <SidebarContent isLoadingWorkspaces={false} onNewChatInCollection={vi.fn()} onCreateCollection={vi.fn()}
      workspaces={workspaces} gitStateByWorkspaceId={workspaceStates} searchQuery={searchQuery}
      onAddProject={onAddProject} pendingClones={[]} onCancelClone={vi.fn()} onRetryClone={vi.fn()} onDismissClone={vi.fn()} />
    <Location />
  </MemoryRouter></Provider>;
  const { rerender } = render(view([local, worktree]));
  return { store, onAddProject, updateWorkspaces: (workspaces: Workspace[]) => rerender(view(workspaces)) };
}

function installWorkspaceApps(kind = "ipc") {
  const invoke = vi.fn().mockResolvedValue({ success: true, data: [
    { id: "finder", name: "Finder", icon: null },
    { id: "cursor", name: "Cursor", icon: "mains-appicon://icon/cursor.png" },
  ] });
  setTransport({ kind, invoke, status: () => "connected", onStatusChange: () => () => {}, subscribe: () => () => {} });
  return invoke;
}

describe("developer project chat sidebar", () => {
  it("opens the selected chat's worktree from the first macOS menu without switching chats", async () => {
    const invoke = installWorkspaceApps();
    vi.spyOn(platform, "useCapabilities").mockReturnValue({ ...platform.capabilities, macWindowChrome: true });
    vi.spyOn(nativeImages, "nativeAppIconPng").mockResolvedValue("cursor-png");
    const openInApp = vi.fn();
    const showDropdown = vi.fn().mockResolvedValue({ success: true, data: 4 });
    vi.stubGlobal("api", { app: { showDropdown }, shell: { openInApp } });
    setup();
    expect(invoke).not.toHaveBeenCalledWith(CHANNELS.shell.getInstalledApps, []);
    const row = screen.getByRole("button", { name: /^Fix login/ });
    fireEvent.click(within(row).getByRole("button", { name: "Chat options" }));

    await waitFor(() => expect(showDropdown).toHaveBeenCalledOnce());
    expect(showDropdown.mock.calls[0][0].items).toContainEqual(expect.objectContaining({
      label: "Open with", submenu: [
        expect.objectContaining({ label: "Finder", choice: 3 }),
        expect.objectContaining({ label: "Cursor", iconPng: "cursor-png", choice: 4 }),
      ],
    }));
    expect(openInApp).toHaveBeenCalledExactlyOnceWith("cursor", worktree.rootPath);
    expect(state.jump).not.toHaveBeenCalled();
  });

  it("shares app discovery between chats and opens the pinned checkout in Finder", async () => {
    const invoke = installWorkspaceApps();
    const openPath = vi.fn();
    vi.stubGlobal("api", { shell: { openPath } });
    state.chats[0].pinnedAt = Date.now();
    setup();
    fireEvent.mouseEnter(screen.getByRole("button", { name: /^Fix login/ }));
    expect(invoke).toHaveBeenCalledWith(CHANNELS.shell.getInstalledApps, []);
    const row = screen.getByRole("button", { name: /^Review changes/ });
    fireEvent.click(within(row).getByRole("button", { name: "Chat options" }));
    fireEvent.keyDown(screen.getByRole("menuitem", { name: "Open with" }), { key: "ArrowRight" });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Finder" }));
    expect(openPath).toHaveBeenCalledExactlyOnceWith(local.rootPath);
    expect(invoke.mock.calls.filter(([channel]) => channel === CHANNELS.shell.getInstalledApps)).toHaveLength(1);
    expect(screen.queryByRole("menu", { name: "Chat actions" })).toBeNull();
  });

  it.each(["missing", "remote"])("skips local apps for a %s workspace", (source) => {
    const invoke = installWorkspaceApps(source === "remote" ? "ws" : "ipc");
    const states = new Map(gitStates);
    if (source === "missing") states.set("tree", { ...gitStates.get("tree")!, pathExists: false });
    setup("", states);
    const row = screen.getByRole("button", { name: /^Fix login/ });
    fireEvent.click(within(row).getByRole("button", { name: "Chat options" }));
    expect(screen.getByRole("menuitem", { name: "Rename" })).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: "Open with" })).toBeNull();
    expect(invoke).not.toHaveBeenCalledWith(CHANNELS.shell.getInstalledApps, []);
  });

  it("uses macOS menus for project actions, sections and checked sources", async () => {
    vi.spyOn(platform, "useCapabilities").mockReturnValue({ ...platform.capabilities, macWindowChrome: true });
    const showDropdown = vi.fn()
      .mockResolvedValueOnce({ success: true, data: null })
      .mockResolvedValueOnce({ success: true, data: 1 })
      .mockResolvedValueOnce({ success: true, data: 0 });
    vi.stubGlobal("api", { app: { showDropdown } });
    state.sections = [{ id: "features", name: "Features" }];
    state.bridgeAuth = { state: "ready" };
    const { store } = setup();

    const click = async (name: string) => {
      await act(async () => { fireEvent.click(screen.getByRole("button", { name })); });
      expect(screen.queryByRole("menu")).toBeNull();
      return showDropdown.mock.calls.at(-1)![0].items;
    };
    expect(await click("Options for Features")).toMatchObject([
      { label: "Rename section", symbol: "pencil" }, { label: "Delete section", symbol: "trash" },
    ]);
    expect(await click("Filter chats")).toMatchObject([{ label: "Sources", submenu: [
      { label: "Local", selected: true }, { label: "Bridge", selected: true },
    ] }]);
    expect(store.getState().appSettings.workspaceListSources).toEqual({ local: true, bridge: false });
    expect(await click("Project options")).toMatchObject([
      { label: "Project settings", symbol: "gearshape" }, { label: "New worktree", symbol: "plus" },
    ]);
    expect(screen.getByRole("status", { name: "Location" }).textContent).toBe("/settings?section=projects&kind=code&id=mains");
  });

  it("offers Add project before the chat filter", () => {
    state.bridgeAuth = { state: "ready" };
    const { onAddProject } = setup();
    const addProject = screen.getByRole("button", { name: "Add project" });
    const filterButton = screen.getByRole("button", { name: "Filter chats" });
    expect(addProject.compareDocumentPosition(filterButton) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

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

  it("shows the draft first in its checkout's project and removes it when the chat starts", () => {
    const { store, updateWorkspaces } = setup();
    const project = screen.getByRole("button", { name: "mains" });
    const contents = within(document.getElementById(project.getAttribute("aria-controls")!)!);
    expect(contents.queryByRole("button", { name: "New chat draft" })).toBeNull();
    fireEvent.click(project);
    expect(project.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(screen.getByRole("button", { name: "New chat in mains" }));
    expect(store.getState().workspace.activeWorkspaceId).toBe("local");
    expect(store.getState().workspace.activeTab).toBe("new-run");
    expect(screen.getByRole("status", { name: "Location" }).textContent).toBe("/code/local");
    expect(project.getAttribute("aria-expanded")).toBe("true");
    const draft = contents.getByRole("button", { name: "New chat draft" });
    expect(draft.getAttribute("aria-current")).toBe("page");
    expect(contents.getAllByRole("button")[0]).toBe(draft);

    state.chats = [makeChat("submitted", "First message", "local"), ...state.chats];
    act(() => store.dispatch(setActiveTab("submitted")));
    updateWorkspaces([local, worktree]);
    expect(contents.queryByRole("button", { name: "New chat draft" })).toBeNull();
    expect(contents.getByRole("button", { name: /^First message/ })).toBeTruthy();
  });

  it("leaves provider handoff to the composer when opening chat options", () => {
    setup();
    const row = screen.getByRole("button", { name: /^Fix login/ });
    fireEvent.click(within(row).getByRole("button", { name: "Chat options" }));
    const menu = within(screen.getByRole("menu", { name: "Chat actions" }));
    expect(menu.queryByRole("menuitem", { name: "Handoff" })).toBeNull();
    expect(menu.getByRole("menuitem", { name: "Section" })).toBeTruthy();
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
    state.bridgeAuth = { state: "ready" };
    const { updateWorkspaces } = setup();
    updateWorkspaces([{ ...local, isReplica: true }]);
    expect(screen.queryByRole("button", { name: "New chat in mains" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Project options" }));
    expect(screen.getByRole("menuitem", { name: "Project settings" })).toBeTruthy();
  });

  it("always groups Code chats by project and offers only source filtering", () => {
    state.bridgeAuth = { state: "ready" };
    const { store } = setup();
    expect(screen.getByText("Projects")).toBeTruthy();
    expect(screen.getByRole("button", { name: /^Fix login/ })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Filter chats" }));
    const menu = screen.getByRole("menu", { name: "Chat filters" });
    expect(menu.textContent).toBe("Sources");
    expect(within(menu).queryByRole("separator")).toBeNull();
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Sources" }));
    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "Bridge" }));
    expect(store.getState().appSettings.workspaceListSources).toEqual({ local: true, bridge: false });
    expect(screen.getByRole("menuitemcheckbox", { name: "Local" }).getAttribute("aria-checked")).toBe("true");
  });

  it("shows local Code chats when Bridge is unavailable and restores the saved filters when ready", () => {
    const { store, updateWorkspaces } = setup();
    const workspaces = [local, worktree];
    act(() => store.dispatch(setWorkspaceListSourceVisible({ source: "local", visible: false })));
    for (const auth of [undefined, { state: "signed-out" }, { state: "needs-approval" }, { state: "ready", logoutPending: true }] as const) {
      state.bridgeAuth = auth;
      updateWorkspaces(workspaces);
      expect(screen.queryByRole("button", { name: "Filter chats" })).toBeNull();
      expect(screen.getByRole("button", { name: /^Review changes/ })).toBeTruthy();
      expect(screen.getByRole("button", { name: "Add project" })).toBeTruthy();
    }
    state.bridgeAuth = { state: "ready" };
    updateWorkspaces(workspaces);
    expect(screen.getByRole("button", { name: "Filter chats" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Review changes/ })).toBeNull();
    expect(store.getState().appSettings.workspaceListSources).toEqual({ local: false, bridge: true });
  });

  it("filters by chat title while preserving the correct project heading", () => {
    setup("login");
    expect(screen.getByText("mains")).toBeTruthy();
    expect(screen.getByRole("button", { name: /^Fix login/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Review changes/ })).toBeNull();
  });
});
