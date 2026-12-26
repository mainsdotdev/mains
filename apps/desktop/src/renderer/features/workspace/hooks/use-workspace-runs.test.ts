// @vitest-environment jsdom

import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { forgetDeletedUiContext } from "@/lib/redux/ui-state-cleanup";
import type { Run } from "../types";
import type { StreamingEvent } from "./use-streaming-events";
import type { RealtimeVoiceState } from "../lib/realtime-voice-controller";

const streaming = vi.hoisted(() => ({ events: [] as StreamingEvent[] }));
const runUpdates = vi.hoisted(() => new Set<(event: { runId: string }) => void>());
const voice = vi.hoisted(() => ({ state: {
  phase: "idle", runId: null, connectionId: null, startedAt: null,
} as Pick<RealtimeVoiceState, "phase" | "runId" | "connectionId" | "startedAt"> }));

const mocks = vi.hoisted(() => ({
  dispatch: vi.fn(),
  getByWorkspace: vi.fn(),
  getById: vi.fn(),
  getHistory: vi.fn(),
  getArtifacts: vi.fn(),
  getToolCalls: vi.fn(),
  getTurns: vi.fn(),
}));

vi.mock("@/lib/transport", () => ({
  appEvents: { runs: { onUpdated: (listener: (event: { runId: string }) => void) => {
    runUpdates.add(listener); return () => { runUpdates.delete(listener); };
  } } },
  appApi: {
    account: { get: async () => ({ success: true, data: { id: "default" } }) },
    runs: {
      getByWorkspace: mocks.getByWorkspace,
      getById: mocks.getById,
      getToolCalls: mocks.getToolCalls,
      getHistory: mocks.getHistory,
    },
    runArtifacts: { getByRun: mocks.getArtifacts },
    runTurns: { getByRun: mocks.getTurns },
  },
}));
vi.mock("@/lib/redux/hooks", () => ({
  useAppDispatch: () => mocks.dispatch,
  useAppSelector: (selector: (state: unknown) => unknown) =>
    selector({ workspace: { pendingRunId: null }, backends: { activeBackendId: null } }),
}));
vi.mock("@/lib/redux/api", () => ({
  runsApi: { util: { invalidateTags: vi.fn() } },
  useArchiveRunMutation: () => [vi.fn()],
}));
vi.mock("@/components/ui", () => ({ toast: { error: vi.fn() } }));
vi.mock("./use-run-operations", () => ({
  useRunOperations: () => ({
    isLoading: false,
    error: null,
    executeRun: vi.fn(),
    continueRun: vi.fn(),
    forkRun: vi.fn(),
    executeReview: vi.fn(),
    checkCanResume: vi.fn(),
  }),
}));
vi.mock("./use-run-sync", () => ({
  useRunSync: () => ({ finalizeRun: vi.fn(), beginRunRead: () => ({ current: () => true, release: () => {} }) }),
}));
vi.mock("./use-streaming-events", () => ({
  useStreamingEvents: () => ({ streamingEvents: streaming.events, clearTurnStreams: vi.fn() }),
}));
vi.mock("./use-realtime-voice", () => ({ useRealtimeVoice: () => ({ state: voice.state }) }));

import { useWorkspaceRuns } from "./use-workspace-runs";

const runA: Run = {
  id: "run-a",
  workspaceId: "ws-a",
  status: "succeeded",
  goal: "first conversation",
  providerId: "codex",
  mode: "developer",
};
const runB: Run = {
  id: "run-b",
  workspaceId: "ws-b",
  status: "succeeded",
  goal: "existing conversation",
  providerId: "codex",
  mode: "developer",
};
const prefetchWorkspaceIds = ["ws-a", "ws-b"];

beforeEach(() => {
  runUpdates.clear();
  streaming.events = [];
  voice.state = { phase: "idle", runId: null, connectionId: null, startedAt: null };
  for (const mock of Object.values(mocks)) mock.mockReset();
  mocks.getArtifacts.mockImplementation(async (runId: string) => ({
    success: true,
    data: [{
      id: 1,
      runId,
      kind: "user-prompt",
      content: runId === runB.id ? runB.goal : runA.goal,
      createdAt: new Date("2026-09-26T20:00:00Z"),
    }],
  }));
  mocks.getToolCalls.mockResolvedValue({ success: true, data: [] });
  mocks.getTurns.mockResolvedValue({ success: true, data: [] });
  mocks.getHistory.mockImplementation(async ({ runId }: { runId: string }) => ({
    success: true, data: {
      artifacts: (await mocks.getArtifacts(runId)).data, toolCalls: (await mocks.getToolCalls(runId)).data,
      turns: (await mocks.getTurns(runId)).data,
      start: { timestamp: 1, source: "artifact", id: 1 }, end: null, last: { timestamp: 2, source: "artifact", id: 2 },
      hasOlder: false, hasNewer: false,
    },
  }));
});

