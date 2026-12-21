// @vitest-environment jsdom

import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { configureStore } from "@reduxjs/toolkit";
import { Provider } from "react-redux";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BridgeAuthStatus } from "@mains/contracts/bridge-auth";
import type { Collection, RecentRun } from "@/lib/redux/api";
import atlasReducer, { updateAtlasPageChat } from "@/lib/redux/slices/atlasSlice";
import appSettingsReducer, { setChatListSourceVisible, setWorkspaceGroupExpanded } from "@/lib/redux/slices/appSettingsSlice";
import workspaceReducer, { openNewRunTab, setActiveTab, setSelectedCollectionId } from "@/lib/redux/slices/workspaceSlice";
import { SidebarChatList } from "./chat-list";

const mocks = vi.hoisted(() => ({
  runs: [] as RecentRun[],
  collections: [] as Collection[],
  mode: "developer" as "developer" | "work" | "chat",
  bridgeState: "signed-out" as BridgeAuthStatus["state"],
  activeSpaceId: "page-space",
  setActiveSpace: vi.fn(),
  updateSpace: vi.fn(),
}));
vi.mock("@/lib/redux/api", () => ({
  useGetAccountQuery: () => ({ data: { id: "account" } }),
  useListCollectionsQuery: () => ({ data: mocks.collections }),
  useRemoveCollectionMutation: () => [vi.fn()],
  useReorderCollectionsMutation: () => [vi.fn(), { isLoading: false }],
  useSetActiveSpaceMutation: () => [mocks.setActiveSpace],
  useUpdateSpaceMutation: () => [mocks.updateSpace],
}));
vi.mock("@/hooks/use-active-space", () => ({
  useActiveSpace: () => ({
    activeSpaceId: mocks.activeSpaceId,
    activeSpace: { id: mocks.activeSpaceId, providerId: "codex", mode: mocks.mode },
    spaces: [{ id: "page-space", providerId: "codex", mode: "developer" }],
  }),
}));
vi.mock("./use-recent-chats", () => ({
  useRecentChats: () => ({ data: mocks.runs, isLoading: false }),
}));
vi.mock("@/features/workspace/hooks/use-chat-actions", () => ({
  useChatActions: () => ({
    renameChat: vi.fn(), toggleChatPin: vi.fn(), moveChat: vi.fn(),
    archiveChat: vi.fn(), deleteChat: vi.fn(),
  }),
}));
vi.mock("./collection-settings-modal", () => ({ CollectionSettingsModal: () => null }));
vi.mock("@/features/bridge/hooks/use-bridge", () => ({ useBridgeStatus: () => ({ data: undefined }) }));
vi.mock("@/lib/redux/api/bridgeApi", () => ({ useGetBridgeAuthStatusQuery: () => ({ currentData: { state: mocks.bridgeState } }) }));

