import { describe, expect, it, vi } from "vitest";
import { createCodexRunCoordinator } from "./codex-run-coordinator";
import type { CodexAppServer } from "./codex-app-server.client";
import type { WorkRunEvent } from "../../../../../shared/adapter.types";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function liveRun(
  beforeStart?: (coordinator: ReturnType<typeof createCodexRunCoordinator>, notify: (method: string, params: unknown) => void) => void,
  project?: (event: WorkRunEvent) => Promise<void>,
  options: {
    goalStatus?: string;
    signal?: AbortSignal;
    beforeExecution?: (notify: (method: string, params: unknown) => void) => void;
  } = {},
) {
  const coordinator = createCodexRunCoordinator();
  let notify!: (method: string, params: unknown) => void;
  let serverRequest!: (id: number | string, method: string, params: unknown) => void;
  const ack = deferred<{ turnId: string }>();
  const sendRequest = vi.fn((method: string, _params: unknown) => method === "turn/steer" ? ack.promise : Promise.resolve({}));
  const server = { isRunning: true, sendRequest,
    setNotificationHandler: (callback: typeof notify) => { notify = callback; },
    setServerRequestHandler: (callback: typeof serverRequest) => { serverRequest = callback; },
    respondToRequest: vi.fn(),
    respondToRequestError: vi.fn(),
  } as unknown as CodexAppServer;
  coordinator.installDispatcher(server);
  coordinator.registerRun({ runId: "run", threadId: "parent", mainsCtx: { workspaceId: null, rootPath: null, runId: "run" } });
  options.beforeExecution?.(notify);
  const events: WorkRunEvent[] = [];
  const finished = coordinator.executeTurn(server, {
    runId: "run", model: "model", timeout: 5000, goalStatus: options.goalStatus,
    startTurn: async () => {
      beforeStart?.(coordinator, notify);
      notify("turn/started", { threadId: "parent", turn: { id: "turn-parent", status: "inProgress" } });
    },
  }, async (event) => { events.push(event); await project?.(event); }, options.signal ?? new AbortController().signal);
  return { coordinator, server, ack, sendRequest, events, finished,
    serverRequest: (id: number | string, method: string, params: unknown) => serverRequest(id, method, params),
    notify: (method: string, params: unknown) => notify(method, params) };
}

