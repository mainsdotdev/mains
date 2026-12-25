// @vitest-environment jsdom
import type { ReactNode } from "react";
import { configureStore } from "@reduxjs/toolkit";
import { Provider } from "react-redux";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Assistant, AssistantWelcome } from "@mains/contracts/assistants";
import type { Workspace } from "@/lib/redux/api";
import { Textarea } from "@/components/ui";
import assistantsReducer, { assistantConversationOwner } from "@/lib/redux/slices/assistantsSlice";
import { ComposerOwnerContext } from "@/hooks/pane-context";
import workspaceReducer, { setComposerContextKey } from "@/lib/redux/slices/workspaceSlice";
import appSettingsReducer from "@/lib/redux/slices/appSettingsSlice";
import { AssistantChat } from "./assistant-chat";
import { AVATAR_COLORS } from "./assistant-avatar";
import type { AssistantAvatarState } from "../lib/assistant-avatar-activity";
import type { StreamingEvent } from "@/features/workspace/hooks/use-streaming-events";
import type { RunEvent } from "@/features/workspace/types";
import { voiceChatPresence } from "@/features/workspace/lib/voice-chat-presence";
import { BrowserChatWindowProvider, BrowserPanelProvider, useBrowserPanel } from "@/hooks/use-browser-panel";
import previewReducer, { openPreviewTab, setPreviewExpanded } from "@/lib/redux/slices/previewSlice";
import { runOwnerKey } from "../../../../shared/ui-state-keys";
import type { AssistantBrowserChatContext, BrowserChatAction } from "../../../../shared/browser-chat-window";

const mocks = vi.hoisted(() => ({
  send: vi.fn(), respond: vi.fn(), refetch: vi.fn(), load: vi.fn(),
  registerAppConversation: vi.fn(), attachAppRun: vi.fn(), appContext: vi.fn(),
  run: undefined as Record<string, unknown> | null | undefined,
  runError: undefined as unknown,
  workspace: undefined as Workspace | undefined,
  context: { items: [] }, history: { historical: false }, events: [] as StreamingEvent[],
  runEvents: {} as Record<string, RunEvent[]>,
  approval: false, question: false,
  transport: { subscribe: () => () => {}, onStatusChange: () => () => {} },
}));
vi.mock("@/lib/redux/api", () => ({
  useGetRunByIdQuery: () => ({ currentData: mocks.run, refetch: mocks.refetch, error: mocks.runError }),
  useGetWorkspaceQuery: () => ({ currentData: mocks.workspace }),
  useAbortRunMutation: () => [vi.fn()],
}));
vi.mock("@/hooks/use-mode-config", () => ({ useModeConfig: () => ({ mode: "developer" }) }));
vi.mock("@/lib/platform", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/platform")>(),
  get isElectron() { return !!window.api?.browserChat; },
}));
vi.mock("@/lib/redux/api/assistantsApi", () => ({
  useSendAssistantMessageMutation: () => [mocks.send, { isLoading: false }],
  useRespondAssistantWelcomeMutation: () => [mocks.respond, { isLoading: false }],
  usePrepareAssistantWelcomeMutation: () => [vi.fn(), { isLoading: false }],
}));
vi.mock("@/lib/transport", () => ({ getTransport: () => mocks.transport, onTransportChange: () => () => {} }));
vi.mock("@/hooks/use-mcp-app-panel", () => ({ useMcpAppPanel: () => ({
  registerConversation: mocks.registerAppConversation, attachRun: mocks.attachAppRun, appContext: mocks.appContext,
}) }));
vi.mock("@/features/workspace/hooks/use-run-history", () => ({ useRunHistory: () => ({ runEvents: mocks.runEvents, runTurns: {}, load: mocks.load, history: mocks.history }) }));
vi.mock("@/features/workspace/hooks/use-streaming-events", () => ({ useStreamingEvents: () => ({ streamingEvents: mocks.events, clearTurnStreams: vi.fn() }) }));
vi.mock("@/features/workspace/hooks/use-tool-approval", () => ({ useToolApproval: () => ({
  pendingApprovals: mocks.approval ? [{ runId: "existing" }] : [], respond: vi.fn(),
}) }));
vi.mock("@/features/workspace/hooks/use-composer-context", () => ({ useComposerContext: () => mocks.context }));
vi.mock("@/features/workspace/hooks/use-plugin-logos", () => ({ PluginLogoProvider: ({ children }: { children: ReactNode }) => children }));
vi.mock("@/features/workspace/components/tools/async-question-dialog", () => ({
  AsyncQuestionDialogProvider: ({ children }: { children: ReactNode }) => children,
  ComposerSlot: ({ children }: { children: ReactNode }) => children,
  useAsyncQuestionDialog: () => mocks.question ? { dialog: {} } : null,
}));
vi.mock("@/features/workspace/components/workspace-events", () => ({ WorkspaceEvents: () => <div>Existing transcript</div> }));
vi.mock("@/features/workspace/components/workspace-input", () => ({ WorkspaceInput: ({ goal, sentPrompts, onGoalChange, onSubmit, disabled, sendDisabled, allowVoice, workspacePath, mode }: {
  goal: string; sentPrompts: { text: string }[]; onGoalChange(text: string): void; onSubmit(): void; disabled: boolean; sendDisabled: boolean; allowVoice: boolean; workspacePath?: string; mode: string;
}) => <div data-testid="mate-composer" data-allow-voice={allowVoice} data-sent-prompts={sentPrompts.map(({ text }) => text).join()}>
  <Textarea aria-label="Message" value={goal} onChange={event => onGoalChange(event.target.value)} disabled={disabled} />
  <button disabled={disabled || sendDisabled} onClick={() => onSubmit()}>Send</button>
  <output data-testid="composer-workspace">{workspacePath ?? ""}</output><output data-testid="composer-mode">{mode}</output>
</div> }));
vi.mock("./assistant-welcome-card", () => ({ AssistantWelcomeCard: ({ onAnswer }: { onAnswer(answer: string | null): Promise<void> }) => <div><button onClick={() => void onAnswer("Review the project")}>Start welcome</button><button onClick={() => void onAnswer(null)}>Skip welcome</button></div> }));

