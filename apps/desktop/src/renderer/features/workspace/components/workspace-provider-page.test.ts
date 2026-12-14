// @vitest-environment jsdom

import { createElement, type ComponentProps } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MainHeaderProvider, useMainHeader } from "@/hooks/use-main-header";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { WorkspaceProviderPage } from "./workspace-provider-page";
import { WorkspaceTabs } from "./workspace-tabs";
import appSettingsReducer, {
  setBrowserPanelExpanded,
  setBrowserPanelOpen,
  setRightPaneContextKey,
} from "@/lib/redux/slices/appSettingsSlice";
import { runOwnerKey } from "../../../../shared/ui-state-keys";
import type { BrowserChatAction } from "../../../../shared/browser-chat-window";
import { voiceChatPresence } from "../lib/voice-chat-presence";
import { store } from "@/lib/redux";
import { rememberSentModel, setContextItemsForKey } from "@/lib/redux/slices/workspaceSlice";
import type { ContextBrowserItem } from "../lib/composer-context";

const annotation = (id: string, comment = "Remove this"): ContextBrowserItem => ({
  kind: "browser", id, comment, url: "https://example.com", title: "Example", timestamp: "2026-10-10T00:58:31Z",
  selector: "h1", tagName: "h1", text: "Heading", styles: {}, screenshotMimeType: "image/png",
  rect: { x: 0, y: 0, width: 100, height: 20 }, pageRect: { x: 0, y: 0, width: 100, height: 20 },
  scroll: { x: 0, y: 0 }, viewport: { width: 1000, height: 800 }, devicePixelRatio: 1,
});

function annotationChat(status = "succeeded") {
  browser.isExpanded = true;
  browser.nativeOverlay = true;
  browser.ownerKey = "annotation-test";
  browser.chatHost = document.createElement("div");
  document.body.appendChild(browser.chatHost);
  page.state = {
    runs: [], activeTab: "run-1", activeRunId: "run-1", activeRun: { id: "run-1", status },
    composerRun: { id: "run-1", status }, currentEvents: [], currentTurns: [],
    goal: "remove them", contextItems: [], uploadedFiles: [], currentWorkspace: null,
    openIssueTabs: [], openSignalTabs: [], openNoteTabs: [], showEmptyState: false, showInput: true,
    setGoal: vi.fn(), setUploadedFiles: vi.fn(), handleSelectRunTab: vi.fn(),
  };
}

const page = vi.hoisted(() => ({
  state: {} as Record<string, unknown>,
  dispatch: vi.fn(),
  mode: "developer" as "developer" | "work" | "chat",
  runQueryReady: true,
  realTabs: false,
  toggleChatPin: vi.fn(),
  isMobile: false,
  workspaceLoading: false,
  loadReview: vi.fn(),
  workspaceView: {} as { activeTab?: string; workspaceViewKey?: string; workspaceViews?: Record<string, { activeTab: string }> },
}));
vi.mock("../hooks/use-chat-actions", () => ({ useChatActions: () => ({ toggleChatPin: page.toggleChatPin }) }));
const browser = vi.hoisted(() => ({
  isExpanded: false,
  nativeOverlay: false,
  chatHost: null as HTMLElement | null,
  ownerKey: "draft",
  setChatMode: vi.fn(),
}));
const mcp = vi.hoisted(() => ({ panel: null as null | Record<string, unknown> }));
vi.mock("@/hooks/use-mcp-app-panel", () => ({ useMcpAppPanel: () => mcp.panel }));
vi.mock("../hooks/use-workspace-data", () => ({ useWorkspaceData: () => ({ currentWorkspace: page.state.currentWorkspace ?? null, loading: page.workspaceLoading }) }));
vi.mock("@/features/bridge/components/replica-workspace-view", () => ({
  ReplicaWorkspaceView: ({ initialRun }: { initialRun?: { id: string } }) =>
    createElement("div", { "data-testid": "replica-view", "data-run": initialRun?.id }, "Read-only"),
}));
vi.mock("./workspace-review", () => {
  page.loadReview();
  return {
    WorkspaceReview: ({ workspaceId }: { workspaceId: string }) =>
      createElement("div", { "data-testid": "review-view" }, workspaceId),
  };
});

vi.mock("@/hooks/use-browser-panel", () => ({
  useBrowserPanel: () => ({
    isExpanded: browser.isExpanded,
    nativeOverlay: browser.nativeOverlay,
    chatVisible: true,
    chatHost: browser.chatHost,
    ownerKey: browser.ownerKey,
    chatMode: "input",
    setChatMode: browser.setChatMode,
  }),
}));

vi.mock("@/hooks/use-active-space", () => ({
  useActiveSpace: () => ({
    activeSpaceId: "space-codex",
    activeSpace: { id: "space-codex", providerId: "codex", mode: "developer" },
  }),
}));

vi.mock("@/features/workspace/hooks", () => ({
  useWorkspacePage: () => ({ runsLoaded: true,
    currentTurns: [], history: { historical: false },
    tabRuns: page.state.runs ?? [], contextParts: { spaceId: "space-codex" }, useProjectChats: false,
    conversationSettings: { model: "", config: {} }, conversationSettingsReady: true,
    setConversationSettings: vi.fn(), handleSettingsConfigChange: vi.fn(), ...page.state }),
  useToolApproval: () => ({ pendingApprovals: [], respond: vi.fn() }),
  usePluginLogoMap: () => new Map(),
  useProviderAuthTerminal: () => ({ session: null }),
  PluginLogoProvider: ({ children }: { children: React.ReactNode }) => children,
}));

vi.mock("@/features/workspace/components", () => ({
  WorkspaceEmptyState: () => createElement("div", { "data-testid": "empty" }),
  WorkspaceEvents: () => createElement("div", { "data-testid": "events" }),
  WorkspaceInput: ({ layout, floatingStatusPlaceholder, onSubmit }: { layout?: string; floatingStatusPlaceholder?: string | null; onSubmit: () => void }) =>
    createElement("div", {
      "data-testid": layout === "centered" ? "centered-input" : layout === "floating" ? "browser-input" : "pinned-input",
      "data-status-placeholder": floatingStatusPlaceholder ?? "",
      onClick: () => onSubmit(),
    }),
  WorkspaceTabs: (props: ComponentProps<typeof WorkspaceTabs>) =>
    createElement("div", { "data-testid": "tabs" }, page.realTabs && createElement(WorkspaceTabs, props)),
  TerminalSection: () => null,
  WorkspaceTerminal: () => null,
  GoalSummaryBar: () => null,
  TodoSummaryBar: () => null,
}));

vi.mock("@/lib/provider-variants", () => ({
  getProviderVariantById: (id: string) => ({
    providerId: id, variant: id === "claude_code" ? "claude" : "codex", label: id === "claude_code" ? "Claude" : "Codex",
    icon: () => createElement("span", { "data-provider": id }),
  }),
  PROVIDER_VARIANTS: { codex: { icon: () => createElement("span", null) } },
  getProviderVariant: () => ({
    providerId: "codex",
    planExit: null,
    enableForkRun: false,
    enableSuggestions: false,
    label: "Codex",
    supportsGoalMode: false,
    icon: () => createElement("span", { "data-provider": "codex" }),
  }),
}));