describe("working chats created from voice", () => {
  it("keeps assistant chats out of stale workspace lists and live update notifications", async () => {
    const assistantChat = { ...runA, id: "assistant-chat", assistantId: "testflight" };
    mocks.getByWorkspace.mockResolvedValue({ success: true, data: [assistantChat, runA] });
    mocks.getById.mockResolvedValue({ success: true, data: assistantChat });
    const view = renderHook(() => useWorkspaceRuns("ws-a", "codex", "developer"));
    await waitFor(() => expect(view.result.current.runsLoaded).toBe(true));
    expect(view.result.current.runs.map(run => run.id)).toEqual([runA.id]);
    await act(async () => { for (const listener of runUpdates) listener({ runId: assistantChat.id }); });
    expect(view.result.current.runs.map(run => run.id)).toEqual([runA.id]);
    expect(mocks.getHistory).not.toHaveBeenCalledWith(expect.objectContaining({ runId: assistantChat.id }));
    view.unmount();
  });
  it("keeps side chats in their own pane on live updates, workspace restores and tab selection", async () => {
    const side = { ...runA, id: "side", sideChatParentId: runA.id };
    mocks.getByWorkspace.mockResolvedValue({ success: true, data: [side, runA] });
    mocks.getById.mockResolvedValue({ success: true, data: side });
    const view = renderHook(() => useWorkspaceRuns("ws-a", "codex", "developer", undefined, [],
      { retainedRunIds: [side.id] }));
    await waitFor(() => expect(mocks.getById).toHaveBeenCalledWith(side.id));
    await act(async () => { for (const listener of runUpdates) listener({ runId: side.id }); });
    await act(async () => { view.result.current.selectTab(side.id); });
    expect(view.result.current.runs.map(run => run.id)).toEqual([runA.id]);
    expect(view.result.current.activeRunId).toBe(runA.id);
    expect(mocks.getHistory).not.toHaveBeenCalledWith(expect.objectContaining({ runId: side.id }));
    view.unmount();
  });
  it("keeps Bridge chats out of local tabs when loading, restoring, or receiving updates", async () => {
    const replica = { ...runA, id: "bridge-chat", isReplica: true };
    mocks.getByWorkspace.mockResolvedValue({ success: true, data: [replica, runA] });
    mocks.getById.mockResolvedValue({ success: true, data: replica });
    const view = renderHook(() => useWorkspaceRuns("ws-a", "codex", "developer", undefined, [],
      { retainedRunIds: [replica.id] }));
    await waitFor(() => expect(mocks.getById).toHaveBeenCalledWith(replica.id));
    await act(async () => { for (const listener of runUpdates) listener({ runId: replica.id }); });
    expect(view.result.current.runs.map(run => run.id)).toEqual([runA.id]);
    expect(mocks.getHistory).not.toHaveBeenCalledWith(expect.objectContaining({ runId: replica.id }));
    view.unmount();
  });
  it("closes a saved assistant tab without archiving its chat or restoring its transcript into the workspace", async () => {
    const assistantChat = { ...runA, id: "saved-assistant", assistantId: "testflight" };
    mocks.getByWorkspace.mockResolvedValue({ success: true, data: [runA] });
    mocks.getById.mockResolvedValue({ success: true, data: assistantChat });
    const view = renderHook(() => useWorkspaceRuns("ws-a", "codex", "developer", undefined, [], { retainedRunIds: [assistantChat.id] }));
    await waitFor(() => expect(mocks.dispatch).toHaveBeenCalledWith({ type: "workspace/detachAssistantRun", payload: { backendId: "local", runId: assistantChat.id } }));
    expect(view.result.current.runs.map(run => run.id)).toEqual([runA.id]);
    expect(mocks.getHistory).not.toHaveBeenCalledWith(expect.objectContaining({ runId: assistantChat.id }));
    view.unmount();
  });
  it("checks ownership before selecting an unknown assistant chat", async () => {
    const assistantChat = { ...runA, id: "unseen-assistant", assistantId: "testflight" };
    mocks.getByWorkspace.mockResolvedValue({ success: true, data: [runA] });
    mocks.getById.mockResolvedValue({ success: true, data: assistantChat });
    const view = renderHook(() => useWorkspaceRuns("ws-a", "codex", "developer"));
    await waitFor(() => expect(view.result.current.runsLoaded).toBe(true));
    await act(async () => { view.result.current.selectTab(assistantChat.id); });
    expect(view.result.current.activeRunId).toBe(runA.id);
    expect(view.result.current.runs.map(run => run.id)).toEqual([runA.id]);
    expect(mocks.getHistory).not.toHaveBeenCalledWith(expect.objectContaining({ runId: assistantChat.id }));
    view.unmount();
  });
  it("restores explicitly opened chats outside the recent page without admitting another workspace", async () => {
    mocks.getByWorkspace.mockResolvedValue({ success: true, data: [runA] });
    const older = { ...runA, id: "older-open-chat" };
    mocks.getById.mockImplementation(async (id: string) => ({ success: true, data: id === older.id ? older : runB }));
    const view = renderHook(() => useWorkspaceRuns("ws-a", "codex", "developer", undefined, [],
      { retainedRunIds: [older.id, runB.id] }));
    await waitFor(() => expect(view.result.current.runs.map((chat) => chat.id)).toEqual([runA.id, older.id]));
    expect(view.result.current.activeRunId).toBe(runA.id);
    expect(mocks.getHistory).not.toHaveBeenCalledWith(expect.objectContaining({ runId: older.id }));
    view.unmount();
  });
  it("excludes assistant chats from workspace loading and retained tabs", async () => {
    const assistantChat = { ...runA, id: "assistant-worker", assistantId: "assistant-1" };
    mocks.getByWorkspace.mockResolvedValue({ success: true, data: [assistantChat, runA] });
    mocks.getById.mockResolvedValue({ success: true, data: assistantChat });
    const view = renderHook(() => useWorkspaceRuns("ws-a", "codex", "developer", undefined, [],
      { retainedRunIds: [assistantChat.id] }));
    await waitFor(() => expect(view.result.current.runsLoaded).toBe(true));
    await waitFor(() => expect(mocks.getById).toHaveBeenCalledWith(assistantChat.id));
    expect(view.result.current.runs.map(chat => chat.id)).toEqual([runA.id]);
    view.unmount();
  });

  it("refreshes a directly opened chat when a phone changes its conversation settings", async () => {
    const selected = { ...runA, accountId: "default", workspaceId: undefined, mode: "work" as const,
      configSnapshot: { conversationSettings: { model: "model-a", config: { modelReasoningEffort: "medium" } } } };
    mocks.getById.mockResolvedValue({ success: true, data: selected });
    const view = renderHook(() => useWorkspaceRuns(undefined, "codex", "work", selected.id));
    await waitFor(() => expect(view.result.current.runsLoaded).toBe(true));
    expect(view.result.current.runs).toEqual([selected]);
    const updated = { ...selected, configSnapshot: { conversationSettings: { model: "model-b", config: { modelReasoningEffort: "high" } } } };
    mocks.getById.mockResolvedValue({ success: true, data: updated });
    await act(async () => { for (const listener of runUpdates) listener({ runId: selected.id }); });
    await waitFor(() => expect(view.result.current.runs[0].configSnapshot).toEqual(updated.configSnapshot));
    expect(view.result.current.activeRunId).toBe(selected.id);
    view.unmount(); expect(runUpdates.size).toBe(0);
  });

  it("adds the new worker tab without a refresh or stealing the voice chat selection", async () => {
    mocks.getByWorkspace.mockResolvedValue({ success: true, data: [runA] });
    const worker = { ...runA, id: "voice-worker", status: "running", title: "Use case refactor" };
    mocks.getById.mockResolvedValue({ success: true, data: worker });
    const view = renderHook(() => useWorkspaceRuns("ws-a", "codex", "developer"));
    await waitFor(() => expect(view.result.current.runsLoaded).toBe(true));
    await act(async () => { for (const listener of runUpdates) listener({ runId: worker.id }); });
    await waitFor(() => expect(view.result.current.runs.map((run) => run.id)).toEqual([worker.id, runA.id]));
    expect(view.result.current.activeRunId).toBe(runA.id);
    await act(async () => { for (const listener of runUpdates) listener({ runId: worker.id }); });
    expect(view.result.current.runs.filter((run) => run.id === worker.id)).toHaveLength(1);
    view.unmount(); expect(runUpdates.size).toBe(0);
  });

  it("ignores assistant chats and workers in another workspace, provider or mode", async () => {
    mocks.getByWorkspace.mockResolvedValue({ success: true, data: [runA] });
    const view = renderHook(() => useWorkspaceRuns("ws-a", "codex", "developer"));
    await waitFor(() => expect(view.result.current.runsLoaded).toBe(true));
    for (const worker of [{ ...runA, id: "assistant-worker", assistantId: "assistant-1" }, runB, { ...runA, id: "other-provider", providerId: "claude_code" }, { ...runA, id: "other-mode", mode: "chat" }]) {
      mocks.getById.mockResolvedValue({ success: true, data: worker });
      await act(async () => { for (const listener of runUpdates) listener({ runId: worker.id }); });
    }
    expect(view.result.current.runs.map((run) => run.id)).toEqual([runA.id]);
    view.unmount();
  });

  it("does not insert a delayed worker into a workspace opened after the notification", async () => {
    mocks.getByWorkspace.mockImplementation(async (workspaceId) => ({ success: true, data: workspaceId === "ws-a" ? [runA] : [runB] }));
    let resolveWorker!: (value: unknown) => void;
    mocks.getById.mockReturnValue(new Promise((resolve) => { resolveWorker = resolve; }));
    const view = renderHook(({ workspaceId }) => useWorkspaceRuns(workspaceId, "codex", "developer"), { initialProps: { workspaceId: "ws-a" } });
    await waitFor(() => expect(view.result.current.runsLoaded).toBe(true));
    act(() => { for (const listener of runUpdates) listener({ runId: "voice-worker" }); });
    view.rerender({ workspaceId: "ws-b" });
    await waitFor(() => expect(view.result.current.runs.map((run) => run.id)).toEqual([runB.id]));
    await act(async () => { resolveWorker({ success: true, data: { ...runA, id: "voice-worker" } }); });
    expect(view.result.current.runs.map((run) => run.id)).toEqual([runB.id]);
    view.unmount();
  });

  it("retains a worker notification arriving while the initial tab list is loading", async () => {
    let resolveList!: (value: unknown) => void;
    mocks.getByWorkspace.mockReturnValue(new Promise((resolve) => { resolveList = resolve; }));
    const worker = { ...runA, id: "voice-worker", status: "running" };
    mocks.getById.mockResolvedValue({ success: true, data: worker });
    const view = renderHook(() => useWorkspaceRuns("ws-a", "codex", "developer"));
    act(() => { for (const listener of runUpdates) listener({ runId: worker.id }); });
    expect(mocks.getById).not.toHaveBeenCalled();
    await act(async () => { resolveList({ success: true, data: [runA] }); });
    await waitFor(() => expect(view.result.current.runs.map((run) => run.id)).toEqual([worker.id, runA.id]));
    expect(view.result.current.activeRunId).toBe(runA.id);
    view.unmount();
  });

  it("keeps the latest worker update when lookup responses arrive out of order", async () => {
    mocks.getByWorkspace.mockResolvedValue({ success: true, data: [runA] });
    let resolveOld!: (value: unknown) => void;
    mocks.getById.mockReturnValueOnce(new Promise((resolve) => { resolveOld = resolve; }));
    const worker = { ...runA, id: "voice-worker", status: "running", title: "Updated task" };
    mocks.getById.mockResolvedValue({ success: true, data: worker });
    const view = renderHook(() => useWorkspaceRuns("ws-a", "codex", "developer"));
    await waitFor(() => expect(view.result.current.runsLoaded).toBe(true));
    await act(async () => { for (const listener of runUpdates) listener({ runId: worker.id }); });
    await act(async () => { for (const listener of runUpdates) listener({ runId: worker.id }); });
    await waitFor(() => expect(view.result.current.runs[0].title).toBe("Updated task"));
    await act(async () => { resolveOld({ success: true, data: { ...worker, title: "Original task" } }); });
    expect(view.result.current.runs[0].title).toBe("Updated task");
    view.unmount();
  });
});