describe("Codex goal continuation", () => {
  it("projects consecutive parent turns in order with one outcome and combined usage", async () => {
    const h = liveRun(undefined, undefined, { goalStatus: "active" });
    try {
      h.notify("item/agentMessage/delta", { threadId: "parent", turnId: "turn-parent", itemId: "first", delta: "Progress" });
      h.notify("turn/completed", { threadId: "parent", turn: { id: "turn-parent", status: "completed", usage: { inputTokens: 5 } } });
      h.notify("turn/started", { threadId: "parent", turn: { id: "other-turn", rootTurnId: "other-root", status: "inProgress" } });
      h.notify("item/agentMessage/delta", { threadId: "parent", turnId: "other-turn", itemId: "other", delta: "Unrelated" });
      h.serverRequest(1, "item/tool/call", { threadId: "parent", turnId: "other-turn" });
      expect(h.server.respondToRequestError).toHaveBeenCalledWith(1, -32601, expect.any(String));
      h.notify("thread/goal/updated", {
        threadId: "parent", turnId: "follow-up",
        goal: { threadId: "parent", objective: "Finish the work", status: "complete" },
      });
      h.notify("turn/started", { threadId: "parent", turn: { id: "follow-up", rootTurnId: "turn-parent", status: "inProgress" } });
      h.notify("turn/completed", { threadId: "parent", turn: { id: "turn-parent", status: "interrupted" } });
      h.notify("item/agentMessage/delta", { threadId: "parent", turnId: "follow-up", itemId: "last", delta: "Finished" });
      h.notify("turn/completed", { threadId: "parent", turn: { id: "follow-up", status: "completed", usage: { inputTokens: 7 } } });
      await expect(h.finished).resolves.toMatchObject({
        status: "succeeded", providerTurnId: "follow-up", usage: { inputTokens: 12, numTurns: 2 },
      });
      const reports = h.events.flatMap(event =>
        event.type === "artifact" && event.kind === "report" && !event.ephemeral ? [event.content] : []);
      expect(reports).toEqual(["Progress", "Finished"]);
    } finally {
      await h.coordinator.shutdown();
    }
  });

  it("finishes the last completed turn when the goal is paused between turns", async () => {
    const h = liveRun(undefined, undefined, { goalStatus: "active" });
    try {
      h.notify("turn/completed", { threadId: "parent", turn: { id: "turn-parent", status: "completed" } });
      await Promise.resolve();
      expect(h.coordinator.hasLiveTurn("run")).toBe(true);
      h.notify("thread/goal/updated", { threadId: "parent", goal: { threadId: "parent", objective: "Keep working", status: "paused" } });
      await expect(h.finished).resolves.toMatchObject({ status: "succeeded", providerTurnId: "turn-parent" });
      expect(h.sendRequest).not.toHaveBeenCalled();
    } finally {
      await h.coordinator.shutdown();
    }
  });

  it("honors a goal cleared after acquisition and before launching the turn", async () => {
    const h = liveRun(undefined, undefined, {
      goalStatus: "active",
      beforeExecution: notify => notify("thread/goal/cleared", { threadId: "parent" }),
    });
    try {
      h.notify("turn/completed", { threadId: "parent", turn: { id: "turn-parent", status: "completed" } });
      await expect(h.finished).resolves.toMatchObject({ status: "succeeded", providerTurnId: "turn-parent" });
    } finally {
      await h.coordinator.shutdown();
    }
  });

  it("stops an owned goal run between turns without modifying the persisted goal", async () => {
    const controller = new AbortController();
    const h = liveRun(undefined, undefined, { goalStatus: "active", signal: controller.signal });
    try {
      h.notify("turn/completed", { threadId: "parent", turn: { id: "turn-parent", status: "completed" } });
      await Promise.resolve();
      controller.abort();
      await expect(h.finished).resolves.toMatchObject({ status: "canceled" });
      expect(h.sendRequest.mock.calls.map(([method, params]) => [method, params]))
        .toEqual([["turn/interrupt", { threadId: "parent", turnId: "" }]]);
    } finally {
      await h.coordinator.shutdown();
    }
  });
});

