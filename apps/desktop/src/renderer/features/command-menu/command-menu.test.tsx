// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { configureStore } from "@reduxjs/toolkit";
import { renderToStaticMarkup } from "react-dom/server";
import { Provider } from "react-redux";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { GlobalSearchResult } from "@mains/contracts/search";
import appSettings, { setSidebarCollapsed } from "@/lib/redux/slices/appSettingsSlice";
import commandMenuPins from "@/lib/redux/slices/commandMenuPinsSlice";
import workspaceReducer from "@/lib/redux/slices/workspaceSlice";
import { AssistantSteps, Bash, Chat, Clipboard, Clone, Codex, Settings, SidebarClose } from "@/components/ui/icons";
import { Bag, Bell, Clock, Code, Globe } from "@/components/ui/icons/space";
import type { IconComponent } from "@/lib/icon-registry";
import { ClosedProjectFolder } from "@/components/layout/sidebar/project-icon";
import { TerminalActionsContext } from "@/components/layout/split/terminal-actions";
import { SETTINGS_NAV_GROUPS } from "@/features/settings/settings-sections";
import { resetTransport, setTransport } from "@/lib/transport";
import type { NativeCommandMenuEvent, NativeCommandMenuRequest } from "../../../shared/native-command-menu";
import { setCommandMenuOpen } from "./command-menu-bridge";
import { CommandMenu } from "./command-menu";

const { hits, draft, loadAtlas, pageAddition, recentRuns, live, projects, collections, activeSpace } = vi.hoisted(() => {
  const hoursAgo = (hours: number) => Date.now() - hours * 3_600_000;
  const base = { title: "Weekly review", subtitle: null, snippet: null, updatedAt: 0 };
  return {
    hits: [
      { ...base, id: "page-1", kind: "atlas", atlasKind: "page" },
      { ...base, id: "mate-1", kind: "mate" },
      { ...base, id: "book-1", kind: "playbook" },
      {
        ...base, id: "run-1", kind: "run", title: "Repository chat", snippet: "Weekly review",
        workspaceId: "workspace-1", runId: "run-1", collectionId: null, spaceId: "space-1",
        providerId: "codex", mode: "developer", path: null,
      },
    ] satisfies GlobalSearchResult[],
    draft: { accountId: "account-1", liveAtlasPages: true, acceptsFiles: true, add: vi.fn() },
    loadAtlas: vi.fn().mockResolvedValue({ item: { id: "page-1", kind: "page", title: base.title } }),
    pageAddition: { kind: "page", page: { pageId: "page-1", title: base.title } },
    activeSpace: { id: "space-1", mode: "developer", providerId: "codex" },
    projects: [
      { id: "alerts", name: "Alerts", rootPath: "/sample/alerts", icon: "icon:bell|violet" },
      { id: "garden", name: "Garden", rootPath: "/sample/garden", icon: "emoji:🌱" },
      { id: "home", name: "Home", rootPath: "/sample/home", icon: null },
    ],
    collections: [{ id: "collection-1", name: "Release plans" }],
    live: { requests: [] as unknown[], active: [] as unknown[] },
    recentRuns: [
      { id: "run-1", title: "Repository chat", updatedAt: hoursAgo(1), workspaceId: "workspace-1", mode: "developer", providerId: "codex", previousProviderIds: ["claude_code"] },
      { id: "run-2", title: "Collection chat", updatedAt: hoursAgo(2), collectionId: "collection-1", mode: "work", providerId: "claude_code" },
      { id: "run-3", title: "Archived workspace chat", updatedAt: hoursAgo(3), workspaceId: "archive-1", mode: "developer", providerId: "cursor" },
      { id: "run-4", title: "Standalone chat", updatedAt: hoursAgo(4), mode: "chat", providerId: "opencode" },
      { id: "run-5", title: "Fifth chat", updatedAt: hoursAgo(5), mode: "developer", providerId: "antigravity" },
      { id: "run-6", title: "Sixth chat", updatedAt: hoursAgo(6), mode: "developer", providerId: "copilot_cli" },
    ],
  };
});

