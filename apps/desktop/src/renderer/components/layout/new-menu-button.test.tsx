// @vitest-environment jsdom
import { configureStore } from "@reduxjs/toolkit";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Provider } from "react-redux";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CHANNELS } from "@mains/contracts/channels";
import type { NewMenuRequest } from "../../../shared/new-menu";
import recentItems, { recordVisit } from "@/lib/redux/slices/recentItemsSlice";
import { baseApi } from "@/lib/redux/api/baseApi";
import { subscribeAtlasPageRequests } from "@/features/atlas/lib/page-actions";
import { TerminalActionsContext } from "./split/terminal-actions";
import { OpenSplitContext } from "./split/context";
import { runOwnerKey } from "../../../shared/ui-state-keys";
import { NewMenuButton } from "./new-menu-button";

const browser = vi.hoisted(() => ({ newTab: vi.fn(), openUrl: vi.fn(), tabOwnerKey: "workspace" }));
vi.mock("@/hooks/use-browser-panel", () => ({ useBrowserPanel: () => browser }));
vi.mock("@/lib/platform", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/platform")>(),
  useCapabilities: () => ({ macWindowChrome: true, embeddedBrowser: true }),
}));

function CurrentRoute() {
  const { pathname, search } = useLocation();
  return <output>{pathname + search}</output>;
}
const workspaceChat = { id: "old-chat", accountId: "account", workspaceId: "a", mode: "developer",
  spaceId: "claude-space", providerId: "claude_code", title: "Prior review" };
const replies: Record<string, unknown> = {
  [CHANNELS.runs.listRecent]: [
    workspaceChat,
    { ...workspaceChat, id: "current-chat", title: "Current chat" },
    { ...workspaceChat, id: "another-chat", title: null, goal: "Fix the tests\nAdditional details" },
    { ...workspaceChat, id: "other-workspace", workspaceId: "b", title: "Different workspace" },
    { ...workspaceChat, id: "replica", isReplica: true, title: "Synced chat" },
    { ...workspaceChat, id: "mate-chat", assistantId: "mate", title: "Mate chat" },
    { ...workspaceChat, id: "archived-chat", isArchived: true, title: "Archived chat" },
    { ...workspaceChat, id: "other-account", accountId: "another", title: "Different account" },
  ],
  [CHANNELS.workspace.list]: [
    { id: "a", name: "Mains", rootPath: "/work/mains", accountId: "account" },
    { id: "b", name: "Website", rootPath: "/work/website", accountId: "account" },
    { id: "c", name: "Website", rootPath: "/personal/website", accountId: "account", metadata: { lastBranch: "personal-site" } },
    { id: "art", name: "Art", rootPath: "/personal/art", accountId: "account", metadata: { lastBranch: "art" } },
    { id: "notes", name: "Notes", rootPath: "/personal/notes", accountId: "account", metadata: { lastBranch: "notes" } },
    { id: "tools", name: "Tools", rootPath: "/personal/tools", accountId: "account", metadata: { lastBranch: "tools" } },
    { id: "old", name: "Archived", rootPath: "/personal/archive", accountId: "account", isArchived: true },
    { id: "replica", name: "Replica", rootPath: "/work/replica", accountId: "account", isReplica: true },
    { id: "private", name: "Other account", rootPath: "/work/private", accountId: "other" },
  ],
  [CHANNELS.workspace.listGitStates]: [
    { workspaceId: "a", branch: "main", pathExists: true },
    { workspaceId: "b", branch: "feature/work", pathExists: true },
  ],
  [CHANNELS.account.get]: { id: "account" },
  [CHANNELS.backend.describe]: { capabilities: ["playbooks"] },
  [CHANNELS.assistants.overview]: { assistants: [
    { id: "mate", name: "Rae", instructions: "Private instructions" },
    { id: "retired", name: "Retired", isArchived: true },
  ] },
  [CHANNELS.playbooks.getAll]: [{ id: "weekly", title: "Weekly" }],
  [CHANNELS.atlas.list]: [{ kind: "page", id: "guide", title: "Guide" }, { kind: "page", title: "Trash", trashedAt: "today" }],
  [CHANNELS.playbooks.create]: { id: "new-playbook" },
  [CHANNELS.atlas.createPage]: { item: { id: "new-page" } },
};
const present = vi.fn();
const getHistory = vi.fn();
const invoke = vi.fn(async (channel: string) => ({ success: true, data: replies[channel] }));
beforeEach(() => {
  vi.stubGlobal("api", { app: { showNewMenu: present }, browser: { getHistory } });
  vi.stubGlobal("mainTransport", { invoke });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.resetAllMocks(); browser.tabOwnerKey = "workspace"; });

