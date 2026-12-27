// @vitest-environment jsdom
import { configureStore } from "@reduxjs/toolkit";
import type { Assistant } from "@mains/contracts/assistants";
import { Provider } from "react-redux";
import { MemoryRouter, useNavigate } from "react-router-dom";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { animateGenie } from "@/components/layout/split/genie";
import { MainContent } from "@/components/layout/main/main-content";
import { SplitWorkspace } from "@/components/layout/split/split-workspace";
import { useSplitLayout } from "@/components/layout/split/use-split-layout";
import { Button, Input } from "@/components/ui";
import { BrowserPanelProvider } from "@/hooks/use-browser-panel";
import { MainHeaderProvider } from "@/hooks/use-main-header";
import { usePreviewPanel } from "@/hooks/use-preview-panel";
import { PreviewTabLifecycleProvider } from "@/hooks/use-preview-tab-lifecycle";
import { LAYOUT_PANEL_ANIM_MS } from "@/lib/layout";
import { appApi } from "@/lib/transport";
import { AssistantProfileHeader } from "@/features/assistants/components/assistant-profile-header";
import { useOpenWorkspaceEditor } from "../hooks/use-open-workspace-editor";
import { useOpenDiffInEditor } from "../hooks/use-open-diff-in-editor";
import { useOpenWorkspaceReview } from "../hooks/use-open-workspace-review";
import { useAppSelector } from "@/lib/redux/hooks";
import recentItems from "@/lib/redux/slices/recentItemsSlice";
import settings from "@/lib/redux/slices/appSettingsSlice";
import workspace, { activateWorkspaceView, setActiveTab, setComposerContextKey } from "@/lib/redux/slices/workspaceSlice";
import preview, { openPreviewTab, setPreviewExpanded, syncBrowserPreviewTabs } from "@/lib/redux/slices/previewSlice";
import { PreviewPanel } from "./preview-panel";

vi.mock("@/lib/platform", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/platform")>();
  return { ...original, capabilities: { ...original.capabilities, embeddedBrowser: true } };
});
vi.mock("@/lib/redux/api/accountApi", () => ({ useGetAccountQuery: () => ({ currentData: { id: "me" } }) }));
vi.mock("@/lib/redux/api/workspaceApi", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/redux/api/workspaceApi")>(),
  useGetWorkspaceQuery: (id: string) => ({ currentData: { id, rootPath: "/repo" } }),
}));
vi.mock("./lazy-workspace-review", () => ({
  LazyWorkspaceReview: ({ workspaceId }: { workspaceId: string }) => <div aria-label="Review contents">{workspaceId}</div>,
}));
vi.mock("@/features/atlas/hooks/use-atlas-tabs", () => ({ useAtlasOwnerKey: () => "me" }));
vi.mock("./editor-content", async (importOriginal) => {
  const { EditorContent } = await importOriginal<typeof import("./editor-content")>();
  return {
    EditorContent: () => {
      const file = useAppSelector(state => state.workspace.selectedFile);
      return file?.extension === "diff" ? <EditorContent /> : <div aria-label="Editor contents">{file?.fullPath}</div>;
    },
  };
});
vi.mock("./diff-viewer", () => ({
  DiffViewer: ({ diffText, diffStyle }: { diffText: string; diffStyle: string }) =>
    <div aria-label="Editor contents" data-layout={diffStyle}>{diffText}</div>,
}));
vi.mock("@/components/layout/split/genie", () => ({ animateGenie: vi.fn() }));
vi.mock("@/hooks/use-mode-config", () => ({ useModeConfig: () => ({ mode: "developer" }) }));
vi.mock("@/hooks/use-shell-header-chrome", () => ({ useShellHeaderChrome: () => ({}) }));
vi.mock("@/hooks/use-is-dark-mode", () => ({ useIsDarkMode: () => false }));
vi.mock("@/hooks/use-mcp-app-panel", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/hooks/use-mcp-app-panel")>(),
  useMcpAppInstances() {
    const preview = usePreviewPanel();
    return preview.group.tabs.filter(tab => tab.kind === "app").map(tab => ({
      document: { id: tab.id, app: { name: tab.title, tool: "example.open" } },
      ownerKey: preview.ownerKey, isOpen: preview.activeTab?.id === tab.id, setChatHost: () => {},
    }));
  },
}));
vi.mock("./document-viewer/pdf-document", () => ({ PdfDocument: () => <div>PDF contents</div> }));
vi.mock("./document-viewer/document-fallback", () => ({ DocumentFallback: () => <div>File preview unavailable</div> }));
vi.mock("./mcp-app-workspace", () => ({ McpAppWorkspace: () => <iframe title="App canvas" /> }));

