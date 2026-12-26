// @vitest-environment jsdom
import { useContext, useState } from "react";
import { configureStore } from "@reduxjs/toolkit";
import { Provider } from "react-redux";
import { useAppDispatch, useAppSelector } from "@/lib/redux/hooks";
import { Input } from "@/components/ui";
import { Codex } from "@/components/ui/icons";
import { MemoryRouter, useNavigate } from "react-router-dom";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import preview, { EMPTY_PREVIEW_GROUP, selectPreviewTab, setPreviewOpen, type PreviewGroup } from "@/lib/redux/slices/previewSlice";
import workspaceReducer, { activateWorkspaceView, setActiveTab, setComposerContextKey, setDraftText } from "@/lib/redux/slices/workspaceSlice";
import appSettings, { transferRightPaneContext } from "@/lib/redux/slices/appSettingsSlice";
import { composerOwnerKey, workspaceViewKey } from "@/features/workspace/lib/ui-context";
import { runOwnerKey } from "../../../../shared/ui-state-keys";
import type { Space } from "@/lib/redux/api/spaceApi";
import { animateGenie } from "./genie";
import { PaneChromeContext, PreviewLayoutContext } from "./context";
import { SplitWorkspace } from "./split-workspace";
import type { Companion } from "./layout";
import { openSideChat } from "./side-chat";
import { useSplitLayout } from "./use-split-layout";

vi.mock("@/lib/redux/api/accountApi", () => ({ useGetAccountQuery: () => ({ currentData: { id: "account" } }) }));
vi.mock("@/features/atlas/hooks/use-atlas-tabs", () => ({ useAtlasOwnerKey: () => "account" }));
vi.mock("@/hooks/use-shell-header-chrome", () => ({ useShellHeaderChrome: () => ({}) }));
vi.mock("@/lib/platform", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/platform")>(), useIsMobile: () => false,
  useCapabilities: () => ({ macWindowChrome: true }),
}));
vi.mock("./genie", () => ({ animateGenie: vi.fn() }));
vi.mock("./companion-pane", () => ({
  CompanionPane: ({ pane, closeWorkspaceChatPane }: { pane: Companion & { key: string }; closeWorkspaceChatPane(key: string): void }) => {
    const chrome = useContext(PaneChromeContext);
    return <>{chrome?.grip}<Input aria-label={pane.kind === "chat" ? pane.title : "Editor"} />
      {pane.kind === "chat" && chrome?.canCloseChat &&
        <button onClick={() => closeWorkspaceChatPane(pane.key)}>Close {pane.title}</button>}
    </>;
  },
}));

function Primary() {
  const pane = useContext(PaneChromeContext);
  return <>{pane?.grip}<Input aria-label="Draft" />{pane?.minimize}{pane?.closeChat}</>;
}

function PreviewHost() {
  const split = useContext(PreviewLayoutContext)!;
  return split.wrap(split.browserId ?? "", <BrowserContent />, true);
}

function BrowserContent() {
  return <div>Preview host{useContext(PaneChromeContext)?.minimize}</div>;
}

const select = vi.fn();
const browser: PreviewGroup = {
  tabs: ["First", "Second"].map(id => ({ kind: "browser", title: id, id, faviconUrl: null, isLoading: false, isCrashed: false })),
  open: true, expanded: false, activeTabId: "First",
};

function Shell({ group = EMPTY_PREVIEW_GROUP, owner = "workspace" }: { group?: PreviewGroup; owner?: string }) {
  const [store] = useState(() => configureStore({ reducer: { preview, workspace: () => ({ activeWorkspaceId: "ws-1" }), backends: () => ({ activeBackendId: null }) },
    preloadedState: { preview: { byOwner: { [owner]: group } } } }));
  return <Provider store={store}><ShellContent owner={owner} /></Provider>;
}

const claude: Space = { id: "claude-space", accountId: "account", providerId: "claude_code", mode: "developer",
  name: "Claude", slug: "claude", description: null, systemPrompt: null, model: null, icon: null, themeConfig: null,
  sortOrder: 0, isArchived: false, createdAt: 0, updatedAt: 0 };

