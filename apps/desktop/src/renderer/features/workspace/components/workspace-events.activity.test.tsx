// @vitest-environment jsdom
import { createRef, type RefObject } from "react";
import { configureStore } from "@reduxjs/toolkit";
import { Provider } from "react-redux";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CHANNELS } from "@mains/contracts/channels";
import { ok } from "@mains/contracts/service-response";
import { toastStore } from "@/components/ui";
import { baseApi } from "@/lib/redux/api/baseApi";
import { resetTransport, setTransport } from "@/lib/transport";
import { useRunActivityLifecycle } from "../hooks/use-run-activity";
import { useStreamingEvents } from "../hooks/use-streaming-events";
import { mergeTranscriptStreams } from "../lib/merge-transcript-streams";
import type { Run, RunEvent, Workspace } from "../types";
import { mapArtifactToEvent } from "../lib/run-event-mappers";
import type { WorktreeProgress } from "@mains/contracts/workspace-intake";
import type { FollowUpAnchor } from "./follow-up-suggestion";
import { WorkspaceEvents } from "./workspace-events";
import { PaneFocusContext } from "@/hooks/pane-context";
import { resolveKeyboardShortcut } from "../../../../shared/keyboard-shortcuts";

const settings = vi.hoisted(() => ({ showToolCalls: true, showTurnChanges: false }));
const auth = vi.hoisted(() => ({
  open: vi.fn(), account: vi.fn(), models: vi.fn(), signedOut: false, fetchingModels: false,
}));
const jumpToRun = vi.hoisted(() => vi.fn());
vi.mock("../hooks/use-jump-to-run", () => ({ useJumpToRun: () => jumpToRun }));
vi.mock("./tools/info-group", () => ({
  InfoGroup: ({ group, providerId }: { group: { events: RunEvent[] }; providerId?: string }) =>
    group.events.map((event) => <p key={event.id} data-provider={providerId}>{event.content}</p>),
}));
vi.mock("./editor-content", () => ({ EditorContent: () => null }));
vi.mock("./issue-tab-content", () => ({ IssueTabContent: () => null }));
vi.mock("./signal-tab-content", () => ({ SignalTabContent: () => null }));
vi.mock("./turn-rail", () => ({ TurnRail: () => null }));
vi.mock("./realtime-voice-bar", () => ({ RealtimeVoiceBar: () => null }));
vi.mock("../hooks/use-provider-auth-terminal", () => ({ useProviderAuthTerminal: () => ({ open: auth.open }) }));
vi.mock("./turn-changes-card", () => ({ TurnChangesCard: () => <div>Workspace edited files</div> }));
vi.mock("../hooks/use-plugin-logos", () => ({ usePluginLogoMap: () => new Map(), normalizeSlug: (name: string) => name, renderPluginIcon: () => null }));
vi.mock("../hooks/use-open-file-in-editor", () => ({ useOpenFileInEditor: () => vi.fn() }));
vi.mock("@/hooks/use-local-image-url", () => ({ useLocalImageUrl: () => undefined }));
vi.mock("@/hooks/use-mode-config", () => ({ useModeConfig: () => ({ showTurnChanges: settings.showTurnChanges }) }));
vi.mock("@/lib/redux/api", () => ({
  useGetAppSettingsQuery: () => ({ data: settings }),
  useGetProviderAccountInfoQuery: (id: string) => ({
    currentData: { account: auth.signedOut ? null : { id: "account" } }, refetch: () => auth.account(id),
  }),
  useGetProviderModelsQuery: (id: string) => ({ data: [], refetch: () => auth.models(id), isFetching: auth.fetchingModels }),
}));

beforeEach(() => { settings.showToolCalls = true; settings.showTurnChanges = false; });
afterEach(() => {
  cleanup();
  auth.signedOut = false;
  auth.fetchingModels = false;
  auth.account.mockReset();
  auth.models.mockReset();
  auth.open.mockClear();
  toastStore.dismissAll();
});
const run: Run = { id: "run", workspaceId: "ws", status: "running", providerId: "codex", mode: "developer", goal: "Refactor" };
const prompt: RunEvent = { id: "prompt", type: "artifact", content: "Refactor", timestamp: new Date(1000), metadata: { kind: "user-prompt" } };
const read: RunEvent = { id: "read", type: "tool_call", content: "Read:", timestamp: new Date(2000), metadata: { toolName: "Read", status: "done", input: { file_path: "hero.tsx" } } };
const command: RunEvent = { id: "command", type: "tool_call", content: "Bash:", timestamp: new Date(3000), metadata: { toolName: "Bash", status: "running", input: { command: "npm test" } } };
const image: RunEvent = { id: "view", type: "tool_call", content: "ImageView:", timestamp: new Date(3500), metadata: {
  toolName: "ImageView", codexItemType: "imageView", status: "done", input: { path: "/tmp/screenshot.png" },
} };
const props = { runs: [run], activeTab: run.id, currentEvents: [prompt, read, command], currentWorkspace: null,
  eventsEndRef: createRef<HTMLDivElement>() as RefObject<HTMLDivElement>, issueTabs: [], variant: "codex" as const };

it("offers Grok's live plan actions only on the card that owns the pending approval", async () => {
  const plans = [1, 2].map((id) => ({ ...read, id: `tool-${id}`, content: "ExitPlanMode:", metadata: {
    toolName: "ExitPlanMode", status: "running", planApprovalRequestId: `grok-plan-${id}`, input: { plan: `Proposal ${id}` },
  } }));
  const onApplyPlan = vi.fn().mockResolvedValue({ status: "applied" });
  const onRevisePlan = vi.fn();
  const chat = (pendingPlanApprovalId?: string) => <WorkspaceEvents {...props} variant="cursor"
    runs={[{ ...run, providerId: "cursor" }]} currentEvents={[prompt, ...plans]} pendingPlanApprovalId={pendingPlanApprovalId}
    onApplyPlan={onApplyPlan} onRevisePlan={onRevisePlan} />;

  const view = render(chat());
  expect(view.queryByRole("button", { name: "Apply Plan" })).toBeNull();
  view.rerender(chat("grok-plan-2"));
  expect(view.getAllByRole("button", { name: "Request Changes" })).toHaveLength(1);
  fireEvent.click(view.getByRole("button", { name: "Apply Plan" }));
  await waitFor(() => expect(onApplyPlan).toHaveBeenCalledExactlyOnceWith(2));
});

it("keeps the first message mounted while a worktree switches from its draft to its run", () => {
  const preview = { ...prompt, id: "pending-prompt:local", metadata: { ...prompt.metadata, clientPromptId: "local" } };
  const chat = (tab: string) => <WorkspaceEvents {...props} activeTab={tab} currentEvents={[preview]}
    isSubmitting={tab !== run.id} runs={tab === run.id ? [run] : []} />;
  const view = render(chat("new-run"));
  const message = view.getByText(prompt.content);
  view.rerender(chat("editor"));
  expect(view.getByText(prompt.content)).toBe(message);
  view.rerender(chat(run.id));
  expect(view.getByText(prompt.content)).toBe(message);
});