vi.mock("@/lib/platform", () => ({ isElectron: true, useIsMobile: () => page.isMobile }));

vi.mock("@/lib/redux/api", () => ({
  useAbortRunMutation: () => [vi.fn()],
  useGetAccountQuery: () => ({}),
  useGetCollectionQuery: () => ({}),
  useGetProviderByIdQuery: () => ({}),
  useGetWorkspaceQuery: () => ({}),
  useUpdateProviderMutation: () => [vi.fn()],
  useGetRunByIdQuery: (id: string) => ({
    currentData: page.runQueryReady
      ? (page.state.runs as { id: string; title: string; goal: string }[])?.find((run) => run.id === id)
      : undefined,
  }),
}));
vi.mock("./chat-actions-menu", () => ({
  ChatActionsMenu: () => createElement("button", null, "Chat options"),
}));

vi.mock("@/lib/redux/hooks", () => ({
  useAppDispatch: () => page.dispatch,
  useAppSelector: (selector: (state: unknown) => unknown) =>
    selector({
      workspace: { selectedCollectionId: null, workspaceViews: {}, ...page.workspaceView },
      backends: { activeBackendId: null },
      appSettings: { onboardingCompleted: true },
    }),
}));

vi.mock("@/hooks/use-bottom-terminal", () => ({
  useBottomTerminal: () => ({ isOpen: false }),
}));
vi.mock("@/hooks/use-mode-config", () => ({
  useModeConfig: () => ({ mode: page.mode, showTabs: page.mode === "developer", showChangesTab: page.mode === "developer", showTerminal: false }),
}));
vi.mock("@/hooks/use-workspace-route-top-rounding", () => ({
  useWorkspaceRouteTopRounding: () => "",
}));
vi.mock("@/components/layout/sidebar/project-icon", () => ({
  ProjectIcon: () => null,
}));

vi.mock("./new-conversation-context-select", () => ({
  NewConversationContextSelect: ({ workspace, onChange }: {
    workspace: { id: string } | null;
    onChange: (selection: { workspaceId: string }) => void;
  }) => createElement("button", {
    "data-testid": "conversation-context",
    "data-workspace": workspace?.id ?? "",
    onClick: () => onChange({ workspaceId: "workspace-2" }),
  }),
}));

function Header() {
  const { header, firstTabActive } = useMainHeader();
  return createElement("header", { "data-first-tab-active": String(firstTabActive) }, header);
}
function AssistantLocation() {
  return createElement("output", { "data-testid": "assistant-route" }, useLocation().search);
}

function pageElement(browserChatOnly = false) {
  return createElement(
    MemoryRouter,
    null,
    createElement(MainHeaderProvider, null,
      createElement(Header),
      createElement(WorkspaceProviderPage, {
        providerId: "codex",
        variant: "codex",
        browserChatOnly,
      }),
    ),
  );
}

function renderPage(browserChatOnly = false) {
  return render(pageElement(browserChatOnly));
}

afterEach(() => {
  cleanup();
  store.dispatch(setContextItemsForKey({ key: "annotation-test", items: [] }));
  (mcp.panel?.chatHost as HTMLElement | undefined)?.remove();
  mcp.panel = null;
  browser.isExpanded = false;
  browser.nativeOverlay = false;
  browser.chatHost?.remove();
  browser.chatHost = null;
  browser.ownerKey = "draft";
  browser.setChatMode.mockClear();
  page.dispatch.mockReset();
  page.mode = "developer";
  page.runQueryReady = true;
  page.realTabs = false;
  page.isMobile = false;
  page.workspaceLoading = false;
  page.workspaceView = {};
  vi.unstubAllGlobals();
});