describe("workspace tabs after permanent deletion", () => {
  it("drops the open chat and its transcript immediately and keeps it out when switching back", async () => {
    const otherRun = { ...runA, id: "other-run" };
    mocks.getByWorkspace.mockImplementation(async (workspaceId) => ({
      success: true, data: workspaceId === runA.workspaceId ? [runA, otherRun] : [runB],
    }));
    const view = renderHook(({ workspaceId }) => useWorkspaceRuns(workspaceId, "codex", "developer"),
      { initialProps: { workspaceId: "ws-a" } });
    await waitFor(() => expect(view.result.current.currentEvents[0]?.content).toBe(runA.goal));

    act(() => forgetDeletedUiContext(mocks.dispatch, { backendId: "another-backend", kind: "run", id: runA.id }));
    expect(view.result.current.activeRunId).toBe(runA.id);

    act(() => forgetDeletedUiContext(mocks.dispatch, { backendId: "local", kind: "run", id: runA.id }));
    expect(view.result.current.runs).toEqual([otherRun]);
    expect(view.result.current.activeRunId).toBeNull();
    expect(view.result.current.runEvents[runA.id]).toBeUndefined();
    expect(view.result.current.isRunDetailsLoaded(runA.id)).toBe(false);

    view.rerender({ workspaceId: "ws-b" });
    await waitFor(() => expect(view.result.current.runs).toEqual([runB]));
    view.rerender({ workspaceId: "ws-a" });
    expect(view.result.current.runs).toEqual([otherRun]);
    await act(async () => {});
    expect(view.result.current.runs).toEqual([otherRun]);
    expect(view.result.current.activeRunId).toBe(otherRun.id);
  });

  it("filters a deleted chat out of a delayed prefetch and a later workspace load", async () => {
    let resolvePrefetch!: (value: { success: true; data: Run[] }) => void;
    mocks.getByWorkspace
      .mockResolvedValueOnce({ success: true, data: [runA] })
      .mockImplementationOnce(() => new Promise((resolve) => { resolvePrefetch = resolve; }))
      .mockResolvedValue({ success: true, data: [runB] });
    const view = renderHook(({ workspaceId }) => useWorkspaceRuns(workspaceId, "codex", "developer", undefined, prefetchWorkspaceIds),
      { initialProps: { workspaceId: "ws-a" } });
    await waitFor(() => expect(view.result.current.runs).toEqual([runA]));
    expect(resolvePrefetch).toBeDefined();
    act(() => forgetDeletedUiContext(mocks.dispatch, { backendId: "local", kind: "run", id: runB.id }));
    await act(async () => resolvePrefetch({ success: true, data: [runB] }));

    view.rerender({ workspaceId: "ws-b" });
    expect(view.result.current.runs).toEqual([]);
    await act(async () => {});
    expect(view.result.current.runs).toEqual([]);
    expect(mocks.getHistory).not.toHaveBeenCalledWith(expect.objectContaining({ runId: runB.id }));
  });
});