it("keeps live worktree details across the prompt handoff and cancels just the setup attempt", async () => {
  const store = configureStore({ reducer: { [baseApi.reducerPath]: baseApi.reducer },
    middleware: (defaults) => defaults({ serializableCheck: false }).concat(baseApi.middleware) });
  const worktree = { workspaceId: "ws", baseBranch: "main", includeChanges: false };
  const preview = { ...prompt, id: "pending-prompt:1", worktree };
  const saved = mapArtifactToEvent({ id: 2, runId: run.id, kind: "log", content: "Worktree created",
    metadata: { source: "chat_worktree", worktree: { ...worktree, setup: "parallel" } } });
  let progress: WorktreeProgress = { ...worktree, attemptId: "attempt", stage: "setup",
    branch: "mains/next", head: "123456789", setup: "parallel" };
  const invoke = vi.fn(async (channel: string, args?: unknown[]) => {
    if (channel === CHANNELS.workspace.cancelWorktree) {
      progress = { ...progress, result: "canceled", stage: "finished" };
      return ok(true);
    }
    if (channel === CHANNELS.workspace.retrySetup) {
      progress = { ...progress, attemptId: "second", result: "ready", durationMs: 61000 };
      return ok(null);
    }
    return ok({ ...progress, ...((args?.[0] as { details?: boolean })?.details && { output: "Installing packages…" }) });
  });
  setTransport({ kind: "test", invoke, status: () => "connected", onStatusChange: () => () => {}, subscribe: () => () => {} });
  const chat = (pending: boolean, failed = false) => <Provider store={store}>
    <WorkspaceEvents {...props} runs={pending ? [] : [run]} activeTab={pending ? "new-run" : run.id}
      currentWorkspace={{ id: pending ? "source" : "ws", accountId: "me", rootPath: pending ? "/old" : "/new",
        ...(failed ? { setup: { state: "failed", attemptId: "attempt" } } : {}) } as Workspace}
      currentEvents={pending ? [preview] : [saved, prompt]} isSubmitting={pending} />
  </Provider>;
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  try {
    const view = render(chat(true));
    expect(view.queryByText(/Don.t use worktree/)).toBeNull();
    // Even if the first progress read has already reached setup, show the
    // first spinner briefly while allowing the user to cancel immediately.
    await advance(100);
    expect(view.getByRole("button", { name: "Cancel" }).hasAttribute("disabled")).toBe(false);
    expect(view.getByText("Preparing workspace").getAttribute("aria-current")).toBe("step");
    expect(view.getByText("Preparing workspace").querySelector(".tool-square")).toBeTruthy();
    expect(view.queryByText(/Installing packages/)).toBeNull();
    fireEvent.click(view.getByRole("button", { name: "More details" }));
    await advance(100);
    expect(view.getByText(/Installing packages/).textContent).not.toContain("/old");
    view.rerender(chat(false));
    await advance(200);
    expect(view.getByText("Preparing workspace").getAttribute("aria-current")).toBe("step");
    expect(view.getByRole("button", { name: "Less details" })).toBeTruthy();
    expect(view.getByText(/Installing packages/)).toBeTruthy();
    await advance(100);
    expect(view.getByText("Setting up environment").getAttribute("aria-current")).toBe("step");
    fireEvent.click(view.getByRole("button", { name: "Cancel" }));
    await advance(100);
    expect(view.getByRole("button", { name: "Worktree created · Setup canceled" })).toBeTruthy();
    expect(invoke).toHaveBeenCalledWith(CHANNELS.workspace.cancelWorktree, [{ accountId: "me", workspaceId: "ws", attemptId: "attempt" }]);
    view.rerender(chat(false, true));
    fireEvent.click(view.getByRole("button", { name: "Retry setup" }));
    await advance(100);
    expect(view.getByRole("button", { name: "Worktree created" })).toBeTruthy();
    expect(invoke).toHaveBeenCalledWith(CHANNELS.workspace.retrySetup, [{ workspaceId: "ws", attemptId: "attempt" }]);
    expect(view.queryByRole("button", { name: "Cancel" })).toBeNull();
  } finally {
    cleanup();
    store.dispatch(baseApi.util.resetApiState());
    resetTransport();
    vi.useRealTimers();
  }
});

it("opens chat find in the focused pane and steps through each word occurrence", async () => {
  const hit = { source: "artifact" as const, id: 5, timestamp: 4000, occurrence: 0 };
  const old = { ...prompt, id: "artifact-5", timestamp: new Date(4000), content: "Telescope commentary, more on the telescope",
    metadata: { kind: "report", messagePhase: "commentary" } };
  const final = { ...prompt, id: "artifact-6", timestamp: new Date(5000), content: "Telescope answer",
    metadata: { kind: "report", messagePhase: "final_answer" } };
  const invoke = vi.fn().mockResolvedValue(ok({ items: [hit, { ...hit, occurrence: 1 }, { ...hit, id: 6, timestamp: 5000 }], total: 3 }));
  setTransport({ kind: "test", invoke, status: () => "connected", onStatusChange: () => () => {}, subscribe: () => () => {} });
  const highlights = new Map<string, Set<Range>>();
  vi.stubGlobal("CSS", { ...globalThis.CSS, highlights });
  vi.stubGlobal("Highlight", Set);
  const active = () => [...(highlights.get("mains-chat-search-active") ?? [])][0];
  try {
    const history = { hasOlder: false, hasNewer: false, loading: false, error: null, following: true, historical: false,
      loadOlder: vi.fn(), loadNewer: vi.fn(), loadLatest: vi.fn(), loadAt: vi.fn(), retry: vi.fn(), setFollowing: vi.fn() };
    const contents = <WorkspaceEvents {...props} runs={[{ ...run, status: "succeeded" }]} currentEvents={[prompt, old, final]} history={history} />;
    const pane = (focused: boolean) => <PaneFocusContext.Provider value={focused}>
      <button type="button">Composer control</button>{contents}
    </PaneFocusContext.Provider>;
    const view = render(pane(false));
    const pressFind = (target: Document | HTMLElement) => fireEvent.keyDown(target,
      { key: "f", code: "KeyF", metaKey: resolveKeyboardShortcut("chat.find", {}) === "Command+F", ctrlKey: resolveKeyboardShortcut("chat.find", {}) === "Control+F" });
    pressFind(document);
    expect(view.queryByRole("textbox", { name: "Find in conversation" })).toBeNull();
    view.rerender(pane(true));
    expect(view.queryByRole("button", { name: "Find in conversation" })).toBeNull();
    expect(view.queryByRole("search")).toBeNull();
    expect(view.queryByText(old.content)).toBeNull();
    const composer = view.getByRole("button", { name: "Composer control" });
    composer.focus();
    pressFind(composer);
    const input = view.getByRole("textbox", { name: "Find in conversation" });
    expect(document.activeElement).toBe(input);
    fireEvent.change(input, { target: { value: "tele" } });
    await waitFor(() => expect(view.getByText(old.content)).toBeTruthy());
    expect(view.getByText("1/3 matches")).toBeTruthy();
    expect(active()?.startOffset).toBe(0);
    expect(invoke).toHaveBeenCalledWith(CHANNELS.search.chatMessages, [{ query: "tele", runId: run.id, offset: 0 }]);
    expect(history.loadAt).not.toHaveBeenCalled();
    expect(history.setFollowing).toHaveBeenCalledWith(false);
    fireEvent.click(view.getByRole("button", { name: "Next match" }));
    expect(view.getByText("2/3 matches")).toBeTruthy();
    expect(active()?.startOffset).toBe(old.content.lastIndexOf("telescope"));
    expect(history.loadAt).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(view.container.querySelector("[data-search-selected]")?.textContent).toContain(final.content));
    expect(view.getByText("3/3 matches")).toBeTruthy();
    fireEvent.keyDown(input, { key: "ArrowUp" });
    await waitFor(() => expect(active()?.startOffset).toBe(old.content.lastIndexOf("telescope")));
    expect(view.getByText("2/3 matches")).toBeTruthy();
    fireEvent.keyDown(input, { key: "Escape" });
    expect(view.queryByRole("textbox", { name: "Find in conversation" })).toBeNull();
    expect(document.activeElement).toBe(composer);
    expect(view.getByText(old.content)).toBeTruthy();
    expect(highlights.size).toBe(0);
  } finally { vi.unstubAllGlobals(); resetTransport(); }
});