const ownerKey = JSON.stringify(["local", "run", "chat"]);
const page = (id: string) => ({ kind: "browser" as const, id, title: id, faviconUrl: null, isLoading: false, isCrashed: false });
const ok = async () => ({ success: true, data: null });
const listen = () => () => {};
const browser = {
  attach: vi.fn(ok), detach: vi.fn(ok), setSideBounds: vi.fn(), setBounds: ok, setVisible: ok,
  activateTab: vi.fn(async (_id: string): Promise<unknown> => ok()),
  getState: ok, getDownloads: ok, getHistory: ok, reload: vi.fn(), back: vi.fn(), forward: vi.fn(),
  onStateChanged: vi.fn((_listener: (state: unknown) => void) => () => {}),
  onSelectModeChanged: listen, onSelection: listen, onFindResult: listen, onShortcut: listen,
  onDownloadsChanged: listen, onHistoryChanged: listen,
};
function activePane(name: string) {
  return within(screen.getByRole("tabpanel", { name })).getByLabelText("Embedded browser");
}

function FileCommands() {
  const open = useOpenWorkspaceEditor();
  const diff = useOpenDiffInEditor();
  const workspaceId = useAppSelector(state => state.workspace.activeWorkspaceId);
  const review = useOpenWorkspaceReview(workspaceId ?? "");
  return <>
    <Button onClick={() => open({ name: "a.ts", fullPath: "/repo/a.ts", type: "file" })}>Open A</Button>
    <Button onClick={() => open({ name: "b.ts", fullPath: "/repo/b.ts", type: "file" })}>Open B</Button>
    <Button onClick={() => diff("b.ts", "+new line")}>Open diff</Button>
    <Button onClick={review}>Review mode</Button>
  </>;
}

function Shell({ mate, files }: { mate?: Assistant; files?: boolean }) {
  const controller = useSplitLayout(true, usePreviewPanel());
  return <SplitWorkspace left="0px" right="0px" sidebarCollapsed={false} mainTitle={mate?.name ?? "Chat"}
    controller={controller} previewPanel={<PreviewPanel />}>
    {mate ? <MainContent>
      <AssistantProfileHeader assistant={mate} isPanelOpen={false} onOpenDetails={() => {}} />
      <Input aria-label="Mate draft" />
    </MainContent> : <div>Conversation{files && <FileCommands />}</div>}
  </SplitWorkspace>;
}

function createStore() {
  const store = configureStore({ reducer: { appSettings: settings, workspace, preview, recentItems, backends: () => ({ activeBackendId: null }) } });
  store.dispatch(activateWorkspaceView({ key: "ws", workspaceId: "ws", providerId: "codex" }));
  store.dispatch(setComposerContextKey(ownerKey));
  return store;
}

function harness(mate?: Assistant, files = false) {
  const store = createStore();
  const initial = mate ? `/assistants?assistant=${mate.id}&run=chat` : files ? "/code/ws" : "/";
  render(<Provider store={store}><MemoryRouter initialEntries={[initial]}><BrowserPanelProvider>
    <PreviewTabLifecycleProvider><MainHeaderProvider><Shell mate={mate} files={files} /></MainHeaderProvider></PreviewTabLifecycleProvider>
  </BrowserPanelProvider></MemoryRouter></Provider>);
  return store;
}

beforeEach(() => {
  vi.stubGlobal("api", { browser });
  vi.stubGlobal("PointerEvent", MouseEvent);
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 1100, 600));
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.clearAllMocks(); });