const run: RecentRun = {
  id: "page-chat", title: "Tokyo Running Guide", goal: "Create a guide",
  accountId: "account", spaceId: "page-space", mode: "work", providerId: "codex",
  configSnapshot: { atlasPageId: "tokyo-page" },
  workspaceId: null, collectionId: null, model: null, status: "succeeded",
  systemPrompt: null, toolPolicySnapshot: null, startedAt: null, endedAt: null,
  lastError: null, sessionId: null, isArchived: false, pinnedAt: null,
  createdAt: 1, updatedAt: 1,
};
const ownerKey = '["remote","account"]';
function Location() {
  return <output data-testid="location">{useLocation().pathname}</output>;
}
function setup(path = "/code/runs/other-chat") {
  const store = configureStore({ reducer: {
    atlas: atlasReducer,
    workspace: workspaceReducer,
    appSettings: appSettingsReducer,
    backends: () => ({ activeBackendId: "remote" }),
  } });
  const view = () => <Provider store={store}><MemoryRouter initialEntries={[path]}>
    <SidebarChatList searchQuery="" onNewChatInCollection={vi.fn()} onCreateCollection={vi.fn()} />
    <Location />
  </MemoryRouter></Provider>;
  const { rerender } = render(view());
  return { store, user: userEvent.setup(), refresh: () => rerender(view()) };
}
beforeEach(() => {
  mocks.runs = [run];
  mocks.collections = [];
  mocks.mode = "developer";
  mocks.bridgeState = "signed-out";
  mocks.activeSpaceId = "page-space";
  mocks.setActiveSpace.mockReset().mockReturnValue({ unwrap: () => Promise.resolve() });
  mocks.updateSpace.mockReset().mockReturnValue({ unwrap: () => Promise.resolve() });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it.each([
  ["work", null],
  ["work", "project"],
  ["chat", null],
  ["chat", "project"],
] as const)("shows a %s draft in its destination (%s) until its run is selected", (mode, collectionId) => {
  mocks.mode = mode;
  mocks.runs = [];
  mocks.collections = collectionId ? [{ id: collectionId, name: "Research", accountId: "account", icon: null, isArchived: false,
    sortOrder: 0, createdAt: new Date(0), updatedAt: new Date(0) }] : [];
  const { store, refresh } = setup("/code");
  const groupKey = collectionId ? "collection-project" : "recents";
  act(() => {
    store.dispatch(setWorkspaceGroupExpanded({ groupKey, expanded: false }));
    store.dispatch(setSelectedCollectionId(collectionId));
    store.dispatch(openNewRunTab());
  });

  const group = screen.getByRole("button", { name: collectionId ? "Research" : "Recents" });
  const contents = within(document.getElementById(group.getAttribute("aria-controls")!)!);
  expect(group.getAttribute("aria-expanded")).toBe("true");
  expect(contents.getByRole("button", { name: "New chat draft" }).getAttribute("aria-current")).toBe("page");
  expect(contents.queryByText("No chats")).toBeNull();

  mocks.runs = [{ ...run, mode, collectionId }];
  act(() => store.dispatch(setActiveTab(run.id)));
  refresh();
  expect(contents.queryByRole("button", { name: "New chat draft" })).toBeNull();
  expect(contents.getByText(run.title!)).toBeTruthy();
});

it.each(["work", "chat"] as const)("hides the %s source filter and shows local chats when signing out of Bridge", async (mode) => {
  mocks.bridgeState = "ready";
  mocks.runs = [{ ...run, mode }, { ...run, mode, id: "replica", title: "Synced chat", isReplica: true }];
  const { store, user, refresh } = setup();
  act(() => store.dispatch(setChatListSourceVisible({ source: "local", visible: false })));
  expect(screen.queryByText(run.title!)).toBeNull();
  expect(screen.getByText("Synced chat")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Filter chats" }));
  expect(screen.getByRole("menu", { name: "Chat filters" })).toBeTruthy();

  mocks.bridgeState = "signed-out";
  refresh();
  expect(screen.queryByRole("button", { name: "Filter chats" })).toBeNull();
  expect(screen.queryByRole("menu", { name: "Chat filters" })).toBeNull();
  expect(screen.getByText(run.title!)).toBeTruthy();
  expect(screen.queryByText("Synced chat")).toBeNull();
  expect(store.getState().appSettings.chatListSources).toEqual({ local: false, bridge: true });
});

describe("sidebar chat Page navigation", () => {
  it("opens the Page with this chat selected, preserves its draft, and keeps the title's chat navigation", async () => {
    mocks.runs = [run, { ...run, id: "ordinary-chat", title: "Ordinary chat", configSnapshot: null }];
    const { store, user } = setup();
    act(() => store.dispatch(updateAtlasPageChat({ ownerKey, id: "tokyo-page",
      patch: { runId: "another-chat", spaceId: "page-space", draft: "Keep this Page draft", mode: "icon" } })));
    const row = screen.getByText(run.title!).closest('[role="button"]') as HTMLElement;
    await user.click(within(row).getByRole("button", { name: "Open page" }));
    expect(screen.getByTestId("location").textContent).toBe("/atlas/tokyo-page");
    expect(store.getState().atlas.byOwner[ownerKey].chats["tokyo-page"]).toEqual({
      runId: run.id, spaceId: run.spaceId, draft: "Keep this Page draft", mode: "details",
    });
    expect(store.getState().atlas.byOwner['["local","account"]']).toBeUndefined();
    expect(store.getState().workspace.pendingRunId).toBeNull();
    expect(mocks.setActiveSpace).not.toHaveBeenCalled();
    const ordinaryRow = screen.getByText("Ordinary chat").closest('[role="button"]') as HTMLElement;
    expect(within(ordinaryRow).queryByRole("button", { name: "Open page" })).toBeNull();

    const icon = within(row).getByRole("button", { name: "Open page" });
    icon.focus();
    await user.keyboard("{Enter}");
    expect(store.getState().workspace.pendingRunId).toBeNull();
    await user.click(screen.getByText(run.title!));
    await waitFor(() => expect(screen.getByTestId("location").textContent).toBe(`/code/runs/${run.id}`));
    expect(store.getState().workspace.pendingRunId).toBe(run.id);
  });

  it("opens a chat in another mode from its Page without writing to the Space", async () => {
    const { store, user } = setup();
    await user.click(screen.getByRole("button", { name: "Open page" }));
    await user.click(screen.getByText(run.title!));
    await waitFor(() => expect(screen.getByTestId("location").textContent).toBe(`/code/runs/${run.id}`));
    expect(mocks.updateSpace).not.toHaveBeenCalled();
    expect(store.getState().workspace.pendingRunId).toBe(run.id);
  });

  it("opens the linked chat in Atlas without changing the workspace Space", async () => {
    mocks.activeSpaceId = "other-space";
    const { store, user } = setup();
    await user.click(screen.getByRole("button", { name: "Open page" }));
    await waitFor(() => expect(screen.getByTestId("location").textContent).toBe("/atlas/tokyo-page"));
    expect(store.getState().atlas.byOwner[ownerKey].chats["tokyo-page"]).toMatchObject({
      runId: run.id, spaceId: "page-space", mode: "details",
    });
    expect(mocks.setActiveSpace).not.toHaveBeenCalled();
    expect(mocks.updateSpace).not.toHaveBeenCalled();
    expect(store.getState().workspace.pendingRunId).toBeNull();
  });
});