it("rechecks the failed run's account and models without opening sign-in", async () => {
  const failed: Run = { ...run, providerId: "claude_code", status: "failed", lastError: "Invalid API key" };
  const events = () => <WorkspaceEvents {...props} runs={[failed]} currentEvents={[prompt]} />;
  auth.account.mockResolvedValue({ data: { account: { type: "apiKey" } } });
  auth.models.mockResolvedValue({ data: [] });
  const view = render(events());
  expect(view.getByRole("button", { name: "Sign in" })).toBeTruthy();
  const check = view.getByRole("button", { name: "Check again" }) as HTMLButtonElement;
  fireEvent.click(check);
  expect(auth.account).toHaveBeenCalledExactlyOnceWith("claude_code");
  expect(auth.models).toHaveBeenCalledExactlyOnceWith("claude_code");
  expect(auth.open).not.toHaveBeenCalled();
  await waitFor(() => expect(toastStore.toasts[0]?.message).toContain("Resend your message"));
  expect(view.getByText("Authentication expired")).toBeTruthy();

  auth.fetchingModels = true;
  view.rerender(events());
  expect(check.disabled).toBe(true);
  auth.fetchingModels = false;
  auth.signedOut = true;
  view.rerender(events());
  expect(view.queryByText("Authentication expired")).toBeNull();
});

it("reports a failed recheck even when the query still has cached account data", async () => {
  auth.account.mockResolvedValue({ isError: true, data: { account: { type: "chatgpt" } } });
  auth.models.mockResolvedValue({ data: [] });
  const failed: Run = { ...run, status: "failed", lastError: "Authentication failed" };
  const view = render(<WorkspaceEvents {...props} runs={[failed]} currentEvents={[prompt]} />);
  fireEvent.click(view.getByRole("button", { name: "Check again" }));
  await waitFor(() => expect(toastStore.toasts[0]?.type).toBe("error"));
  expect(view.getByRole("button", { name: "Sign in" })).toBeTruthy();
});

it("forks from the selected Claude reply, including inherited history, with no timestamp guess", () => {
  const finished: Run = { ...run, providerId: "claude_code", status: "succeeded" };
  const turns = [1, 2].map(id => ({ id, runId: run.id, turnIndex: id - 1, promptContent: "Q", responseContent: "Repeated",
    startedAt: 1000, endedAt: 1000, elapsedMs: 0, status: "completed" as const, model: null, createdAt: 1000,
    inputTokens: null, outputTokens: null, cacheReadTokens: null, cacheWriteTokens: null, costMicros: null, modelUsage: null, metadata: null }));
  const currentEvents = turns.flatMap(({ id }) => [
    { ...prompt, id: `q${id}`, metadata: { kind: "user-prompt", turnId: id } },
    { ...prompt, id: `artifact-${id * 5}`, content: "Repeated", metadata: { kind: "report",
      source: "assistant.message", providerMessageId: `msg-${id}`, turnId: id, messagePhase: "final_answer" } },
  ]);
  const onForkRun = vi.fn().mockResolvedValue("branch");
  const base = { ...props, runs: [finished], variant: "claude" as const, onForkRun };
  const view = render(<WorkspaceEvents {...base} currentEvents={currentEvents} turns={turns} />);
  const buttons = () => view.queryAllByRole("button", { name: "Fork from here" });
  expect(buttons()).toHaveLength(2);
  fireEvent.click(buttons()[0]);
  expect(onForkRun).toHaveBeenCalledExactlyOnceWith(run.id, { lastMessageArtifactId: 5 });
  const inherited = currentEvents.map(item => ({ ...item, metadata: { ...item.metadata, forkHistory: true, turnId: undefined } }));
  view.rerender(<WorkspaceEvents {...base} currentEvents={inherited} turns={[]} />);
  fireEvent.click(buttons()[1]);
  expect(onForkRun).toHaveBeenLastCalledWith(run.id, { lastMessageArtifactId: 10 });
  view.rerender(<WorkspaceEvents {...base} currentEvents={currentEvents} turns={turns} runs={[{ ...finished, status: "running" }]} />);
  expect(buttons()).toHaveLength(0);
});