vi.mock("@/lib/redux/api", () => ({
  useGetAccountQuery: () => ({ currentData: { id: "account-1" } }),
  useGetRunArtifactsQuery: () => ({}),
  useGetRunsQuery: (_limit: number, { skip }: { skip: boolean }) => ({ currentData: skip ? undefined : recentRuns, refetch: vi.fn() }),
  useListActiveRunsQuery: (_input: unknown, { skip }: { skip: boolean }) => ({ currentData: skip ? undefined : live.active, refetch: vi.fn() }),
  useGetRunsByIdsQuery: () => ({}),
  useListWorkspacesQuery: () => ({ currentData: [{ id: "workspace-1", name: "Main repository" }] }),
  useListArchivedWorkspacesQuery: () => ({ currentData: [{ id: "archive-1", name: "Previous repository" }] }),
  useListCollectionsQuery: (_input: unknown, { skip }: { skip: boolean }) => ({
    currentData: skip ? undefined : collections,
  }),
  useListProjectsQuery: () => ({ currentData: projects }),
  useGlobalSearchQuery: (_input: unknown, { skip }: { skip: boolean }) => ({ currentData: skip ? [] : hits }),
}));
vi.mock("@/features/workspace/hooks/use-tool-approval", () => ({
  useToolApproval: () => ({ pendingApprovals: live.requests }),
}));
vi.mock("@/lib/platform", async (load) => ({
  ...await load<typeof import("@/lib/platform")>(), isElectron: true,
  useCapabilities: () => ({ macWindowChrome: true }),
}));
vi.mock("@/hooks/use-active-space", () => ({ useActiveSpace: () => ({ activeSpace }) }));
vi.mock("@/hooks/use-dark-mode", () => ({ useDarkMode: () => ({}) }));
vi.mock("@/hooks/use-document-viewer", () => ({ useDocumentViewer: () => ({}) }));
vi.mock("@/hooks/use-open-link", () => ({ useOpenLink: () => vi.fn() }));
vi.mock("@/features/atlas/hooks/use-open-atlas-page", () => ({ useOpenAtlasPage: () => vi.fn() }));
vi.mock("@/features/workspace/hooks/use-current-chat-draft", () => ({
  useCurrentChatDraft: () => draft, getCurrentChatDraft: () => draft,
}));
vi.mock("@/providers/keyboard-shortcuts-provider", () => ({
  useKeyboardShortcut: () => {}, useKeyboardShortcutBinding: () => undefined,
}));
vi.mock("@/lib/menu-png", () => ({
  renderMenuPng: async (source: string) => decodeURIComponent(source.split(",")[1]),
}));
vi.mock("./use-command-navigation", () => ({ useCommandNavigation: () => ({}) }));
vi.mock("./command-menu-atlas", () => ({ readAtlasSearchResult: loadAtlas, atlasDraftAddition: async () => pageAddition }));

const scrollIntoView = HTMLElement.prototype.scrollIntoView;
const brandColors = {
  "--color-claude": "#D97757",
  "--color-codex": "#0169CC",
  "--color-gemini": "#4285F4",
};
beforeEach(() => setTransport({
  kind: "test", status: () => "connected", onStatusChange: () => () => {},
  invoke: async () => ({ success: true, data: [] }), subscribe: () => () => {},
}));
afterEach(() => {
  setCommandMenuOpen(false);
  cleanup();
  resetTransport();
  activeSpace.mode = "developer";
  live.requests = [];
  live.active = [];
  vi.unstubAllGlobals();
  for (const token of Object.keys(brandColors)) document.documentElement.style.removeProperty(token);
  if (scrollIntoView) HTMLElement.prototype.scrollIntoView = scrollIntoView;
  else Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
});