describe("useWorkspaceRuns streaming transcript", () => {
  async function transcript(artifacts: unknown[], providerId = "copilot_cli") {
    mocks.getByWorkspace.mockResolvedValue({ success: true, data: [{ ...runA, providerId, status: "running" }] });
    mocks.getArtifacts.mockResolvedValue({ success: true, data: artifacts });
    const view = renderHook(() => useWorkspaceRuns("ws-a", providerId, "developer"));
    await waitFor(() => expect(view.result.current.runsLoaded).toBe(true));
    await waitFor(() => expect(view.result.current.isTranscriptLoading).toBe(false));
    return view;
  }

  function preview(content: string, kind = "report", correlated = true): StreamingEvent {
    const streamId = `copilot-${kind === "report" ? "msg" : "think"}-run-a-m`;
    return { id: `stream-${streamId}`, type: "artifact", kind, content, streamId,
      metadata: correlated ? { streamId } : undefined, timestamp: Date.now() };
  }

  function startVoice() {
    voice.state = { phase: "connected", runId: "run-a", connectionId: "connection", startedAt: 18_000 };
  }

  it("keeps the live reply visible while tail following is paused and history refreshes", async () => {
    streaming.events = [preview("Live reply")];
    const view = await transcript([{ id: 1, kind: "user-prompt", content: "Question" }]);
    const visibleIds = view.result.current.currentEvents.map((event) => event.id);
    act(() => view.result.current.history.setFollowing(false));
    expect(view.result.current.currentEvents.map((event) => event.id)).toEqual(visibleIds);
    expect(view.result.current.history.historical).toBe(false);

    streaming.events = [preview("Live reply continues")];
    view.rerender();
    await act(() => view.result.current.loadRunDetails(runA.id));
    expect(mocks.getHistory.mock.calls.at(-1)?.[0]).toMatchObject({
      direction: "refresh", end: { timestamp: 2, source: "artifact", id: 3 },
    });
    expect(view.result.current.currentEvents.map((event) => event.content)).toEqual(["Question", "Live reply continues"]);
    expect(view.result.current.history.historical).toBe(false);
    view.unmount();
  });

  it("hides live replies only after navigating to an older history window", async () => {
    streaming.events = [preview("Live reply")];
    const view = await transcript([{ id: 1, kind: "user-prompt", content: "Current question" }]);
    mocks.getHistory.mockResolvedValueOnce({ success: true, data: {
      artifacts: [{ id: 20, kind: "user-prompt", content: "Older question" }], toolCalls: [], turns: [],
      start: { timestamp: 1, source: "artifact", id: 20 }, end: { timestamp: 2, source: "artifact", id: 21 },
      last: { timestamp: 3, source: "artifact", id: 22 }, hasOlder: true, hasNewer: true,
    } });
    await act(() => view.result.current.history.loadOlder());
    expect(view.result.current.history.historical).toBe(true);
    expect(view.result.current.currentEvents.map((event) => event.content)).toEqual(["Older question"]);
    streaming.events = [preview("Live reply continues")];
    view.rerender();
    expect(view.result.current.currentEvents.map((event) => event.content)).toEqual(["Older question"]);
    await act(() => view.result.current.history.loadLatest());
    expect(view.result.current.currentEvents.map((event) => event.content)).toEqual(["Current question", "Live reply continues"]);
    view.unmount();
  });

  it("replaces a live preview by message identity when the final text differs", async () => {
    streaming.events = [preview("partial answer")];
    const view = await transcript([{ id: 2, kind: "report", content: "Corrected final answer",
      metadata: { streamId: streaming.events[0].streamId } }]);
    expect(view.result.current.currentEvents.map((event) => event.content)).toEqual(["Corrected final answer"]);
  });

  it("keeps a new message visible when its text repeats an older message", async () => {
    streaming.events = [preview("Hello")];
    const view = await transcript([{ id: 2, kind: "report", content: "Hello",
      metadata: { streamId: "copilot-msg-run-a-older-message" } }]);
    expect(view.result.current.currentEvents).toHaveLength(2);
    expect(view.result.current.currentEvents[1].metadata).toMatchObject({ streaming: true });
  });

  it("routes a thinking snapshot to the thinking lane", async () => {
    streaming.events = [preview("Checking files", "thinking")];
    const view = await transcript([]);
    expect(view.result.current.currentEvents[0].metadata).toMatchObject({ kind: "thinking", streaming: true });
  });

  it("keeps legacy command previews separate from reasoning", async () => {
    streaming.events = [{ ...preview("Compiled successfully"), streamId: "codex-cmd-run-a-item-1" }];
    const view = await transcript([]);
    expect(view.result.current.currentEvents[0].metadata).toMatchObject({ kind: "tool_progress", streaming: true });
  });

  it("retains content-based reconciliation for providers without a persisted stream identity", async () => {
    streaming.events = [{ ...preview("Hello", "report", false), streamId: "claude-msg-run-a-0" }];
    const view = await transcript([{ id: 2, kind: "report", content: "Hello" }]);
    expect(view.result.current.currentEvents).toHaveLength(1);
    expect(view.result.current.currentEvents[0].metadata?.streaming).toBeUndefined();
  });

  it("restores Codex suggestions in an older transcript with a recovered duplicate preview", async () => {
    const artifacts = [
      { id: 13, kind: "report", content: "CV için önerilerim.",
        metadata: { source: "agent_message", itemId: "message-final", messagePhase: "final_answer" } },
      { id: 14, kind: "prompt_suggestion", content: "CV’mi yeniden yaz.", metadata: { label: "Metni güçlendir" } },
      { id: 17, kind: "report", content: 'CV için önerilerim.\n\n- :codex-followup[Metni güçlendir]{prompt="CV’mi yeniden yaz."}',
        metadata: { source: "agent_message_streaming", streamId: "codex-msg-run-a-message-final-2851043d-559c-4e12-9853-b5bcbcc83175-3", streaming: false, interrupted: false } },
    ];
    const view = await transcript(artifacts, "codex");
    expect(view.result.current.currentEvents.map((event) => event.id))
      .toEqual(["artifact-13", "artifact-14"]);
    // Display reconciliation must leave the stored history intact.
    expect(artifacts).toHaveLength(3);
  });

  it("updates live voice input in the user bubble and holds a completed reply until its artifact arrives", async () => {
    startVoice();
    streaming.events = [
      { ...preview("Spoken input", "user-prompt"), metadata: { voice: true, source: "user" } },
      { ...preview("Completed reply"), metadata: { voice: true, source: "agent_message", streaming: false, realtimeSessionId: "connection" } },
    ];
    const view = await transcript([]);
    expect(view.result.current.currentEvents[0].metadata).toMatchObject({ kind: "user-prompt", source: "user", streaming: true });
    expect(view.result.current.currentEvents[1].metadata).toMatchObject({ kind: "report", streaming: false });
  });

  it("keeps speech in its original position among persisted work events", async () => {
    startVoice();
    streaming.events = [{ ...preview("Live speech"), timestamp: 19_000,
      metadata: { voice: true, source: "agent_message", realtimeSessionId: "connection" } }];
    const view = await transcript([{ id: 2, kind: "report", content: "Earlier work result", createdAt: new Date(10_000) }]);
    expect(view.result.current.currentEvents.map((event) => event.content)).toEqual(["Earlier work result", "Live speech"]);
  });

  const written = "Üç olası neden buldum: ekranın altındaki videolar açılışta yükleniyor, ana başlık JavaScript ve animasyonu bekliyor, telefonda gizli olan ses efekti de çalışıyor. Önce video yükünü ve başlığın gecikmesini doğrulayıp düzeltiyorum.";
  const spoken = " Üç olası neden buldum: alttaki videoların açılışta yüklenmesi, ana başlığın JavaScript ve animasyonu beklemesi, telefonda gizli ses efektinin de çalışması. Önce video yükünü ve başlık gecikmesini doğrulayıp düzeltiyorum.";
  const writtenArtifact = { id: 312, kind: "report", content: written, createdAt: new Date(20_000),
    metadata: { source: "agent_message", itemId: "agent-message", messagePhase: "commentary" } };
  const voiceMetadata = { source: "agent_message", voice: true, streamId: "voice-connection-speech", itemId: "speech",
    voiceStartedAt: 19_000, realtimeSessionId: "connection", providerTurnId: "native-turn" };

  it("preserves both speech and work when reopening history outside voice mode", async () => {
    const view = await transcript([writtenArtifact, { id: 313, kind: "report", content: spoken,
      createdAt: new Date(32_000), metadata: voiceMetadata }], "codex");
    expect(view.result.current.currentEvents.map((event) => event.content)).toEqual([spoken, written]);
  });

  it("updates live speech alongside work without changing visibility when voice ends", async () => {
    startVoice();
    streaming.events = [{ id: "stream-voice-connection-speech", type: "artifact", kind: "report", content: "Üç olası neden",
      streamId: voiceMetadata.streamId, timestamp: voiceMetadata.voiceStartedAt, metadata: { ...voiceMetadata, streaming: true } }];
    const view = await transcript([writtenArtifact], "codex");
    expect(view.result.current.currentEvents.map((event) => event.content)).toEqual(["Üç olası neden", written]);
    streaming.events = [{ ...streaming.events[0], content: spoken }];
    view.rerender();
    expect(view.result.current.currentEvents.map((event) => event.content)).toEqual([spoken, written]);
    voice.state = { phase: "idle", runId: null, connectionId: null, startedAt: null };
    view.rerender();
    expect(view.result.current.currentEvents.map((event) => event.content)).toEqual([spoken, written]);
  });

  it.each(["ending", "stop_failed", "error"] as const)("preserves speech, user input and work on %s", async (phase) => {
    startVoice();
    const normal = "Henüz bitmedi; şu an inceliyorum. Alt bölümlerdeki üç videonun sayfa açılır açılmaz oynatıldığını gördüm. Bunları yalnızca ekrana geldiklerinde yükleyecek şekilde düzenleyeceğim.";
    const speech = " Henüz bitmedi; şu an inceliyorum Okan. Altta üç video direkt autoplay ile başlıyor, onları görünce yükleme şekline çekeceğim.";
    const artifacts = [
      { id: 380, kind: "user-prompt", content: "Ne ara hallettin", createdAt: new Date(18_000),
        metadata: { ...voiceMetadata, voiceStartedAt: 18_000, source: "user", streamId: "voice-connection-user" } },
      { ...writtenArtifact, id: 383, content: normal, metadata: { ...writtenArtifact.metadata, realtimeSessionId: "connection" } },
      { id: 384, kind: "report", content: speech, createdAt: new Date(30_000), metadata: voiceMetadata },
    ];
    const view = await transcript(artifacts, "codex");
    expect(view.result.current.currentEvents.map((event) => event.content)).toEqual(["Ne ara hallettin", speech, normal]);
    voice.state = { ...voice.state, phase };
    view.rerender();
    expect(view.result.current.currentEvents.map((event) => event.content)).toEqual(["Ne ara hallettin", speech, normal]);
  });

  it("keeps earlier voice calls in history even when voice moves to another conversation", async () => {
    startVoice();
    const view = await transcript([
      { ...writtenArtifact, id: 300, content: "Earlier answer", createdAt: new Date(10_000) },
      writtenArtifact,
      { id: 301, kind: "report", content: "Old voice call", createdAt: new Date(10_000),
        metadata: { ...voiceMetadata, voiceStartedAt: 11_000, realtimeSessionId: "old-connection", streamId: "voice-old-connection-speech" } },
      { id: 313, kind: "report", content: spoken, createdAt: new Date(32_000), metadata: voiceMetadata },
    ], "codex");
    expect(view.result.current.currentEvents.map((event) => event.content)).toEqual(["Earlier answer", "Old voice call", spoken, written]);
    voice.state = { ...voice.state, runId: "run-b" };
    view.rerender();
    expect(view.result.current.currentEvents.map((event) => event.content)).toEqual(["Earlier answer", "Old voice call", spoken, written]);
  });
});