function ShellContent({ owner, spaces }: { owner: string; spaces?: readonly Space[] }) {
  const dispatch = useAppDispatch();
  const group = useAppSelector(state => state.preview.byOwner[owner] ?? EMPTY_PREVIEW_GROUP);
  const controller = useSplitLayout(true, {
    group, ownerKey: owner, activeTab: group.tabs.find(item => item.id === group.activeTabId) ?? null,
    isOpen: group.open, canOpen: true, isExpanded: false, workspaceScoped: true, canExpand: true,
    reveal: vi.fn(), toggleExpanded: vi.fn(),
    hide: () => { dispatch(setPreviewOpen({ ownerKey: owner, open: false })); },
    select: id => { select(id); dispatch(selectPreviewTab({ ownerKey: owner, id })); },
  }, undefined, spaces);
  return <>
    <button onClick={() => controller.open && openSideChat(controller.open, { id: "primary", mode: "developer",
      spaceId: claude.id, providerId: claude.providerId, workspaceId: "ws-1", model: "opus" }, "First\nSecond")}>Ask beside</button>
    <button onClick={() => controller.addChatQuote?.("primary", "Use this")}>Quote answer</button>
    <button onClick={() => controller.addTerminalSelection({
      kind: "terminal", title: "Terminal 1", id: "selection", text: "log line",
    })}>Attach output</button>
    <button onClick={() => controller.open?.({ kind: "chat", title: "New chat", id: crypto.randomUUID(),
      workspaceId: "ws-1", spaceId: "codex-space" })}>Add chat</button>
    <button onClick={() => controller.open?.({ kind: "chat", title: "Prior chat", id: "prior", runId: "prior",
      workspaceId: "ws-1", spaceId: "codex-space" })}>Open prior chat</button>
    <button onClick={() => controller.open?.({ kind: "page", title: "Notes", id: "notes" })}>Page</button>
    <button onClick={() => controller.open?.({ kind: "playbook", title: "Review", id: "review" })}>Book</button>
    <SplitWorkspace left="0px" right="0px" sidebarCollapsed={false} mainTitle="Project" mainPaneIcon={<Codex />} controller={controller}
      previewPanel={<PreviewHost />}>
      <Primary />
    </SplitWorkspace>
  </>;
}