it("publishes five recent chats with context names and colored provider badges to AppKit", async () => {
  for (const [token, color] of Object.entries(brandColors)) {
    document.documentElement.style.setProperty(token, color);
  }
  const present = vi.fn(async (_request: NativeCommandMenuRequest) => ({ success: true, data: true }));
  vi.stubGlobal("api", { app: { commandMenu: { present, onEvent: () => () => {} } } });
  const store = configureStore({ reducer: { workspace: workspaceReducer, backends: () => ({ activeBackendId: null }) } });
  render(<Provider store={store}><MemoryRouter><CommandMenu /></MemoryRouter></Provider>);
  act(() => setCommandMenuOpen(true));

  await waitFor(() => {
    const request = present.mock.lastCall?.[0];
    const rows = request && request.kind !== "close" ? request.snapshot.rows : [];
    expect(rows[0]).toEqual({ heading: "Activity" });
    const recent = rows.slice(1, rows.findIndex((row, index) => index > 0 && "heading" in row));
    expect(recent.map((row) => "id" in row && row.id)).toEqual([
      "result:run:run-1", "result:run:run-2", "result:run:run-3", "result:run:run-4", "result:run:run-5",
    ]);
    expect(recent).toMatchObject([
      { subtitle: "Main repository", iconLabel: "Codex", meta: "1h", badgePng: expect.stringContaining('style="color:#0169CC"') },
      { subtitle: "Release plans", iconLabel: "Claude", badgePng: expect.stringContaining('style="color:#D97757"') },
      { subtitle: "Previous repository", iconLabel: "Cursor" },
      { subtitle: null, iconLabel: "OpenCode" },
      { subtitle: null, iconLabel: "Antigravity", badgePng: expect.stringContaining('fill="#3186FF"') },
    ]);
    for (const row of recent) {
      expect(row).toMatchObject({
        actions: [expect.objectContaining({ id: "open" }), expect.objectContaining({ id: "copy-title" })],
      });
    }
    expect(recent[0]).toMatchObject({
      badgePng: expect.stringContaining(renderToStaticMarkup(<Codex x={5} y={5} width={14} height={14} aria-hidden="true" />)),
    });
    expect(recent[0]).toMatchObject({ badgePng: expect.stringContaining('fill-opacity="0.16"') });
  });
});

it("opens with a waiting chat already first, ahead of running and recent ones", async () => {
  const waiting = { ...recentRuns[5], id: "waiting", title: "Old chat", status: "running", updatedAt: 1 };
  live.requests = [{ requestId: "request-1", runId: "waiting", kind: "tool_approval", toolName: "Bash", timestamp: 1 }];
  live.active = [waiting, { ...recentRuns[3], status: "running" }];
  const present = vi.fn(async (_request: NativeCommandMenuRequest) => ({ success: true, data: true }));
  vi.stubGlobal("api", { app: { commandMenu: { present, onEvent: () => () => {} } } });
  const store = configureStore({ reducer: { workspace: workspaceReducer, backends: () => ({ activeBackendId: null }) } });
  render(<Provider store={store}><MemoryRouter><CommandMenu /></MemoryRouter></Provider>);
  act(() => setCommandMenuOpen(true));

  await waitFor(() => expect(present).toHaveBeenCalled());
  const first = present.mock.calls.map(([request]) => request).find((request) => request.kind === "open");
  expect(first?.kind === "open" && first.snapshot.rows.slice(0, 4)).toMatchObject([
    { heading: "Activity" },
    { id: "result:run:waiting", meta: "Approval needed", status: "waiting" },
    { id: "result:run:run-4", meta: "Running", status: "running" },
    { id: "result:run:run-1", meta: "1h" },
  ]);
});