describe("useWorkspaceRuns workspace switches", () => {
  it("ignores a selected run fetch that finishes after leaving its workspace", async () => {
    const external = { ...runA, id: "external-run" };
    let resolveRun!: (value: { success: true; data: Run }) => void;
    mocks.getByWorkspace.mockImplementation(async (workspaceId: string) => ({
      success: true, data: workspaceId === "ws-a" ? [runA] : [runB],
    }));
    mocks.getById.mockImplementation(() => new Promise((resolve) => { resolveRun = resolve; }));
    const view = renderHook(
      ({ workspaceId }) => useWorkspaceRuns(workspaceId, "codex", "developer"),
      { initialProps: { workspaceId: "ws-a" } },
    );
    await waitFor(() => expect(view.result.current.runsLoaded).toBe(true));
    act(() => view.result.current.selectTab(external.id));
    view.rerender({ workspaceId: "ws-b" });
    await waitFor(() => expect(view.result.current.runs.map((run) => run.id)).toEqual([runB.id]));
    await act(async () => resolveRun({ success: true, data: external }));
    expect(view.result.current.runs.map((run) => run.id)).toEqual([runB.id]);
  });

  it("adds an externally created run once when both tab selection paths request it", async () => {
    const external = { ...runA, id: "external-run" };
    mocks.getByWorkspace.mockResolvedValue({ success: true, data: [runA] });
    mocks.getById.mockResolvedValue({ success: true, data: external });
    const view = renderHook(() => useWorkspaceRuns("ws-a", "codex", "developer"));
    await waitFor(() => expect(view.result.current.runsLoaded).toBe(true));
    await act(async () => {
      view.result.current.selectTab(external.id);
      view.result.current.selectTab(external.id);
    });
    expect(view.result.current.runs.map((run) => run.id)).toEqual([external.id, runA.id]);
  });

  it("loads a preloaded workspace's selected run transcript", async () => {
    let resolvePrefetchB!: (value: { success: true; data: Run[] }) => void;
    let resolveReloadB!: (value: { success: true; data: Run[] }) => void;
    let bCalls = 0;
    mocks.getByWorkspace.mockImplementation((workspaceId: string) => {
      if (workspaceId === "ws-a") {
        return Promise.resolve({ success: true, data: [runA] });
      }
      bCalls += 1;
      return new Promise((resolve) => {
        if (bCalls === 1) resolvePrefetchB = resolve;
        else resolveReloadB = resolve;
      });
    });

    const view = renderHook(
      ({ workspaceId }) => useWorkspaceRuns(
        workspaceId,
        "codex",
        "developer",
        undefined,
        prefetchWorkspaceIds,
      ),
      { initialProps: { workspaceId: "ws-a" } },
    );
    await waitFor(() => expect(resolvePrefetchB).toBeDefined());
    await act(async () => {
      resolvePrefetchB({ success: true, data: [runB] });
    });

    view.rerender({ workspaceId: "ws-b" });
    expect(view.result.current.runs.map((run) => run.id)).toEqual([runB.id]);
    expect(view.result.current.activeRunId).toBe(runB.id);
    await waitFor(() => expect(resolveReloadB).toBeDefined());
    await act(async () => {
      resolveReloadB({ success: true, data: [runB] });
    });

    await waitFor(() => {
      expect(view.result.current.runsLoaded).toBe(true);
      expect(view.result.current.isTranscriptLoading).toBe(false);
      expect(view.result.current.currentEvents[0]?.content).toBe(runB.goal);
    });
  });
});