it("replaces the workspace editor's file or diff in the same pane across chat switches", async () => {
  const store = harness(undefined, true);
  const chat = screen.getByText("Conversation");
  fireEvent.click(screen.getByRole("button", { name: "Open A" }));
  const editor = (await screen.findByLabelText("Editor contents")).closest("[data-split-pane]") as HTMLElement;
  expect(editor.dataset.splitPane).toBe("editor:ws");
  const assertTitle = (title: string) => expect(within(editor).getByText(title)).toBeTruthy();
  assertTitle("a.ts");

  fireEvent.click(within(editor).getByRole("button", { name: "Minimize pane" }));
  expect(screen.getByRole("button", { name: "Restore a.ts" })).toBeTruthy();
  act(() => store.dispatch(setComposerContextKey(JSON.stringify(["local", "run", "other"]))));
  expect(screen.getByRole("button", { name: "Restore a.ts" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Open B" }));
  assertTitle("b.ts");
  expect(screen.queryByRole("button", { name: "Restore a.ts" })).toBeNull();
  expect(editor.classList.contains("hidden")).toBe(false);

  fireEvent.click(screen.getByRole("button", { name: "Open diff" }));
  assertTitle("b.ts.diff");
  expect((await within(editor).findByLabelText("Editor contents")).textContent).toBe("+new line");
  expect(screen.getAllByLabelText("Editor contents")).toHaveLength(1);
  expect(screen.getByText("Conversation")).toBe(chat);
  await act(async () => fireEvent.click(within(editor).getByRole("button", { name: "Close b.ts.diff" })));
  expect(screen.queryByLabelText("Editor contents")).toBeNull();
  expect(store.getState().workspace.selectedFile).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Open A" }));
  await screen.findByLabelText("Editor contents");
  act(() => {
    store.dispatch(activateWorkspaceView({ key: "other-ws", workspaceId: "other-ws", providerId: "codex" }));
    store.dispatch(setComposerContextKey(JSON.stringify(["local", "run", "other-workspace-chat"])));
  });
  expect(screen.queryByLabelText("Editor contents")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Open B" }));
  expect((await screen.findByLabelText("Editor contents")).closest("[data-split-pane]")?.getAttribute("data-split-pane"))
    .toBe("editor:other-ws");
  act(() => {
    store.dispatch(activateWorkspaceView({ key: "ws", workspaceId: "ws", providerId: "codex" }));
    store.dispatch(setComposerContextKey(ownerKey));
  });
  const restored = await screen.findByLabelText("Editor contents");
  expect(restored.textContent).toBe("/repo/a.ts");
  expect(restored.closest("[data-split-pane]")?.getAttribute("data-split-pane")).toBe("editor:ws");
});

it("puts the diff layout toggle before Minimize and Close only while viewing a diff", async () => {
  harness(undefined, true);
  fireEvent.click(screen.getByRole("button", { name: "Open diff" }));
  const diff = await screen.findByLabelText("Editor contents");
  const pane = within(diff.closest<HTMLElement>("[data-split-pane]")!);
  const minimize = pane.getByRole("button", { name: "Minimize pane" });
  const actions = within(minimize.closest<HTMLElement>("[data-shell-header-actions]")!);
  const toggle = pane.getByRole("button", { name: "Switch to split diff" });
  expect(actions.getAllByRole("button")).toEqual([toggle, minimize, pane.getByRole("button", { name: "Close b.ts.diff" })]);
  expect(diff.dataset.layout).toBe("unified");
  fireEvent.click(toggle);
  expect(diff.dataset.layout).toBe("split");
  fireEvent.click(actions.getByRole("button", { name: "Switch to unified diff" }));
  expect(diff.dataset.layout).toBe("unified");
  fireEvent.click(screen.getByRole("button", { name: "Open A" }));
  expect(actions.getAllByRole("button")).toEqual([minimize, pane.getByRole("button", { name: "Close a.ts" })]);
});

it("opens a single Review pane per workspace alongside the current chat and file", async () => {
  const store = harness(undefined, true);
  act(() => store.dispatch(setActiveTab("chat")));
  const chat = screen.getByText("Conversation");
  const open = () => fireEvent.click(screen.getByRole("button", { name: "Review mode" }));
  fireEvent.click(screen.getByRole("button", { name: "Open A" }));
  open();
  const review = screen.getByLabelText("Review contents");
  const pane = review.closest<HTMLElement>("[data-split-pane]")!;
  expect(pane.dataset.splitPane).toBe("review:ws");
  expect(store.getState().workspace.activeTab).toBe("chat");
  expect(await screen.findByLabelText("Editor contents")).toBeTruthy();
  open();
  expect(screen.getAllByLabelText("Review contents")).toEqual([review]);

  fireEvent.click(within(pane).getByRole("button", { name: "Minimize pane" }));
  act(() => store.dispatch(setComposerContextKey(JSON.stringify(["local", "run", "other-chat"]))));
  expect(screen.getByRole("button", { name: "Restore Review" })).toBeTruthy();
  open();
  expect(screen.queryByRole("button", { name: "Restore Review" })).toBeNull();
  expect(pane.classList.contains("hidden")).toBe(false);
  expect(screen.getByLabelText("Review contents")).toBe(review);
  expect(screen.getByText("Conversation")).toBe(chat);

  act(() => {
    store.dispatch(activateWorkspaceView({ key: "other-ws", workspaceId: "other-ws", providerId: "codex" }));
    store.dispatch(setComposerContextKey(JSON.stringify(["local", "run", "other-workspace-chat"])));
  });
  expect(screen.queryByLabelText("Review contents")).toBeNull();
  open();
  expect(screen.getByLabelText("Review contents").textContent).toBe("other-ws");
  act(() => {
    store.dispatch(activateWorkspaceView({ key: "ws", workspaceId: "ws", providerId: "codex" }));
    store.dispatch(setComposerContextKey(ownerKey));
  });
  expect(screen.getByLabelText("Review contents").textContent).toBe("ws");
  fireEvent.click(screen.getByRole("button", { name: "Close Review" }));
  expect(screen.queryByLabelText("Review contents")).toBeNull();
  expect(store.getState().workspace.reviewTabOpen).toBe(false);
  expect(screen.getByText("Conversation")).toBe(chat);
  expect(screen.getByLabelText("Editor contents")).toBeTruthy();
});

it("keeps a Mate split with its chat and promotes the next Mate without closing the last one", () => {
  const store = createStore();
  const { result } = renderHook(() => ({
    split: useSplitLayout(true, usePreviewPanel()), navigate: useNavigate(),
  }), { wrapper: ({ children }) => <Provider store={store}>
    <MemoryRouter initialEntries={["/assistants?assistant=rae&run=chat"]}>{children}</MemoryRouter>
  </Provider> });
  const current = () => result.current.split;
  act(() => store.dispatch(openPreviewTab({ ownerKey, tab: page("site") })));
  expect(current().closeMate).toBeUndefined();
  act(() => current().open?.({ kind: "mate", id: "lee", title: "Lee" }));
  expect(current().layout.panes.map(item => item.key)).toEqual(["main", "preview:site", "mate:lee"]);
  act(() => { void result.current.navigate("/assistants?assistant=rae&run=other"); });
  expect(current().active).toBe(false);
  act(() => { void result.current.navigate("/assistants?assistant=rae&run=chat&tab=profile"); });
  expect(current().layout.panes).toHaveLength(3);
  act(() => current().closeMate?.());
  expect(current().mainMateId).toBe("lee");
  expect(current().layout.panes.map(item => item.key)).toEqual(["preview:site", "main"]);
  expect(current().preview.ownerKey).toBe("local:assistant:lee:draft");
  expect(current().closeMate).toBeUndefined();
  expect(current().preview.activeTab?.id).toBe("site");
  expect(current().layout.panes).toHaveLength(2);
});

it("shows only the minimize action for a lone Mate beside a browser and restores its draft", async () => {
  const mate = { id: "rae", name: "Rae", avatar: { shape: "sphere", color: "blue" }, isArchived: false } as Assistant;
  const store = harness(mate);
  await act(async () => { store.dispatch(openPreviewTab({ ownerKey, tab: page("site") })); });
  const main = screen.getByRole("main");
  const draft = within(main).getByRole<HTMLInputElement>("textbox", { name: "Mate draft" });
  fireEvent.change(draft, { target: { value: "Unsent draft" } });
  expect(within(main).queryByRole("button", { name: "Close Rae" })).toBeNull();
  await act(async () => fireEvent.click(within(main).getByRole("button", { name: "Minimize pane" })));
  expect(main.closest("[data-split-pane]")?.classList.contains("hidden")).toBe(true);
  expect(activePane("site")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Close preview tab" })).toBeTruthy();
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Restore Rae" })));
  expect(main.closest("[data-split-pane]")?.classList.contains("hidden")).toBe(false);
  expect(within(screen.getByRole("main")).getByRole("textbox", { name: "Mate draft" })).toBe(draft);
  expect(draft.value).toBe("Unsent draft");
});

it("tracks visits from routes and focused companions without recording divider changes", () => {
  const store = createStore();
  const { result } = renderHook(() => ({
    split: useSplitLayout(true, usePreviewPanel()), navigate: useNavigate(),
  }), { wrapper: ({ children }) => <Provider store={store}><MemoryRouter>{children}</MemoryRouter></Provider> });
  const recent = () => store.getState().recentItems.byOwner.me;
  act(() => { void result.current.navigate("/playbooks/weekly"); });
  act(() => { void result.current.navigate("/assistants?assistant=rae"); });
  act(() => { void result.current.navigate("/atlas/guide"); });
  expect(recent().map(item => item.id)).toEqual(["guide", "rae", "weekly"]);
  act(() => { void result.current.navigate("/code"); });
  act(() => result.current.split.open?.({ kind: "playbook", id: "weekly", title: "Weekly" }));
  expect(recent().map(item => item.id)).toEqual(["weekly", "guide", "rae"]);
  const before = recent();
  act(() => result.current.split.setLayout(layout => ({ ...layout, ratios: [0.3, 0.7] })));
  expect(recent()).toBe(before);
});

it("opens a link beside the PDF, minimizes each separately and closes just the PDF", async () => {
  const store = harness();
  act(() => store.dispatch(openPreviewTab({ ownerKey, tab: { kind: "document", id: "pdf",
    doc: { path: "/tmp/a.pdf", fileName: "Report.pdf", docType: "pdf" } } })));
  const pdf = screen.getByText("PDF contents");
  const file = screen.getByRole("tabpanel", { name: "Report.pdf" });
  const fileName = within(file).getByText("Report.pdf");
  expect(fileName.previousElementSibling?.matches('svg[aria-hidden="true"]')).toBe(true);
  const tools = within(file).getByRole("toolbar", { name: "Document tools" });
  expect(within(tools).getByRole("button", { name: "Zoom in" })).toBeTruthy();
  act(() => store.dispatch(syncBrowserPreviewTabs({ ownerKey, tabs: [page("Link")], activeTabId: "Link", activate: true })));
  const link = screen.getByRole("tabpanel", { name: "Link" });
  const pdfIcon = fileName.previousElementSibling!.innerHTML;
  const browserIcon = link.querySelector("[data-browser-tab-icon] svg")!.innerHTML;
  expect(browserIcon).not.toBe(pdfIcon);
  const stackIcons = Array.from(screen.getByRole("button", { name: "Open panes, Chat (3)" })
    .querySelectorAll(".pane-card svg"), icon => icon.innerHTML);
  expect(stackIcons.slice(1)).toEqual([pdfIcon, browserIcon]);
  expect(link.closest("[data-split-pane]")?.getAttribute("data-enter")).toBe("right");
  expect(screen.getByText("PDF contents")).toBe(pdf);
  expect(pdf.closest("[hidden]")).toBeNull();
  expect(file.closest("[data-split-pane]")).not.toBe(link.closest("[data-split-pane]"));
  fireEvent.click(within(file).getByLabelText("Minimize pane"));
  expect(activePane("Link")).toBeTruthy();
  expect(pdf.closest("[hidden]")).toBeTruthy();
  expect(screen.getByLabelText("Restore Report.pdf").querySelector("svg")?.innerHTML).toBe(pdfIcon);
  fireEvent.click(screen.getByLabelText("Restore Report.pdf"));
  fireEvent.click(within(link).getByLabelText("Minimize pane"));
  expect(screen.getByLabelText("Restore Link").querySelector("svg")?.innerHTML).toBe(browserIcon);
  expect(pdf.closest("[hidden]")).toBeNull();
  expect(screen.getByText("PDF contents")).toBe(pdf);
  fireEvent.click(screen.getByLabelText("Restore Link"));
  await act(async () => fireEvent.click(within(file).getByLabelText("Close preview tab")));
  expect(screen.queryByText("PDF contents")).toBeNull();
  expect(activePane("Link")).toBeTruthy();
  expect(store.getState().preview.byOwner[ownerKey].split?.layout.recent).toEqual(["main", "preview:Link"]);
});

it("puts Reload before the pane controls and reloads only its own app", () => {
  const store = harness();
  for (const id of ["Flights", "Maps"]) {
    act(() => store.dispatch(openPreviewTab({ ownerKey, tab: { kind: "app", id, title: id } })));
  }
  const flights = within(screen.getByRole("tabpanel", { name: "Flights" }));
  const maps = within(screen.getByRole("tabpanel", { name: "Maps" }));
  const original = flights.getByTitle("App canvas");
  const other = maps.getByTitle("App canvas");
  const reload = flights.getByRole("button", { name: "Reload app" });
  expect(within(reload.closest<HTMLElement>("[data-shell-header-actions]")!).getAllByRole("button")).toEqual([
    reload, flights.getByRole("button", { name: "Minimize pane" }), flights.getByRole("button", { name: "Close preview tab" }),
  ]);
  expect(reload.classList.contains("button-quiet")).toBe(true);
  expect(reload.classList.contains("button-neutral")).toBe(false);
  expect(flights.queryByRole("toolbar", { name: "App controls" })).toBeNull();
  fireEvent.click(reload);
  expect(flights.getByTitle("App canvas")).not.toBe(original);
  expect(maps.getByTitle("App canvas")).toBe(other);

  act(() => store.dispatch(setPreviewExpanded({ ownerKey, expanded: true })));
  const shared = screen.getByRole("button", { name: "Reload app" });
  expect(shared.closest("[data-shell-header-actions]")).not.toBeNull();
  const active = () => document.querySelector("[data-mcp-app-panel-visible] iframe");
  expect(active()).toBe(other);
  fireEvent.click(shared);
  expect(active()).not.toBe(other);
});

it("puts Save a copy before Minimize and Close for Markdown and video and saves the clicked file", async () => {
  const store = harness();
  const saveCopy = vi.spyOn(appApi.fileExplorer, "saveFileAs").mockResolvedValue({ success: true, data: null });
  const files = [{ fileName: "Notes.md", docType: "md" }, { fileName: "Demo.mp4", docType: "video" }] as const;
  for (const file of files) {
    act(() => store.dispatch(openPreviewTab({ ownerKey, tab: { kind: "document", id: file.fileName,
      doc: { ...file, path: `/tmp/${file.fileName}`, byteSize: Number.MAX_SAFE_INTEGER } } })));
  }
  for (const { fileName } of files) {
    const pane = within(screen.getByRole("tabpanel", { name: fileName }));
    const download = pane.getByRole("button", { name: "Save a copy of this document" });
    const actions = within(download.closest<HTMLElement>("[data-shell-header-actions]")!);
    expect(actions.getAllByRole("button")).toEqual([
      download, pane.getByRole("button", { name: "Minimize pane" }), pane.getByRole("button", { name: "Close preview tab" }),
    ]);
    expect(download.classList.contains("button-quiet")).toBe(true);
    expect(pane.queryByRole("toolbar", { name: "Document tools" })).toBeNull();
    await act(async () => fireEvent.click(download));
    expect(saveCopy).toHaveBeenLastCalledWith(`/tmp/${fileName}`, fileName);
  }
  expect(saveCopy).toHaveBeenCalledTimes(files.length);
});

it("keeps different document icons in the stack and on minimized cards", async () => {
  const store = harness();
  const types = ["pptx", "txt", "docx"] as const;
  for (const docType of types) {
    const fileName = `report.${docType}`;
    await act(async () => store.dispatch(openPreviewTab({ ownerKey, tab: { kind: "document", id: docType,
      doc: { path: `/tmp/${fileName}`, fileName, docType, byteSize: Number.MAX_SAFE_INTEGER } } })));
  }
  const openIcons = types.map(docType => {
    const title = `report.${docType}`;
    const pane = screen.getByRole("tabpanel", { name: title });
    return within(pane).getByText(title, { selector: "[data-shell-header] span" }).previousElementSibling!.innerHTML;
  });
  expect(new Set(openIcons).size).toBe(types.length);
  const group = screen.getByRole("button", { name: "Open panes, Chat (4)" });
  expect(Array.from(group.querySelectorAll(".pane-card svg"), icon => icon.innerHTML)).toEqual(openIcons);

  for (const [index, docType] of types.entries()) {
    const title = `report.${docType}`;
    await act(async () => fireEvent.click(within(screen.getByRole("tabpanel", { name: title })).getByLabelText("Minimize pane")));
    expect(screen.getByRole("button", { name: `Restore ${title}` }).querySelector("svg")?.innerHTML).toBe(openIcons[index]);
  }
});

it("restores the last browser with Genie after its panel has fully closed", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("api", { browser, app: { capturePane: async () => ({ success: true, data: "frame" }) } });
  vi.stubGlobal("Image", class { async decode() {} });
  vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockImplementation(function(this: HTMLElement) {
    if (this.hasAttribute("data-minimized-pane")) return new DOMRect(900, 12, 64, 28);
    if (this.hasAttribute("data-split-pane")) return new DOMRect(552, 51, 548, 600);
    return new DOMRect(0, 0, 1100, 651);
  });
  vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockReturnValue(51);
  vi.spyOn(HTMLElement.prototype, "offsetLeft", "get").mockReturnValue(552);
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(548);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(600);
  const store = harness();
  act(() => store.dispatch(syncBrowserPreviewTabs({ ownerKey, tabs: [page("A")], activeTabId: "A", activate: true })));
  await act(async () => vi.advanceTimersByTimeAsync(LAYOUT_PANEL_ANIM_MS));
  const pane = screen.getByRole("tabpanel", { name: "A" });
  await act(async () => fireEvent.click(within(pane).getByLabelText("Minimize pane")));
  const [, outbound, minimized] = vi.mocked(animateGenie).mock.calls[0];
  await act(async () => vi.advanceTimersByTimeAsync(LAYOUT_PANEL_ANIM_MS));
  act(minimized);
  expect(screen.queryByLabelText("Embedded browser")).toBeNull();

  fireEvent.click(screen.getByLabelText("Restore A"));
  expect(animateGenie).toHaveBeenCalledTimes(2);
  const [, inbound, restored] = vi.mocked(animateGenie).mock.calls[1];
  expect(inbound).toEqual({ ...outbound, restore: true });
  expect(activePane("A").closest("[inert]")).toBeTruthy();
  act(restored);
  expect(activePane("A").closest("[inert]")).toBeNull();
});

it("keeps two pages live and removes only the minimized native host", () => {
  const store = harness();
  act(() => store.dispatch(syncBrowserPreviewTabs({ ownerKey, tabs: [page("A")], activeTabId: "A", activate: true })));
  act(() => store.dispatch(syncBrowserPreviewTabs({ ownerKey, tabs: [page("A"), page("B")], activeTabId: "B", activate: true })));
  expect(browser.setSideBounds).toHaveBeenCalledWith(ownerKey, "A", expect.objectContaining({ width: 1100 }));
  const first = screen.getByRole("tabpanel", { name: "A" });
  fireEvent.click(within(first).getByLabelText("Minimize pane"));
  expect(browser.setSideBounds).toHaveBeenLastCalledWith(ownerKey, "A", null);
  expect(activePane("B")).toBeTruthy();
  fireEvent.click(screen.getByLabelText("Restore A"));
  expect(activePane("A")).toBeTruthy();
  expect(browser.setSideBounds).toHaveBeenLastCalledWith(ownerKey, "B", expect.any(Object));
});

it("shows live controls on both pages and runs the first click only after native activation", async () => {
  const store = harness();
  const tabs = ["A", "B"].map(tabId => ({
    ...page(tabId), tabId, url: "https://" + tabId.toLowerCase() + ".example/docs",
    canGoBack: tabId === "A", canGoForward: tabId === "B", zoomFactor: 1, deviceEmulation: { enabled: false },
  }));
  const state = { ownerKey, tabs, activeTabId: "B" };
  const publish = browser.onStateChanged.mock.calls[0][0];
  act(() => {
    store.dispatch(syncBrowserPreviewTabs({ ownerKey, tabs: [tabs[0]], activeTabId: "A", activate: true }));
    store.dispatch(syncBrowserPreviewTabs({ ...state, activate: true }));
    publish(state);
  });
  const first = screen.getByRole("tabpanel", { name: "A" });
  const second = screen.getByRole("tabpanel", { name: "B" });
  for (const pane of [first, second]) {
    const bar = within(within(pane).getByRole("toolbar", { name: "Browser navigation" }));
    for (const name of ["Back", "Forward", "Reload", "Annotate browser", "Open browser menu", "Minimize pane", "Close preview tab"]) {
      expect(bar.getByRole("button", { name })).toBeTruthy();
    }
  }
  expect(within(first).getByText("a.example")).toBeTruthy();
  expect(within(second).getByText("b.example")).toBeTruthy();
  expect((within(first).getByLabelText("Forward") as HTMLButtonElement).disabled).toBe(true);
  expect((within(second).getByLabelText("Back") as HTMLButtonElement).disabled).toBe(true);
  await waitFor(() => expect(browser.attach).toHaveBeenCalledOnce());
  let complete!: () => void;
  browser.activateTab.mockImplementationOnce(() => new Promise(resolve => {
    complete = () => resolve({ success: true, data: { ...state, activeTabId: "A" } });
  }));
  fireEvent.click(within(first).getByLabelText("Back"));
  expect(browser.activateTab).toHaveBeenCalledWith("A");
  expect(within(first).getByText("a.example")).toBeTruthy();
  expect(within(second).getByText("b.example")).toBeTruthy();
  expect(browser.back).not.toHaveBeenCalled();
  await act(async () => complete());
  expect(browser.back).toHaveBeenCalledOnce();
  expect(screen.getByRole("tabpanel", { name: "A" })).toBe(first);
  expect(screen.getByRole("tabpanel", { name: "B" })).toBe(second);
  expect(activePane("A")).toBeTruthy();

  browser.activateTab.mockResolvedValueOnce({ success: true, data: state });
  fireEvent.click(within(second).getByRole("combobox"));
  await waitFor(() => expect(document.activeElement).toBe(within(second).getByRole("combobox")));
  expect((document.activeElement as HTMLInputElement).value).toBe(tabs[1].url);
  expect(browser.back).toHaveBeenCalledOnce();
});

it("uses the split stage for nested document drag targets and restores their positions by chat", async () => {
  const store = harness();
  for (const id of ["a", "b"]) {
    act(() => store.dispatch(openPreviewTab({ ownerKey, tab: { kind: "document", id,
      doc: { path: "/tmp/" + id + ".pdf", fileName: id + ".pdf", docType: "pdf" } } })));
  }
  const second = screen.getByRole("tabpanel", { name: "b.pdf" });
  const stage = second.closest<HTMLElement>(".split-stage")!;
  vi.spyOn(stage, "getBoundingClientRect").mockReturnValue(new DOMRect(280, 0, 1100, 600));
  const grip = within(second).getByLabelText("Move pane");
  grip.setPointerCapture = vi.fn();
  fireEvent.pointerDown(grip, { clientX: 1080 });
  fireEvent.pointerMove(grip, { clientX: 820 });
  await act(async () => fireEvent.pointerUp(grip, { clientX: 820 }));
  const order = () => store.getState().preview.byOwner[ownerKey].split?.layout.panes.map(pane => pane.key);
  expect(order()).toEqual(["main", "preview:b", "preview:a"]);
  fireEvent.click(within(second).getByLabelText("Minimize pane"));
  act(() => store.dispatch(setComposerContextKey(JSON.stringify(["local", "run", "other"]))));
  expect(screen.queryByLabelText("Restore b.pdf")).toBeNull();
  act(() => store.dispatch(setComposerContextKey(ownerKey)));
  expect(screen.getByLabelText("Restore b.pdf")).toBeTruthy();
  expect(screen.getByRole("tabpanel", { name: "a.pdf" })).toBeTruthy();
  expect(order()).toEqual(["main", "preview:b", "preview:a"]);
});