it("shows the recent chat context and provider in the web dialog", async () => {
  vi.stubGlobal("api", undefined);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  HTMLElement.prototype.scrollIntoView = vi.fn();
  const store = configureStore({ reducer: { workspace: workspaceReducer, backends: () => ({ activeBackendId: null }) } });
  render(<Provider store={store}><MemoryRouter><CommandMenu /></MemoryRouter></Provider>);
  act(() => setCommandMenuOpen(true));

  const chat = await screen.findByRole("option", { name: /Repository chat/ });
  expect(chat.textContent).toContain("Main repository");
  const badge = screen.getByRole("img", { name: "Codex" });
  expect(chat.contains(badge)).toBe(true);
  expect(badge.style.color).toBe("var(--color-codex)");
  expect(badge.querySelector("rect")?.getAttribute("fill-opacity")).toBe("0.16");
  expect(screen.queryByText("Sixth chat")).toBeNull();
});

it("uses the Settings sidebar artwork for native Settings rows", async () => {
  const present = vi.fn(async (_request: NativeCommandMenuRequest) => ({ success: true, data: true }));
  vi.stubGlobal("api", { app: { commandMenu: { present, onEvent: () => () => {} } } });
  const store = configureStore({ reducer: { workspace: workspaceReducer, backends: () => ({ activeBackendId: null }) } });
  render(<Provider store={store}><MemoryRouter><CommandMenu /></MemoryRouter></Provider>);
  act(() => setCommandMenuOpen(true));

  await waitFor(() => {
    const request = present.mock.lastCall?.[0];
    const rows = request && request.kind !== "close" ? request.snapshot.rows : [];
    const settings = SETTINGS_NAV_GROUPS.flatMap(({ items }) => items);
    expect(rows.filter((row) => "meta" in row && (row.meta === "Settings" || row.meta === "Provider settings"))).toHaveLength(settings.length);
    for (const { id, icon } of settings) {
      const Icon = icon ?? Settings;
      expect(rows.find((row) => "id" in row && row.id === `settings:${id}`)).toMatchObject({
        iconPng: renderToStaticMarkup(<Icon width={64} height={64} />),
      });
    }
  });
});

it("uses the in-app command glyphs and saved project icons in the native menu", async () => {
  const present = vi.fn(async (_request: NativeCommandMenuRequest) => ({ success: true, data: true }));
  vi.stubGlobal("api", { app: { commandMenu: { present, onEvent: () => () => {} } } });
  const store = configureStore({ reducer: { workspace: workspaceReducer, backends: () => ({ activeBackendId: null }) } });
  render(
    <Provider store={store}>
      <MemoryRouter>
        <style>{".bg-violet-600 { background-color: rgb(100, 70, 180); }"}</style>
        <TerminalActionsContext.Provider value={{ scope: "home", isOpen: false, create: async () => {}, toggle: vi.fn() }}>
          <CommandMenu />
        </TerminalActionsContext.Provider>
      </MemoryRouter>
    </Provider>,
  );
  await act(async () => setCommandMenuOpen(true));

  await waitFor(() => {
    const request = present.mock.lastCall?.[0];
    const rows = request && request.kind !== "close" ? request.snapshot.rows : [];
    expect(rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "command:pulse", iconPng: renderToStaticMarkup(<Clock width={64} height={64} />) }),
      expect.objectContaining({ id: "command:terminal", iconPng: renderToStaticMarkup(<Bash width={64} height={64} />) }),
      expect.objectContaining({ id: "command:mode:work", iconPng: renderToStaticMarkup(<Bag width={64} height={64} />) }),
      expect.objectContaining({ id: "command:mode:chat", iconPng: renderToStaticMarkup(<Chat width={64} height={64} />) }),
      expect.objectContaining({
        id: "quick:new-chat",
        iconPng: renderToStaticMarkup(<Chat width={64} height={64} />),
        actions: expect.arrayContaining([
          expect.objectContaining({ id: "copy-title", iconPng: renderToStaticMarkup(<Clipboard width={64} height={64} />) }),
        ]),
      }),
      expect.objectContaining({ id: "quick:clone-project", iconPng: renderToStaticMarkup(<Clone width={64} height={64} />) }),
      expect.objectContaining({ id: "quick:create-code-project", iconPng: renderToStaticMarkup(<ClosedProjectFolder width={64} height={64} />) }),
      expect.objectContaining({ id: "settings:project:garden", badgePng: expect.stringContaining(">🌱</text>") }),
      expect.objectContaining({ id: "settings:project:home", symbol: "folder", badgePng: undefined }),
    ]));
    const alerts = rows.find((row) => "id" in row && row.id === "settings:project:alerts");
    expect(alerts).toMatchObject({
      badgePng: expect.stringContaining(renderToStaticMarkup(<Bell x={5} y={5} width={14} height={14} />)),
    });
    expect(alerts).toMatchObject({ badgePng: expect.stringContaining('fill="rgb(100, 70, 180)"') });
  });
});