async function mount(title: string, enabled = true, open: React.ContextType<typeof OpenSplitContext> = null, path = "/code", createTerminal?: () => Promise<void>,
  newChat?: { workspaceId: string; spaceId: string }) {
  const store = configureStore({
    reducer: { api: baseApi.reducer, recentItems, backends: () => ({ activeBackendId: null }) },
    middleware: get => get().concat(baseApi.middleware),
  });
  const ui = () => <Provider store={store}><MemoryRouter initialEntries={[path]}>
    <TerminalActionsContext.Provider value={createTerminal ? { scope: "workspace", isOpen: false, create: createTerminal, toggle: vi.fn() } : null}>
      <OpenSplitContext.Provider value={open}><NewMenuButton browserEnabled={enabled} previewOpen newChat={newChat} /></OpenSplitContext.Provider>
    </TerminalActionsContext.Provider>
    <CurrentRoute />
  </MemoryRouter></Provider>;
  present.mockImplementation(async (request: NewMenuRequest | null) =>
    ({ success: true, data: request?.items.findIndex(item => item.title === title) ?? null }));
  const view = render(ui());
  const button = screen.getByRole<HTMLButtonElement>("button", { name: "New" });
  await waitFor(() => expect(button.disabled).toBe(false));
  return { button, view, ui, store };
}

