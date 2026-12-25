import { DEFAULT_MODE_ID, type ModeId } from "@mains/contracts/modes";
import type {
  DriverOutcome,
  WorkRunEvent,
  WorkRunEventHandler,
  WorkRunSteerRequest,
  RealtimeWorkHandlers,
} from "../../../../../shared/adapter.types";
import { mapProviderGoal } from "../../../../../shared/provider-goal-lifecycle";
import {
  cancelPendingRequest,
  cancelPendingRequests,
} from "../../../runs/user-input-broker";
import {
  createLogger,
  extractArtifactsFromToolOutput,
  emitUserPromptArtifact,
  type AdapterLogger,
} from "../adapter.shared";
import type { CodexAppServer } from "./codex-app-server.client";
import {
  createCodexEventMapper,
  createCodexEventRunState,
  formatCodexError,
  type CodexEventRunState,
  type CodexSubAgentRunMeta,
} from "./codex-event-mapper";
import type { MainsToolContext } from "../mains-tools.core";
import { createCodexRequestBroker } from "./codex-request-broker";
import { buildCodexTurnInput } from "./codex-turn-input";
import { createInputReceipt } from "../input-receipt-lifecycle";

const GOAL_CONTINUATION_TIMEOUT_MS = 30_000;

type TrackedInput = ReturnType<typeof createInputReceipt<string>> & {
  expectedTurnId?: string;
  finish: () => void;
  settled: Promise<void>;
}

export interface CodexRunSession {
  runId: string;
  kind?: "compaction";
  startTurn: () => Promise<void>;
  model: string | undefined;
  timeout: number;
  preExecuteEvent?: WorkRunEvent;
  /** Initial native state. Undefined excludes reviews, Plan and structured output. */
  goalStatus?: string | null;
}

export type CodexActiveRunState = CodexEventRunState & {
  mode: ModeId;
  assistantId: string | null;
  subscribedThreadIds: Set<string>;
  aborted: boolean;
  timeoutError?: string;
  goalStatusBeforeExecution?: string | null;
  approvedElicitationServers?: Set<string>;
};

interface CodexRunCoordinatorOptions {
  /** Getter, not a value — the driver's config object is refreshed in place. */
  getDefaultModel?: () => string | undefined;
  logger?: AdapterLogger;
}

interface RegisterRunParams {
  runId: string;
  mode?: ModeId;
  assistantId?: string | null;
  threadId: string | null;
  mainsCtx: MainsToolContext;
  subAgents?: CodexSubAgentRunMeta[];
}

interface TurnCompletion {
  status: "succeeded" | "failed" | "canceled";
  error?: string;
  providerTurnId?: string;
}

interface GoalContinuation {
  status: string | null;
  rootTurnId?: string;
  completedTurnId?: string;
  earlyUpdate?: { turnId: string; status: string };
}

interface CodexRunSink {
  /** Latest owned parent turn, including after its terminal notification. */
  turnId?: string;
  /** Owned parent turn still open for steering or interruption. */
  activeTurnId?: string;
  isCompaction: boolean;
  goal?: GoalContinuation;
  onEvent: WorkRunEventHandler;
  inputs: Map<string, TrackedInput>;
  handleNotification: (
    method: string,
    params: unknown,
  ) => Promise<void>;
  handleServerRequest: (
    id: number | string,
    method: string,
    params: unknown,
  ) => Promise<void>;
  notificationQueue: Promise<void>;
  finalize: (result: TurnCompletion) => void;
}

/**
 * Owns one Codex driver's live run/session state and its turn lifecycle.
 *
 * The coordinator serializes notifications per run, routes thread-scoped
 * server traffic, guarantees exactly-once finalization, and centralizes
 * timeout/abort/cleanup semantics.
 */