it("finds and runs the Atlas, Mates, and sidebar commands with the shell icons", async () => {
  let emit: (event: NativeCommandMenuEvent) => void = () => {};
  const present = vi.fn(async (_request: NativeCommandMenuRequest) => ({ success: true, data: true }));
  vi.stubGlobal("api", { app: { commandMenu: {
    present,
    onEvent(listener: typeof emit) { emit = listener; return () => {}; },
  } } });
  const store = configureStore({
    reducer: { appSettings, workspace: workspaceReducer, backends: () => ({ activeBackendId: null }) },
  });
  store.dispatch(setSidebarCollapsed(true));
  const toggleSidebar = vi.fn(() => {
    store.dispatch(setSidebarCollapsed(!store.getState().appSettings.sidebarCollapsed));
  });
  function CurrentRoute() {
    return <output>{useLocation().pathname}</output>;
  }
  render(
    <Provider store={store}><MemoryRouter initialEntries={["/code"]}>
      <CurrentRoute />
      <CommandMenu onToggleSidebar={toggleSidebar} />
    </MemoryRouter></Provider>,
  );

  async function choose(id: string, title: string, query: string, Icon: IconComponent) {
    await act(async () => setCommandMenuOpen(true));
    const session = present.mock.lastCall![0].session;
    act(() => emit({ session, kind: "query", text: query, revision: 1 }));
    await waitFor(() => expect(present.mock.lastCall?.[0]).toMatchObject({
      session,
      snapshot: { revision: 1, rows: expect.arrayContaining([
        expect.objectContaining({ id, title, iconPng: renderToStaticMarkup(<Icon width={64} height={64} />) }),
      ]) },
    }));
    act(() => emit({ session, kind: "select", id, revision: 1 }));
  }

  await choose("command:atlas", "Open Atlas", "open atlas", Globe);
  expect(screen.getByText("/atlas")).toBeDefined();
  expect(store.getState().appSettings.sidebarCollapsed).toBe(false);

  await choose("command:mates", "Open Mates", "open mates", AssistantSteps);
  expect(screen.getByText("/assistants")).toBeDefined();

  await choose("command:toggle-sidebar", "Toggle Sidebar", "toggle sidebar", SidebarClose);
  expect(toggleSidebar).toHaveBeenCalledOnce();
  expect(store.getState().appSettings.sidebarCollapsed).toBe(true);
});

it("uses the folder and Code icons for the corresponding actions in Work mode", async () => {
  activeSpace.mode = "work";
  const present = vi.fn(async (_request: NativeCommandMenuRequest) => ({ success: true, data: true }));
  vi.stubGlobal("api", { app: { commandMenu: { present, onEvent: () => () => {} } } });
  const store = configureStore({ reducer: { workspace: workspaceReducer, backends: () => ({ activeBackendId: null }) } });
  render(<Provider store={store}><MemoryRouter><CommandMenu /></MemoryRouter></Provider>);
  await act(async () => setCommandMenuOpen(true));

  await waitFor(() => {
    const request = present.mock.lastCall?.[0];
    const rows = request && request.kind !== "close" ? request.snapshot.rows : [];
    expect(rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "quick:create-collection-project", iconPng: renderToStaticMarkup(<ClosedProjectFolder width={64} height={64} />) }),
      expect.objectContaining({ id: "command:mode:developer", iconPng: renderToStaticMarkup(<Code width={64} height={64} />) }),
    ]));
  });
});