const assistant = { id: "assistant", accountId: "account", name: "Release", providerId: "codex", model: "model", effort: "high", conversationSettings: { config: {} }, avatar: { shape: "sphere", color: "blue" } } as Assistant;
const ownerKey = assistantConversationOwner("local", "account", assistant.id);
const originalScrollIntoView = HTMLElement.prototype.scrollIntoView;
beforeEach(() => {
  mocks.send.mockReset().mockReturnValue({ unwrap: () => Promise.resolve({ runId: "new-run" }) });
  mocks.respond.mockReset().mockReturnValue({ unwrap: () => Promise.resolve({ runId: "welcome-run" }) });
  mocks.registerAppConversation.mockReset().mockReturnValue(() => {});
  mocks.attachAppRun.mockReset(); mocks.appContext.mockReset().mockReturnValue([]);
  mocks.run = undefined; mocks.runError = undefined; mocks.workspace = undefined;
  mocks.refetch.mockReset();
  mocks.events = []; mocks.runEvents = {}; mocks.approval = false; mocks.question = false;
  HTMLElement.prototype.scrollIntoView = vi.fn();
});
afterEach(() => { cleanup(); vi.useRealTimers(); if (originalScrollIntoView) HTMLElement.prototype.scrollIntoView = originalScrollIntoView; else Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView"); });

function ChatStage() {
  const { isExpanded, setChatHost } = useBrowserPanel();
  return isExpanded && <div data-testid="chat-stage" ref={setChatHost} />;
}

function setup(options: { companion?: boolean; selectedRunId?: string; welcome?: AssistantWelcome; welcomeName?: ReactNode; seedWorkspaceId?: string; archived?: boolean; onAvatarState?: (state: AssistantAvatarState | undefined) => void; browser?: boolean; browserWindow?: AssistantBrowserChatContext } = {}) {
  const legacyState = { ...assistantsReducer(undefined, { type: "init" }), draftExecutionByOwner: options.seedWorkspaceId ? { [ownerKey]: { mode: "developer", workspaceId: options.seedWorkspaceId } } : {} };
  const store = configureStore({ reducer: { assistants: assistantsReducer, workspace: workspaceReducer, appSettings: appSettingsReducer, preview: previewReducer, backends: () => ({ activeBackendId: "local" }) }, preloadedState: { assistants: legacyState } });
  if (options.companion) store.dispatch(setComposerContextKey("primary"));
  const selected = vi.fn();
  const openChats = vi.fn();
  const tree = () => {
    const chat = <AssistantChat assistant={{ ...assistant, isArchived: options.archived === true }} selectedRunId={options.selectedRunId ?? null} welcome={options.welcome} welcomeName={options.welcomeName} onSelectRun={selected} onOpenDetails={vi.fn()} onOpenChats={openChats} onAvatarState={options.onAvatarState} browserWindow={options.browserWindow} />;
    return <Provider store={store}><MemoryRouter initialEntries={["/assistants?assistant=assistant"]}>
      {options.companion ? <ComposerOwnerContext.Provider value="split">{chat}</ComposerOwnerContext.Provider> : options.browserWindow ? <BrowserChatWindowProvider context={options.browserWindow}><ChatStage />{chat}</BrowserChatWindowProvider>
        : options.browser ? <BrowserPanelProvider><ChatStage />{chat}</BrowserPanelProvider> : chat}
    </MemoryRouter></Provider>;
  };
  const view = render(tree());
  return { store, selected, openChats, ...view, update: () => view.rerender(tree()) };
}

function expandBrowser(view: ReturnType<typeof setup>) {
  const ownerKey = view.store.getState().workspace.composerContextKey;
  act(() => {
    view.store.dispatch(openPreviewTab({ ownerKey, tab: { kind: "browser", id: "page", title: "Page", faviconUrl: null, isLoading: false, isCrashed: false } }));
    view.store.dispatch(setPreviewExpanded({ ownerKey, expanded: true }));
  });
  return ownerKey;
}

it("keeps the centered Mate avatar decorative and shows the profile action in the welcome heading", () => {
  setup({ welcomeName: <button aria-label="Release profile">Release</button> });
  const heading = screen.getByRole("heading", { name: "Release" });
  expect(within(heading).getByRole("button", { name: "Release profile" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "About Release" })).toBeNull();
});

it("moves the selected Mate chat into the browser overlay and restores its draft on collapse", async () => {
  mocks.run = { id: "existing", assistantId: assistant.id, status: "succeeded", createdAt: new Date() };
  const user = userEvent.setup();
  const view = setup({ selectedRunId: "existing", browser: true });
  const ownerKey = expandBrowser(view);
  const stage = within(screen.getByTestId("chat-stage"));
  expect(stage.getByRole("region", { name: "Selected chat" }).textContent).toContain("Existing transcript");
  await user.click(stage.getByRole("button", { name: "Minimize chat" }));
  await user.click(stage.getByRole("button", { name: "Show chat" }));
  await user.type(stage.getByLabelText("Message"), "Look at this page");
  act(() => { view.store.dispatch(setPreviewExpanded({ ownerKey, expanded: false })); });
  expect(screen.queryByTestId("floating-chat-surface")).toBeNull();
  expect((screen.getByLabelText("Message") as HTMLTextAreaElement).value).toBe("Look at this page");
});

it("targets the Mate from the native overlay and keeps its expanded browser when the draft becomes a run", async () => {
  let onAction!: (action: BrowserChatAction) => void;
  const publishContext = vi.fn();
  const reassignTabs = vi.fn().mockResolvedValue({ success: true });
  const postAction = vi.fn(async (action: BrowserChatAction) => { onAction(action); return { success: true }; });
  vi.stubGlobal("api", { browser: { reassignTabs }, browserChat: { publishContext, postAction,
    onAction: (callback: typeof onAction) => { onAction = callback; return vi.fn(); } } });
  try {
    const parent = setup({ browser: true });
    const ownerKey = expandBrowser(parent);
    await waitFor(() => expect(publishContext).toHaveBeenCalledWith(expect.objectContaining({
      route: "/assistants", assistant: expect.objectContaining({ id: assistant.id }), selectedRunId: null, ownerKey, mode: "input",
    })));
    expect(screen.queryByTestId("mate-composer")).toBeNull();
    act(() => onAction({ type: "assistantSubmit", ownerKey: "a different chat", draft: "stale", items: [] }));
    expect(mocks.send).not.toHaveBeenCalled();
    setup({ browserWindow: publishContext.mock.lastCall![0] });
    const user = userEvent.setup();
    const stage = within(screen.getByTestId("floating-chat-surface"));
    await user.type(stage.getByLabelText("Message"), "Review this page");
    expect(parent.store.getState().workspace.draftTextByKey[ownerKey]).toBe("Review this page");
    const upload = { name: "notes.txt", type: "document", mimeType: "text/plain", data: btoa("Release notes") };
    act(() => onAction({ type: "uploads", ownerKey, uploads: [upload] }));
    await user.click(stage.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(parent.selected).toHaveBeenCalledWith("new-run"));
    expect(mocks.send).toHaveBeenCalledOnce();
    expect(mocks.send).toHaveBeenCalledWith(expect.objectContaining({ assistantId: assistant.id, message: "Review this page",
      execution: { mode: "work" }, context: expect.objectContaining({ attachments: [upload] }) }));
    const nextOwner = runOwnerKey("local", "new-run");
    expect(reassignTabs).toHaveBeenCalledWith(ownerKey, nextOwner);
    expect(parent.store.getState().preview.byOwner[nextOwner]).toMatchObject({ open: true, expanded: true, activeTabId: "page" });
  } finally { cleanup(); vi.unstubAllGlobals(); }
});

it("retries a floating message in the docked Mate chat with its original run and request ID", async () => {
  let onAction!: (action: BrowserChatAction) => void;
  const publishContext = vi.fn();
  vi.stubGlobal("api", { browserChat: { publishContext, onAction: (callback: typeof onAction) => { onAction = callback; return vi.fn(); } } });
  try {
    mocks.run = { id: "existing", assistantId: assistant.id, status: "succeeded", createdAt: new Date() };
    mocks.send.mockReturnValueOnce({ unwrap: async () => { throw new Error("Lost response"); } });
    const view = setup({ selectedRunId: "existing", browser: true });
    const ownerKey = expandBrowser(view);
    act(() => {
      onAction({ type: "draft", ownerKey, draft: "Continue" });
      onAction({ type: "assistantSubmit", ownerKey, draft: "Continue", items: [] });
    });
    await waitFor(() => expect(publishContext).toHaveBeenCalledWith(expect.objectContaining({
      selectedRunId: "existing", mode: "details", pendingMessage: "Continue", failure: "Lost response",
    })));
    act(() => { view.store.dispatch(setPreviewExpanded({ ownerKey, expanded: false })); });
    await userEvent.setup().click(screen.getByRole("button", { name: "Check delivery" }));
    expect(mocks.send).toHaveBeenCalledTimes(2);
    const [first, retry] = mocks.send.mock.calls;
    expect(first[0]).toMatchObject({ assistantId: assistant.id, runId: "existing", message: "Continue" });
    expect(retry[0]).toEqual(first[0]);
  } finally { cleanup(); vi.unstubAllGlobals(); }
});

it("stops loading when the selected conversation no longer exists", async () => {
  const user = userEvent.setup();
  const view = setup({ selectedRunId: "missing" });
  expect(screen.getByText("Loading conversation…").getAttribute("role")).toBe("status");

  mocks.run = null;
  view.update();
  expect(screen.queryByText("Loading conversation…")).toBeNull();
  expect(screen.getByRole("alert").textContent).toBe("This conversation could not be found.");
  await user.click(screen.getByRole("button", { name: "View chats" }));
  expect(view.openChats).toHaveBeenCalledOnce();
});

it("can retry a failed conversation lookup", async () => {
  mocks.runError = { error: "The request timed out." };
  const user = userEvent.setup();
  const view = setup({ selectedRunId: "existing" });
  expect(screen.getByRole("alert").textContent).toBe("The request timed out.");
  await user.click(screen.getByRole("button", { name: "Retry" }));
  expect(mocks.refetch).toHaveBeenCalledOnce();

  mocks.runError = undefined;
  mocks.run = { id: "existing", assistantId: assistant.id, mode: "work", status: "succeeded", createdAt: new Date() };
  view.update();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByText("Existing transcript")).toBeTruthy();
});

it("shows an archived Mate's history without a composer or an app send handler", () => {
  mocks.run = { id: "existing", assistantId: assistant.id, status: "succeeded", mode: "work", createdAt: new Date() };
  setup({ selectedRunId: "existing", archived: true });
  expect(screen.getByText("Existing transcript")).toBeTruthy();
  expect(screen.queryByRole("textbox", { name: "Message" })).toBeNull();
  expect(mocks.registerAppConversation).not.toHaveBeenCalled();
});

describe("Mate voice eligibility", () => {
  const run = { id: "existing", assistantId: assistant.id, providerId: "codex", status: "succeeded", mode: "work", createdAt: new Date() };

  it("enables voice and registers the transcript for an existing Codex Mate chat", () => {
    mocks.run = run;
    const view = setup({ selectedRunId: run.id });
    expect(screen.getByTestId("mate-composer").dataset.allowVoice).toBe("true");
    expect(voiceChatPresence.getSnapshot().has(run.id)).toBe(true);
    view.unmount();
    expect(voiceChatPresence.getSnapshot().has(run.id)).toBe(false);
  });

  it.each([
    ["another provider", { providerId: "claude_code" }],
    ["a Bridge replica", { isReplica: true }],
    ["an archived chat", { isArchived: true }],
    ["a different Mate's chat", { assistantId: "other-mate" }],
  ])("keeps the microphone unavailable for %s", (_label, overrides) => {
    mocks.run = { ...run, ...overrides };
    setup({ selectedRunId: run.id });
    expect(screen.getByTestId("mate-composer").dataset.allowVoice).toBe("false");
    expect(voiceChatPresence.getSnapshot().has(run.id)).toBe(false);
  });

  it("requires a saved chat before starting Mate voice", () => {
    setup();
    expect(screen.getByTestId("mate-composer").dataset.allowVoice).toBe("false");
  });
});

describe("assistant avatar activity", () => {
  const run = { id: "existing", assistantId: assistant.id, mode: "work", createdAt: new Date() };

  it("distinguishes thinking, streaming, approvals and questions before a live completion", () => {
    const onAvatarState = vi.fn();
    mocks.run = { ...run, status: "queued" };
    const view = setup({ selectedRunId: "existing", onAvatarState });
    expect(onAvatarState).toHaveBeenLastCalledWith("queued");
    mocks.run = { ...run, status: "running" };
    view.update();
    expect(onAvatarState).toHaveBeenLastCalledWith("thinking");
    mocks.events = [{ id: "stream-reply", type: "artifact", kind: "report", streamId: "reply", content: "I found the result.", timestamp: Date.now() }];
    view.update();
    expect(onAvatarState).toHaveBeenLastCalledWith("replying");
    mocks.approval = true;
    view.update();
    expect(onAvatarState).toHaveBeenLastCalledWith("waiting");
    mocks.approval = false;
    mocks.question = true;
    view.update();
    expect(onAvatarState).toHaveBeenLastCalledWith("waiting");
    mocks.question = false;
    mocks.run = { ...run, status: "succeeded" };
    view.update();
    expect(onAvatarState).toHaveBeenLastCalledWith("done");
  });

  it("clears the completed state once without hiding a subsequent reply", () => {
    vi.useFakeTimers();
    const onAvatarState = vi.fn();
    mocks.run = { ...run, status: "running" };
    const view = setup({ selectedRunId: "existing", onAvatarState });
    mocks.run = { ...run, status: "succeeded" };
    view.update();
    act(() => { vi.advanceTimersByTime(1680); });
    expect(onAvatarState).toHaveBeenLastCalledWith("idle");
    for (const status of ["running", "succeeded", "running"]) {
      mocks.run = { ...run, status };
      view.update();
    }
    act(() => { vi.advanceTimersByTime(2000); });
    expect(onAvatarState).toHaveBeenLastCalledWith("thinking");
  });

  it("shows older completions as idle and treats cancellation as idle", () => {
    const onAvatarState = vi.fn();
    mocks.run = { ...run, status: "succeeded" };
    const view = setup({ selectedRunId: "existing", onAvatarState });
    expect(onAvatarState).toHaveBeenLastCalledWith("idle");
    mocks.run = { ...run, status: "running" };
    view.update();
    mocks.run = { ...run, status: "canceled" };
    view.update();
    expect(onAvatarState).toHaveBeenLastCalledWith("idle");
  });
});
describe("assistant task location", () => {
  it("binds an app to the assistant's conversation and sends its messages through the assistant API", async () => {
    mocks.run = { id: "existing", assistantId: assistant.id, spaceId: "frozen-space", providerId: "codex", mode: "work",
      workspaceId: null, status: "succeeded", createdAt: new Date(), goal: "Find flights" };
    mocks.send.mockReturnValue({ unwrap: () => Promise.resolve({ runId: "existing" }) });
    mocks.appContext.mockReturnValue([{ kind: "mcp-app", id: "flights:app", sessionId: "flights", appName: "Skyscanner",
      updateId: "app", label: "Skyscanner", hidden: true, block: { type: "text", text: "Active app: Skyscanner" } }]);
    const { selected } = setup({ selectedRunId: "existing" });
    const chat = screen.getByText("Existing transcript").closest<HTMLElement>('[style*="--mate-color"]');
    expect(chat?.style.getPropertyValue("--mate-color")).toBe(AVATAR_COLORS[assistant.avatar.color].fill);
    const host = mocks.registerAppConversation.mock.lastCall![0];
    expect(host).toMatchObject({ runId: "existing", scope: { assistantId: assistant.id, spaceId: "frozen-space", mode: "work", workspaceId: undefined } });
    let result;
    await act(async () => { result = await host.send("Show cheaper flights"); });
    expect(result).toBe("existing");
    expect(mocks.send).toHaveBeenCalledWith(expect.objectContaining({ assistantId: assistant.id, runId: "existing", message: "Show cheaper flights" }));
    expect(mocks.send.mock.calls[0][0]).not.toHaveProperty("execution");
    expect(JSON.stringify(mocks.send.mock.calls[0][0].context)).toContain("Active app: Skyscanner");
    expect(selected).toHaveBeenCalledWith("existing");
  });

  it("keeps an app-requested new chat under the same assistant and starts it in Work", async () => {
    mocks.run = { id: "existing", assistantId: assistant.id, mode: "developer", workspaceId: "repo", status: "succeeded", createdAt: new Date(), goal: "Check" };
    setup({ selectedRunId: "existing" });
    const host = mocks.registerAppConversation.mock.lastCall![0];
    await act(async () => { await host.send("Compare flights", { target: "new" }); });
    expect(mocks.send).toHaveBeenCalledWith(expect.objectContaining({ assistantId: assistant.id, message: "Compare flights", execution: { mode: "work" } }));
    expect(mocks.send.mock.calls[0][0]).not.toHaveProperty("runId");
    expect(mocks.attachAppRun).toHaveBeenCalledWith(host.ownerKey, "new-run", expect.objectContaining({ assistantId: assistant.id, mode: "work", workspaceId: undefined }));
  });

  it.each([undefined, "repo", "deleted-repo"])("starts standalone chats in Work while ignoring legacy repo preferences: %s", async seedWorkspaceId => {
    const user = userEvent.setup(); setup({ seedWorkspaceId });
    expect(screen.queryByRole("button", { name: "Repo / workspace" })).toBeNull();
    expect(screen.getByTestId("composer-workspace").textContent).toBe("");
    expect(screen.getByTestId("composer-mode").textContent).toBe("work");
    await user.type(screen.getByLabelText("Message"), "Plan a trip");
    await user.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(mocks.send).toHaveBeenCalledWith(expect.objectContaining({ message: "Plan a trip", execution: { mode: "work" } })));
  });
  it("keeps Work execution and request identity while checking a lost delivery", async () => {
    mocks.send.mockReturnValueOnce({ unwrap: () => Promise.reject(new Error("Lost response")) });
    const user = userEvent.setup(); setup({ seedWorkspaceId: "repo" });
    await user.type(screen.getByLabelText("Message"), "Review the repo");
    await user.click(screen.getByRole("button", { name: "Send" }));
    const failure = await screen.findByRole("alert");
    expect(failure.textContent).toBe("Lost response");
    expect(failure.compareDocumentPosition(screen.getByLabelText("Message")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect((screen.getByRole("button", { name: "Send" }) as HTMLButtonElement).disabled).toBe(true);
    await user.click(screen.getByRole("button", { name: "Check delivery" }));
    await waitFor(() => expect(mocks.send).toHaveBeenCalledTimes(2));
    expect(mocks.send.mock.calls[1][0]).toEqual(mocks.send.mock.calls[0][0]);
    expect(mocks.send.mock.calls[1][0].execution).toEqual({ mode: "work" });
  });
  it("shows delivery errors above an existing chat's retained composer", async () => {
    mocks.run = { id: "existing", assistantId: assistant.id, mode: "work", status: "succeeded", createdAt: new Date() };
    mocks.send.mockReturnValueOnce({ unwrap: () => Promise.reject(new Error("This chat is archived in Codex.")) });
    const user = userEvent.setup();
    setup({ selectedRunId: "existing" });
    const input = screen.getByLabelText("Message") as HTMLTextAreaElement;
    await user.type(input, "Continue");
    await user.click(screen.getByRole("button", { name: "Send" }));

    const failure = await screen.findByRole("alert");
    expect(failure.textContent).toBe("This chat is archived in Codex.");
    expect(failure.compareDocumentPosition(input) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByLabelText("Message")).toBe(input);
    expect(input.value).toBe("Continue");
  });
  it("starts the welcome's first task in Work", async () => {
    const user = userEvent.setup();
    setup({ selectedRunId: "welcome-run", seedWorkspaceId: "repo", welcome: { assistantId: assistant.id, runId: "welcome-run", state: "ready", answer: null } as AssistantWelcome });
    expect(screen.queryByRole("button", { name: "Repo / workspace" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Start welcome" }));
    await waitFor(() => expect(mocks.respond).toHaveBeenCalledWith({ accountId: "account", id: assistant.id, answer: "Review the project", execution: { mode: "work" } }));
  });
  it("starts a typed first task in Work after skipping the welcome", async () => {
    const user = userEvent.setup();
    setup({ selectedRunId: "welcome-run", welcome: { assistantId: assistant.id, runId: "welcome-run", state: "skipped", answer: null } as AssistantWelcome });
    await user.type(screen.getByLabelText("Message"), "Review the repo");
    await user.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(mocks.send).toHaveBeenCalledWith(expect.objectContaining({ requestId: `welcome-${assistant.id}`, runId: "welcome-run", execution: { mode: "work" } })));
  });
  it("retains an already accepted Developer welcome target when checking its delivery", async () => {
    const user = userEvent.setup();
    setup({ selectedRunId: "welcome-run", welcome: { assistantId: assistant.id, runId: "welcome-run", state: "failed", answer: "Review the project", execution: { mode: "developer", workspaceId: "repo" } } as AssistantWelcome });
    await user.click(screen.getByRole("button", { name: "Start welcome" }));
    await waitFor(() => expect(mocks.respond).toHaveBeenCalledWith(expect.objectContaining({ execution: { mode: "developer", workspaceId: "repo" } })));
  });
  it("keeps an existing chat's repo fixed when continuing the conversation", async () => {
    mocks.run = { id: "existing", assistantId: assistant.id, mode: "developer", workspaceId: "repo", status: "succeeded", createdAt: new Date(), goal: "Review" };
    mocks.workspace = { id: "repo", accountId: "account", projectId: "project", name: "main", rootPath: "/repos/mains", isArchived: false } as Workspace;
    const user = userEvent.setup(); setup({ selectedRunId: "existing", seedWorkspaceId: "different-repo" });
    expect(screen.queryByRole("button", { name: "Repo / workspace" })).toBeNull();
    expect(screen.getByText("Existing transcript")).toBeTruthy();
    expect(screen.getByTestId("composer-mode").textContent).toBe("developer");
    expect(screen.getByTestId("composer-workspace").textContent).toBe("/repos/mains");
    await user.type(screen.getByLabelText("Message"), "Continue");
    await user.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(mocks.send).toHaveBeenCalledWith(expect.objectContaining({ runId: "existing", message: "Continue" })));
    expect(mocks.send.mock.calls[0][0]).not.toHaveProperty("execution");
  });
  it("keeps an existing Work chat unbound when another repo is selected in its draft", () => {
    mocks.run = { id: "existing-work", assistantId: assistant.id, mode: "work", workspaceId: null, status: "succeeded", createdAt: new Date(), goal: "Plan" };
    setup({ selectedRunId: "existing-work", seedWorkspaceId: "repo" });
    expect(screen.getByTestId("composer-workspace").textContent).toBe("");
    expect(screen.getByTestId("composer-mode").textContent).toBe("work");
    expect(screen.queryByRole("button", { name: "Repo / workspace" })).toBeNull();
  });

  it("offers the messages typed to the Mate for recall, without its assigned tasks", () => {
    mocks.run = { id: "existing-work", assistantId: assistant.id, mode: "work", workspaceId: null, status: "succeeded", createdAt: new Date(), goal: "Plan" };
    const prompt = (id: string, content: string, metadata = {}): RunEvent =>
      ({ id, type: "artifact", content, timestamp: new Date(0), metadata: { kind: "user-prompt", source: "user", ...metadata } });
    mocks.runEvents = { "existing-work": [prompt("1", "Plan the release"), prompt("2", "Task", { assistantTaskInput: { kind: "request" } })] };
    setup({ selectedRunId: "existing-work" });
    expect(screen.getByTestId("mate-composer").getAttribute("data-sent-prompts")).toBe("Plan the release");
  });
});

it("keeps the companion conversation when the parent chat changes during the first send", async () => {
  let finish!: (result: { runId: string }) => void;
  const response = new Promise<{ runId: string }>(resolve => { finish = resolve; });
  mocks.send.mockReturnValueOnce({ unwrap: () => response });
  const view = setup({ companion: true });
  const user = userEvent.setup();
  await user.type(screen.getByLabelText("Message"), "Plan");
  await user.click(screen.getByRole("button", { name: "Send" }));
  expect(mocks.send).toHaveBeenCalledOnce();
  view.unmount();
  view.store.dispatch(setComposerContextKey("other"));
  finish({ runId: "companion-run" });
  await waitFor(() => expect(view.selected).toHaveBeenCalledWith("companion-run"));
  expect(view.store.getState().workspace.composerContextKey).toBe("other");
  expect(view.store.getState().workspace.draftTextByKey.split).toBeUndefined();
});

it("sends from a companion without replacing the primary composer or browser owner", async () => {
  const view = setup({ companion: true });
  const user = userEvent.setup();
  await user.type(screen.getByLabelText("Message"), "Plan");
  expect(view.store.getState().workspace.draftTextByKey.split).toBe("Plan");
  await user.click(screen.getByRole("button", { name: "Send" }));
  await waitFor(() => expect(view.selected).toHaveBeenCalledWith("new-run"));
  expect(view.store.getState().workspace.composerContextKey).toBe("primary");
  expect(view.store.getState().workspace.draftTextByKey.split).toBeUndefined();
  expect(mocks.registerAppConversation).not.toHaveBeenCalled();
});