export function createCodexRunCoordinator(
  options: CodexRunCoordinatorOptions = {},
) {
  const logger =
    options.logger ?? createLogger("[CodexRunCoordinator]");
  const activeRuns = new Map<string, CodexActiveRunState>();
  const sessionIdMap = new Map<string, string>();
  const runSinks = new Map<string, CodexRunSink>();
  const serverRequestOwners = new Map<string, string>();
  const turnOwners = new Map<string, string>();
  const serversWithAnswerModeration = new WeakSet<CodexAppServer>();
  const closingStatusWrites = new Set<Promise<void>>();
  const interrupts = new Set<Promise<unknown>>();
  const realtimeOwners = new Map<string, {
    model: string | undefined;
    work: RealtimeWorkHandlers;
    getPrompt?: () => string;
    timeout: number;
    tail: Promise<void>;
  }>();

  function trackInput(
    runId: string,
    clientId: string,
    onAccepted: (turnId: string) => Promise<void>,
    expectedTurnId?: string,
  ): TrackedInput {
    const sink = runSinks.get(runId);
    if (!sink) throw new Error("There is no active Codex turn to steer.");
    const existing = sink.inputs.get(clientId);
    if (existing) return existing;
    let finish!: () => void;
    const settled = new Promise<void>((resolve) => { finish = resolve; });
    const tracked: TrackedInput = Object.assign(createInputReceipt(onAccepted), {
      expectedTurnId, settled, finish,
    });
    sink.inputs.set(clientId, tracked);
    return tracked;
  }

  async function steerRun(
    server: CodexAppServer | null,
    request: WorkRunSteerRequest,
  ): Promise<{ turnId: string }> {
    const state = activeRuns.get(request.runId);
    const sink = runSinks.get(request.runId);
    if (sink?.isCompaction) {
      throw new Error("Wait for context compaction to finish. The message stays queued.");
    }
    // Capture parent ownership before preparing files; never retarget a late
    // request onto a subsequent turn or a subagent.
    if (!server?.isRunning || !state?.threadId || !sink?.activeTurnId || state.aborted || state.timeoutError) {
      throw new Error("There is no active Codex turn to steer. The message stays queued.");
    }
    const threadId = state.threadId;
    const turnId = sink.activeTurnId;
    if (sink.inputs.has(request.clientUserMessageId)) {
      throw new Error("This message is already being sent.");
    }
    const tracked = trackInput(request.runId, request.clientUserMessageId, (providerTurnId) =>
      emitUserPromptArtifact(sink.onEvent, request.message, {
        ...request,
        contextSkills: request.skills,
        providerTurnId,
        delivery: "steer",
      }), turnId,
    );
    try {
      const input = buildCodexTurnInput(request.message, request);
      const response = await server.sendRequest("turn/steer", {
        threadId,
        expectedTurnId: turnId,
        clientUserMessageId: request.clientUserMessageId,
        input,
      });
      if (!response || response.turnId !== turnId) {
        throw new Error("Codex replied for a different turn; delivery is unknown");
      }
      await tracked.accept(response.turnId);
      return response;
    } catch (error) {
      // A native echo proves acceptance even if its RPC response was lost.
      if (tracked.accepted) {
        await tracked.accept(tracked.acceptance!);
        return { turnId: tracked.acceptance! };
      }
      if (!/timeout|exited|stopping|connection|delivery is unknown/i.test(error instanceof Error ? error.message : String(error))) {
        sink.inputs.delete(request.clientUserMessageId);
      }
      throw error;
    } finally {
      tracked.finish();
    }
  }
  // Child threads outlive an individual turn/run execution. Keep their
  // identity and original spawn anchor while the parent Codex session is
  // resumable so Continue can re-arm the same panel row.
  const sessionSubAgents = new Map<
    string,
    Map<string, CodexSubAgentRunMeta>
  >();

  const eventMapper = createCodexEventMapper({
    getRunState: (runId) => activeRuns.get(runId),
    onParentThreadStarted: (runId, threadId) => {
      sessionIdMap.set(runId, threadId);
    },
    getDefaultModel: options.getDefaultModel,
  });
  const requestBroker = createCodexRequestBroker({
    getRunState: (runId) => activeRuns.get(runId),
    getMainsToolContext: (runId) =>
      activeRuns.get(runId)?.mainsCtx,
    logger,
  });

  function registerRun(params: RegisterRunParams): void {
    const { runId, threadId, mainsCtx } = params;
    if (threadId) sessionIdMap.set(runId, threadId);
    const state = createCodexEventRunState(threadId, mainsCtx);
    const subAgents = threadId
      ? sessionSubAgents.get(threadId) ?? new Map()
      : new Map<string, CodexSubAgentRunMeta>();
    for (const seed of params.subAgents ?? []) {
      const existing = subAgents.get(seed.threadId);
      const merged: CodexSubAgentRunMeta = {
        ...existing,
        threadId: seed.threadId,
      };
      Object.assign(
        merged,
        Object.fromEntries(
          Object.entries(seed).filter(([, value]) => value !== undefined),
        ),
      );
      subAgents.set(seed.threadId, merged);
    }
    state.subAgents = subAgents;
    if (threadId) sessionSubAgents.set(threadId, subAgents);
    activeRuns.set(runId, {
      ...state,
      mode: params.mode ?? DEFAULT_MODE_ID,
      assistantId: params.assistantId ?? null,
      subscribedThreadIds: new Set(
        threadId ? [threadId] : [],
      ),
      aborted: false,
    });
  }

  function attachThread(
    runId: string,
    threadId: string,
    turnId?: string,
  ): void {
    sessionIdMap.set(runId, threadId);
    const state = activeRuns.get(runId);
    if (!state) return;
    state.subscribedThreadIds.add(threadId);
    state.threadId = threadId;
    sessionSubAgents.set(threadId, state.subAgents);
    const sink = runSinks.get(runId);
    if (turnId && sink && !sink.turnId) {
      sink.turnId = turnId;
      sink.activeTurnId = turnId;
      state.turnId = turnId;
      turnOwners.set(turnId, runId);
    }
  }

  function ensureSubAgent(
    state: CodexActiveRunState,
    threadId: string,
    details: Partial<CodexSubAgentRunMeta> = {},
  ): CodexSubAgentRunMeta {
    const existing = state.subAgents.get(threadId);
    const meta: CodexSubAgentRunMeta = {
      ...existing,
      threadId,
    };
    // Fresh provider metadata is authoritative, but an undefined field from a
    // partial notification must not blank lifecycle state captured earlier.
    Object.assign(
      meta,
      Object.fromEntries(
        Object.entries(details).filter(([, value]) => value !== undefined),
      ),
    );
    state.subAgents.set(threadId, meta);
    return meta;
  }

  function getSessionThread(runId: string): string | undefined {
    return sessionIdMap.get(runId);
  }

  function hasSessionSubAgentState(runId: string): boolean {
    const threadId = sessionIdMap.get(runId);
    return !!threadId && sessionSubAgents.has(threadId);
  }

  function getInterruptedSubAgents(
    runId: string,
  ): CodexSubAgentRunMeta[] {
    const state = activeRuns.get(runId);
    if (!state) return [];
    return [...state.subAgents.values()]
      .filter(
        (meta) =>
          meta.terminalPhase === "stopped" &&
          !!meta.spawnItemId,
      )
      .map((meta) => ({ ...meta }));
  }

  function findRunIdForThread(
    threadId: string | undefined,
  ): string | null {
    if (!threadId) return null;
    for (const [runId, candidateThreadId] of sessionIdMap) {
      if (candidateThreadId === threadId) return runId;
    }
    return null;
  }

  function requestThreadId(params: unknown): string | undefined {
    const requestParams =
      params as Record<string, unknown> | undefined;
    return (
      requestParams?.threadId ?? requestParams?.thread_id
    ) as string | undefined;
  }

  function requestTurnId(params: unknown): string | undefined {
    const requestParams =
      params as Record<string, unknown> | undefined;
    const turn = requestParams?.turn as
      | Record<string, unknown>
      | undefined;
    return (
      requestParams?.turnId ??
      requestParams?.turn_id ??
      turn?.id
    ) as string | undefined;
  }

  function deleteTurnOwnersForRun(runId: string): void {
    for (const [turnId, ownerRunId] of turnOwners) {
      if (ownerRunId === runId) turnOwners.delete(turnId);
    }
  }

  function runIdForLiveThread(
    method: string,
    params: unknown,
  ): string | undefined {
    const requestParams =
      params as Record<string, unknown> | undefined;
    const thread = requestParams?.thread as
      | Record<string, unknown>
      | undefined;
    const directThreadId =
      requestThreadId(params) ??
      (thread?.id as string | undefined);
    const parentThreadId = thread?.parentThreadId as
      | string
      | null
      | undefined;
    const directTurnId = requestTurnId(params);

    if (directTurnId) {
      const ownerRunId = turnOwners.get(directTurnId);
      if (ownerRunId && runSinks.has(ownerRunId)) {
        return ownerRunId;
      }
    }

    for (const runId of new Set([...runSinks.keys(), ...realtimeOwners.keys()])) {
      const state = activeRuns.get(runId);
      if (!state) continue;
      if (
        directThreadId &&
        (
          state.threadId === directThreadId ||
          state.subAgents.has(directThreadId)
        )
      ) {
        return runId;
      }
      if (
        method === "thread/started" &&
        parentThreadId &&
        (
          state.threadId === parentThreadId ||
          state.subAgents.has(parentThreadId)
        )
      ) {
        return runId;
      }
    }

    if (!directThreadId && runSinks.size === 1) {
      return runSinks.keys().next().value as
        | string
        | undefined;
    }
    return undefined;
  }

  function installDispatcher(server: CodexAppServer, hasAnswerModeration = false): void {
    if (hasAnswerModeration) serversWithAnswerModeration.add(server);
    server.setNotificationHandler((method, params) => {
      if (method === "serverRequest/resolved") {
        const requestId = (
          params as Record<string, unknown> | undefined
        )?.requestId;
        if (
          typeof requestId === "string" ||
          typeof requestId === "number"
        ) {
          cancelPendingRequest(String(requestId));
          serverRequestOwners.delete(String(requestId));
        }
      }

      const threadId = requestThreadId(params);
      const isGoalUpdate = method === "thread/goal/updated" || method === "thread/goal/cleared";
      const runId = runIdForLiveThread(method, params) ??
        (isGoalUpdate && threadId ? [...activeRuns].find(([, state]) => state.threadId === threadId)?.[0] : undefined);
      if (!runId) return;
      const state = activeRuns.get(runId);
      const realtime = realtimeOwners.get(runId);
      if (state && realtime && !runSinks.has(runId) && method === "turn/started" &&
          requestThreadId(params) === state?.threadId) {
        const turnId = requestTurnId(params);
        if (!turnId) return;
        state.aborted = false;
        state.timeoutError = undefined;
        const prompt = realtime.getPrompt?.();
        const turn = (params as { turn?: { rootTurnId?: string | null } }).turn;
        const lineage = typeof turn?.rootTurnId === "string" ? { rootTurnId: turn.rootTurnId } : undefined;
        const beginning = realtime.tail.then(() => lineage
          ? realtime.work.onTurnStarted(turnId, prompt, realtime.model, lineage)
          : realtime.work.onTurnStarted(turnId, prompt, realtime.model));
        // Install synchronously: the next stdout line may already be a tool
        // request. Preparation and projection then share this sink's queue.
        const completion = waitForTurnCompletion(server, runId, realtime.model,
          async (event) => { await beginning; await realtime.work.onEvent(event); },
          realtime.timeout);
        const nativeSink = runSinks.get(runId);
        const prepared = beginning.catch((error) => {
          const message = error instanceof Error ? error.message : String(error);
          logger.error("Native voice turn preparation failed:", message);
          nativeSink?.finalize({ status: "failed", error: message });
          // Capture this turn; a later delegation must never be interrupted.
          void server.sendRequest("turn/interrupt", { threadId: state.threadId!, turnId }, 250).catch(() => {});
        });
        realtime.tail = completion.then(async (result) => {
          await prepared;
          try {
            await realtime.work.onCompleted({
              status: result.status, summary: result.error,
              usage: eventMapper.flushUsage(runId),
            });
          } catch (error) { logger.error("Native voice turn completion failed:", error); }
          if (!runSinks.has(runId)) await cleanupRun(server, runId);
        }).catch((error) => {
          logger.error("Native voice turn failed:", error);
        });
      }
      const requestParams = params as
        | Record<string, unknown>
        | undefined;
      const thread = requestParams?.thread as
        | Record<string, unknown>
        | undefined;
      if (state && method === "thread/started") {
        const childThreadId = (
          thread?.id ?? requestThreadId(params)
        ) as string | undefined;
        const parentThreadId = (
          thread?.parentThreadId ?? thread?.parent_thread_id
        ) as string | undefined;
        if (
          childThreadId &&
          parentThreadId &&
          (
            parentThreadId === state.threadId ||
            state.subAgents.has(parentThreadId)
          )
        ) {
          ensureSubAgent(state, childThreadId, {
            nickname: thread?.agentNickname as string | undefined,
            role: thread?.agentRole as string | undefined,
          });
        }
      }

      // Collaboration items are emitted on the parent before the child turn.
      // Capture their receiver ids synchronously so a child turn/started in
      // the same stdout chunk cannot outrun the mapper's async queue.
      if (state && method.startsWith("item/")) {
        const item = (requestParams?.item ?? requestParams) as
          | Record<string, unknown>
          | undefined;
        const itemType = item?.type as string | undefined;
        if (
          itemType === "subAgentActivity" ||
          itemType === "sub_agent_activity"
        ) {
          const childThreadId = (
            item?.agentThreadId ?? item?.agent_thread_id
          ) as string | undefined;
          if (childThreadId) ensureSubAgent(state, childThreadId);
        } else if (
          itemType === "collabAgentToolCall" ||
          itemType === "collab_agent_tool_call"
        ) {
          const receiverThreadIds = (
            item?.receiverThreadIds ?? item?.receiver_thread_ids
          ) as string[] | undefined;
          for (const childThreadId of receiverThreadIds ?? []) {
            ensureSubAgent(state, childThreadId);
          }
        }
      }

      const sink = runSinks.get(runId);
      const turnId = requestTurnId(params);
      const parentEvent = !threadId || !state?.threadId || threadId === state.threadId;
      const goal = sink?.goal;
      if (method === "item/started" && parentEvent &&
        (requestParams?.item as { type?: string } | undefined)?.type === "sleep" &&
        (!turnId || sink?.activeTurnId !== turnId)) return;
      if (isGoalUpdate) {
        if (!threadId || threadId !== state?.threadId) return;
        const status = method === "thread/goal/cleared" ? null
          : mapProviderGoal((params as { goal?: unknown }).goal, threadId)?.status;
        if (status === undefined) return;
        // Goal controls can complete after acquisition and before the sink is installed.
        if (!sink) {
          if (!turnId && state) state.goalStatusBeforeExecution = status;
          return;
        }
        if (!goal) return;
        if (turnId && turnId !== sink.turnId) {
          // Codex can publish a turn-scoped goal update ahead of turn/started.
          if (status !== null && !turnOwners.has(turnId)) goal.earlyUpdate = { turnId, status };
          return;
        }
        goal.status = status;
        if (!turnId) goal.earlyUpdate = undefined;
      }
      if (method === "turn/started" && turnId) {
        const turn = (params as { turn?: { rootTurnId?: string | null; clientTurnId?: string | null } }).turn;
        const previousTurnId = sink?.turnId;
        const continuing = parentEvent && previousTurnId !== undefined && previousTurnId !== turnId;
        if (continuing) {
          // Client-established goals can produce self-rooted turns. This private
          // app-server can continue the same idle thread while its Goal is active.
          if (!goal || goal.status !== "active" || goal.completedTurnId !== previousTurnId ||
            !threadId || threadId !== state?.threadId || turnOwners.has(turnId) || turn?.clientTurnId ||
            (turn?.rootTurnId && turn.rootTurnId !== turnId && turn.rootTurnId !== goal.rootTurnId)) return;
        } else if (parentEvent && previousTurnId === turnId && !sink?.activeTurnId) return;
        // Several current notifications (notably turn/plan/updated) carry a
        // turnId but no threadId. Capture ownership synchronously, before the
        // per-run async notification queue processes turn/started.
        turnOwners.set(turnId, runId);
        if (state) {
          if (parentEvent) {
            if (sink) {
              sink.turnId = turnId;
              sink.activeTurnId = turnId;
            }
            if (goal) {
              goal.rootTurnId ??= turn?.rootTurnId || turnId;
              goal.completedTurnId = undefined;
              if (goal.earlyUpdate?.turnId === turnId) goal.status = goal.earlyUpdate.status;
              goal.earlyUpdate = undefined;
            }
            // Initial turn/start input has no native id at admission. Bind it
            // before asynchronous handlers or a later completion change state.
            for (const input of sink?.inputs.values() ?? []) input.expectedTurnId ??= turnId;
            if (continuing && (state.aborted || state.timeoutError)) {
              void interruptRunTurns(server, runId, "Failed to interrupt goal continuation");
            }
          } else if (threadId) {
            ensureSubAgent(state, threadId).activeTurnId = turnId;
          }
        }
      } else if (turnId && (method === "turn/completed" || method === "error")) {
        // Reject stale parent terminals before they can flush the next turn's
        // output or release its approvals. Thread identity survives Continue.
        if (parentEvent && sink?.turnId !== turnId) return;
        if (method === "turn/completed" && parentEvent && sink) {
          if (!sink.activeTurnId) return;
          sink.activeTurnId = undefined;
          const status = (params as { turn?: { status?: string }; status?: string });
          if (goal && (status.turn?.status ?? status.status) === "completed") goal.completedTurnId = turnId;
        } else if (method === "turn/completed" && threadId) {
          const meta = state?.subAgents.get(threadId);
          if (meta?.activeTurnId === turnId) {
            meta.activeTurnId = undefined;
          }
        }
      } else if (goal && threadId && threadId === state?.threadId && turnId &&
        sink.turnId && sink.turnId !== turnId &&
        (method !== "thread/tokenUsage/updated" || !turnOwners.has(turnId))) {
        return;
      }
      if (!sink) return;

      const fileChange = eventMapper.captureFileChanges(method, params, runId);
      if (fileChange) requestBroker.refreshFileApprovals(runId, fileChange.threadId, fileChange.itemId);

      sink.notificationQueue = sink.notificationQueue
        .then(() => sink.handleNotification(method, params))
        .catch((error) => {
          const message =
            error instanceof Error
              ? error.message
              : String(error);
          logger.error(
            `Notification handler failed for ${runId}:`,
            message,
          );
          sink.finalize({
            status: "failed",
            error: `Codex event handling failed: ${message}`,
          });
        });
    });

    server.setServerRequestHandler((id, method, params) => {
      const runId = runIdForLiveThread(method, params);
      const sink = runId ? runSinks.get(runId) : undefined;
      if (!runId || !sink) {
        requestBroker.rejectInactive(server, id, method, params);
        return;
      }
      const threadId = requestThreadId(params);
      const turnId = requestTurnId(params);
      if (sink.goal && threadId && threadId === activeRuns.get(runId)?.threadId &&
        turnId && sink.turnId && turnId !== sink.activeTurnId) {
        requestBroker.rejectInactive(server, id, method, params);
        return;
      }

      serverRequestOwners.set(String(id), runId);
      void sink
        .handleServerRequest(id, method, params)
        .catch((error) => {
          const message =
            error instanceof Error
              ? error.message
              : String(error);
          logger.error(
            `Server request handler failed for ${runId}:`,
            message,
          );
          server.respondToRequestError(id, -32603, message);
        });
    });
  }

  async function interruptRunTurns(
    server: CodexAppServer,
    runId: string,
    logMessage: string,
  ): Promise<void> {
    const state = activeRuns.get(runId);
    if (!server.isRunning || !state) return;

    const targets: Array<{ threadId: string; turnId: string }> = [];
    const sink = runSinks.get(runId);
    if (state.threadId && sink?.activeTurnId) {
      targets.push({ threadId: state.threadId, turnId: sink.activeTurnId });
    } else if (state.threadId && sink?.isCompaction && !sink.turnId) {
      targets.push({ threadId: state.threadId, turnId: "" });
    } else if (state.threadId && sink?.goal?.completedTurnId && sink.goal.status === "active") {
      // Between goal turns Codex supports a startup interrupt without a turn id.
      targets.push({ threadId: state.threadId, turnId: "" });
    }
    for (const meta of state.subAgents.values()) {
      if (meta.activeTurnId) {
        targets.push({
          threadId: meta.threadId,
          turnId: meta.activeTurnId,
        });
      }
    }

    const pending = Promise.all(
      targets.map((target) =>
        server
          .sendRequest("turn/interrupt", target, 250)
          .catch((error) =>
            logger.warn(
              `${logMessage} ${target.threadId}/${target.turnId}:`,
              error,
            ),
          ),
      ),
    );
    interrupts.add(pending);
    try { await pending; }
    finally { interrupts.delete(pending); }
  }

  function waitForTurnCompletion(
    server: CodexAppServer,
    runId: string,
    model: string | undefined,
    onEvent: WorkRunEventHandler,
    timeout: number,
    goalStatus?: string | null,
    isCompaction = false,
  ): Promise<TurnCompletion> {
    const state = activeRuns.get(runId);
    if (state) state.requireCompletedAgentMessages = serversWithAnswerModeration.has(server);
    return new Promise((resolve) => {
      let resolved = false;
      let waitingForGoal: { result: TurnCompletion; timer: ReturnType<typeof setTimeout> } | undefined;

      const clearGoalWait = () => {
        if (waitingForGoal) clearTimeout(waitingForGoal.timer);
        waitingForGoal = undefined;
      };

      const finalize = (result: TurnCompletion) => {
        if (resolved) return;
        resolved = true;
        clearGoalWait();
        for (const input of sink.inputs.values()) input.retire();
        clearTimeout(timeoutTimer);
        if (runSinks.get(runId) === sink) {
          runSinks.delete(runId);
        }
        deleteTurnOwnersForRun(runId);
        for (
          const [requestId, ownerRunId]
          of serverRequestOwners
        ) {
          if (ownerRunId === runId) {
            serverRequestOwners.delete(requestId);
          }
        }
        cancelPendingRequests(runId);
        const closingStatuses = eventMapper.closeRuntimeStatuses(runId);
        if (closingStatuses.length === 0) { resolve(result); return; }
        // Admission is closed synchronously; accepted status persistence still
        // belongs to this turn and must settle before its terminal outcome.
        const closing = (async () => {
          for (const event of closingStatuses) await onEvent(event);
        })().then(() => resolve(result), (error) => resolve({
          status: "failed", error: `Codex status persistence failed: ${error instanceof Error ? error.message : String(error)}`,
        }));
        closingStatusWrites.add(closing);
        void closing.then(() => closingStatusWrites.delete(closing));
      };

      const timeoutTimer = setTimeout(() => {
        const timeoutError = `Codex run timed out after ${timeout}ms`;
        const state = activeRuns.get(runId);
        if (state) state.timeoutError = timeoutError;
        void interruptRunTurns(
          server,
          runId,
          "Failed to interrupt timed-out turn",
        ).finally(() =>
          finalize({
            status: "failed",
            error: timeoutError,
          }),
        );
      }, timeout);

      const handleNotification = async (
        method: string,
        params: unknown,
      ) => {
        if (resolved || runSinks.get(runId) !== sink) return;
        const state = activeRuns.get(runId);
        const threadId = requestThreadId(params);
        const parentEvent = !threadId || !state?.threadId || threadId === state.threadId;

        if (parentEvent && method === "turn/started") {
          clearGoalWait();
          if (state) state.runtimeStatusesClosed = false;
        }
        if (parentEvent && waitingForGoal && sink.goal?.status !== "active" &&
          (method === "thread/goal/updated" || method === "thread/goal/cleared")) {
          if (sink.turnId === waitingForGoal.result.providerTurnId && !state?.aborted && !state?.timeoutError) {
            finalize(waitingForGoal.result);
          }
          return;
        }

        if (method === "item/started" || method === "item/completed") {
          const payload = params as { threadId?: string; turnId?: string; item?: { type?: string; clientId?: string } };
          if (payload.threadId === state?.threadId && payload.item?.type === "userMessage" && payload.item.clientId && payload.turnId) {
            const input = sink.inputs.get(payload.item.clientId);
            if (input && (input.expectedTurnId ?? sink.activeTurnId) === payload.turnId) await input.accept(payload.turnId);
          }
        }

        if (state && state.pendingFlush.length > 0) {
          const flushed = state.pendingFlush.splice(0);
          for (const event of flushed) {
            await onEvent(event);
          }
        }

        if (method === "item/completed") {
          await eventMapper.maybeResolveCollabSubAgents(
            server,
            params,
            runId,
          );
        }

        const mappedEvents = eventMapper.mapNotification(
          method,
          params,
          runId,
          model,
        );
        for (const mapped of mappedEvents) {
          await onEvent(mapped);
          if (
            mapped.type === "tool_call" &&
            mapped.output &&
            mapped.metadata?.phase === "complete"
          ) {
            const artifacts = extractArtifactsFromToolOutput(
              mapped.toolName,
              mapped.output,
            );
            for (const artifact of artifacts) {
              await onEvent(artifact);
            }
          }
        }

        if (method === "turn/completed") {
          const completionParams =
            params as Record<string, unknown> | undefined;
          const completedThreadId = (
            completionParams?.threadId ??
            completionParams?.thread_id
          ) as string | undefined;
          const currentState = activeRuns.get(runId);
          if (
            completedThreadId &&
            currentState?.threadId &&
            completedThreadId !== currentState.threadId
          ) {
            return;
          }

          const turn = completionParams?.turn as
            | Record<string, unknown>
            | undefined;
          const completedTurnId = requestTurnId(params) ?? sink.turnId;
          // Later goal turns may already be receiving input. Join only the
          // receipts for this boundary before projecting the next turn.
          await Promise.all([...sink.inputs.values()]
            .filter((input) => !input.expectedTurnId || input.expectedTurnId === completedTurnId)
            .map((input) => input.settled));
          if (resolved) return;

          const status = (
            turn?.status ?? completionParams?.status
          ) as string | undefined;
          const timeoutError = currentState?.timeoutError;
          const resolvedStatus:
            | "succeeded"
            | "failed"
            | "canceled" =
            timeoutError || status === "failed"
              ? "failed"
              : status === "interrupted" || currentState?.aborted
                ? "canceled"
                : "succeeded";
          const result: TurnCompletion = {
            status: resolvedStatus,
            error:
              resolvedStatus === "failed"
                ? timeoutError ?? formatCodexError(turn?.error, "Turn failed")
                : undefined,
            providerTurnId: status === "completed" && resolvedStatus === "succeeded" ? completedTurnId : undefined,
          };
          if (sink.goal && result.providerTurnId) {
            if (sink.turnId !== completedTurnId) return; // A continuation already owns the thread.
            if (sink.goal.status === "active") {
              waitingForGoal = {
                result,
                timer: setTimeout(() => {
                  if (sink.turnId === completedTurnId && sink.goal?.status === "active") {
                    finalize({
                      status: "failed",
                      error: "Codex did not start the next turn for the active goal. Continue the conversation to resume it.",
                    });
                  }
                }, GOAL_CONTINUATION_TIMEOUT_MS),
              };
              return;
            }
          }
          finalize(result);
        } else if (method === "error") {
          const errorThreadId = requestThreadId(params);
          if (errorThreadId && state?.threadId && errorThreadId !== state.threadId) return;
          const errorParams =
            params as Record<string, unknown> | undefined;
          const willRetry = errorParams?.willRetry as
            | boolean
            | undefined;
          if (!willRetry) {
            const message = formatCodexError(errorParams?.error ?? errorParams?.message, "Error");
            finalize({ status: "failed", error: message });
          }
        }
      };

      const handleServerRequest = (
        id: number | string,
        method: string,
        params: unknown,
      ) => {
        const state = activeRuns.get(runId);
        const threadId = requestThreadId(params);
        const turnId = requestTurnId(params);
        const recordUserInput = method === "item/tool/requestUserInput" && state?.assistantId &&
          (!threadId || threadId === state.threadId) && (!turnId || !sink.activeTurnId || turnId === sink.activeTurnId);
        return requestBroker.handleRequest({
          server,
          id,
          method,
          params,
          runId,
          runIsDead: resolved || state?.aborted === true || !!state?.timeoutError,
          onUserInputEvent: recordUserInput ? (event) => {
            const liveState = activeRuns.get(runId);
            if (resolved || liveState !== state || liveState?.aborted || (turnId && sink.turnId && sink.turnId !== turnId)) return;
            return onEvent(event);
          } : undefined,
        });
      };

      const initialGoalStatus = state?.goalStatusBeforeExecution;
      const sink: CodexRunSink = {
        isCompaction,
        goal: goalStatus === undefined ? undefined : {
          status: initialGoalStatus !== undefined ? initialGoalStatus : goalStatus,
        },
        onEvent,
        inputs: new Map(),
        handleNotification,
        handleServerRequest,
        notificationQueue: Promise.resolve(),
        finalize,
      };
      const previous = runSinks.get(runId);
      if (previous) {
        previous.finalize({
          status: "failed",
          error: "A newer Codex turn replaced this run",
        });
      }
      runSinks.set(runId, sink);
    });
  }

  async function executeTurn(
    server: CodexAppServer | null,
    session: CodexRunSession,
    onEvent: WorkRunEventHandler,
    signal: AbortSignal,
  ): Promise<DriverOutcome> {
    if (signal.aborted) {
      const state = activeRuns.get(session.runId);
      if (state) state.aborted = true;
      return { status: "canceled" };
    }

    let ownedSink: CodexRunSink | undefined;
    let startingTurn: Promise<void> | undefined;
    const isCompaction = session.kind === "compaction";
    const onAbort = () => {
      const sink = ownedSink;
      if (!sink || runSinks.get(session.runId) !== sink) return;
      const state = activeRuns.get(session.runId);
      if (state) state.aborted = true;
      const interrupt = () => server && runSinks.get(session.runId) === sink
        ? interruptRunTurns(
            server,
            session.runId,
            "Failed to interrupt turn",
          )
        : Promise.resolve();
      // The empty-id interrupt targets startup. Submit it after Codex has
      // accepted the compact request so it cannot race ahead of the operation.
      const interruption = isCompaction && startingTurn && !sink.activeTurnId
        ? startingTurn.then(interrupt, () => {})
        : interrupt();
      void interruption.finally(async () => {
        await sink.notificationQueue;
        if (runSinks.get(session.runId) === sink) sink.finalize({ status: "canceled" });
      });
    };
    signal.addEventListener("abort", onAbort, { once: true });

    try {
      if (!server?.isRunning) {
        throw new Error("Codex app-server is not running");
      }

      if (session.preExecuteEvent) {
        await onEvent(session.preExecuteEvent);
        if (signal.aborted) return { status: "canceled" };
      }

      const completion = waitForTurnCompletion(
        server,
        session.runId,
        session.model,
        onEvent,
        session.timeout,
        session.goalStatus,
        isCompaction,
      );
      ownedSink = runSinks.get(session.runId);
      try {
        startingTurn = session.startTurn();
        await startingTurn;
      } catch (error) {
        const state = activeRuns.get(session.runId);
        try {
          if (!signal.aborted && ownedSink && runSinks.get(session.runId) === ownedSink) {
            for (const event of eventMapper.mapNotification("error", {
              threadId: state?.threadId, turnId: ownedSink.activeTurnId, error, willRetry: false,
            }, session.runId, session.model)) await onEvent(event);
          }
        } finally {
          ownedSink?.finalize({
            status: "failed",
            error: formatCodexError(error, String(error)),
          });
          await completion;
        }
        throw error;
      }
      const result = await completion;
      return {
        status: result.status,
        summary: result.error,
        usage: eventMapper.flushUsage(session.runId),
        ...(result.providerTurnId ? { providerTurnId: result.providerTurnId } : {}),
      };
    } catch (error) {
      const message = formatCodexError(error, error instanceof Error ? error.message : String(error));
      logger.error("executeTurn failed:", message);
      eventMapper.flushUsage(session.runId);
      return { status: "failed", summary: message };
    } finally {
      signal.removeEventListener("abort", onAbort);
    }
  }

  async function cleanupRun(
    server: CodexAppServer | null,
    runId: string,
  ): Promise<void> {
    // A completed work turn must not unsubscribe its still-open voice call.
    // Keep ownership so the next native delegation can create a fresh sink.
    if (realtimeOwners.has(runId) || runSinks.has(runId)) return;
    const state = activeRuns.get(runId);
    if (server?.isRunning && state) {
      for (const threadId of state.subscribedThreadIds) {
        try {
          await server.sendRequest("thread/unsubscribe", {
            threadId,
          });
        } catch (error) {
          logger.warn(
            `Failed to unsubscribe Codex thread ${threadId}:`,
            error instanceof Error ? error.message : error,
          );
        }
      }
    }
    if (activeRuns.get(runId) === state && !realtimeOwners.has(runId) && !runSinks.has(runId)) {
      activeRuns.delete(runId);
      deleteTurnOwnersForRun(runId);
    }
  }

  function deleteRun(runId: string): void {
    const threadId = sessionIdMap.get(runId);
    if (threadId) sessionSubAgents.delete(threadId);
    sessionIdMap.delete(runId);
    activeRuns.delete(runId);
    deleteTurnOwnersForRun(runId);
    eventMapper.discardRun(runId);
  }

  function handleServerClose(): void {
    for (const sink of [...runSinks.values()]) {
      sink.finalize({
        status: "failed",
        error: "Codex app-server exited unexpectedly",
      });
    }
  }

  function shutdown(): Promise<void> {
    realtimeOwners.clear();
    for (const [runId, state] of activeRuns) {
      state.aborted = true;
      cancelPendingRequests(runId);
    }
    sessionIdMap.clear();
    sessionSubAgents.clear();
    eventMapper.clear();
    for (const sink of [...runSinks.values()]) {
      sink.finalize({
        status: "canceled",
        error: "Codex driver is shutting down",
      });
    }
    activeRuns.clear();
    runSinks.clear();
    serverRequestOwners.clear();
    turnOwners.clear();
    return Promise.all([...interrupts, ...closingStatusWrites]).then(() => undefined);
  }

  return {
    hasServerWork: () => activeRuns.size > 0 || runSinks.size > 0 || interrupts.size > 0 || closingStatusWrites.size > 0,
    hasLiveTurn: (runId: string) => runSinks.has(runId),
    watchRealtimeRun(runId: string, model: string | undefined, work: RealtimeWorkHandlers, getPrompt?: () => string, timeout = 3_600_000) {
      if (realtimeOwners.has(runId)) throw new Error("Voice chat is already active for this conversation.");
      const owner = { model, work, getPrompt, timeout, tail: Promise.resolve() };
      realtimeOwners.set(runId, owner);
      return () => { if (realtimeOwners.get(runId) === owner) realtimeOwners.delete(runId); };
    },
    async abortNativeRun(server: CodexAppServer | null, runId: string) {
      const state = activeRuns.get(runId);
      if (!server?.isRunning || !state || !runSinks.has(runId)) return;
      state.aborted = true;
      await interruptRunTurns(server, runId, "Failed to interrupt voice task");
      const sink = runSinks.get(runId);
      if (sink) { await sink.notificationQueue; sink.finalize({ status: "canceled" }); }
    },
    attachThread,
    cleanupRun,
    deleteRun,
    executeTurn,
    findRunIdForThread,
    getInterruptedSubAgents,
    getSessionThread,
    hasSessionSubAgentState,
    handleServerClose,
    installDispatcher,
    registerRun,
    steerRun,
    trackInput,
    shutdown,
  };
}

export type CodexRunCoordinator = ReturnType<
  typeof createCodexRunCoordinator
>;