describe("New menu", () => {
  it("opens a fresh chat beside the current workspace from either menu", async () => {
    const open = vi.fn();
    const target = { workspaceId: "a", spaceId: "codex-space" };
    const { button } = await mount("Mains", false, open, "/code/a", undefined, target);
    fireEvent.click(button);
    await waitFor(() => expect(open).toHaveBeenCalledOnce());
    const request = present.mock.calls[0][0] as NewMenuRequest;
    expect(request.items[request.currentWorkspace!]).toEqual({ kind: "workspace", title: "Mains", branch: "main" });
    expect(request.recents.some(index => request.items[index].kind === "chat")).toBe(false);
    vi.stubGlobal("api", { app: {} });
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
    fireEvent.click(button);
    fireEvent.click(await screen.findByRole("menuitemradio", { name: "New chat" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Mains main" }));
    await waitFor(() => expect(open).toHaveBeenCalledTimes(2));
    const [first, second] = open.mock.calls.map(([pane]) => pane);
    expect(first).toMatchObject({ ...target, kind: "chat", title: "New chat" });
    expect(second).toMatchObject({ ...target, kind: "chat", title: "New chat" });
    expect(second.id).not.toBe(first.id);
    expect(screen.getByText("/code/a")).toBeTruthy();
  });

  it("lists every eligible workspace by branch and starts the chosen workspace without navigating", async () => {
    const open = vi.fn();
    const { button, store } = await mount("Mains", false, open, "/code/a", undefined,
      { workspaceId: "a", spaceId: "codex-space" });
    const ownerKey = JSON.stringify(["local", "account"]);
    act(() => {
      for (const id of ["tools", "art", "c", "notes", "b", "a", "replica"]) {
        store.dispatch(recordVisit({ ownerKey, kind: "workspace", id, openedAt: 1 }));
      }
    });
    fireEvent.click(button);
    await waitFor(() => expect(open).toHaveBeenCalledOnce());
    const request = present.mock.calls[0][0] as NewMenuRequest;
    const workspaces = request.items.filter(item => item.kind === "workspace");
    expect(workspaces.map(item => item.branch)).toEqual(["main", "feature/work", "notes", "personal-site", "art", "tools"]);
    expect(JSON.stringify(workspaces)).not.toContain("rootPath");
    expect(JSON.stringify(workspaces)).not.toContain("/personal/");
    expect(request.recents.some(index => request.items[index].kind === "workspace")).toBe(false);

    vi.stubGlobal("api", { app: {} });
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
    fireEvent.click(button);
    fireEvent.click(await screen.findByRole("menuitemradio", { name: "New chat" }));
    expect(open).toHaveBeenCalledOnce();
    expect(screen.getByText("New chat in")).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Tools tools" })).toBeTruthy();
    const search = screen.getByPlaceholderText("Search workspaces");
    expect(document.activeElement).toBe(search);
    fireEvent.change(search, { target: { value: "personal-site" } });
    const result = screen.getByRole("menuitem", { name: "Website personal-site" });
    expect(screen.queryByRole("menuitem", { name: "Website feature/work" })).toBeNull();
    await userEvent.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(result);
    await userEvent.keyboard("{Enter}");
    expect(open).toHaveBeenCalledTimes(2);
    expect(open).toHaveBeenLastCalledWith(expect.objectContaining({ workspaceId: "c", spaceId: "codex-space",
      kind: "chat", title: "New chat" }));
    expect(screen.getByText("/code/a")).toBeTruthy();
  });

  it.each(["pointer", "keyboard"])("opens a workspace's Chats list with the %s and places an existing run beside the primary", async (input) => {
    const open = vi.fn();
    browser.tabOwnerKey = runOwnerKey(null, "current-chat");
    const { button } = await mount("Prior review", false, open, "/code/a", undefined,
      { workspaceId: "a", spaceId: "codex-space" });
    fireEvent.click(button);
    await waitFor(() => expect(open).toHaveBeenCalledOnce());
    const request = present.mock.calls[0][0] as NewMenuRequest;
    expect(request.items.filter(item => item.kind === "chat" && item.workspaceIndex === request.currentWorkspace).map(item => item.title))
      .toEqual(["New chat", "New side chat", "Prior review", "Fix the tests"]);
    expect(request.recents.some(index => request.items[index].kind === "chat")).toBe(false);
    expect(invoke).toHaveBeenCalledWith(CHANNELS.runs.listRecent, [{ accountId: "account", mode: "developer", limit: -1 }]);
    expect(open).toHaveBeenLastCalledWith({ kind: "chat", id: "old-chat", runId: "old-chat", workspaceId: "a",
      title: "Prior review", spaceId: "claude-space" });

    vi.stubGlobal("api", { app: {} });
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
    fireEvent.click(button);
    fireEvent.click(await screen.findByRole("menuitemradio", { name: "New chat" }));
    const chats = screen.getByRole("menuitem", { name: "Chats in Website (feature/work)" });
    if (input === "pointer") {
      await userEvent.hover(screen.getByRole("menuitem", { name: "Website feature/work" }));
      await userEvent.click(chats);
    } else {
      fireEvent.change(screen.getByPlaceholderText("Search workspaces"), { target: { value: "feature/work" } });
      await userEvent.keyboard("{ArrowDown}{ArrowDown}");
      expect(document.activeElement).toBe(chats);
      await userEvent.keyboard("{Enter}");
    }
    expect(screen.getByText("Chats in Website")).toBeTruthy();
    expect(open).toHaveBeenCalledOnce();
    expect(screen.queryByRole("menuitem", { name: "Prior review" })).toBeNull();
    const search = screen.getByPlaceholderText("Search chats");
    fireEvent.change(search, { target: { value: "different" } });
    fireEvent.keyDown(search, { key: "Enter" });
    await waitFor(() => expect(open).toHaveBeenCalledTimes(2));
    expect(open).toHaveBeenLastCalledWith(expect.objectContaining({ runId: "other-workspace", workspaceId: "b", title: "Different workspace" }));
    expect(screen.getByText("/code/a")).toBeTruthy();
  });

  it("opens a side draft directly below New chat only in the current workspace", async () => {
    browser.tabOwnerKey = runOwnerKey(null, "current-chat");
    const open = vi.fn();
    const { button } = await mount("New side chat", false, open, "/code/a", undefined,
      { workspaceId: "a", spaceId: "codex-space" });
    fireEvent.click(button);
    await waitFor(() => expect(open).toHaveBeenCalledOnce());
    const request = present.mock.calls[0][0] as NewMenuRequest;
    expect(request.items.filter(item => item.title === "New side chat")).toEqual([
      { kind: "chat", title: "New side chat", create: true, workspaceIndex: request.currentWorkspace },
    ]);
    expect(open.mock.calls[0][0]).toMatchObject({ kind: "chat", workspaceId: "a",
      sideChatParentId: "current-chat", spaceId: "claude-space" });
    expect(open.mock.calls[0][0].runId).toBeUndefined();
    vi.stubGlobal("api", { app: {} });
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
    fireEvent.click(button);
    fireEvent.click(await screen.findByRole("menuitemradio", { name: "New chat" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Chats in Mains (main)" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "New side chat" }));
    await waitFor(() => expect(open).toHaveBeenCalledTimes(2));
    expect(open.mock.calls[1][0].id).not.toEqual(open.mock.calls[0][0].id);
  });

  it("opens a terminal directly after Browser in the native Code menu", async () => {
    const create = vi.fn();
    const { button } = await mount("New terminal", true, vi.fn(), "/code/a", create);
    fireEvent.click(button);
    await waitFor(() => expect(create).toHaveBeenCalledOnce());
    const request = present.mock.calls[0][0] as NewMenuRequest;
    expect(request.items.filter(item => item.create).map(item => item.kind))
      .toEqual(["mate", "playbook", "page", "browser", "terminal"]);
    expect(request.recents.some(index => request.items[index].kind === "terminal")).toBe(false);
  });

  it("offers Terminal in the renderer even without embedded browsing", async () => {
    const create = vi.fn();
    const { button } = await mount("New terminal", false, vi.fn(), "/code/a", create);
    vi.stubGlobal("api", { app: {} });
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
    fireEvent.click(button);
    fireEvent.click(await screen.findByRole("menuitem", { name: "Terminal" }));
    await waitFor(() => expect(create).toHaveBeenCalledOnce());
  });

  it("loads only Mates and Browser on the Mates route and retains the current chat during creation", async () => {
    const { button } = await mount("New mate", true, vi.fn(), "/assistants?assistant=other&run=first");
    fireEvent.click(button);
    await screen.findByText("/assistants?assistant=other&run=first&new=1");
    const { items } = present.mock.calls[0][0] as NewMenuRequest;
    expect(items.map(item => item.title)).toEqual(["New mate", "New browser tab", "Rae"]);
    const channels = invoke.mock.calls.map(([channel]) => channel);
    expect(channels).not.toContain(CHANNELS.playbooks.getAll);
    expect(channels).not.toContain(CHANNELS.atlas.list);
  });

  it("shows just Mates and Browser in the fallback and opens a neighbour", async () => {
    const open = vi.fn();
    const { button } = await mount("Rae", true, open, "/assistants?assistant=other&run=new");
    vi.stubGlobal("api", { app: {} });
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
    fireEvent.click(button);
    const mates = await screen.findByRole("menuitemradio", { name: "Mates" });
    expect(screen.getByPlaceholderText("Search mates and sites")).toBeTruthy();
    expect(screen.getAllByRole("menuitemradio")).toEqual([mates]);
    expect(screen.getByRole("menuitem", { name: "Browser" })).toBeTruthy();
    fireEvent.click(mates);
    fireEvent.click(screen.getByRole("menuitem", { name: "Rae" }));
    await waitFor(() => expect(open).toHaveBeenCalledWith({ kind: "mate", id: "mate", title: "Rae" }));
  });

  it("opens a browser next to the current Mate", async () => {
    const open = vi.fn();
    const { button } = await mount("New browser tab", true, open, "/assistants?assistant=other&run=new");
    fireEvent.click(button);
    await waitFor(() => expect(open).toHaveBeenCalledExactlyOnceWith({ kind: "preview" }));
    expect(browser.newTab).toHaveBeenCalledOnce();
  });

  it("limits the Playbooks menu and opens the first new playbook in the main pane", async () => {
    const open = vi.fn();
    const { button } = await mount("New playbook", true, open, "/playbooks");
    fireEvent.click(button);
    await screen.findByText("/playbooks/new-playbook");
    const { items } = present.mock.calls[0][0] as NewMenuRequest;
    expect(items.map(item => item.title)).toEqual(["New playbook", "New browser tab", "Weekly"]);
    expect(open).not.toHaveBeenCalled();
    expect(invoke.mock.calls.map(([channel]) => channel)).not.toContain(CHANNELS.assistants.overview);
    expect(invoke.mock.calls.map(([channel]) => channel)).not.toContain(CHANNELS.atlas.list);
  });

  it("opens Browser alongside the current playbook", async () => {
    const open = vi.fn();
    const { button } = await mount("New browser tab", true, open, "/playbooks/weekly");
    fireEvent.click(button);
    await waitFor(() => expect(open).toHaveBeenCalledExactlyOnceWith({ kind: "preview" }));
    expect(browser.newTab).toHaveBeenCalledOnce();
    expect(screen.getByText("/playbooks/weekly")).toBeTruthy();
  });

  it("offers only Playbook and Browser in the fallback and opens a second playbook alongside", async () => {
    const open = vi.fn();
    const { button } = await mount("Weekly", true, open, "/playbooks/one");
    vi.stubGlobal("api", { app: {} });
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
    fireEvent.click(button);
    const books = await screen.findByRole("menuitemradio", { name: "Playbook" });
    expect(screen.getByPlaceholderText("Search playbooks and sites")).toBeTruthy();
    expect(screen.getAllByRole("menuitemradio")).toEqual([books]);
    expect(screen.getByRole("menuitem", { name: "Browser" })).toBeTruthy();
    fireEvent.click(books);
    fireEvent.click(screen.getByRole("menuitem", { name: "Weekly" }));
    await waitFor(() => expect(open).toHaveBeenCalledWith({ kind: "playbook", id: "weekly", title: "Weekly" }));
  });

  it("limits the Atlas catalog and opens the first new page as the main route", async () => {
    const open = vi.fn();
    const { button } = await mount("New Atlas page", true, open, "/atlas?type=page");
    fireEvent.click(button);
    await screen.findByText("/atlas/new-page");
    const { items } = present.mock.calls[0][0] as NewMenuRequest;
    expect(items.map(item => item.title)).toEqual(["New Atlas page", "New browser tab", "Guide"]);
    expect(open).not.toHaveBeenCalled();
    expect(invoke.mock.calls.map(([channel]) => channel)).not.toContain(CHANNELS.assistants.overview);
    expect(invoke.mock.calls.map(([channel]) => channel)).not.toContain(CHANNELS.playbooks.getAll);
  });

  it.each(["native", "fallback"])("shows saved Atlas glyphs and emojis in the %s menu", async (menu) => {
    const pages = [
      { kind: "page", id: "guide", title: "Guide", metadata: { icon: "icon:star|violet" } },
      { kind: "page", id: "notes", title: "Notes", metadata: { icon: "emoji:🌱" } },
      { kind: "page", id: "plain", title: "No icon" },
    ];
    const image = "iVBORw0KGgoAAAANSUhEUgAAAEAAAABA";
    const imageSources: string[] = [];
    vi.stubGlobal("Image", class {
      src = "";
      naturalWidth = 64;
      naturalHeight = 64;
      async decode() { imageSources.push(decodeURIComponent(this.src.split(",")[1])); }
    });
    const canvasContext = vi.spyOn(HTMLCanvasElement.prototype, "getContext")
      .mockReturnValue({ drawImage: vi.fn() } as unknown as CanvasRenderingContext2D);
    const dataUrl = vi.spyOn(HTMLCanvasElement.prototype, "toDataURL")
      .mockReturnValue("data:image/png;base64," + image);
    document.documentElement.style.setProperty("--color-violet-600", "#7744aa");
    try {
      invoke.mockImplementation(async channel => ({ success: true, data: channel === CHANNELS.atlas.list ? pages : replies[channel] }));
      const { button } = await mount("Guide", true, null, "/atlas");
      if (menu === "fallback") {
        vi.stubGlobal("api", { app: {} });
        vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
      }
      fireEvent.click(button);
      if (menu === "native") {
        await screen.findByText("/atlas/guide");
        const { items } = present.mock.calls[0][0] as NewMenuRequest;
        expect(items.filter(item => item.kind === "page").map(item => item.icon)).toEqual([undefined, image, image, undefined]);
      } else {
        fireEvent.click(await screen.findByRole("menuitemradio", { name: "Atlas page" }));
        for (const title of ["Guide", "Notes"]) {
          expect(screen.getByRole("menuitem", { name: title }).querySelector("img")?.getAttribute("src"))
            .toBe("data:image/png;base64," + image);
        }
        expect(screen.getByRole("menuitem", { name: "No icon" }).querySelector("svg")).toBeTruthy();
      }
      expect(imageSources.some(svg => svg.includes('style="color:#7744aa"'))).toBe(true);
      expect(imageSources.some(svg => svg.includes("🌱</text>"))).toBe(true);
    } finally {
      canvasContext.mockRestore();
      dataUrl.mockRestore();
      document.documentElement.style.removeProperty("--color-violet-600");
    }
  });

  it("delegates page creation to the active Atlas editor so it can save and use its collection", async () => {
    const { button } = await mount("New Atlas page", true, vi.fn(), "/atlas/guide");
    const listener = vi.fn();
    const unsubscribe = subscribeAtlasPageRequests(listener);
    try {
      fireEvent.click(button);
      await waitFor(() => expect(listener).toHaveBeenCalledExactlyOnceWith({ ownerKey: '["local","account"]', create: true }));
      expect(invoke.mock.calls.map(([channel]) => channel)).not.toContain(CHANNELS.atlas.createPage);
    } finally { unsubscribe(); }
  });

  it("opens Browser alongside the current Atlas page", async () => {
    const open = vi.fn();
    const { button } = await mount("New browser tab", true, open, "/atlas/guide");
    fireEvent.click(button);
    await waitFor(() => expect(open).toHaveBeenCalledExactlyOnceWith({ kind: "preview" }));
    expect(browser.newTab).toHaveBeenCalledOnce();
    expect(screen.getByText("/atlas/guide")).toBeTruthy();
  });

  it("offers just Atlas and Browser in the fallback and opens another page alongside", async () => {
    const open = vi.fn();
    const { button } = await mount("Guide", true, open, "/atlas/one");
    vi.stubGlobal("api", { app: {} });
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
    fireEvent.click(button);
    const pages = await screen.findByRole("menuitemradio", { name: "Atlas page" });
    expect(screen.getByPlaceholderText("Search Atlas pages and sites")).toBeTruthy();
    expect(screen.getAllByRole("menuitemradio")).toEqual([pages]);
    expect(screen.getByRole("menuitem", { name: "Browser" })).toBeTruthy();
    fireEvent.click(pages);
    fireEvent.click(screen.getByRole("menuitem", { name: "Guide" }));
    await waitFor(() => expect(open).toHaveBeenCalledWith({ kind: "page", id: "guide", title: "Guide" }));
  });

  it.each([
    ["New mate", "/assistants?new=1"],
    ["Rae", "/assistants?assistant=mate&run=new"],
    ["Weekly", "/playbooks/weekly"],
    ["Guide", "/atlas/guide"],
    ["New Atlas page", "/atlas/new-page"],
    ["New playbook", "/playbooks/new-playbook"],
  ])("opens %s through its existing route", async (title, destination) => {
    const { button } = await mount(title);
    fireEvent.click(button);
    await screen.findByText(destination);
    const { items } = present.mock.calls[0][0];
    expect(items).toContainEqual({ kind: "mate", title: "Rae" });
    expect(JSON.stringify(items)).not.toMatch(/Private|Retired|Trash/);
  });
  it.each([
    ["Rae", { kind: "mate", id: "mate", title: "Rae" }],
    ["Weekly", { kind: "playbook", id: "weekly", title: "Weekly" }],
    ["Guide", { kind: "page", id: "guide", title: "Guide" }],
    ["New Atlas page", { kind: "page", id: "new-page", title: "Untitled page" }],
    ["New playbook", { kind: "playbook", id: "new-playbook", title: "Untitled playbook" }],
    ["New browser tab", { kind: "preview" }],
  ] as const)("adds %s to the split without leaving the primary route", async (title, target) => {
    const open = vi.fn();
    const { button } = await mount(title, true, open);
    fireEvent.click(button);
    await waitFor(() => expect(open).toHaveBeenCalledExactlyOnceWith(target));
    expect(screen.getByText("/code")).toBeTruthy();
    if (target.kind === "preview") expect(browser.newTab).toHaveBeenCalledOnce();
  });

  it("opens a browser tab without navigating", async () => {
    const { button } = await mount("New browser tab");
    fireEvent.click(button);
    await waitFor(() => expect(browser.newTab).toHaveBeenCalledOnce());
    expect(screen.getByText("/code")).toBeTruthy();
  });
  it("merges actual visits from this account with distinct browser pages and opens the selected URL", async () => {
    const open = vi.fn();
    const { button, store } = await mount("Example", true, open);
    const ownerKey = JSON.stringify(["local", "account"]);
    act(() => {
      store.dispatch(recordVisit({ ownerKey, kind: "mate", id: "mate", openedAt: 100 }));
      store.dispatch(recordVisit({ ownerKey, kind: "page", id: "guide", openedAt: 200 }));
      store.dispatch(recordVisit({ ownerKey, kind: "playbook", id: "weekly", openedAt: 300 }));
      store.dispatch(recordVisit({ ownerKey, kind: "mate", id: "mate", openedAt: 500 }));
      store.dispatch(recordVisit({ ownerKey, kind: "mate", id: "retired", openedAt: 600 }));
      store.dispatch(recordVisit({ ownerKey: "another", kind: "page", id: "guide", openedAt: 700 }));
    });
    expect(store.getState().recentItems.byOwner[ownerKey]).toHaveLength(4);
    const url = "https://example.com/docs";
    getHistory.mockResolvedValueOnce({ success: true, data: [
      { title: "Example", url, visitedAt: new Date(400).toISOString() },
      { title: "Earlier", url, visitedAt: new Date(50).toISOString() },
    ] });
    fireEvent.click(button);
    await waitFor(() => expect(browser.openUrl).toHaveBeenCalledWith(url));
    expect(open).toHaveBeenCalledWith({ kind: "preview" });
    const { recents, items } = present.mock.calls[0][0] as NewMenuRequest;
    expect(recents.map(index => items[index].title)).toEqual(["Rae", "Example", "Weekly", "Guide"]);
    expect(items.filter(item => item.kind === "mate").map(item => item.title)).toEqual(["New mate", "Rae"]);
    expect(JSON.stringify(items)).not.toContain(url);
    getHistory.mockResolvedValueOnce({ success: true, data: [] });
    fireEvent.click(button);
    await waitFor(() => expect(present).toHaveBeenCalledTimes(2));
    const next = present.mock.calls[1][0] as NewMenuRequest;
    expect(next.items.some(item => item.title === "Example")).toBe(false);
  });

  it("shows category actions first, filters the list and returns to empty Recents in the fallback", async () => {
    const { button } = await mount("Rae");
    vi.stubGlobal("api", { app: {} });
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
    fireEvent.click(button);
    await screen.findByText("Recents");
    expect(screen.queryByText("Rae")).toBeNull();
    for (const [shortcut, create, existing] of [
      ["Mates", "New mate", "Rae"], ["Playbook", "New playbook", "Weekly"], ["Atlas page", "New Atlas page", "Guide"],
    ]) {
      const category = screen.getByRole("menuitemradio", { name: shortcut, checked: false });
      fireEvent.click(category);
      expect(screen.getByRole("menuitemradio", { checked: true })).toBe(category);
      expect(screen.getAllByRole("menuitem").map(row => row.textContent)).toEqual(["Browser", create, existing]);
      fireEvent.click(screen.getByRole("button", { name: "Back" }));
      expect(screen.queryByRole("menuitemradio", { checked: true })).toBeNull();
    }
    const search = screen.getByRole("textbox", { name: "Search" });
    fireEvent.change(search, { target: { value: "rae" } });
    expect(screen.getByRole("menuitem", { name: /^Rae/ })).toBeTruthy();
    fireEvent.keyDown(search, { key: "Enter" });
    await screen.findByText("/assistants?assistant=mate&run=new");
  });

  it("keeps only the current category interactive when switching quickly and toggles back to Recents", async () => {
    const { button } = await mount("Rae");
    vi.stubGlobal("api", { app: {} });
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
    fireEvent.click(button);
    const mates = await screen.findByRole("menuitemradio", { name: "Mates" });
    const playbook = screen.getByRole("menuitemradio", { name: "Playbook" });
    fireEvent.click(mates);
    const search = screen.getByRole("textbox", { name: "Search" });
    fireEvent.change(search, { target: { value: "rae" } });
    fireEvent.click(playbook);
    expect(screen.getByRole("menuitemradio", { checked: true })).toBe(playbook);
    expect(screen.queryByRole("menuitem", { name: "Rae" })).toBeNull();
    expect(screen.getByPlaceholderText("Search playbooks")).toBe(document.activeElement);
    fireEvent.keyDown(search, { key: "ArrowUp" });
    expect(screen.getByRole("menuitem", { name: "Weekly" })).toBe(document.activeElement);
    fireEvent.click(playbook);
    expect(screen.queryByRole("menuitemradio", { checked: true })).toBeNull();
    expect(screen.getByPlaceholderText("Search mates, playbooks, pages and sites")).toBe(document.activeElement);
    fireEvent.click(screen.getByRole("menuitem", { name: "Browser" }));
    await waitFor(() => expect(browser.newTab).toHaveBeenCalledOnce());
  });

  it("discards a late reply from the previous workspace", async () => {
    const { button, view, ui } = await mount("Rae", false);
    let resolve!: (result: unknown) => void;
    present.mockReturnValueOnce(new Promise(done => { resolve = done; }));
    fireEvent.click(button);
    await waitFor(() => expect(present).toHaveBeenCalledOnce());
    const { items } = present.mock.calls[0][0] as NewMenuRequest;
    expect(items.some(item => item.kind === "browser")).toBe(false);
    expect(getHistory).not.toHaveBeenCalled();
    browser.tabOwnerKey = "other";
    view.rerender(ui());
    expect(present).toHaveBeenLastCalledWith(null);
    await act(async () => resolve({ success: true, data: items.findIndex(item => item.title === "Rae") }));
    expect(screen.getByText("/code")).toBeTruthy();
  });
});