it("forks at the clicked Codex reply, including saved replies before this chat's first message", () => {
  const finished: Run = { ...run, status: "succeeded" };
  const turns = [1, 2].map((id) => ({
    id, runId: run.id, turnIndex: id - 1, promptContent: `Q${id}`, responseContent: `A${id}`,
    startedAt: 1000, endedAt: 1000, elapsedMs: 0, status: "completed" as const,
    model: null, createdAt: 1000, inputTokens: null, outputTokens: null, cacheReadTokens: null,
    cacheWriteTokens: null, costMicros: null, modelUsage: null, metadata: { providerTurnId: `native-${id}` },
  }));
  const currentEvents = turns.flatMap(({ id }) => [
    { ...prompt, id: `q${id}`, content: `Q${id}`, metadata: { kind: "user-prompt", turnId: id } },
    { ...prompt, id: `a${id}`, content: `A${id}`, metadata: { kind: "report", source: "agent_message", turnId: id, messagePhase: "final_answer" } },
  ]);
  const onForkRun = vi.fn().mockResolvedValue("branch");
  const view = render(<WorkspaceEvents {...props} runs={[finished]} currentEvents={currentEvents} turns={turns} onForkRun={onForkRun} />);
  const buttons = () => view.queryAllByRole("button", { name: "Fork from here" });
  expect(buttons()).toHaveLength(2);
  fireEvent.click(buttons()[0]);
  expect(onForkRun).toHaveBeenCalledExactlyOnceWith(run.id, "native-1");
  view.rerender(<WorkspaceEvents {...props} currentEvents={currentEvents} turns={turns} onForkRun={onForkRun} />);
  expect(buttons()).toHaveLength(0);

  const inherited = currentEvents.slice(0, 2).map((item) => ({
    ...item, metadata: { ...item.metadata, turnId: undefined, forkHistory: true, forkTurnId: "native-1" },
  }));
  view.rerender(<WorkspaceEvents {...props} runs={[{ ...finished, id: "branch" }]} activeTab="branch"
    currentEvents={inherited} turns={[]} onForkRun={onForkRun} />);
  expect(buttons()).toHaveLength(1);
  fireEvent.click(buttons()[0]);
  expect(onForkRun).toHaveBeenLastCalledWith("branch", "native-1");
});