it("switches from an outlined star to a filled star when an item is favorited", async () => {
  let emit: (event: NativeCommandMenuEvent) => void = () => {};
  const present = vi.fn(async (_request: NativeCommandMenuRequest) => ({ success: true, data: true }));
  vi.stubGlobal("api", { app: { commandMenu: {
    present,
    onEvent(listener: typeof emit) { emit = listener; return () => {}; },
  } } });
  const store = configureStore({
    reducer: { commandMenuPins, workspace: workspaceReducer, backends: () => ({ activeBackendId: null }) },
  });
  render(<Provider store={store}><MemoryRouter><CommandMenu /></MemoryRouter></Provider>);
  act(() => setCommandMenuOpen(true));

  const id = "settings:appearance";
  const favoriteAction = (actionId: string) => {
    const request = present.mock.lastCall?.[0];
    if (!request || request.kind === "close") return undefined;
    const row = request.snapshot.rows.find((row) => "id" in row && row.id === id);
    return row && "actions" in row ? row.actions?.find(({ id }) => id === actionId) : undefined;
  };
  await waitFor(() => expect(favoriteAction("pin")?.symbol).toBe("star"));
  const session = present.mock.lastCall![0].session;
  act(() => emit({ session, kind: "action", id, actionId: "pin", revision: 0 }));
  await waitFor(() => expect(favoriteAction("unpin")?.symbol).toBe("star.fill"));
  act(() => emit({ session, kind: "action", id, actionId: "unpin", revision: 0 }));
  await waitFor(() => expect(favoriteAction("pin")?.symbol).toBe("star"));
});

it("publishes the new result types and delivers the selected Atlas action to the active draft", async () => {
  let emit: (event: NativeCommandMenuEvent) => void = () => {};
  const present = vi.fn(async (_request: NativeCommandMenuRequest) => ({ success: true, data: true }));
  vi.stubGlobal("api", { app: { commandMenu: {
    present,
    onEvent(listener: typeof emit) { emit = listener; return () => {}; },
  } } });
  const store = configureStore({ reducer: { workspace: workspaceReducer, backends: () => ({ activeBackendId: null }) } });
  render(<Provider store={store}><MemoryRouter><CommandMenu /></MemoryRouter></Provider>);
  act(() => setCommandMenuOpen(true));
  await waitFor(() => expect(present).toHaveBeenCalled());
  const session = present.mock.calls[0][0].session;
  act(() => emit({ session, kind: "query", text: "weekly", revision: 1 }));

  const atlasId = "result:atlas:page-1";
  await waitFor(() => expect(present).toHaveBeenCalledWith(expect.objectContaining({
    kind: "update",
    snapshot: expect.objectContaining({ rows: expect.arrayContaining([
      expect.objectContaining({ id: atlasId, actions: expect.arrayContaining([
        expect.objectContaining({ id: "add-to-current-chat", title: "Add to Current Chat", dismiss: true }),
      ]) }),
      expect.objectContaining({ id: "result:mate:mate-1", meta: "Mate" }),
      expect.objectContaining({ id: "result:playbook:book-1", meta: "Playbook" }),
      expect.objectContaining({
        id: "result:run:run-1",
        iconPng: renderToStaticMarkup(<Chat width={64} height={64} />),
        actions: [expect.objectContaining({ id: "open" }), expect.objectContaining({ id: "copy-title" })],
      }),
    ]) }),
  })));
  act(() => emit({ session, kind: "action", id: atlasId, actionId: "add-to-current-chat", revision: 1, dismiss: true }));
  await waitFor(() => expect(draft.add).toHaveBeenCalledExactlyOnceWith(pageAddition));
  expect(loadAtlas).toHaveBeenCalledExactlyOnceWith({ accountId: "account-1", id: "page-1" });
});