beforeEach(() => {
  vi.stubGlobal("PointerEvent", MouseEvent);
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 1100, 600));
});
afterEach(() => { cleanup(); vi.clearAllMocks(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it("attaches terminal output once to the most recent chat in the same workspace", () => {
  const main = runOwnerKey(null, "primary");
  const draft = composerOwnerKey({ backendId: null, mode: "developer", workspaceId: "ws-1",
    spaceId: claude.id, providerId: claude.providerId, draftId: "draft" }, null);
  const group: PreviewGroup = { ...EMPTY_PREVIEW_GROUP, split: { id: "group", owner: "account", layout: {
    panes: [{ kind: "main", key: "main" },
      { kind: "chat", key: "chat:draft", id: "draft", title: "Local", workspaceId: "ws-1", spaceId: claude.id },
      { kind: "chat", key: "chat:other", id: "other", title: "Other", workspaceId: "ws-2", spaceId: claude.id, runId: "other" }],
    recent: ["main", "chat:draft", "chat:other"],
  } } };
  const store = configureStore({ reducer: { preview, workspace: workspaceReducer, appSettings,
    backends: () => ({ activeBackendId: null }) }, preloadedState: { preview: { byOwner: { [main]: group } } } });
  store.dispatch(activateWorkspaceView({ key: "view", workspaceId: "ws-1", providerId: "codex" }));
  store.dispatch(setComposerContextKey(main));
  render(<Provider store={store}><MemoryRouter initialEntries={["/code/ws-1"]}>
    <ShellContent owner={main} spaces={[claude]} />
  </MemoryRouter></Provider>);
  const add = screen.getByText("Attach output");
  fireEvent.click(add);
  fireEvent.click(add);
  const workspace = store.getState().workspace;
  expect(workspace.contextItems).toEqual([]);
  expect(workspace.contextItemsByKey[runOwnerKey(null, "other")]).toBeUndefined();
  expect(workspace.contextItemsByKey[draft]).toEqual([expect.objectContaining({ kind: "terminal", text: "log line" })]);
  fireEvent.focus(screen.getByRole("textbox", { name: "Draft" }));
  fireEvent.click(add);
  expect(store.getState().workspace.contextItems).toHaveLength(1);
});

it("attaches selected text to the requested chat without editing either draft", () => {
  const main = runOwnerKey(null, "primary");
  const store = configureStore({ reducer: { preview, workspace: workspaceReducer, appSettings, backends: () => ({ activeBackendId: null }) } });
  store.dispatch(activateWorkspaceView({ key: "view", workspaceId: "ws-1", providerId: "claude_code" }));
  store.dispatch(setComposerContextKey(main));
  store.dispatch(setDraftText({ key: main, text: "Untouched" }));
  render(<Provider store={store}><MemoryRouter initialEntries={["/code/ws-1"]}>
    <ShellContent owner={main} spaces={[claude]} />
  </MemoryRouter></Provider>);
  fireEvent.click(screen.getByText("Ask beside"));
  const { workspace, preview: groups } = store.getState();
  const side = groups.byOwner[main].split!.layout.panes[1];
  if (side.kind !== "chat") throw Error("Missing side chat");
  expect(side.sideChatParentId).toBe("primary");
  const key = composerOwnerKey({ backendId: null, mode: "developer", workspaceId: "ws-1",
    spaceId: claude.id, providerId: claude.providerId, draftId: side.id }, null);
  expect(workspace.draftTextByKey).toEqual({ [main]: "Untouched" });
  expect(workspace.contextItemsByKey[key]).toEqual([expect.objectContaining({ kind: "chat-selection", text: "First\nSecond" })]);
  expect(workspace.contextItemsByKey[main] ?? []).toEqual([]);
  expect(workspace.conversationSettingsByKey[key].model).toBe("opus");
  expect(screen.queryByRole("button", { name: "Close Project" })).toBeNull();
  fireEvent.click(screen.getByText("Quote answer"));
  expect(store.getState().workspace.draftTextByKey[main]).toBe("Untouched");
  expect(store.getState().workspace.contextItemsByKey[main]).toEqual([expect.objectContaining({ kind: "chat-selection", text: "Use this" })]);
  expect(store.getState().preview.byOwner[main].split!.layout.recent.at(-1)).toBe("main");
});

it("keeps the primary chat and two fresh drafts in separate visible workspace panes", () => {
  render(<MemoryRouter initialEntries={["/code/ws-1"]}><Shell /></MemoryRouter>);
  const primary = screen.getByRole("textbox", { name: "Draft" });
  fireEvent.change(primary, { target: { value: "Main draft" } });
  const add = screen.getByRole("button", { name: "Add chat" });
  fireEvent.click(add);
  fireEvent.change(screen.getByRole("textbox", { name: "New chat" }), { target: { value: "Second draft" } });
  fireEvent.click(add);
  const chats = screen.getAllByRole("textbox", { name: "New chat" });
  expect(chats).toHaveLength(2);
  expect(chats.map(chat => (chat as HTMLInputElement).value)).toEqual(expect.arrayContaining(["Second draft", ""]));
  expect(screen.getByRole("textbox", { name: "Draft" })).toBe(primary);
  expect(primary).toHaveProperty("value", "Main draft");
});

it("keeps the companion chat inputs mounted when the primary draft becomes a run", () => {
  const fromKey = composerOwnerKey({ backendId: null, mode: "developer", workspaceId: "ws-1",
    spaceId: claude.id, providerId: claude.providerId }, null);
  const toKey = runOwnerKey(null, "first-run");
  const viewKey = workspaceViewKey({ backendId: null, mode: "developer", workspaceId: "ws-1" });
  const store = configureStore({ reducer: { preview, workspace: workspaceReducer, appSettings,
    backends: () => ({ activeBackendId: null }) } });
  store.dispatch(activateWorkspaceView({ key: viewKey, workspaceId: "ws-1", providerId: claude.providerId }));
  store.dispatch(setComposerContextKey(fromKey));
  function ActiveShell() {
    const key = useAppSelector(state => state.workspace.composerContextKey);
    return <ShellContent owner={key} />;
  }
  render(<Provider store={store}><MemoryRouter initialEntries={["/code/ws-1"]}><ActiveShell /></MemoryRouter></Provider>);
  const add = screen.getByRole("button", { name: "Add chat" });
  fireEvent.click(add);
  fireEvent.click(add);
  const chats = screen.getAllByRole("textbox", { name: "New chat" });
  expect(chats).toHaveLength(2);
  fireEvent.change(chats[0], { target: { value: "Still drafting" } });
  act(() => {
    store.dispatch(transferRightPaneContext({ fromKey, toKey, workspaceViewKey: viewKey }));
    store.dispatch(setActiveTab("first-run"));
  });
  const remaining = screen.getAllByRole("textbox", { name: "New chat" });
  expect(remaining).toHaveLength(2);
  expect(remaining[0]).toBe(chats[0]);
  expect(remaining[1]).toBe(chats[1]);
  expect(remaining[0]).toHaveProperty("value", "Still drafting");
});

it("restores the existing pane when the same conversation was started from a split draft", () => {
  const group: PreviewGroup = { ...EMPTY_PREVIEW_GROUP, split: { owner: "account", id: "split", layout: {
    panes: [{ kind: "main", key: "main" }, { kind: "chat", key: "chat:draft", id: "draft",
      title: "Prior chat", runId: "prior", workspaceId: "ws-1", spaceId: "codex-space" }],
    recent: ["main"],
  } } };
  render(<MemoryRouter initialEntries={["/code/ws-1"]}><Shell group={group} /></MemoryRouter>);
  expect(screen.getByRole("button", { name: "Restore Prior chat" })).toBeTruthy();
  const open = screen.getByRole("button", { name: "Open prior chat" });
  fireEvent.click(open);
  const chat = screen.getByRole("textbox", { name: "Prior chat" });
  expect(chat.closest("[data-split-pane]")?.getAttribute("data-split-pane")).toBe("chat:draft");
  expect(screen.queryByRole("button", { name: "Restore Prior chat" })).toBeNull();
  fireEvent.click(open);
  expect(screen.getAllByRole("textbox", { name: "Prior chat" })).toEqual([chat]);
});

it.each([
  ["primary", "ws-1", "ws-1"],
  ["companion", "ws-1", "ws-1"],
  ["primary", "ws-2", "ws-3"],
])("closes the %s chat and promotes conversations from %s and %s", (firstClose, secondWorkspace, thirdWorkspace) => {
  const primary = runOwnerKey(null, "primary");
  const second = runOwnerKey(null, "second");
  const owner = composerOwnerKey({ backendId: null, mode: "developer", workspaceId: thirdWorkspace,
    spaceId: claude.id, providerId: claude.providerId, draftId: "third" }, null);
  const viewKey = workspaceViewKey({ backendId: null, mode: "developer", workspaceId: "ws-1" });
  const store = configureStore({ reducer: { preview, workspace: workspaceReducer, appSettings,
    backends: () => ({ activeBackendId: null }) }, preloadedState: { preview: { byOwner: {
      [primary]: { ...EMPTY_PREVIEW_GROUP, split: { id: "group", owner: "account", layout: {
        panes: [{ kind: "main", key: "main" },
          { kind: "chat", key: "chat:second", id: "second", title: "Second", runId: "second", workspaceId: secondWorkspace, spaceId: claude.id },
          { kind: "chat", key: "chat:third", id: "third", title: "Third", workspaceId: thirdWorkspace, spaceId: claude.id }],
        recent: ["main", "chat:third", "chat:second"],
      } } } satisfies PreviewGroup,
    } } } });
  store.dispatch(activateWorkspaceView({ key: viewKey, workspaceId: "ws-1", providerId: "codex" }));
  store.dispatch(setActiveTab("primary"));
  store.dispatch(setComposerContextKey(primary));
  store.dispatch(setDraftText({ key: owner, text: "The third draft" }));
  function ActiveShell() {
    const key = useAppSelector(state => state.workspace.composerContextKey);
    return <ShellContent owner={key} spaces={[claude]} />;
  }
  render(<Provider store={store}><MemoryRouter initialEntries={["/code/ws-1"]}><ActiveShell /></MemoryRouter></Provider>);
  expect(screen.getByRole("button", { name: "Close Second" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Close Third" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: firstClose === "primary" ? "Close Project" : "Close Second" }));
  const middleOwner = firstClose === "primary" ? second : primary;
  expect(store.getState().workspace.activeTab).toBe(firstClose === "primary" ? "second" : "primary");
  expect(store.getState().workspace.activeWorkspaceId).toBe(firstClose === "primary" ? secondWorkspace : "ws-1");
  expect(store.getState().preview.byOwner[middleOwner].split?.layout.panes.map(item => item.key)).toEqual(["main", "chat:third"]);
  fireEvent.click(screen.getByRole("button", { name: "Close Project" }));
  const result = store.getState();
  expect(result.workspace).toMatchObject({ activeTab: "new-run", composerContextKey: owner,
    activeWorkspaceId: thirdWorkspace,
    primaryChatDraftByView: { [workspaceViewKey({ backendId: null, mode: "developer", workspaceId: thirdWorkspace })]: { id: "third", spaceId: claude.id } },
    draftTextByKey: { [owner]: "The third draft" } });
  expect(result.preview.byOwner[owner].split).toBeUndefined();
  expect(result.preview.byOwner[primary].split).toBeUndefined();
  expect(screen.queryByRole("button", { name: "Close Project" })).toBeNull();
});

it("preserves the same route and editor through split, reorder, minimize and restore", () => {
  render(<MemoryRouter><Shell /></MemoryRouter>);
  const draft = screen.getByLabelText("Draft");
  fireEvent.change(draft, { target: { value: "unsent" } });
  fireEvent.click(screen.getByText("Page"));
  const editor = screen.getByLabelText("Editor");
  fireEvent.click(screen.getByText("Page"));
  expect(screen.getByLabelText("Editor")).toBe(editor);
  const trigger = screen.getByRole("button", { name: "Open panes, Project (2)" });
  expect(trigger.textContent).toBe("Project");
  fireEvent.click(trigger);
  expect(menuTitles()).toEqual(["Project", "Notes"]);
  fireEvent.click(screen.getByRole("menuitemradio", { name: "Project" }));
  fireEvent.keyDown(screen.getAllByLabelText("Move pane")[0], { key: "ArrowRight", altKey: true });
  fireEvent.click(screen.getByLabelText("Minimize pane"));
  expect(trigger.textContent).toBe("Project+1");
  expect(screen.getByRole("button", { name: "Restore Project" })).toBeTruthy();
  fireEvent.click(trigger);
  expect(menuTitles()).toEqual(["Notes", "Project"]);
  fireEvent.click(screen.getByRole("menuitemradio", { name: "Project" }));
  expect(screen.queryByLabelText("Restore Project")).toBeNull();
  expect(screen.getByDisplayValue("unsent")).toBe(draft);
  expect(screen.getByLabelText("Editor")).toBe(editor);
});

it("restores the primary Atlas editor without duplicating it when opening the same page again", () => {
  render(<MemoryRouter initialEntries={["/atlas/notes"]}><Shell /></MemoryRouter>);
  const draft = screen.getByLabelText("Draft");
  fireEvent.click(screen.getByText("Page"));
  expect(screen.queryByLabelText("Editor")).toBeNull();
  fireEvent.click(screen.getByText("Book"));
  fireEvent.click(screen.getByLabelText("Minimize pane"));
  expect(screen.getByLabelText("Restore Project")).toBeTruthy();
  fireEvent.click(screen.getByText("Page"));
  expect(screen.queryByLabelText("Restore Project")).toBeNull();
  expect(screen.getByLabelText("Draft")).toBe(draft);
  expect(screen.getAllByLabelText("Editor")).toHaveLength(1);
});

it("reveals the minimized route on Atlas navigation and keeps a promoted page out of split updates", () => {
  function Navigation() {
    const navigate = useNavigate();
    return <>
      <button onClick={() => navigate("/atlas/notes")}>Direct link</button>
      <button onClick={() => navigate("/atlas")}>All</button>
    </>;
  }
  render(<MemoryRouter initialEntries={["/atlas/start"]}><Navigation /><Shell /></MemoryRouter>);
  fireEvent.click(screen.getByText("Page"));
  fireEvent.click(screen.getByText("Book"));
  fireEvent.click(screen.getByLabelText("Minimize pane"));
  expect(screen.getByLabelText("Restore Project")).toBeTruthy();
  fireEvent.click(screen.getByText("Direct link"));
  expect(screen.queryByLabelText("Restore Project")).toBeNull();
  expect(screen.getAllByLabelText("Editor")).toHaveLength(1);
  fireEvent.click(screen.getByLabelText("Minimize pane"));
  expect(screen.getByLabelText("Restore Project")).toBeTruthy();
  expect(screen.getAllByLabelText("Editor")).toHaveLength(1);
  fireEvent.click(screen.getByText("All"));
  expect(screen.queryByLabelText("Restore Project")).toBeNull();
  expect(screen.getAllByLabelText("Editor")).toHaveLength(1);
});

it("automatically splits for preview tabs, keeping one host as chats change", () => {
  const ui = (owner: string, group: PreviewGroup) => <MemoryRouter><Shell owner={owner} group={group} /></MemoryRouter>;
  const view = render(ui("one", browser));
  const host = screen.getByText("Preview host");
  fireEvent.click(screen.getByRole("button", { name: "Open panes, Project (3)" }));
  expect(menuTitles()).toEqual(["Project", "First", "Second"]);
  fireEvent.click(screen.getByRole("menuitemradio", { name: "Second" }));
  expect(select).toHaveBeenCalledWith("Second");
  expect(screen.getByText("Preview host")).toBe(host);
  view.rerender(ui("two", EMPTY_PREVIEW_GROUP));
  expect(screen.queryByText("First")).toBeNull();
  expect(screen.queryByRole("button", { name: /^Open panes/ })).toBeNull();
  expect(screen.getByText("Preview host")).toBe(host);
});

it("sends the actual tab marks to the native menu, including the parked browser", async () => {
  const showDropdown = vi.fn().mockResolvedValue({ success: true, data: 2 });
  const setSuppressed = vi.fn();
  vi.stubGlobal("api", { app: { showDropdown }, browser: { setSuppressed } });
  const artwork: string[] = [];
  vi.stubGlobal("Image", class {
    src = "";
    async decode() { artwork.push(decodeURIComponent(this.src.split(",")[1])); }
  });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ drawImage: vi.fn() } as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockImplementation(function (this: HTMLCanvasElement) {
    return `data:image/png;base64,${this.width}x${this.height}`;
  });
  render(<MemoryRouter><Shell group={browser} /></MemoryRouter>);
  const trigger = screen.getByRole("button", { name: "Open panes, Project (3)" });
  const marks = Array.from(trigger.querySelectorAll(".pane-card svg path"), path => path.getAttribute("d")!);
  expect(trigger.querySelectorAll(".pane-card")).toHaveLength(2);
  fireEvent.click(trigger);
  await waitFor(() => expect(select).toHaveBeenCalledWith("Second"));
  expect(showDropdown).toHaveBeenCalledOnce();
  expect(showDropdown.mock.calls[0][0].items).toMatchObject([
    { label: "Project", choice: 0, iconPng: "32x32" },
    { label: "First", choice: 1, iconPng: "32x32", selected: true },
    { label: "Second", choice: 2, iconPng: "32x32" },
  ]);
  expect(artwork[0]).toContain(marks[0]);
  expect(artwork[1]).toContain(marks.at(-1));
  expect(artwork[2]).toContain(marks.at(-1));
  expect(setSuppressed).not.toHaveBeenCalled();
});

it("restores each chat's order and minimized panes after switching back and forth", () => {
  const ui = (owner: string) => <MemoryRouter><Shell owner={owner} group={browser} /></MemoryRouter>;
  const view = render(ui("a"));
  fireEvent.click(screen.getByText("Page"));
  fireEvent.keyDown(screen.getAllByLabelText("Move pane")[0], { key: "ArrowRight", altKey: true });
  fireEvent.click(within(screen.getByText("Preview host")).getByLabelText("Minimize pane"));
  expect(screen.getByLabelText("Restore First")).toBeTruthy();
  view.rerender(ui("b"));
  expect(screen.queryByLabelText("Restore First")).toBeNull();
  expect(screen.queryByLabelText("Editor")).toBeNull();
  fireEvent.click(screen.getByText("Book"));
  view.rerender(ui("a"));
  expect(screen.getByLabelText("Restore First")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: /^Open panes/ }));
  expect(menuTitles()).toEqual(["First", "Project", "Second", "Notes"]);
  view.rerender(ui("b"));
  fireEvent.click(screen.getByRole("button", { name: /^Open panes/ }));
  expect(menuTitles()).toEqual(["Project", "Review"]);
});

function menuTitles() {
  return within(screen.getByRole("menu", { name: "Open panes" }))
    .getAllByRole("menuitemradio").map(item => item.textContent);
}

it("previews the order before release, cancels with Escape and commits only on drop", () => {
  render(<MemoryRouter><Shell /></MemoryRouter>);
  fireEvent.click(screen.getByText("Page"));
  const grip = screen.getAllByLabelText("Move pane")[0];
  grip.setPointerCapture = vi.fn();
  const main = grip.closest<HTMLElement>("[data-split-pane]")!;
  const other = screen.getByLabelText("Editor").closest<HTMLElement>("[data-split-pane]")!;
  const first = main.style.left;
  const second = other.style.left;
  expect(first).not.toEqual(second);

  fireEvent.pointerDown(grip, { clientX: 20 });
  fireEvent.pointerMove(grip, { clientX: 22 });
  expect(main.dataset.dragging).toBeUndefined();
  fireEvent.pointerMove(grip, { clientX: 700 });
  expect(main.dataset.dragging).toBe("true");
  expect(main.style.left).toBe(first);
  expect(other.style.left).toBe(first);
  fireEvent.pointerMove(grip, { clientX: 200 });
  expect(other.style.left).toBe(second);
  fireEvent.pointerMove(grip, { clientX: 700 });
  fireEvent.keyDown(window, { key: "Escape" });
  fireEvent.pointerUp(grip, { clientX: 700 });
  expect(main.dataset.dragging).toBeUndefined();
  expect(other.style.left).toBe(second);

  fireEvent.pointerDown(grip, { clientX: 20 });
  fireEvent.pointerMove(grip, { clientX: 620 });
  fireEvent.pointerUp(grip, { clientX: 620 });
  expect(main.dataset.dragging).toBeUndefined();
  expect(main.style.left).toBe(second);
  expect(other.style.left).toBe(first);
});

it("slides companion editors into swapped positions without reinserting their DOM nodes", () => {
  render(<MemoryRouter><Shell /></MemoryRouter>);
  fireEvent.click(screen.getByText("Page"));
  fireEvent.click(screen.getByText("Book"));
  const editors = screen.getAllByLabelText("Editor");
  const [page, book] = editors.map(editor => editor.closest<HTMLElement>("[data-split-pane]")!);
  const before = [page.style.left, book.style.left];
  const grip = within(page).getByLabelText("Move pane");
  fireEvent.keyDown(grip, { key: "ArrowRight", altKey: true });
  expect([page.style.left, book.style.left]).toEqual(before.reverse());
  expect(screen.getAllByLabelText("Editor")[0]).toBe(editors[0]);
});

function installCapture() {
  const capturePane = vi.fn().mockResolvedValue({ success: true, data: "data:image/jpeg;base64,dGVzdA==" });
  vi.stubGlobal("api", { app: { capturePane } });
  vi.stubGlobal("Image", class { decode() { return Promise.resolve(); } });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function(this: HTMLElement) {
    if (this.hasAttribute("data-minimized-pane")) return new DOMRect(900, 12, 64, 28);
    if (this.hasAttribute("data-split-pane")) return new DOMRect(0, 51, 548, 600);
    return new DOMRect(0, 0, 1100, 651);
  });
  vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockReturnValue(51);
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(548);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(600);
  return capturePane;
}

it("animates the captured pane into its tile and back with the same image", async () => {
  const capture = installCapture();
  render(<MemoryRouter><Shell /></MemoryRouter>);
  const draft = screen.getByLabelText("Draft");
  fireEvent.click(screen.getByText("Page"));
  fireEvent.click(screen.getByLabelText("Minimize pane"));
  await waitFor(() => expect(animateGenie).toHaveBeenCalledOnce());
  const [, outbound, landed] = vi.mocked(animateGenie).mock.calls[0];
  expect(capture).toHaveBeenCalledWith({ x: 0, y: 51, width: 548, height: 600 });
  expect(outbound.restore).toBe(false);
  expect(outbound.tile.x).toBe(900);
  act(landed);
  const tile = screen.getByRole("button", { name: "Restore Project" });
  expect(tile.querySelector("img")?.src).toBe(outbound.image.src);
  fireEvent.click(tile);
  const [, inbound, restored] = vi.mocked(animateGenie).mock.calls[1];
  expect(inbound).toEqual({ ...outbound, restore: true });
  act(restored);
  expect(screen.queryByLabelText("Restore Project")).toBeNull();
  expect(screen.getByLabelText("Draft")).toBe(draft);
  expect(draft.closest("[inert]")).toBeNull();
});

it("keeps the tile functional when capture fails and omits motion when requested", async () => {
  const capture = installCapture();
  capture.mockRejectedValueOnce(new Error("No frame"));
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  render(<MemoryRouter><Shell /></MemoryRouter>);
  fireEvent.click(screen.getByText("Page"));
  for (const captured of [false, true]) {
    fireEvent.click(screen.getByLabelText("Minimize pane"));
    const tile = await screen.findByRole("button", { name: "Restore Project" });
    expect(!!tile.querySelector("img")).toBe(captured);
    fireEvent.click(tile);
    expect(screen.queryByLabelText("Restore Project")).toBeNull();
  }
  expect(animateGenie).not.toHaveBeenCalled();
});

it("waits for the native preview frame and restores the active browser tab from one tile", async () => {
  const capturePane = installCapture();
  let ready!: () => void;
  const pending = new Promise<void>(resolve => { ready = resolve; });
  const setSuppressed = vi.fn(() => pending);
  vi.stubGlobal("api", { app: { capturePane }, browser: { onOverlayFrame: vi.fn(), setSuppressed } });
  render(<MemoryRouter><Shell group={browser} /></MemoryRouter>);
  const host = screen.getByText("Preview host");
  fireEvent.click(within(host).getByLabelText("Minimize pane"));
  expect(setSuppressed).toHaveBeenCalledWith(expect.any(String), true);
  expect(capturePane).not.toHaveBeenCalled();
  await act(async () => ready());
  await waitFor(() => expect(animateGenie).toHaveBeenCalledOnce());
  act(vi.mocked(animateGenie).mock.calls[0][2]);
  expect(screen.getByLabelText("Restore Second")).toBeTruthy();
  fireEvent.click(screen.getByLabelText("Restore First"));
  expect(select).toHaveBeenCalledWith("First");
  act(vi.mocked(animateGenie).mock.calls[1][2]);
  expect(screen.getByText("Preview host")).toBe(host);
  expect(setSuppressed).toHaveBeenLastCalledWith(expect.any(String), false);
});

it("keeps panes parked by a narrow window out of the minimized strip", () => {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 680, 600));
  render(<MemoryRouter><Shell /></MemoryRouter>);
  fireEvent.click(screen.getByText("Page"));
  expect(screen.queryByLabelText(/^Restore /)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /^Open panes/ }));
  expect(menuTitles()).toEqual(["Project", "Notes"]);
});