describe("Codex active input delivery", () => {
  it("discards a previous turn's terminal events before projecting or finishing the new turn", async () => {
    const oldCompletion = { threadId: "parent", turn: { id: "old-turn", status: "interrupted" } };
    const h = liveRun((_coordinator, notify) => notify("turn/completed", oldCompletion));
    try {
      h.notify("item/agentMessage/delta", { threadId: "parent", turnId: "turn-parent", itemId: "answer", delta: "Current " });
      h.notify("turn/completed", oldCompletion);
      h.notify("error", { threadId: "parent", turnId: "old-turn", willRetry: false, error: { message: "Previous failure" } });
      h.notify("item/agentMessage/delta", { threadId: "parent", turnId: "turn-parent", itemId: "answer", delta: "answer" });
      h.notify("turn/completed", { threadId: "parent", turn: { id: "turn-parent", status: "completed" } });
      await expect(h.finished).resolves.toMatchObject({ status: "succeeded" });
      const reports = h.events.filter((event) => event.type === "artifact" && event.kind === "report" && !event.ephemeral);
      expect(reports).toEqual([expect.objectContaining({ content: "Current answer" })]);
      expect(JSON.stringify(h.events)).not.toContain("Previous failure");
    } finally { h.coordinator.shutdown(); }
  });

  it("settles active status rows on shutdown and waits for their persistence", async () => {
    const closing = deferred<void>();
    const h = liveRun(undefined, async (event) => {
      if (event.type === "log" && event.metadata?.source === "codex_runtime_status" && event.metadata.phase === "complete") await closing.promise;
    });
    h.notify("model/safetyBuffering/updated", { threadId: "parent", turnId: "turn-parent", model: "model", showBufferingUi: true });
    await vi.waitFor(() => expect(h.events).toContainEqual(expect.objectContaining({ type: "log", metadata: expect.objectContaining({ phase: "start" }) })));
    h.coordinator.shutdown();
    let finished = false;
    void h.finished.then(() => { finished = true; });
    await Promise.resolve();
    expect(finished).toBe(false);
    expect(h.events).toContainEqual(expect.objectContaining({ type: "log", metadata: expect.objectContaining({ phase: "complete", status: "interrupted" }) }));
    closing.resolve();
    await expect(h.finished).resolves.toMatchObject({ status: "canceled" });
  });

  it("releases a failed start even if persisting its error also fails", async () => {
    const h = liveRun(() => { throw Object.assign(new Error("Native rejection"), { code: -32600, data: { reason: "serverShuttingDown" } }); },
      async () => { throw new Error("Error storage unavailable"); });
    try {
      await expect(h.finished).resolves.toMatchObject({ status: "failed", summary: "Error storage unavailable" });
      expect(h.coordinator.hasLiveTurn("run")).toBe(false);
    } finally { h.coordinator.shutdown(); }
  });

  it("keeps verification, buffering, reviews and hook failures informational until the turn ends", async () => {
    const h = liveRun();
    let finished = false;
    void h.finished.then(() => { finished = true; });
    h.notify("model/verification", { threadId: "parent", turnId: "turn-parent", verifications: ["trustedAccessForCyber"] });
    h.notify("model/safetyBuffering/updated", { threadId: "parent", turnId: "turn-parent", model: "model", showBufferingUi: true });
    h.notify("item/autoApprovalReview/completed", { threadId: "parent", turnId: "turn-parent", reviewId: "review", review: { status: "denied", rationale: "Policy" } });
    h.notify("hook/completed", { threadId: "parent", turnId: "turn-parent", run: { id: "hook", eventName: "preToolUse", status: "blocked" } });
    await vi.waitFor(() => expect(h.events.filter((event) => event.type === "log" && event.metadata?.source === "codex_runtime_status")).toHaveLength(4));
    expect(finished).toBe(false);
    h.notify("turn/completed", { threadId: "parent", turn: { id: "turn-parent", status: "completed" } });
    await expect(h.finished).resolves.toMatchObject({ status: "succeeded" });
    h.coordinator.shutdown();
  });

  it("rejects an unowned human approval using its offered choices without borrowing the live run", async () => {
    const h = liveRun();
    try {
      h.serverRequest("replayed-approval", "item/commandExecution/requestApproval", {
        threadId: "unowned-thread", kind: "humanCommand", availableDecisions: ["accept", "cancel"],
      });
      expect(h.server.respondToRequest).toHaveBeenCalledExactlyOnceWith("replayed-approval", { decision: "cancel" });
      expect(h.server.respondToRequestError).not.toHaveBeenCalled();
    } finally { h.coordinator.shutdown(); await h.finished; }
  });

  it("binds initial input before queued echoes race synchronous turn completion", async () => {
    let input!: ReturnType<ReturnType<typeof createCodexRunCoordinator>["trackInput"]>;
    const project = vi.fn().mockResolvedValue(undefined);
    const h = liveRun((coordinator) => { input = coordinator.trackInput("run", "initial", project); });
    h.notify("item/started", { threadId: "parent", turnId: "turn-parent", item: { type: "userMessage", clientId: "initial" } });
    h.notify("turn/completed", { threadId: "parent", turn: { id: "turn-parent", status: "completed" } });
    try {
      await vi.waitFor(() => expect(project).toHaveBeenCalledExactlyOnceWith("turn-parent"));
    } finally { input.finish(); await h.finished; h.coordinator.shutdown(); }
  });

  it("retains uncertainty instead of projecting an ACK for a different turn", async () => {
    const h = liveRun();
    const sending = h.coordinator.steerRun(h.server, { runId: "run", clientUserMessageId: "mismatch", message: "guidance" });
    const refused = expect(sending).rejects.toThrow(/different turn|unknown/i);
    try {
      h.ack.resolve({ turnId: "replacement-turn" }); await refused;
      expect(h.events.filter((event) => event.type === "artifact" && event.kind === "user-prompt")).toHaveLength(0);
      await expect(h.coordinator.steerRun(h.server, { runId: "run", clientUserMessageId: "mismatch", message: "guidance" })).rejects.toThrow("already");
      expect(h.sendRequest.mock.calls.filter(([method]) => method === "turn/steer")).toHaveLength(1);
    } finally { h.coordinator.shutdown(); await h.finished; }
  });

  it("does not project a late steer ACK after its execution owner has shut down", async () => {
    const h = liveRun();
    const sending = h.coordinator.steerRun(h.server, { runId: "run", clientUserMessageId: "late", message: "guidance" });
    const refused = expect(sending).rejects.toThrow(/closed|unknown/i);
    h.coordinator.shutdown(); await h.finished;
    h.ack.resolve({ turnId: "turn-parent" });
    await refused;
    expect(h.events.filter((event) => event.type === "artifact" && event.kind === "user-prompt")).toHaveLength(0);
  });

  it("ignores a matching client id echoed by another parent turn", async () => {
    const h = liveRun();
    const sending = h.coordinator.steerRun(h.server, { runId: "run", clientUserMessageId: "client", message: "guidance" });
    h.notify("item/started", { threadId: "parent", turnId: "older-turn",
      item: { type: "userMessage", clientId: "client", content: [{ type: "text", text: "guidance" }] } });
    try {
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(h.events.filter((event) => event.type === "artifact" && event.kind === "user-prompt")).toHaveLength(0);
    } finally {
      h.ack.resolve({ turnId: "turn-parent" }); await sending;
      h.notify("turn/completed", { threadId: "parent", turn: { id: "turn-parent", status: "completed" } });
      await h.finished; h.coordinator.shutdown();
    }
  });

  it.each(["error", "turn/completed"])("returns actionable failure guidance from %s", async (method) => {
    const h = liveRun();
    const error = { message: "Native model failure", codexErrorInfo: "modelNotFound" };
    h.notify(method, method === "error"
      ? { threadId: "parent", turnId: "turn-parent", willRetry: false, error }
      : { threadId: "parent", turn: { id: "turn-parent", status: "failed", error } });
    expect(await h.finished).toMatchObject({ status: "failed", summary: expect.stringContaining("Choose another model") });
    h.coordinator.shutdown();
  });

  it("keeps retry and authentication recovery nonterminal", async () => {
    const h = liveRun();
    h.notify("error", { threadId: "parent", turnId: "turn-parent", willRetry: true,
      error: { message: "Expired credentials", codexErrorInfo: "unauthorized" } });
    h.notify("modelProvider/authRecoveryStarted", { threadId: "parent", turnId: "turn-parent", provider: "openai", message: "Refreshing credentials" });
    h.notify("modelProvider/authRecoveryCompleted", { threadId: "parent", turnId: "turn-parent", provider: "openai", message: "Credentials renewed" });
    h.notify("turn/completed", { threadId: "parent", turn: { id: "turn-parent", status: "completed" } });
    expect(await h.finished).toMatchObject({ status: "succeeded" });
    expect(h.events).toContainEqual(expect.objectContaining({ type: "log", level: "warn",
      metadata: expect.objectContaining({ willRetry: true }),
    }));
    h.coordinator.shutdown();
  });

  it("does not fail the parent when a subagent reports a nonretryable error", async () => {
    const h = liveRun();
    h.notify("thread/started", { thread: { id: "child", parentThreadId: "parent" } });
    h.notify("item/completed", { threadId: "parent", item: {
      type: "subAgentActivity", id: "spawn-child", kind: "started", agentThreadId: "child", agentPath: "/root/child",
    } });
    h.notify("turn/started", { threadId: "child", turn: { id: "child-turn", status: "inProgress" } });
    h.notify("error", { threadId: "child", turnId: "child-turn", willRetry: false,
      error: { message: "Child model missing", codexErrorInfo: "modelNotFound" } });
    h.notify("turn/completed", { threadId: "parent", turn: { id: "turn-parent", status: "completed" } });
    expect(await h.finished).toMatchObject({ status: "succeeded" });
    expect(h.events.filter((event) => event.type === "subagent" && event.phase === "failed"))
      .toEqual([expect.objectContaining({ agentId: "child", error: expect.stringContaining("Choose another model") })]);
    h.coordinator.shutdown();
  });

  it("binds steer to the parent turn and waits for ACK projection before completion", async () => {
    const h = liveRun();
    h.notify("thread/started", { thread: { id: "child", parentThreadId: "parent" } });
    h.notify("turn/started", { threadId: "child", turn: { id: "turn-child", status: "inProgress" } });
    const input = { runId: "run", clientUserMessageId: "client-input", message: "Change the approach", contextFiles: [{ path: "/project/file.ts" }] };
    const sending = h.coordinator.steerRun(h.server, input);
    expect(h.sendRequest).toHaveBeenCalledWith("turn/steer", expect.objectContaining({
      threadId: "parent", expectedTurnId: "turn-parent", clientUserMessageId: "client-input",
      input: [expect.objectContaining({ type: "text", text: expect.stringContaining("Change the approach") })],
    }));
    const payload = h.sendRequest.mock.calls[0][1] as Record<string, unknown>;
    expect(payload).not.toHaveProperty("model");
    h.notify("turn/completed", { threadId: "parent", turn: { id: "turn-parent", status: "completed" } });
    let completed = false;
    void h.finished.then(() => { completed = true; });
    await Promise.resolve();
    expect(completed).toBe(false);
    h.ack.resolve({ turnId: "turn-parent" });
    expect(await sending).toEqual({ turnId: "turn-parent" });
    expect(await h.finished).toMatchObject({ status: "succeeded" });
    const prompts = h.events.filter((event) => event.type === "artifact" && event.kind === "user-prompt");
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toMatchObject({ content: input.message, metadata: {
      delivery: "steer", clientUserMessageId: "client-input", providerTurnId: "turn-parent",
    } });
    h.coordinator.shutdown();
  });

  it("deduplicates native userMessage echoes and accepts a lost RPC response", async () => {
    const h = liveRun();
    const sending = h.coordinator.steerRun(h.server, { runId: "run", clientUserMessageId: "client", message: "continue" });
    const echo = { threadId: "parent", turnId: "turn-parent", item: { type: "userMessage", id: "native", clientId: "client", content: [{ type: "text", text: "continue" }] } };
    h.notify("item/started", echo);
    h.notify("item/completed", echo);
    await vi.waitFor(() => expect(h.events.filter((event) => event.type === "artifact" && event.kind === "user-prompt")).toHaveLength(1));
    h.ack.reject(new Error("RPC timeout: turn/steer"));
    expect(await sending).toEqual({ turnId: "turn-parent" });
    h.notify("turn/completed", { threadId: "parent", turn: { id: "turn-parent", status: "completed" } });
    expect(await h.finished).toMatchObject({ status: "succeeded" });
    expect(h.events.filter((event) => event.type === "artifact" && event.kind === "user-prompt")).toHaveLength(1);
    h.coordinator.shutdown();
  });

  it("preserves a rejected steer and never replaces it with a new turn", async () => {
    const h = liveRun();
    const sending = h.coordinator.steerRun(h.server, { runId: "run", clientUserMessageId: "client", message: "continue" });
    h.ack.reject(new Error("expectedTurnId mismatch (code: -32600)"));
    await expect(sending).rejects.toThrow("mismatch");
    expect(h.events.filter((event) => event.type === "artifact" && event.kind === "user-prompt")).toEqual([]);
    h.notify("turn/completed", { threadId: "parent", turn: { id: "turn-parent", status: "completed" } });
    await h.finished;
    await expect(h.coordinator.steerRun(h.server, { runId: "run", clientUserMessageId: "next", message: "late" })).rejects.toThrow("no active");
    expect(h.sendRequest.mock.calls.map(([method]) => method)).toEqual(["turn/steer"]);
    h.coordinator.shutdown();
  });
});