it("mounts the follow-up anchor after the latest reply inside the scrolling transcript", () => {
  const reply: RunEvent = { id: "reply", type: "artifact", content: "The tests are configured.", timestamp: new Date(4000),
    metadata: { kind: "report", messagePhase: "final_answer" } };
  const finished: Run = { ...run, status: "succeeded" };
  const onFollowUpAnchorChange = vi.fn<(anchor: FollowUpAnchor | null) => void>();
  const view = render(<WorkspaceEvents {...props} runs={[finished]} currentEvents={[prompt, read, reply]} onFollowUpAnchorChange={onFollowUpAnchorChange} />);
  const anchor = onFollowUpAnchorChange.mock.lastCall![0]!;
  const lastReply = view.getByText(reply.content);
  expect(anchor.runId).toBe(run.id);
  expect(anchor.element.closest("[data-transcript-list]")).toBe(lastReply.closest("[data-transcript-list]"));
  expect(lastReply.compareDocumentPosition(anchor.element) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

  view.rerender(<WorkspaceEvents {...props} runs={[finished]} currentEvents={[prompt]} onFollowUpAnchorChange={onFollowUpAnchorChange} />);
  expect(onFollowUpAnchorChange).toHaveBeenLastCalledWith(null);
});

it("anchors Claude's stored suggestion after the reply until the next user message", () => {
  const finished: Run = { ...run, providerId: "claude_code", status: "succeeded" };
  const reply: RunEvent = { id: "reply", type: "artifact", content: "The tests are configured.", timestamp: new Date(4000),
    metadata: { kind: "report" } };
  const suggestion: RunEvent = { id: "suggestion", type: "artifact", content: "Run the unit tests for this package.", timestamp: new Date(5000),
    metadata: { kind: "prompt_suggestion", label: "Run the unit tests" } };
  const eventProps = { ...props, runs: [finished], currentEvents: [prompt, read, reply, suggestion], variant: "claude" as const };
  const onFollowUpAnchorChange = vi.fn<(anchor: FollowUpAnchor | null) => void>();
  const onSuggestionSelect = vi.fn();
  const view = render(<WorkspaceEvents {...eventProps} onSuggestionSelect={onSuggestionSelect} />);
  const bubble = view.getByRole("button", { name: "Run the unit tests" });
  expect(bubble.classList.contains("[--user-bubble-tint:var(--color-claude)]")).toBe(true);

  view.rerender(<WorkspaceEvents {...eventProps} onSuggestionSelect={onSuggestionSelect} onFollowUpAnchorChange={onFollowUpAnchorChange} />);
  const anchor = onFollowUpAnchorChange.mock.lastCall![0]!;
  expect(anchor.runId).toBe(finished.id);
  expect(anchor.suggestions).toEqual([{ prompt: suggestion.content, label: suggestion.metadata?.label }]);
  expect(view.getByText(reply.content).compareDocumentPosition(anchor.element) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(view.queryByRole("button", { name: "Run the unit tests" })).toBeNull();

  const nextPrompt = { ...prompt, id: "next-prompt", content: "Check a different package.", timestamp: new Date(6000) };
  view.rerender(<WorkspaceEvents {...eventProps} currentEvents={[...eventProps.currentEvents, nextPrompt]}
    onSuggestionSelect={onSuggestionSelect} onFollowUpAnchorChange={onFollowUpAnchorChange} />);
  expect(onFollowUpAnchorChange).toHaveBeenLastCalledWith(null);
});

it("shows the provider icons and direction only for a recorded in-place handoff", () => {
  const turns = [1, 2].map(id => ({ id, runId: run.id, turnIndex: id - 1, promptContent: "Q", responseContent: "A",
    startedAt: id * 1000, endedAt: id * 1000, elapsedMs: 0, status: "completed" as const, createdAt: id * 1000,
    inputTokens: null, outputTokens: null, cacheReadTokens: null, cacheWriteTokens: null, costMicros: null, modelUsage: null,
    model: id === 1 ? "gpt-6.1-terra" : "claude-sonnet-5-5", metadata: id === 1 ? { handoffProviderId: "codex" } : null }));
  const currentEvents = turns.flatMap(({ id }) => [
    { ...prompt, id: `q${id}`, content: `Prompt ${id}`, metadata: { kind: "user-prompt", turnId: id } },
    { ...prompt, id: `a${id}`, content: `Answer ${id}`, metadata: { kind: "report", turnId: id, messagePhase: "final_answer" } },
  ]);
  const base = { ...props, runs: [{ ...run, providerId: "claude_code" }], variant: "claude" as const, currentEvents };
  const view = render(<WorkspaceEvents {...base} turns={turns} />);
  expect(view.getByText("Prompt 1").dataset.provider).toBe("codex");
  expect(view.getByText("Prompt 2").dataset.provider).toBe("claude_code");
  const note = view.getByRole("note", { name: "Context handoff from Codex (6.1 Terra) to Claude (Sonnet 5.5)" });
  expect(note.textContent).toContain("Context handoff");
  expect(note.textContent).toMatch(/6\.1 Terra.*→.*Sonnet 5\.5/);
  expect(note.querySelectorAll(".border-dashed")).toHaveLength(2);
  expect(view.getByTitle("Codex (6.1 Terra)").querySelector("svg")).toBeTruthy();
  expect(view.getByTitle("Claude (Sonnet 5.5)").querySelector("svg.text-claude")).toBeTruthy();
  expect(view.getByText("Sonnet 5.5").closest(".text-claude")).toBeNull();
  expect(view.queryByText(/Model changed from/)).toBeNull();

  // A switch updates the run before the history refresh stamps the old turns.
  const switched = { ...props, runs: [{ ...run, configSnapshot: { handoffPending: true } }], currentEvents };
  view.rerender(<WorkspaceEvents {...switched} turns={turns} />);
  expect(view.getByText("Prompt 2").dataset.provider).toBe("claude_code");
  expect(view.getByRole("note", { name: /Context handoff from Codex .* to Claude/ })).toBeTruthy();
  const refreshed = [turns[0], { ...turns[1], metadata: { handoffProviderId: "claude_code" } }];
  view.rerender(<WorkspaceEvents {...switched} turns={refreshed} />);
  expect(view.getByText("Prompt 2").dataset.provider).toBe("claude_code");

  view.rerender(<WorkspaceEvents {...base} turns={turns.map(turn => ({ ...turn, metadata: null }))} />);
  expect(view.getByText("Prompt 1").dataset.provider).toBe("claude_code");
  expect(view.queryByText("Context handoff")).toBeNull();
  expect(view.getByRole("note", { name: /Model changed from/ })).toBeTruthy();
});

it("keeps Claude fork bubbles and puts one handoff notice before the first Codex prompt", () => {
  const inherited = [
    { ...prompt, id: "fork-prompt", content: "Inherited Claude prompt",
      metadata: { kind: "user-prompt", forkHistory: true, forkProviderId: "claude_code" } },
    { ...prompt, id: "fork-reply", content: "Inherited Claude reply",
      metadata: { kind: "report", forkHistory: true, forkProviderId: "claude_code" } },
  ];
  const codexPrompts = [1, 2].map(id => ({ ...prompt, id: `prompt-${id}`, content: `Codex prompt ${id}`,
    timestamp: new Date((id + 1) * 1000), metadata: { kind: "user-prompt", turnId: id } }));
  const turns = [1, 2].map(id => ({ id, runId: run.id, turnIndex: id - 1, promptContent: `Q${id}`, responseContent: "A",
    startedAt: (id + 1) * 1000, endedAt: (id + 1) * 1000, elapsedMs: 0, status: "completed" as const, createdAt: (id + 1) * 1000,
    inputTokens: null, outputTokens: null, cacheReadTokens: null, cacheWriteTokens: null, costMicros: null, modelUsage: null,
    model: "gpt-6.1-terra", metadata: id === 1 ? { forkPredecessorProviderId: "claude_code" } : null }));

  const view = render(<WorkspaceEvents {...props} currentEvents={inherited} turns={[]} />);
  expect(view.getByText("Inherited Claude prompt").dataset.provider).toBe("claude_code");
  expect(view.queryByText("Context handoff")).toBeNull();

  view.rerender(<WorkspaceEvents {...props} currentEvents={[...inherited, ...codexPrompts]} turns={turns} />);
  const notice = view.getByRole("note", { name: /Context handoff from Claude to Codex/ });
  const first = view.getByText("Codex prompt 1");
  expect(view.getByText("Inherited Claude prompt").dataset.provider).toBe("claude_code");
  expect(first.dataset.provider).toBe("codex");
  expect(notice.compareDocumentPosition(first) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(view.getAllByText("Context handoff")).toHaveLength(1);

  view.rerender(<WorkspaceEvents {...props} currentEvents={codexPrompts} turns={turns} />);
  expect(view.getByRole("note", { name: /Context handoff from Claude to Codex/ })).toBeTruthy();
});

it("labels the handoff with the source provider and opens that chat", async () => {
  const source: Run = { ...run, id: "source-run", providerId: "claude_code", status: "succeeded" };
  const destination = { ...run, configSnapshot: { providerHandoff: { sourceRunId: source.id } } };
  const invoke = vi.fn(async () => ok(source));
  setTransport({ kind: "test", invoke, status: () => "connected", onStatusChange: () => () => {}, subscribe: () => () => {} });
  const store = configureStore({ reducer: { [baseApi.reducerPath]: baseApi.reducer },
    middleware: (getDefaultMiddleware) => getDefaultMiddleware().concat(baseApi.middleware) });
  const view = render(<Provider store={store}><WorkspaceEvents {...props} runs={[destination]} /></Provider>);
  try {
    const button = await view.findByRole("button", { name: "Handoff from Claude" });
    const providerIcon = button.querySelector('span[aria-hidden="true"] > svg');
    const chevron = button.querySelector(":scope > svg");
    expect(providerIcon?.parentElement?.nextElementSibling?.textContent).toBe("Claude");
    expect(chevron?.classList.contains("rotate-90")).toBe(true);
    fireEvent.click(button);
    await waitFor(() => expect(jumpToRun).toHaveBeenCalledWith(source));
    expect(invoke).toHaveBeenCalledWith(CHANNELS.runs.getById, [source.id]);
  } finally {
    view.unmount();
    store.dispatch(baseApi.util.resetApiState());
    resetTransport();
    jumpToRun.mockClear();
  }
});

it("starts a growing live tool group closed and shows the active command once", () => {
  const view = render(<WorkspaceEvents {...props} currentEvents={[prompt, read]} />);
  expect(view.getByText("hero.tsx")).toBeTruthy();
  view.rerender(<WorkspaceEvents {...props} />);
  const group = view.getByRole("button", { name: /read a file, ran a command/i });
  expect(group.getAttribute("aria-expanded")).toBe("false");
  expect(view.queryByText("npm test")).toBeNull();
  expect(view.getByText("Running npm test")).toBeTruthy();

  fireEvent.click(group);
  expect(group.getAttribute("aria-expanded")).toBe("true");
  expect(view.getByText("npm test")).toBeTruthy();
  expect(view.queryByText("Running npm test")).toBeNull();

  view.rerender(<WorkspaceEvents {...props} currentEvents={[...props.currentEvents, image]} />);
  const mixedGroup = view.getByRole("button", { name: /read a file, viewed an image, ran a command/i });
  expect(mixedGroup).toBe(group);
  expect(mixedGroup.getAttribute("aria-expanded")).toBe("true");
  expect(view.getByText("screenshot.png")).toBeTruthy();

  fireEvent.click(mixedGroup);
  expect(view.queryByText("screenshot.png")).toBeNull();
  expect(view.queryByText("npm test")).toBeNull();
  expect(view.getByText("Running npm test")).toBeTruthy();
});

it("starts image-only groups closed too", () => {
  const secondImage = { ...image, id: "view-2", timestamp: new Date(3600), metadata: { ...image.metadata, input: { path: "/tmp/second.png" } } };
  const view = render(<WorkspaceEvents {...props} currentEvents={[prompt, image, secondImage]} />);
  const group = view.getByRole("button", { name: "Viewed 2 images" });
  expect(group.getAttribute("aria-expanded")).toBe("false");
  expect(view.queryByText("screenshot.png")).toBeNull();
  fireEvent.click(group);
  expect(view.getByText("screenshot.png")).toBeTruthy();
  expect(view.getByText("second.png")).toBeTruthy();
});

it("shows the Codex browser headline in the existing activity disclosure", () => {
  const browser: RunEvent = { id: "browser", type: "tool_call", content: "mcp__cua_repl__js: {}", timestamp: new Date(2500),
    metadata: { status: "done", input: { title: "Inspect inbox", code: "inspectInbox()" } } };
  const completion: RunEvent = { id: "complete", type: "artifact", content: '::browser-complete{title="Checked today’s iCloud mail"}',
    timestamp: new Date(4000), metadata: { kind: "report", source: "agent_message", messagePhase: "commentary" } };
  const view = render(<WorkspaceEvents {...props} currentEvents={[prompt, read, browser, completion]} />);
  const group = view.getByRole("button", { name: "Computer use, Checked today’s iCloud mail" });

  expect(group.getAttribute("aria-expanded")).toBe("false");
  expect(view.queryByText(/::browser-complete/)).toBeNull();
  fireEvent.click(group);
  expect(view.getByText("Inspect inbox")).toBeTruthy();
  expect(view.getByText("hero.tsx")).toBeTruthy();

  view.rerender(<WorkspaceEvents {...props} currentEvents={[prompt, browser, completion]} />);
  const singleCall = view.getByRole("button", { name: "Computer use, Checked today’s iCloud mail" });
  fireEvent.click(singleCall);
  expect(view.getByText("inspectInbox()")).toBeTruthy();
  expect(view.getByText("Inspect inbox")).toBeTruthy();
});

it("handles a single visible tool and the tools-hidden setting", () => {
  const view = render(<WorkspaceEvents {...props} currentEvents={[prompt, command]} />);
  expect(view.getByText("npm test")).toBeTruthy();
  expect(view.queryByText("Running npm test")).toBeNull();
  settings.showToolCalls = false;
  view.rerender(<WorkspaceEvents {...props} currentEvents={[prompt, command]} />);
  expect(view.getByText("Running npm test")).toBeTruthy();
  expect(view.queryByText("npm test")).toBeNull();
});

it("shows assistant messages as a conversation without technical groups or activity labels", () => {
  const first: RunEvent = { id: "first", type: "artifact", content: "I will compare the options", timestamp: new Date(1500), metadata: { kind: "report", messagePhase: "commentary" } };
  const last: RunEvent = { ...first, id: "last", content: "Here is your travel plan", timestamp: new Date(4000), metadata: { kind: "report", messagePhase: "final_answer" } };
  const finished = { ...run, status: "succeeded" as const };
  const currentEvents = [prompt, first, read, command, last];
  const view = render(<WorkspaceEvents {...props} runs={[finished]} currentEvents={currentEvents} />);
  expect(view.queryAllByRole("button").length).toBeGreaterThan(0);
  view.rerender(<WorkspaceEvents {...props} appearance="assistant" runs={[finished]} currentEvents={currentEvents} />);
  expect(view.getByText("I will compare the options")).toBeTruthy();
  expect(view.getByText("Here is your travel plan")).toBeTruthy();
  expect(view.queryByText("npm test")).toBeNull();
  expect(view.queryByText(/tool calls?/i)).toBeNull();
  expect(view.queryByText(/read a file/i)).toBeNull();
  expect(view.queryByRole("button", { name: /messages?|tool calls?/i })).toBeNull();
  expect(view.getAllByRole("button", { name: "Copy response" })).toHaveLength(2);
  expect([...view.container.querySelectorAll("time")].map(time => time.dateTime)).toEqual([
    first.timestamp.toISOString(), last.timestamp.toISOString(),
  ]);
});

it("hides stale Mate activity after the backend disconnects", () => {
  const assistant = { id: "gezici", name: "Gezici", avatar: { shape: "kite", color: "lime" } } as const;
  setTransport({ kind: "test", invoke: vi.fn(), status: () => "offline", onStatusChange: () => () => {}, subscribe: () => () => {} });
  try {
    const view = render(<WorkspaceEvents {...props} appearance="assistant" assistant={assistant} />);
    expect(view.queryByRole("status", { name: "Gezici is responding" })).toBeNull();
    view.unmount();
  } finally {
    resetTransport();
  }
});

it("labels a queued Mate separately from an active thought", () => {
  const assistant = { id: "gezici", name: "Gezici", avatar: { shape: "kite", color: "lime" } } as const;
  const view = render(<WorkspaceEvents {...props} appearance="assistant" assistant={assistant} runs={[{ ...run, status: "queued" }]} />);
  const status = view.getByRole("status", { name: "Gezici is queued" });
  expect(status.textContent).toBe("Queued");
});

it("shows the active assistant's avatar and live activity until a reply streams or input is required", () => {
  const assistant = { id: "gezici", name: "Gezici", avatar: { shape: "kite", color: "lime" } } as const;
  const assistantProps = { ...props, appearance: "assistant" as const, assistant };
  const view = render(<WorkspaceEvents {...assistantProps} />);
  const status = view.getByRole("status", { name: "Gezici is responding" });
  const avatar = status.querySelector('[data-avatar-shape="kite"][data-animated="true"]');
  expect(avatar?.querySelectorAll("[data-eye]")).toHaveLength(2);
  const label = view.getByText("Thinking");
  expect(label.closest('[role="status"]')).toBe(status);
  expect(label.classList.contains("shine-text")).toBe(true);
  expect(view.queryByText(/npm test/)).toBeNull();
  const thought: RunEvent = { id: "thought", type: "artifact", content: "**Comparing travel options**", timestamp: new Date(3500), metadata: { kind: "thinking", streaming: true } };
  view.rerender(<WorkspaceEvents {...assistantProps} currentEvents={[prompt, command, thought]} />);
  const liveLabel = view.getByText("Comparing travel options");
  expect(liveLabel.closest('[role="status"]')).toBe(status);
  expect(liveLabel.classList.contains("shine-text")).toBe(true);
  expect(status.querySelector('[data-avatar-shape="kite"]')).toBe(avatar);
  expect(view.queryByText("Thinking")).toBeNull();
  view.rerender(<WorkspaceEvents {...assistantProps} currentEvents={[prompt, command, thought]} hasPendingUserInput />);
  expect(view.queryByRole("status", { name: "Gezici is responding" })).toBeNull();
  const reply: RunEvent = { id: "reply", type: "artifact", content: "Here is the plan", timestamp: new Date(4000), metadata: { kind: "report", streaming: true } };
  view.rerender(<WorkspaceEvents {...assistantProps} currentEvents={[prompt, command, thought, reply]} />);
  expect(view.getByText("Here is the plan")).toBeTruthy();
  expect(view.queryByRole("button", { name: "Copy response" })).toBeNull();
  expect(view.queryByRole("status", { name: "Gezici is responding" })).toBeNull();
  expect(view.queryByText("Comparing travel options")).toBeNull();
});

it("keeps an in-flight row running when thought and progress snapshots arrive", () => {
  const thought: RunEvent = { id: "thought", type: "artifact", content: "Checking exports", timestamp: new Date(4000), metadata: { kind: "thinking", streaming: true } };
  const progress: RunEvent = { ...thought, id: "progress", content: "Compiling", metadata: { kind: "tool_progress", streaming: true } };
  const view = render(<WorkspaceEvents {...props} currentEvents={[prompt, read, command, thought, progress]} />);
  expect(view.queryByRole("button", { name: /Running\s*npm test/ })).toBeNull();
  expect(view.getByText("Checking exports")).toBeTruthy();
  fireEvent.click(view.getByRole("button", { name: /read a file, ran a command/i }));
  expect(view.getByRole("button", { name: /Running\s*npm test/ })).toBeTruthy();
  expect(view.getByText("Checking exports")).toBeTruthy();
  expect(view.queryByText("Running npm test")).toBeNull();
  view.rerender(<WorkspaceEvents {...props} currentEvents={[prompt, read, command]} />);
  expect(view.queryByText("Running npm test")).toBeNull();
  fireEvent.click(view.getByRole("button", { name: /read a file, ran a command/i }));
  expect(view.getByText("Running npm test")).toBeTruthy();
});

function liveTranscript(appearance: "default" | "assistant") {
  const listeners = new Set<(data: unknown) => void>();
  setTransport({
    kind: "test",
    invoke: async () => ok(undefined),
    status: () => "connected",
    onStatusChange: () => () => {},
    subscribe(channel, listener) {
      if (channel === CHANNELS.runs.ephemeralEvent) listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  });
  const persisted = new Set<string>();
  function Transcript({ events, historical = false }: { events: RunEvent[]; historical?: boolean }) {
    useRunActivityLifecycle();
    const { streamingEvents } = useStreamingEvents(run.id, persisted);
    return <WorkspaceEvents {...props} appearance={appearance} currentEvents={mergeTranscriptStreams(events, streamingEvents, historical)} />;
  }
  const send = (event: object) => act(() => {
    for (const listener of listeners) listener({ runId: run.id, ts: 4000, event: { type: "artifact", ...event } });
  });
  return { Transcript, send };
}

it("replaces progress beneath the matching MCP tool and keeps it out of history and other cards", async () => {
  const { Transcript, send } = liveTranscript("default");
  const call = (id: string, status = "running"): RunEvent => ({
    id: `tool-${id}`, type: "tool_call", content: "mcp__reports__export: ", timestamp: new Date(2500),
    metadata: { toolName: "mcp__reports__export", codexItemType: "mcp_tool_call", toolCallId: id, status },
  });
  const update = (id: string, content: string) => send({
    kind: "tool_progress", streamId: `codex-mcp-run-turn-${id}`, content,
    metadata: { source: "codex_mcp_progress", toolCallId: id },
  });
  const first = call("a");
  const view = render(<Transcript events={[prompt]} />);
  try {
    update("a", "Collecting data");
    update("unrelated", "Other tool");
    view.rerender(<Transcript events={[prompt, first]} />);
    const line = await view.findByText("Collecting data");
    expect(line.getAttribute("role")).toBe("status");
    expect(line.closest("[data-transcript-list]")).toBeTruthy();
    expect(view.queryByText("Other tool")).toBeNull();
    update("a", "Processing 45 of 100");
    expect(await view.findByText("Processing 45 of 100")).toBe(line);
    expect(view.queryByText("Collecting data")).toBeNull();
    expect(first.metadata).not.toHaveProperty("mcpProgress");

    view.rerender(<Transcript events={[prompt, first, call("b")]} />);
    update("b", "Writing files");
    await view.findByText("Writing files");
    expect(view.getAllByText("Processing 45 of 100")).toHaveLength(1);
    const group = view.container.querySelector<HTMLButtonElement>('[data-transcript-list] button[aria-expanded="false"]')!;
    fireEvent.click(group);
    expect(group.getAttribute("aria-expanded")).toBe("true");
    expect(view.getAllByText("Writing files")).toHaveLength(1);
    expect(view.getAllByText("Processing 45 of 100")).toHaveLength(1);

    view.rerender(<Transcript events={[prompt, first, call("b", "error")]} />);
    expect(view.queryByText("Writing files")).toBeNull();
    expect(view.getByText("Processing 45 of 100")).toBeTruthy();
    view.rerender(<Transcript events={[prompt, first]} historical />);
    expect(view.queryByText("Processing 45 of 100")).toBeNull();
    view.rerender(<Transcript events={[prompt, first]} />);
    expect(view.getByText("Processing 45 of 100")).toBeTruthy();
    update("a", "");
    await waitFor(() => expect(view.queryByText("Processing 45 of 100")).toBeNull());
  } finally {
    view.unmount();
    resetTransport();
  }
});

it.each(["default", "assistant"] as const)("restores the %s Thinking line after a Codex sleep completes", async (appearance) => {
  const { Transcript, send } = liveTranscript(appearance);
  const sendSleep = (content: string) => send({ kind: "sleep", streamId: "codex-sleep-run-turn-item", content });
  const view = render(<Transcript events={[prompt]} />);
  try {
    const thinking = view.getByText("Thinking");
    sendSleep("Sleeping");
    const sleeping = await view.findByText("Sleeping");
    expect(sleeping).toBe(thinking);
    expect(sleeping.closest("[data-transcript-list]")).toBeNull();
    expect(sleeping.classList.contains("shine-text")).toBe(false);

    sendSleep("");
    expect(await view.findByText("Thinking")).toBe(thinking);
    expect(thinking.classList.contains("shine-text")).toBe(true);
    expect(view.queryByText("Sleeping")).toBeNull();

    if (appearance === "default") {
      view.rerender(<Transcript events={props.currentEvents} />);
      expect(view.getByText("Running npm test")).toBeTruthy();
      sendSleep("Sleeping");
      await view.findByText("Sleeping");
      expect(view.queryByText("Running npm test")).toBeNull();
      sendSleep("");
      expect(await view.findByText("Running npm test")).toBeTruthy();
      expect(view.queryByText("Sleeping")).toBeNull();
    }
  } finally {
    view.unmount();
    resetTransport();
  }
});

it("shows Antigravity's latest thought only in the single-line activity footer", async () => {
  const listeners = new Set<(data: unknown) => void>();
  setTransport({
    kind: "test", invoke: async () => ok(undefined), status: () => "connected", onStatusChange: () => () => {},
    subscribe(channel, listener) {
      if (channel === CHANNELS.runs.ephemeralEvent) listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  });
  const agy = { ...run, providerId: "antigravity" };
  const persisted = new Set<string>();
  function Transcript() {
    useRunActivityLifecycle();
    const { streamingEvents } = useStreamingEvents(agy.id, persisted);
    return <WorkspaceEvents {...props} runs={[agy]} variant="antigravity"
      currentEvents={mergeTranscriptStreams([prompt], streamingEvents, false)} />;
  }
  const send = (source: string, streamId: string, content: string) => act(() => {
    for (const listener of listeners) listener({ runId: agy.id, ts: 4000, event: {
      type: "artifact", kind: "report", streamId, content, metadata: { source },
    } });
  });
  const view = render(<Transcript />);
  try {
    const sendThought = (content: string) => send("agent_thought_streaming", "antigravity-run-turn-thought", content);
    const first = "**Checking animation.**";
    sendThought(first);
    const line = await view.findByText("Checking animation.");
    expect(line.closest("[data-transcript-list]")).toBeNull();
    expect(line.classList.contains("truncate")).toBe(true);

    const next = `${first}\n\nMeasuring the exit duration.`;
    sendThought(next);
    expect(await view.findByText("Measuring the exit duration.")).toBe(line);
    expect(view.queryByText(/Checking animation/)).toBeNull();

    sendThought(`${next} Checking the next fr`);
    expect(await view.findByText("Checking the next fr")).toBe(line);
    expect(view.queryByText(/Measuring the exit duration/)).toBeNull();
    sendThought(`${next} Checking the next frame.`);
    expect(await view.findByText("Checking the next frame.")).toBe(line);
    sendThought(`${next} Checking the next frame.\n\n`);
    expect(await view.findByText("Checking the next frame.")).toBe(line);

    sendThought("");
    expect(await view.findByText("Thinking")).toBeTruthy();
    expect(view.queryByText(/Checking the next frame/)).toBeNull();
    send("agent_message_streaming", "antigravity-run-turn-0", "The animation is ready.");
    expect((await view.findByText("The animation is ready.")).closest("[data-transcript-list]")).toBeTruthy();
  } finally {
    view.unmount();
    resetTransport();
  }
});

it.each(["artifact", "log"] as const)("retires an earlier %s thought when the reply arrives, while showing newer thoughts", (type) => {
  const earlier: RunEvent = { id: "earlier", type, content: type === "log" ? "[reasoning] Checking exports" : "Checking exports",
    timestamp: new Date(3000), metadata: { kind: "thinking", streaming: true } };
  const reply: RunEvent = { id: "reply", type: "artifact", content: "Here is the result", timestamp: new Date(4000), metadata: { kind: "report", streaming: true } };
  const thought: RunEvent = { ...reply, id: "thought", content: "Checking the final result", metadata: { kind: "thinking", streaming: true } };
  const view = render(<WorkspaceEvents {...props} currentEvents={[prompt, earlier]} />);
  expect(view.getByText("Checking exports")).toBeTruthy();
  view.rerender(<WorkspaceEvents {...props} currentEvents={[prompt, earlier, reply]} />);
  expect(view.getByText("Here is the result")).toBeTruthy();
  expect(view.queryByText("Checking exports")).toBeNull();
  expect(view.queryByText("Thinking")).toBeNull();
  view.rerender(<WorkspaceEvents {...props} currentEvents={[prompt, earlier, reply, thought]} />);
  expect(view.getByText("Checking the final result")).toBeTruthy();
  expect(view.getByText("Here is the result")).toBeTruthy();
});

it("keeps current activity when a hidden voice-work report arrives", () => {
  const thought: RunEvent = { id: "thought", type: "artifact", content: "Checking exports",
    timestamp: new Date(2000), metadata: { kind: "thinking", streaming: true } };
  const hidden: RunEvent = { id: "hidden", type: "artifact", content: "Written voice duplicate",
    timestamp: new Date(3000), metadata: { kind: "report", streaming: true, inputSource: "voice",
      realtimeSessionId: "call", providerTurnId: "native" } };
  const view = render(<WorkspaceEvents {...props} currentEvents={[prompt, thought, hidden]} />);
  expect(view.queryByText("Written voice duplicate")).toBeNull();
  expect(view.getByText("Checking exports")).toBeTruthy();
});

it("shows thinking summaries without rendering command progress as thought text", () => {
  const thought: RunEvent = { id: "thought", type: "artifact", content: "**Checking exports**", timestamp: new Date(4000), metadata: { kind: "thinking", streaming: true } };
  const progress: RunEvent = { ...thought, id: "progress", content: "Compiled successfully", metadata: { kind: "tool_progress", streaming: true } };
  const view = render(<WorkspaceEvents {...props} currentEvents={[prompt, thought, progress]} />);
  expect(view.getByText("Checking exports")).toBeTruthy();
  expect(view.queryByText("Compiled successfully")).toBeNull();
  expect(view.queryByText("Thinking")).toBeNull();
});

it.each(["[thinking] ", "[reasoning] "])("supports legacy %s logs without reusing the previous prompt's thoughts", (prefix) => {
  const thought: RunEvent = { id: "legacy", type: "log", content: `${prefix}Checking exports`, timestamp: new Date(4000) };
  const view = render(<WorkspaceEvents {...props} currentEvents={[prompt, thought]} />);
  expect(view.getByText("Checking exports")).toBeTruthy();
  view.rerender(<WorkspaceEvents {...props} currentEvents={[thought, prompt]} />);
  expect(view.queryByText("Checking exports")).toBeNull();
  expect(view.getByText("Thinking")).toBeTruthy();
});


it("omits workspace edit controls on assistant surfaces even for developer turns", () => {
  settings.showTurnChanges = true;
  const finished = { ...run, status: "succeeded" as const };
  const turn = { id: 1, runId: run.id, turnIndex: 0, promptContent: "Refactor", responseContent: "Done",
    startedAt: 1000, endedAt: 4000, elapsedMs: 3000, status: "completed" as const,
    model: null, createdAt: 1000, inputTokens: null, outputTokens: null, cacheReadTokens: null,
    cacheWriteTokens: null, costMicros: null, modelUsage: null, metadata: null,
    changes: { id: "change", files: [], additions: 22, deletions: 20, truncated: false, undoneAt: null } };
  const reply: RunEvent = { id: "reply", type: "artifact", content: "Done", timestamp: new Date(4000), metadata: { kind: "report", turnId: 1 } };
  const view = render(<WorkspaceEvents {...props} runs={[finished]} currentEvents={[prompt, reply]} turns={[turn]} />);
  expect(view.getByText("Workspace edited files")).toBeTruthy();
  view.rerender(<WorkspaceEvents {...props} runs={[finished]} currentEvents={[prompt, reply]} turns={[turn]} hideTurnChanges />);
  expect(view.queryByText("Workspace edited files")).toBeNull();
  expect(view.getByText("Done")).toBeTruthy();
});