describe("WorkspaceProviderPage while changing spaces", () => {
  const linkedRun = (historyOnly = false) => createElement(MemoryRouter, { initialEntries: ["/code/runs/run-1"] },
    createElement(MainHeaderProvider, null, createElement(Routes, null,
      createElement(Route, { path: "/code/runs/:runId", element: createElement(WorkspaceProviderPage, historyOnly ? { providerId: "copilot_cli", variant: "history" } : { providerId: "codex", variant: "codex" }) }),
      createElement(Route, { path: "/code", element: createElement("div", { "data-testid": "mode-home" }) }),
      createElement(Route, { path: "/assistants", element: createElement(AssistantLocation) }),
    )),
  );
  const route = () => render(linkedRun());

  it("loads Review on demand and keeps the tab bar mounted while the viewer loads", async () => {
    const run = { id: "run-1", status: "succeeded", providerId: "codex", mode: "developer" };
    page.state = {
      runs: [run], activeTab: run.id, activeRunId: run.id, activeRun: run, composerRun: run,
      currentEvents: [], currentWorkspace: { id: "ws", rootPath: "/repo" },
      openIssueTabs: [], openSignalTabs: [], openNoteTabs: [], reviewTabOpen: true,
      showInput: true, goal: "", uploadedFiles: [],
    };
    const view = renderPage();
    const tabs = screen.getByTestId("tabs");
    expect(page.loadReview).not.toHaveBeenCalled();

    page.state.activeTab = "review";
    view.rerender(pageElement());
    expect(screen.getByText("Loading changes…")).toBeTruthy();
    expect(screen.getByTestId("tabs")).toBe(tabs);
    expect((await screen.findByTestId("review-view")).textContent).toBe("ws");
    expect(page.loadReview).toHaveBeenCalledOnce();

    page.state.activeTab = run.id;
    view.rerender(pageElement());
    expect(screen.queryByTestId("review-view")).toBeNull();
    expect(screen.getByTestId("pinned-input")).toBeTruthy();

    page.state.activeTab = "review";
    view.rerender(pageElement());
    expect(screen.getByTestId("review-view").textContent).toBe("ws");
    expect(screen.queryByText("Loading changes…")).toBeNull();
    expect(page.loadReview).toHaveBeenCalledOnce();
  });

  it("redirects an old assistant Code link before mounting the workspace composer", async () => {
    page.state = { runs: [{ id: "run-1", assistantId: "testflight", mode: "developer", workspaceId: "mains" }] };
    route();
    const target = await screen.findByTestId("assistant-route");
    expect(new URLSearchParams(target.textContent ?? "").get("assistant")).toBe("testflight");
    expect(new URLSearchParams(target.textContent ?? "").get("run")).toBe("run-1");
    expect(screen.queryByTestId("pinned-input")).toBeNull();
    expect(screen.queryByTestId("centered-input")).toBeNull();
  });

  it("opens saved Copilot conversations without mounting any interactive composer", async () => {
    page.state = { runs: [{ id: "run-1", mode: "developer", providerId: "copilot_cli", isReplica: false }] };
    render(linkedRun(true));
    expect((await screen.findByTestId("replica-view")).getAttribute("data-run")).toBe("run-1");
    expect(screen.queryByTestId("pinned-input")).toBeNull();
    expect(screen.queryByTestId("centered-input")).toBeNull();
  });

  it("opens a synced conversation without mounting an interactive composer", async () => {
    page.state = { runs: [{ id: "run-1", mode: "developer", providerId: "codex", isReplica: true, ownerBackendId: "source" }], currentWorkspace: null };
    route();
    await waitFor(() => expect(screen.getByTestId("replica-view")).toBeTruthy());
    expect(screen.queryByTestId("pinned-input")).toBeNull();
    expect(screen.queryByTestId("centered-input")).toBeNull();
  });

  it("leaves a Code replica link when switching to Work", async () => {
    page.state = { runs: [{ id: "run-1", mode: "developer", providerId: "codex", isReplica: true }] };
    const view = route();
    await screen.findByTestId("replica-view");
    page.mode = "work";
    view.rerender(linkedRun());
    await screen.findByTestId("mode-home");
    expect(screen.queryByTestId("replica-view")).toBeNull();
  });

  it("restores only the saved Work conversation when a Code replica is currently selected", async () => {
    page.mode = "work";
    const codeRun = { id: "code-replica", mode: "developer", providerId: "codex", isReplica: true };
    const workRun = { id: "work-replica", mode: "work", providerId: "claude_code", isReplica: true };
    page.state = { runs: [codeRun, workRun] };
    page.workspaceView = { activeTab: codeRun.id,
      workspaceViewKey: JSON.stringify(["local", null, null, "developer", "remote-workspace"]),
      workspaceViews: { [JSON.stringify(["local", null, null, "work", null])]: { activeTab: workRun.id } },
    };
    renderPage();
    expect((await screen.findByTestId("replica-view")).getAttribute("data-run")).toBe(workRun.id);
  });

  it("keeps source remote control interactive even with a previously selected replica workspace", () => {
    page.state = { runs: [{ id: "run-1", isReplica: false, ownerBackendId: "source" }], activeTab: "run-1",
      activeRunId: "run-1", activeRun: { id: "run-1", status: "succeeded" }, composerRun: { id: "run-1" },
      currentWorkspace: { id: "old-workspace", isReplica: true }, currentEvents: [], currentTurns: [],
      openIssueTabs: [], openSignalTabs: [], openNoteTabs: [], showEmptyState: false, showInput: true, goal: "", uploadedFiles: [] };
    route();
    expect(screen.getByTestId("pinned-input")).toBeTruthy();
    expect(screen.queryByTestId("replica-view")).toBeNull();
  });

  it("waits for backend ownership before offering controls for a direct run link", () => {
    page.state = { runs: [], currentWorkspace: null };
    page.runQueryReady = false;
    route();
    expect(screen.getByText("Loading conversation…")).toBeTruthy();
    expect(screen.queryByTestId("pinned-input")).toBeNull();
  });

  it("waits for workspace ownership before mounting provider controls on a cold load", () => {
    page.state = { runs: [], currentWorkspace: null };
    page.workspaceLoading = true;
    renderPage();
    expect(screen.getByText("Loading conversation…")).toBeTruthy();
    expect(screen.queryByTestId("pinned-input")).toBeNull();
    expect(screen.queryByTestId("centered-input")).toBeNull();
  });

  it("shows a compact completed-run question action above the composer and opens input only on request", () => {
    const run = { id: "run-1", status: "succeeded", providerId: "codex", goal: "Question" };
    page.state = { runs: [run], activeTab: run.id, activeRunId: run.id, activeRun: run, composerRun: run,
      currentEvents: [{ id: "artifact-12", type: "artifact", content: "Which environment?", timestamp: new Date(),
        metadata: { kind: "report", source: "codex_async_questions", questions: [{ title: "Which environment?", options: ["Staging", "Production"] }] } }],
      currentTurns: [], currentWorkspace: null, openIssueTabs: [], openSignalTabs: [], openNoteTabs: [],
      showEmptyState: false, isEmptyStatePending: false, showNewRunTab: false, showInput: true, goal: "", uploadedFiles: [] };
    renderPage();
    const pending = screen.getByRole("button", { name: "Answer pending questions" });
    const composer = screen.getByTestId("pinned-input");
    expect(screen.queryByRole("textbox", { name: "Custom answer" })).toBeNull();
    expect(composer.closest("[hidden]")).toBeNull();
    expect(screen.getByTestId("events").compareDocumentPosition(pending) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(pending.compareDocumentPosition(composer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(pending);
    const option = screen.getByRole("button", { name: "Staging" });
    expect(screen.getByRole("textbox", { name: "Custom answer" })).toBeTruthy();
    expect(screen.getByTestId("events").compareDocumentPosition(option) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(option.compareDocumentPosition(composer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(composer.closest("[hidden]")).toBeTruthy();
  });

  it.each([true, false])("consumes floating annotations in the parent only after an accepted send (%s)", async (accepted) => {
    annotationChat();
    const sent = annotation("sent");
    store.dispatch(setContextItemsForKey({ key: browser.ownerKey, items: [sent] }));
    page.state.contextItems = [sent];
    page.state.handleExecute = vi.fn().mockResolvedValue(accepted ? "run-1" : null);
    page.dispatch.mockImplementation(store.dispatch);
    let onAction: ((action: BrowserChatAction) => void) | undefined;
    const postAction = vi.fn(async (action: BrowserChatAction) => {
      onAction?.(structuredClone(action));
      return { success: true };
    });
    vi.stubGlobal("api", { browserChat: { publishContext: vi.fn(), postAction,
      onAction: (callback: typeof onAction) => { onAction = callback; return vi.fn(); } } });
    renderPage();
    renderPage(true);
    fireEvent.click(screen.getByTestId("browser-input"));
    await waitFor(() => expect(page.state.handleExecute).toHaveBeenCalledOnce());
    await waitFor(() => expect(postAction).toHaveBeenCalledWith(expect.objectContaining({ type: "draft" })));
    expect(store.getState().workspace.contextItemsByKey[browser.ownerKey]).toEqual(accepted ? [] : [sent]);
    expect(postAction.mock.calls.some(([action]) => action.type === "contextSubmitted")).toBe(accepted);
  });

  it("preserves new annotations and edits made while a floating send is pending", async () => {
    annotationChat();
    const sent = [annotation("first"), annotation("second")];
    store.dispatch(setContextItemsForKey({ key: browser.ownerKey, items: sent }));
    page.state.contextItems = sent;
    let finish!: (id: string) => void;
    page.state.handleExecute = vi.fn(() => new Promise<string>((resolve) => { finish = resolve; }));
    page.dispatch.mockImplementation(store.dispatch);
    let onAction: ((action: BrowserChatAction) => void) | undefined;
    const postAction = vi.fn(async (action: BrowserChatAction) => { onAction?.(structuredClone(action)); return { success: true }; });
    vi.stubGlobal("api", { browserChat: { publishContext: vi.fn(), postAction,
      onAction: (callback: typeof onAction) => { onAction = callback; return vi.fn(); } } });
    renderPage();
    renderPage(true);
    fireEvent.click(screen.getByTestId("browser-input"));
    await waitFor(() => expect(page.state.handleExecute).toHaveBeenCalledOnce());
    const edited = annotation("second", "Keep this new comment");
    const added = annotation("new");
    store.dispatch(setContextItemsForKey({ key: browser.ownerKey, items: [structuredClone(sent[0]), edited, added] }));
    await act(async () => { finish("run-1"); });
    await waitFor(() => expect(store.getState().workspace.contextItemsByKey[browser.ownerKey]).toEqual([edited, added]));
  });

  it("clears queued annotations even when an IPC echo replaces their object identities", async () => {
    annotationChat("running");
    const sent = annotation("sent");
    const added = annotation("new");
    store.dispatch(setContextItemsForKey({ key: browser.ownerKey, items: [sent] }));
    page.state.runQueue = { queue: { mode: "queue", messages: [] } };
    const postAction = vi.fn(async (action: BrowserChatAction) => {
      if (action.type === "queueSubmit") {
        store.dispatch(setContextItemsForKey({ key: browser.ownerKey, items: structuredClone([sent, added]) }));
      }
      return { success: true };
    });
    page.dispatch.mockImplementation(store.dispatch);
    vi.stubGlobal("api", { browserChat: { postAction } });
    renderPage(true);
    fireEvent.click(screen.getByTestId("browser-input"));
    await waitFor(() => expect(postAction).toHaveBeenCalledWith(expect.objectContaining({ type: "queueSubmit" })));
    await waitFor(() => expect(store.getState().workspace.contextItemsByKey[browser.ownerKey]).toEqual([added]));
  });
  it("shows the chat-wide file overlay and adds dropped files to the composer", () => {
    const existing = { file: new File(["old"], "old.txt", { type: "text/plain" }), type: "document" as const };
    const setUploadedFiles = vi.fn();
    page.mode = "chat";
    page.state = {
      runs: [{ id: "chat-1", goal: "Chat", status: "succeeded" }], runsLoaded: true,
      activeTab: "chat-1", activeRunId: "chat-1", activeRun: { id: "chat-1", status: "succeeded" },
      composerRun: { id: "chat-1", status: "succeeded" },
      openIssueTabs: [], openSignalTabs: [], openNoteTabs: [],
      showEmptyState: false, isEmptyStatePending: false, showNewRunTab: false,
      currentWorkspace: null, currentEvents: [], currentTurns: [], goal: "",
      uploadedFiles: [existing], setUploadedFiles,
    };
    const NativeURL = URL;
    vi.stubGlobal("URL", class extends NativeURL {
      static createObjectURL = vi.fn(() => "blob:image");
    });
    renderPage();
    const transcript = screen.getByTestId("events");
    const chat = transcript.parentElement!.parentElement!;
    const image = new File(["image"], "photo.png", { type: "image/png" });

    fireEvent.dragEnter(transcript, { dataTransfer: { types: ["text/plain"], files: [] } });
    expect(screen.queryByText("Add files")).toBeNull();

    fireEvent.dragEnter(transcript, { dataTransfer: { types: ["Files"], files: [image] } });
    expect(screen.getByText("Add files")).toBeTruthy();
    expect(screen.getByText("Drop a file here to attach it to the conversation")).toBeTruthy();
    fireEvent.drop(transcript, { dataTransfer: { types: ["Files"], files: [image] } });
    expect(screen.queryByText("Add files")).toBeNull();
    expect(setUploadedFiles).toHaveBeenCalledExactlyOnceWith([
      existing, { file: image, type: "image", preview: "blob:image" },
    ]);

    fireEvent.dragEnter(chat, { dataTransfer: { types: ["Files"], files: [image] } });
    fireEvent.dragEnter(screen.getByTestId("pinned-input"), { dataTransfer: { types: ["Files"], files: [image] } });
    fireEvent.dragLeave(transcript, { relatedTarget: screen.getByTestId("pinned-input"), dataTransfer: { types: ["Files"] } });
    expect(screen.getByText("Add files")).toBeTruthy();
    fireEvent.dragLeave(chat, { relatedTarget: document.body, dataTransfer: { types: ["Files"] } });
    expect(screen.queryByText("Add files")).toBeNull();
  });

  it("registers only its visible main transcript, never the editor's composer target or floating child", () => {
    const run = { id: "voice", goal: "Voice chat", status: "succeeded" };
    page.state = { runs: [run], runsLoaded: true, activeTab: run.id, activeRunId: run.id, activeRun: run,
      composerRun: run, selectedFile: null, openIssueTabs: [], openSignalTabs: [], openNoteTabs: [],
      showEmptyState: false, isEmptyStatePending: false, showNewRunTab: false,
      currentWorkspace: { id: "workspace-1", rootPath: "/tmp/workspace-1" },
      currentEvents: [], currentTurns: [], goal: "", uploadedFiles: [] };
    const content = () => createElement(MemoryRouter, null, createElement(MainHeaderProvider, null,
      createElement(WorkspaceProviderPage, { providerId: "codex", variant: "codex" })));
    const view = render(content());
    expect(voiceChatPresence.getSnapshot().has("voice")).toBe(true);
    page.state = { ...page.state, activeTab: "editor", activeRun: null, activeRunId: null };
    view.rerender(content());
    expect(voiceChatPresence.getSnapshot().has("voice")).toBe(false);
    page.state = { ...page.state, activeTab: run.id, activeRun: run, activeRunId: run.id };
    view.rerender(content());
    expect(voiceChatPresence.getSnapshot().has("voice")).toBe(true);
    browser.isExpanded = true;
    view.rerender(content());
    expect(voiceChatPresence.getSnapshot().has("voice")).toBe(false);
    browser.isExpanded = false;
    page.state = { ...page.state, isEmptyStatePending: true };
    view.rerender(content());
    expect(voiceChatPresence.getSnapshot().has("voice")).toBe(false);
    view.unmount();
    page.state = { ...page.state, isEmptyStatePending: false };
    renderPage(true);
    expect(voiceChatPresence.getSnapshot().has("voice")).toBe(false);
  });

  it("keeps floating queue submissions separate from the parent's current draft", () => {
    const submitSnapshot = vi.fn();
    const setDraft = vi.fn();
    const steer = vi.fn();
    const reorder = vi.fn();
    page.state = {
      runs: [], activeTab: "run-1", activeRunId: "run-1", composerRun: { id: "run-1", status: "running" },
      activeRun: { id: "run-1", status: "running" }, currentEvents: [], currentTurns: [],
      goal: "newer typing", contextItems: [], uploadedFiles: [], currentWorkspace: null,
      openIssueTabs: [], openSignalTabs: [], openNoteTabs: [], showEmptyState: false, showInput: true,
      handleQueueSnapshot: submitSnapshot, setGoal: setDraft, runQueue: { onSteer: steer, onReorder: reorder },
    };
    browser.isExpanded = true; browser.nativeOverlay = true;
    let onAction: ((action: BrowserChatAction) => void) | undefined;
    vi.stubGlobal("api", { browserChat: { publishContext: vi.fn(), onAction: (callback: typeof onAction) => { onAction = callback; return vi.fn(); } } });
    renderPage();
    act(() => onAction?.({ type: "queueSubmit", ownerKey: "draft", draft: "frozen input", items: [], uploads: [], model: "snapshot-model", additionalDirectories: ["/snapshot"] }));
    expect(submitSnapshot).toHaveBeenCalledExactlyOnceWith({ text: "frozen input", contextItems: [], files: [], model: "snapshot-model", additionalDirectories: ["/snapshot"], conversationSettings: undefined, editingId: undefined });
    expect(setDraft).not.toHaveBeenCalled();
    act(() => onAction?.({ type: "queueAction", ownerKey: "draft", action: "steer", id: "input" }));
    expect(steer).toHaveBeenCalledExactlyOnceWith("input");
    act(() => onAction?.({ type: "queueAction", ownerKey: "other-owner", action: "steer", id: "other" }));
    expect(steer).toHaveBeenCalledOnce();
    act(() => onAction?.({ type: "queueReorder", ownerKey: "draft", orderedIds: ["second", "first"] }));
    expect(reorder).toHaveBeenCalledExactlyOnceWith(["second", "first"]);
    act(() => onAction?.({ type: "queueReorder", ownerKey: "other-owner", orderedIds: ["first", "second"] }));
    expect(reorder).toHaveBeenCalledOnce();
  });

  it("preserves automatic versus user settings intent from the native floating composer", () => {
    const changeModel = vi.fn();
    const changeSettings = vi.fn();
    page.state = {
      runs: [], activeTab: "run-1", activeRunId: "run-1", composerRun: { id: "run-1", status: "succeeded" },
      activeRun: { id: "run-1", status: "succeeded" }, currentEvents: [], currentTurns: [],
      goal: "", contextItems: [], uploadedFiles: [], currentWorkspace: null,
      openIssueTabs: [], openSignalTabs: [], openNoteTabs: [], showEmptyState: false, showInput: true,
      handleModelChange: changeModel, setConversationSettings: changeSettings,
    };
    browser.isExpanded = true; browser.nativeOverlay = true;
    let onAction: ((action: BrowserChatAction) => void) | undefined;
    vi.stubGlobal("api", { browserChat: { publishContext: vi.fn(), onAction: (callback: typeof onAction) => { onAction = callback; return vi.fn(); } } });
    renderPage();
    const settings = { model: "model-a", config: { modelReasoningEffort: "high" } };
    for (const source of ["automatic", "user"] as const) {
      act(() => onAction?.({ type: "model", ownerKey: "draft", providerId: "codex", model: "model-a", source }));
      expect(changeModel).toHaveBeenLastCalledWith("model-a", source);
      act(() => onAction?.({ type: "conversationSettings", ownerKey: "draft", settings, source }));
      expect(changeSettings).toHaveBeenLastCalledWith(settings, source);
    }
    act(() => onAction?.({ type: "conversationSettings", ownerKey: "another-owner", settings, source: "automatic" }));
    expect(changeSettings).toHaveBeenCalledTimes(2);
  });

  it.each(["editor", "new-run"])("keeps the actual run tabs mounted while loading a workspace with a saved %s tab", async (activeTab) => {
    page.realTabs = true;
    const run = { id: "run-1", title: "Existing run", goal: "Existing run", status: "succeeded" };
    const selectRun = vi.fn();
    page.state = {
      runs: [run], runsLoaded: true, activeTab: run.id, activeRunId: run.id, activeRun: run,
      selectedFile: null, openIssueTabs: [], openSignalTabs: [], openNoteTabs: [],
      showEmptyState: false, isEmptyStatePending: false, showNewRunTab: false,
      currentWorkspace: { id: "workspace-1", rootPath: "/tmp/workspace-1" },
      currentEvents: [], currentTurns: [], goal: "", uploadedFiles: [],
      handleSelectRunTab: selectRun,
    };
    const content = () => createElement(MemoryRouter, null, createElement(MainHeaderProvider, null,
      createElement(Header), createElement(WorkspaceProviderPage, { providerId: "codex", variant: "codex" })));
    let view!: ReturnType<typeof render>;
    await act(async () => { view = render(content()); });
    const tabs = screen.getByTestId("tabs");
    const tab = screen.getByText("Existing run").closest('[role="button"]');
    expect(tab).toBeTruthy();

    // The restored editor/new-run tab means this is not an empty-state candidate.
    // Its run list still has to load before replacing the previous strip.
    page.state = { ...page.state, runs: [], runsLoaded: false, activeTab, activeRunId: null,
      activeRun: null, selectedFile: activeTab === "editor" ? { name: "settings.ts" } : null,
      showNewRunTab: activeTab === "new-run", currentWorkspace: { id: "workspace-2", rootPath: "/tmp/workspace-2" } };
    view.rerender(content());
    expect(screen.getByTestId("tabs")).toBe(tabs);
    expect(screen.getByText("Existing run").closest('[role="button"]')).toBe(tab);

    const nextRun = { ...run, id: "run-2", title: "Next run" };
    const nextSelectRun = vi.fn();
    page.state = { ...page.state, runs: [nextRun], runsLoaded: true, handleSelectRunTab: nextSelectRun };
    view.rerender(content());
    expect(screen.getByTestId("tabs")).toBe(tabs);
    expect(screen.queryByText("Existing run")).toBeNull();
    const nextTab = screen.getByText("Next run").closest('[role="button"]')!;
    fireEvent.click(nextTab);
    expect(nextSelectRun).toHaveBeenCalledExactlyOnceWith(nextRun.id);
    expect(selectRun).not.toHaveBeenCalled();

    // Selecting a different tab in the loaded workspace must retain the run node.
    page.state = { ...page.state, activeTab: nextRun.id, activeRunId: nextRun.id, activeRun: nextRun };
    view.rerender(content());
    expect(screen.getByText("Next run").closest('[role="button"]')).toBe(nextTab);
  });

  it("moves a pinned Code tab before workspace tools and retains its selection and node", () => {
    page.realTabs = true;
    const ordinary = { id: "regular-chat", title: "Regular chat", goal: "", status: "succeeded" };
    const chat = { ...ordinary, id: "pinnable-chat", title: "Pinnable chat", pinnedAt: null,
      mode: "developer", workspaceId: "workspace-1", providerId: "codex", previousProviderIds: ["claude_code"] };
    page.state = {
      runs: [ordinary, chat], runsLoaded: true, activeTab: chat.id, activeRunId: chat.id, activeRun: chat,
      selectedFile: { name: "readme.md" }, openIssueTabs: [], openSignalTabs: [], openNoteTabs: [],
      showEmptyState: false, isEmptyStatePending: false, showNewRunTab: false,
      currentWorkspace: null, currentEvents: [], currentTurns: [], goal: "", uploadedFiles: [],
    };
    const content = () => createElement(MemoryRouter, null, createElement(MainHeaderProvider, null,
      createElement(Header), createElement(WorkspaceProviderPage, { providerId: "codex", variant: "codex" })));
    const view = render(content());
    const tab = screen.getByText(chat.title).closest<HTMLElement>('[role="button"]')!;
    const icons = within(tab).getByTitle("Claude, Codex (current)");
    expect(Array.from(icons.children, icon => icon.getAttribute("data-provider"))).toEqual(["claude_code", "codex"]);
    const viewport = tab.closest("[data-tab-viewport]")!;
    expect(viewport.firstElementChild).not.toBe(tab);
    fireEvent.click(within(tab).getByRole("button", { name: "Chat options" }));
    expect(screen.queryByRole("menuitem", { name: "Handoff" })).toBeNull();
    fireEvent.click(screen.getByRole("menuitem", { name: "Pin" }));
    expect(page.toggleChatPin).toHaveBeenLastCalledWith(chat);

    const pinned = { ...chat, pinnedAt: Date.now() };
    page.state = { ...page.state, runs: [pinned, ordinary], activeRun: pinned };
    view.rerender(content());
    expect(viewport.firstElementChild).toBe(tab);
    expect(tab.getAttribute("data-tab-active")).toBe("true");
    expect(within(tab).getByRole("img", { name: "Pinned chat" })).toBeTruthy();
    expect(tab.closest("header")?.getAttribute("data-first-tab-active")).toBe("true");
    fireEvent.click(within(tab).getByRole("button", { name: "Chat options" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Unpin" }));
    expect(page.toggleChatPin).toHaveBeenLastCalledWith(pinned);
  });

  it.each([false, true])("uses one project-chat tab without New run or close controls (mobile=%s)", async (mobile) => {
    page.realTabs = true;
    page.isMobile = mobile;
    const first = { id: "first-chat", title: "First chat", goal: "", status: "succeeded" };
    page.state = {
      useProjectChats: true, runs: [first], runsLoaded: true, activeTab: first.id,
      activeRunId: first.id, activeRun: first, selectedFile: null,
      openIssueTabs: [], openSignalTabs: [], openNoteTabs: [],
      showEmptyState: false, isEmptyStatePending: false, showNewRunTab: false,
      currentWorkspace: null, currentEvents: [], currentTurns: [], goal: "", uploadedFiles: [],
    };
    const content = () => createElement(MemoryRouter, null, createElement(MainHeaderProvider, null,
      createElement(Header), createElement(WorkspaceProviderPage, { providerId: "codex", variant: "codex" })));
    const view = render(content());
    const tab = screen.getByRole("tab", { name: "First chat" });
    expect(screen.queryByRole("button", { name: "New run" })).toBeNull();
    expect(tab.closest('[data-tab-strip]')).toBeTruthy();
    expect(tab.getAttribute("aria-selected")).toBe("true");
    const next = { ...first, id: "second-chat", title: "Second chat" };
    page.state = { ...page.state, runs: [next], activeTab: next.id, activeRunId: next.id, activeRun: next };
    view.rerender(content());
    expect(screen.getByRole("tab", { name: "Second chat" })).toBe(tab);
    expect(screen.queryByRole("button", { name: /Close/ })).toBeNull();
    page.state = { ...page.state, activeTab: "new-run", activeRunId: null, activeRun: null, tabRuns: [], showNewRunTab: true };
    view.rerender(content());
    expect(screen.getByRole("tab", { name: "New run" })).toBe(tab);
    expect(screen.getByTestId("centered-input")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "New run" })).toBeNull();
  });

  it("keeps a New run tab on a confirmed empty workspace without a plus button", () => {
    page.realTabs = true;
    page.state = {
      useProjectChats: true, runs: [], runsLoaded: true, activeTab: "new-run", activeRunId: null,
      activeRun: null, selectedFile: null, openIssueTabs: [], openSignalTabs: [], openNoteTabs: [],
      showEmptyState: true, isEmptyStatePending: false, showNewRunTab: true,
      currentWorkspace: null, currentEvents: [], currentTurns: [], goal: "", uploadedFiles: [],
    };
    renderPage();
    expect(screen.getByRole("tab", { name: "New run" })).toBeTruthy();
    expect(screen.getByTestId("centered-input")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "New run" })).toBeNull();
  });

  it("keeps editor tabs and returns to the selected project chat through its tab", () => {
    page.realTabs = true;
    const chat = { id: "selected-chat", title: "Selected chat", goal: "", status: "succeeded" };
    const selectChat = vi.fn();
    page.state = {
      useProjectChats: true, runs: [chat], runsLoaded: true, activeTab: "editor", activeRunId: null,
      activeRun: null, selectedFile: { name: "readme.md" }, openIssueTabs: [], openSignalTabs: [], openNoteTabs: [],
      showEmptyState: false, isEmptyStatePending: false, showNewRunTab: false,
      currentWorkspace: null, currentEvents: [], currentTurns: [], goal: "", uploadedFiles: [],
      handleSelectRunTab: selectChat,
    };
    renderPage();
    const editor = screen.getByRole("button", { name: /readme.md/ });
    const conversation = screen.getByRole("tab", { name: "Selected chat" });
    expect(editor.closest("[data-tab-viewport]")).toBe(conversation.closest("[data-tab-viewport]"));
    expect(document.querySelectorAll("[data-tab-strip]")).toHaveLength(1);
    expect(editor.compareDocumentPosition(conversation) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(conversation.getAttribute("aria-selected")).toBe("false");
    fireEvent.click(conversation);
    expect(selectChat).toHaveBeenCalledExactlyOnceWith(chat.id);
    expect(screen.queryByRole("button", { name: "New run" })).toBeNull();
  });

  it.each(["work", "chat"] as const)("updates the %s chat tab in place on sidebar selection", async (mode) => {
    page.mode = mode;
    const firstRun = { id: "first-chat", title: "First chat", goal: "", status: "succeeded" };
    page.state = {
      runs: [firstRun], runsLoaded: true, activeTab: firstRun.id,
      activeRunId: firstRun.id, activeRun: firstRun, composerRun: firstRun,
      selectedFile: null, openIssueTabs: [], openSignalTabs: [], openNoteTabs: [],
      showEmptyState: false, isEmptyStatePending: false, showNewRunTab: false,
      currentWorkspace: null, currentEvents: [], currentTurns: [], goal: "", uploadedFiles: [],
    };
    const content = () => createElement(MemoryRouter, null, createElement(MainHeaderProvider, null,
      createElement(Header), createElement(WorkspaceProviderPage, { providerId: "codex", variant: "codex" })));
    let view!: ReturnType<typeof render>;
    await act(async () => { view = render(content()); });
    const tab = screen.getByRole("tab", { name: "First chat" });
    page.state = { ...page.state, runs: [], runsLoaded: false, activeRunId: null,
      activeRun: null, composerRun: null, isEmptyStatePending: true };
    view.rerender(content());
    expect(screen.getByRole("tab", { name: "First chat" })).toBe(tab);

    const nextRun = { ...firstRun, id: "second-chat", title: "Second chat" };
    page.runQueryReady = false;
    page.state = { ...page.state, runs: [nextRun], activeTab: nextRun.id,
      activeRunId: nextRun.id, activeRun: nextRun, composerRun: nextRun,
      runsLoaded: true, isEmptyStatePending: false };
    view.rerender(content());
    expect(screen.getByRole("tab", { name: "Second chat" })).toBe(tab);

    page.runQueryReady = true;
    page.state = { ...page.state, runs: [{ ...nextRun, title: "Renamed chat" }], activeRun: { ...nextRun } };
    view.rerender(content());
    expect(screen.getByRole("tab", { name: "Renamed chat" })).toBe(tab);

    page.state = { ...page.state, activeTab: "new-run", activeRunId: null, activeRun: null,
      showNewRunTab: true };
    view.rerender(content());
    expect(screen.queryByRole("tablist", { name: "Chat tabs" })).toBeNull();
  });

  it("keeps the workspace strip mounted while the next workspace loads, then clears it for a confirmed empty workspace", async () => {
    page.state = {
      runs: [{ id: "run-1", goal: "Existing run" }], runsLoaded: true,
      activeTab: "run-1", activeRunId: "run-1", selectedFile: null,
      openIssueTabs: [], openSignalTabs: [], openNoteTabs: [],
      showEmptyState: false, isEmptyStatePending: false, showNewRunTab: false,
      currentWorkspace: { id: "workspace-1", rootPath: "/tmp/workspace-1" },
      currentEvents: [], currentTurns: [], goal: "", uploadedFiles: [],
    };
    const content = () => createElement(MemoryRouter, null, createElement(MainHeaderProvider, null,
      createElement(Header), createElement(WorkspaceProviderPage, { providerId: "codex", variant: "codex" })));
    let view!: ReturnType<typeof render>;
    await act(async () => { view = render(content()); });
    const tabs = screen.getByTestId("tabs");
    page.state = { ...page.state, runs: [], runsLoaded: false, activeTab: "editor", activeRunId: null,
      isEmptyStatePending: true, currentWorkspace: { id: "workspace-2", rootPath: "/tmp/workspace-2" } };
    view.rerender(content());
    expect(screen.getByTestId("tabs")).toBe(tabs);
    page.state = { ...page.state, runs: [{ id: "run-2", goal: "Next run" }], runsLoaded: true,
      isEmptyStatePending: false, activeTab: "run-2", activeRunId: "run-2" };
    view.rerender(content());
    expect(screen.getByTestId("tabs")).toBe(tabs);
    page.state = { ...page.state, runs: [], showEmptyState: true, activeTab: "editor", activeRunId: null };
    view.rerender(content());
    expect(screen.queryByTestId("tabs")).toBeNull();
  });

  it.each(["empty", "new-run"])("shows the context selector above the %s composer", (screenType) => {
    const changeContext = vi.fn();
    page.state = {
      runs: [], activeTab: "new-run", selectedFile: null,
      openIssueTabs: [], openSignalTabs: [], openNoteTabs: [],
      showEmptyState: screenType === "empty", isEmptyStatePending: false,
      showNewRunTab: screenType === "new-run",
      currentWorkspace: { id: "workspace-1", rootPath: "/tmp/workspace-1" },
      currentEvents: [], currentTurns: [], goal: "", uploadedFiles: [],
      handleNewConversationContextChange: changeContext,
    };
    renderPage();
    const selector = screen.getByTestId("conversation-context");
    expect(selector.getAttribute("data-workspace")).toBe("workspace-1");
    expect(selector.compareDocumentPosition(screen.getByTestId("centered-input")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(selector);
    expect(changeContext).toHaveBeenCalledExactlyOnceWith({ workspaceId: "workspace-2" });
  });

  it.each([false, true])("opens a floating browser chat's app in the main panel (automatic=%s)", (automatic) => {
    page.state = { runs: [{ id: "run-1", goal: "Open a template", status: "succeeded" }], runsLoaded: true,
      activeTab: "run-1", selectedFile: null, openIssueTabs: [], openSignalTabs: [], openNoteTabs: [],
      showEmptyState: false, isEmptyStatePending: false, showNewRunTab: false,
      currentWorkspace: { id: "workspace-1", rootPath: "/tmp/workspace-1" }, currentEvents: [], currentTurns: [],
      activeRunId: "run-1", activeRun: { id: "run-1", status: "succeeded" }, composerRun: { id: "run-1" }, goal: "", uploadedFiles: [] };
    browser.isExpanded = true;
    browser.nativeOverlay = true;
    const openTool = vi.fn();
    mcp.panel = { isExpanded: false, openTool };
    let onAction: ((action: BrowserChatAction) => void) | undefined;
    vi.stubGlobal("api", { browserChat: { publishContext: vi.fn(), onAction: (callback: typeof onAction) => {
      onAction = callback; return vi.fn();
    } } });
    renderPage();
    const result = { runId: "run-1", title: "MagicPath", input: { projectId: "project-1" }, output: { content: [] },
      app: { server: "codex_apps", tool: "magicpath.open", resourceUri: "ui://magicpath", originCallId: "call-1" } };
    act(() => onAction?.({ type: "openMcpApp", ownerKey: "draft", result, automatic }));
    expect(openTool).toHaveBeenCalledWith(result, automatic);
    expect(document.querySelector("iframe")).toBeNull();
    act(() => onAction?.({ type: "openMcpApp", ownerKey: "another-owner", result, automatic }));
    act(() => onAction?.({ type: "openMcpApp", ownerKey: "draft", result: { ...result, runId: "another-run" }, automatic }));
    expect(openTool).toHaveBeenCalledOnce();
  });

  it("uses the normal conversation in an expanded MCP panel and restores it when docked", () => {
    const send = vi.fn();
    page.state = { runs: [{ id: "app-run", goal: "Existing app chat", status: "succeeded" }], runsLoaded: true,
      activeTab: "app-run", selectedFile: null, openIssueTabs: [], openSignalTabs: [], openNoteTabs: [],
      showEmptyState: false, isEmptyStatePending: false, showNewRunTab: false,
      currentWorkspace: { id: "workspace-1", rootPath: "/tmp/workspace-1" }, currentEvents: [], currentTurns: [],
      activeRunId: "app-run", activeRun: { id: "app-run", goal: "Existing app chat", status: "succeeded" },
      composerRun: { id: "app-run" }, goal: "Follow up", uploadedFiles: [], handleExecute: send };
    const host = document.createElement("div"); document.body.appendChild(host);
    mcp.panel = { isExpanded: true, chatVisible: true, chatHost: host, chatMode: "details", setChatMode: vi.fn() };
    browser.nativeOverlay = true;
    const publishContext = vi.fn();
    vi.stubGlobal("api", { browserChat: { onAction: () => vi.fn(), publishContext } });
    const view = renderPage();
    expect(host.querySelector('[data-testid="events"]')).toBeTruthy();
    expect(screen.queryByTestId("pinned-input")).toBeNull();
    fireEvent.click(screen.getByTestId("browser-input"));
    expect(send).toHaveBeenCalledTimes(1);
    expect(publishContext).not.toHaveBeenCalled();
    mcp.panel.isExpanded = false;
    view.rerender(createElement(MemoryRouter, null, createElement(MainHeaderProvider, null,
      createElement(Header), createElement(WorkspaceProviderPage, { providerId: "codex", variant: "codex" }))));
    expect(host.querySelector('[data-testid="events"]')).toBeNull();
    expect(screen.getByTestId("pinned-input")).toBeTruthy();
    expect(screen.getByTestId("events")).toBeTruthy();
  });

  it("does not flash the tab strip and pinned input while the next empty space loads", () => {
    page.state = {
      runs: [],
      runsLoaded: false,
      activeTab: "editor",
      selectedFile: null,
      openIssueTabs: [],
      openSignalTabs: [],
      openNoteTabs: [],
      showEmptyState: false,
      isEmptyStatePending: true,
      showNewRunTab: false,
      currentWorkspace: { id: "workspace-1", rootPath: "/tmp/workspace-1" },
      currentEvents: [],
      currentTurns: [],
      activeRunId: null,
      activeRun: null,
      composerRun: null,
      goal: "",
      uploadedFiles: [],
    };

    const view = renderPage();
    expect(screen.queryByTestId("tabs")).toBeNull();
    expect(screen.queryByTestId("pinned-input")).toBeNull();

    page.state = {
      ...page.state,
      runsLoaded: true,
      showEmptyState: true,
      isEmptyStatePending: false,
    };
    view.rerender(
      createElement(
        MemoryRouter,
        null,
        createElement(MainHeaderProvider, null,
          createElement(Header),
          createElement(WorkspaceProviderPage, {
            providerId: "codex",
            variant: "codex",
          }),
        ),
      ),
    );

    expect(screen.queryByTestId("tabs")).toBeNull();
    expect(screen.getByTestId("centered-input")).toBeTruthy();
    expect(screen.queryByTestId("pinned-input")).toBeNull();
  });

  it("opens the selected chat when entering the expanded browser", () => {
    page.state = {
      runs: [{ id: "run-1", status: "succeeded" }],
      runsLoaded: true,
      activeTab: "run-1",
      selectedFile: null,
      openIssueTabs: [],
      openSignalTabs: [],
      openNoteTabs: [],
      showEmptyState: false,
      isEmptyStatePending: false,
      showNewRunTab: false,
      currentWorkspace: { id: "workspace-1", rootPath: "/tmp/workspace-1" },
      currentEvents: [],
      currentTurns: [],
      activeRunId: "run-1",
      activeRun: { id: "run-1", status: "succeeded" },
      composerRun: null,
      goal: "",
      uploadedFiles: [],
    };

    const view = renderPage();
    expect(browser.setChatMode).not.toHaveBeenCalled();
    browser.isExpanded = true;
    view.rerender(
      createElement(
        MemoryRouter,
        null,
        createElement(MainHeaderProvider, null,
          createElement(Header),
          createElement(WorkspaceProviderPage, {
            providerId: "codex",
            variant: "codex",
          }),
        ),
      ),
    );
    expect(browser.setChatMode).toHaveBeenCalledWith("details");
  });

  it("shows the selected run's activity in the compact browser composer until the run ends", () => {
    const selectedRun = {
      id: "run-1",
      goal: "Review this page",
      providerId: "codex",
      status: "running",
    };
    page.state = {
      runs: [selectedRun],
      runsLoaded: true,
      activeTab: "run-1",
      selectedFile: null,
      openIssueTabs: [],
      openSignalTabs: [],
      openNoteTabs: [],
      showEmptyState: false,
      isEmptyStatePending: false,
      showNewRunTab: false,
      currentWorkspace: { id: "workspace-1", rootPath: "/tmp/workspace-1" },
      currentEvents: [{
        id: "event-1",
        type: "artifact",
        content: "Inspecting the layout",
        timestamp: new Date(),
        metadata: { kind: "thinking", streaming: true },
      }],
      currentTurns: [],
      activeRunId: "run-1",
      activeRun: selectedRun,
      composerRun: selectedRun,
      goal: "",
      uploadedFiles: [],
    };
    browser.isExpanded = true;
    browser.chatHost = document.createElement("div");
    document.body.appendChild(browser.chatHost);

    const view = renderPage();
    expect(screen.getByTestId("browser-input").getAttribute("data-status-placeholder"))
      .toBe("Working for 0s · Inspecting the layout");

    page.state = {
      ...page.state,
      activeRun: { ...selectedRun, status: "succeeded" },
      composerRun: { ...selectedRun, status: "succeeded" },
    };
    view.rerender(
      createElement(
        MemoryRouter,
        null,
        createElement(MainHeaderProvider, null,
          createElement(Header),
          createElement(WorkspaceProviderPage, {
            providerId: "codex",
            variant: "codex",
          }),
        ),
      ),
    );
    expect(screen.getByTestId("browser-input").getAttribute("data-status-placeholder"))
      .toBe("");
  });

  it.each([false, true])("registers the child chat's first run even if the browser collapsed while sending (%s)", (collapseBeforeReply) => {
    let paneState = appSettingsReducer(undefined, setRightPaneContextKey({ ownerKey: "draft", browserExpansionKey: "draft" }));
    paneState = appSettingsReducer(paneState, setBrowserPanelOpen(true));
    paneState = appSettingsReducer(paneState, setBrowserPanelExpanded(true));
    page.dispatch.mockImplementation((action) => {
      paneState = appSettingsReducer(paneState, action);
      return action;
    });
    page.state = {
      runs: [],
      runsLoaded: true,
      activeTab: "new-run",
      selectedFile: null,
      openIssueTabs: [],
      openSignalTabs: [],
      openNoteTabs: [],
      showEmptyState: false,
      isEmptyStatePending: false,
      showNewRunTab: true,
      currentWorkspace: { id: "workspace-1", rootPath: "/tmp/workspace-1" },
      currentEvents: [],
      currentTurns: [],
      activeRunId: null,
      activeRun: null,
      composerRun: null,
      goal: "",
      uploadedFiles: [],
      handleSelectRunTab: vi.fn(),
    };
    browser.isExpanded = true;
    browser.nativeOverlay = true;
    let onAction: ((action: BrowserChatAction) => void) | undefined;
    vi.stubGlobal("api", {
      browserChat: {
        publishContext: vi.fn(),
        onAction: (callback: typeof onAction) => {
          onAction = callback;
          return vi.fn();
        },
      },
    });

    const view = renderPage();
    expect(onAction).toBeDefined();
    expect(window.api.browserChat.publishContext).toHaveBeenCalledWith(
      expect.objectContaining({
        activeSpace: expect.objectContaining({ id: "space-codex", providerId: "codex" }),
      }),
    );
    if (collapseBeforeReply) {
      browser.isExpanded = false;
      view.rerender(createElement(MemoryRouter, null,
        createElement(MainHeaderProvider, null,
          createElement(WorkspaceProviderPage, { providerId: "codex", variant: "codex" }),
        ),
      ));
    }
    const submitted = { settings: { model: "astra", config: { modelReasoningEffort: "high" } }, order: 4 };
    act(() => onAction?.({ type: "selectRun", ownerKey: "draft", runId: "run-1", submitted }));
    expect(page.dispatch).toHaveBeenCalledWith(rememberSentModel({
      backendId: null, providerId: "codex", spaceId: "space-codex", ...submitted,
    }));
    const runKey = runOwnerKey("local", "run-1");
    paneState = appSettingsReducer(paneState, setRightPaneContextKey({ ownerKey: runKey, browserExpansionKey: runKey }));

    expect(paneState.browserPanelOpen).toBe(true);
    expect(paneState.browserPanelExpanded).toBe(true);
    expect(page.state.handleSelectRunTab).toHaveBeenCalledWith("run-1");
  });

  it("reports the submitted run even when parent context echoes have changed the child's tab", async () => {
    page.state = {
      runs: [], activeTab: "new-run", selectedFile: null,
      openIssueTabs: [], openSignalTabs: [], openNoteTabs: [],
      showEmptyState: false, isEmptyStatePending: false, showNewRunTab: true,
      currentWorkspace: null, currentEvents: [], currentTurns: [],
      activeRunId: null, activeRun: null, composerRun: null,
      goal: "new conversation", uploadedFiles: [], conversationSettings: { model: "astra", config: {} },
      handleExecute: vi.fn().mockResolvedValue("created-run"),
    };
    browser.isExpanded = true;
    browser.nativeOverlay = true;
    browser.chatHost = document.createElement("div");
    document.body.appendChild(browser.chatHost);
    const postAction = vi.fn();
    vi.stubGlobal("api", { browserChat: { postAction } });
    renderPage(true);
    fireEvent.click(screen.getByTestId("browser-input"));
    await waitFor(() => expect(postAction).toHaveBeenCalledWith({
      type: "selectRun", ownerKey: "draft", runId: "created-run",
      submitted: { settings: { model: "astra", config: {} }, order: expect.any(Number) },
    }));
  });
});