describe("Codex native voice work turns", () => {
  it("keeps an open call subscribed after normal work and tracks successive delegations", async () => {
    const h = liveRun();
    const finalizing = deferred<void>();
    const onTurnStarted = vi.fn().mockResolvedValue(undefined);
    const onEvent = vi.fn().mockResolvedValue(undefined);
    const onCompleted = vi.fn().mockImplementationOnce(() => finalizing.promise).mockResolvedValue(undefined);
    let prompt = "First spoken request";
    const release = h.coordinator.watchRealtimeRun("run", "voice-work-model", { onTurnStarted, onEvent, onCompleted }, () => prompt);
    h.notify("turn/completed", { threadId: "parent", turn: { id: "turn-parent", status: "completed" } });
    await h.finished;
    await h.coordinator.cleanupRun(h.server, "run");
    expect(h.sendRequest).not.toHaveBeenCalled();

    h.notify("turn/started", { threadId: "parent", turn: { id: "native-1", status: "inProgress" } });
    prompt = "Later speech must not replace the first request";
    h.notify("turn/plan/updated", { turnId: "native-1", plan: [{ step: "Calculate", status: "inProgress" }] });
    h.notify("turn/completed", { threadId: "parent", turn: { id: "native-1", status: "completed" } });
    await vi.waitFor(() => expect(onCompleted).toHaveBeenCalledOnce());
    expect(onTurnStarted).toHaveBeenCalledExactlyOnceWith("native-1", "First spoken request", "voice-work-model");
    expect(onEvent).toHaveBeenCalledWith(expect.objectContaining({ type: "plan_update", providerTurnId: "native-1" }));
    prompt = "Second spoken request";
    h.notify("turn/started", { threadId: "parent", turn: { id: "native-2", status: "inProgress" } });
    h.notify("turn/completed", { threadId: "parent", turn: { id: "native-2", status: "completed" } });
    await Promise.resolve();
    expect(onTurnStarted).toHaveBeenCalledOnce();
    finalizing.resolve();
    await vi.waitFor(() => expect(onCompleted).toHaveBeenCalledTimes(2));
    expect(onTurnStarted).toHaveBeenLastCalledWith("native-2", "Second spoken request", "voice-work-model");
    expect(onCompleted.mock.calls.map(([result]) => result.status)).toEqual(["succeeded", "succeeded"]);
    expect(h.sendRequest).not.toHaveBeenCalled();
    release();
    await h.coordinator.cleanupRun(h.server, "run");
    expect(h.sendRequest).toHaveBeenCalledExactlyOnceWith("thread/unsubscribe", { threadId: "parent" });
    h.coordinator.shutdown();
  });

  it("finalizes failed preparation once and lets the next voice job start", async () => {
    const h = liveRun();
    const onTurnStarted = vi.fn().mockRejectedValueOnce(new Error("Conversation was deleted")).mockResolvedValue(undefined);
    const onCompleted = vi.fn().mockResolvedValue(undefined);
    h.coordinator.watchRealtimeRun("run", "model", { onTurnStarted, onEvent: vi.fn(), onCompleted });
    h.notify("turn/completed", { threadId: "parent", turn: { id: "turn-parent", status: "completed" } });
    await h.finished;
    h.notify("turn/started", { threadId: "parent", turn: { id: "failed-turn", status: "inProgress" } });
    await vi.waitFor(() => expect(onCompleted).toHaveBeenCalledOnce());
    expect(onCompleted).toHaveBeenCalledWith(expect.objectContaining({ status: "failed", summary: "Conversation was deleted" }));
    expect(h.sendRequest).toHaveBeenCalledWith("turn/interrupt", { threadId: "parent", turnId: "failed-turn" }, 250);
    h.notify("turn/started", { threadId: "parent", turn: { id: "next-turn", status: "inProgress" } });
    h.notify("turn/completed", { threadId: "parent", turn: { id: "next-turn", status: "completed" } });
    await vi.waitFor(() => expect(onCompleted).toHaveBeenCalledTimes(2));
    expect(onCompleted).toHaveBeenLastCalledWith(expect.objectContaining({ status: "succeeded" }));
    h.coordinator.shutdown();
  });

  it("aborts a native work turn without closing its voice owner", async () => {
    const h = liveRun();
    const onCompleted = vi.fn().mockResolvedValue(undefined);
    const release = h.coordinator.watchRealtimeRun("run", "model", { onTurnStarted: vi.fn(), onEvent: vi.fn(), onCompleted });
    h.notify("turn/completed", { threadId: "parent", turn: { id: "turn-parent", status: "completed" } });
    await h.finished;
    h.notify("turn/started", { threadId: "parent", turn: { id: "native", status: "inProgress" } });
    await h.coordinator.abortNativeRun(h.server, "run");
    await vi.waitFor(() => expect(onCompleted).toHaveBeenCalledWith(expect.objectContaining({ status: "canceled" })));
    expect(h.sendRequest).toHaveBeenCalledWith("turn/interrupt", { threadId: "parent", turnId: "native" }, 250);
    await h.coordinator.cleanupRun(h.server, "run");
    expect(h.sendRequest.mock.calls.map(([method]) => method)).toEqual(["turn/interrupt"]);
    release();
    await h.coordinator.cleanupRun(h.server, "run");
    h.coordinator.shutdown();
  });
});
