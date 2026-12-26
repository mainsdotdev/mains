import { buildCodexTurnInput } from "./codex-turn-input";
import { resolveProviderTurnLineage } from "../../../../../shared/provider-turn-lineage";
import type {
  AcquiredSession,
  IdleForkRequest,
  CodexAdapterConfig,
  GoalInfo,
  RunExecutionContext,
  WorkRunCompactRequest,
  WorkRunContinueRequest,
  WorkRunEvent,
  WorkRunForkRequest,
  WorkRunRequest,
  WorkRunReviewRequest,
  WorkRunRealtimeRequest,
} from "../../../../../shared/adapter.types";
import {
  createLogger,
  type AdapterLogger,
} from "../adapter.shared";
import type { CodexAppServer } from "./codex-app-server.client";
import type { CollaborationMode } from "./codex-app-server-protocol/generated/CollaborationMode";
import type { CodexAppServerParams } from "./codex-app-server-protocol/rpc";
import type { MainsToolContext } from "../mains-tools.core";
import { toCodexDynamicTools } from "../mains-tools.registry";
import { MainsMcpStdioServer } from "../mains-mcp-server";
import { isCodexApprovalReviewer } from "@mains/contracts/codex-permissions";
import { PROVIDER_IDS } from "@mains/contracts/provider-ids";
import type {
  CodexRunCoordinator,
  CodexRunSession,
} from "./codex-run-coordinator";
import type { CodexSubAgentRunMeta } from "./codex-event-mapper";
import { readCodexPermissions, validateCodexPermissions } from "./codex-permissions";
import { assertCodexMateMcpScope } from "./codex-mate-mcp";
import type { CodexCapabilities } from "./codex-capabilities";
import type { CodexMatePluginCatalog } from "./codex-mate-plugins";
import type { AssistantIntegrationId } from "@mains/contracts/assistants";
import { formatCodexError } from "./codex-event-mapper";

export const CODEX_ARCHIVED_CHAT_MESSAGE =
  "This chat is archived in Codex. Unarchive it in Codex to continue, or archive it in Mains to hide it from this workspace.";

const VALID_SANDBOX_MODES = new Set([
  "read-only",
  "workspace-write",
  "danger-full-access",
]);
type CodexConfigOverrides = NonNullable<
  CodexAppServerParams<"thread/start">["config"]
>;
type CodexOutputSchema = Exclude<
  CodexAppServerParams<"turn/start">["outputSchema"],
  null | undefined
>;
// `dynamicTools` and `collaborationMode` are experimental fields, present in
// the generated snapshot because it is generated with `--experimental` and the
// driver negotiates `experimentalApi: true`. No local widening needed.
type CodexThreadStartParams = CodexAppServerParams<"thread/start">;
type CodexTurnStartParams = CodexAppServerParams<"turn/start">;

interface CodexSessionAcquisitionOptions {
  config: CodexAdapterConfig;
  ensureServer: (cwd?: string) => Promise<CodexAppServer>;
  readMateMcpConfig: CodexCapabilities["readMateMcpConfig"];
  readMatePlugins?: (server: CodexAppServer, ids: readonly AssistantIntegrationId[]) => Promise<CodexMatePluginCatalog>;
  runCoordinator: CodexRunCoordinator;
  findPersistedSession: (
    runId: string,
  ) => Promise<string | undefined>;
  findPersistedSubAgents?: (
    runId: string,
  ) => Promise<CodexSubAgentRunMeta[]>;
  persistSession: (
    runId: string,
    threadId: string,
  ) => Promise<void>;
  /**
   * The live catalog's default, for a run that names no model and a config
   * that pins none. The app-server refuses a `thread/resume` without one
   * ("missing field `model`"), so this is what keeps a continued run alive.
   */
  resolveDefaultModel?: () => Promise<string | undefined>;
  /**
   * Resolve a requested/persisted model against live account availability.
   * Codex uses this to move exhausted ordinary usage onto a reserve model.
   */
  resolveModel?: (
    requestedModel: string | null | undefined,
  ) => Promise<string | undefined>;
  establishGoal: (
    server: CodexAppServer,
    threadId: string | undefined,
    goalMode: boolean,
    objective: string | undefined,
    rootPath: string | undefined,
    overwrite: boolean,
  ) => Promise<GoalInfo | null>;
  logger?: AdapterLogger;
}

function codexErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function isCodexArchivedThreadError(
  error: unknown,
): boolean {
  return /\b(?:session|thread)\b[^\n]*\bis archived\b/i.test(
    codexErrorMessage(error),
  );
}

export function isCodexMissingThreadError(error: unknown): boolean {
  return (
    /\b(?:session|thread)\b[^\n]*\bnot found\b/i.test(
      codexErrorMessage(error),
    ) ||
    /\b(?:missing|unknown) thread\b|\b(?:session|thread)\b[^\n]*\bdoes not exist\b/i.test(
      codexErrorMessage(error),
    )
  );
}

export function isCodexUnavailableThreadError(
  error: unknown,
): boolean {
  return (
    isCodexArchivedThreadError(error) ||
    isCodexMissingThreadError(error)
  );
}

export async function resumeCodexThreadWithConfig(
  server: CodexAppServer,
  params: CodexAppServerParams<"thread/resume"> & { config: CodexConfigOverrides },
) {
  // Release our subscription so Codex can reload an idle thread with the supplied config.
  await server.sendRequest("thread/unsubscribe", { threadId: params.threadId }, 5_000);
  return server.sendRequest("thread/resume", params);
}

export function normalizeCodexResumeError(
  error: unknown,
): Error {
  const message = isCodexArchivedThreadError(error) ? CODEX_ARCHIVED_CHAT_MESSAGE
    : formatCodexError(error, error instanceof Error ? error.message : String(error));
  if (error instanceof Error && error.message === message) return error;
  return Object.assign(new Error(message), error && typeof error === "object" ? error : {});
}

export function mapSandboxMode(
  mode?: string,
): "read-only" | "workspace-write" | "danger-full-access" {
  return mode && VALID_SANDBOX_MODES.has(mode)
    ? mode as
        | "read-only"
        | "workspace-write"
        | "danger-full-access"
    : "workspace-write";
}

function resolveOutputSchema(
  config: CodexAdapterConfig,
): CodexOutputSchema | undefined {
  const selectedId = config.structuredOutputsSelectedId;
  if (!selectedId) return undefined;
  return config.structuredOutputs?.[selectedId]?.schema as
    | CodexOutputSchema
    | undefined;
}

function buildCodexConfigOverrides(
  networkAccess: boolean,
  additionalDirectories: string[],
): CodexConfigOverrides {
  return {
    model_reasoning_summary: "auto",
    sandbox_workspace_write: {
      network_access: networkAccess,
      writable_roots: additionalDirectories,
    },
  };
}

/**
 * Mode-resolved instruction delta as `thread/start` / `thread/resume` params.
 * Uses the app-server's top-level `developerInstructions` field — deliberately
 * NOT `collaboration_mode.settings.developer_instructions`, which the plan
 * toggle resets (see buildCollaborationMode); the two stay orthogonal.
 */
export function buildDeveloperInstructionsParam(
  extraInstructions: string | null | undefined,
): Record<string, unknown> {
  return extraInstructions ? { developerInstructions: extraInstructions } : {};
}

export function buildCollaborationMode(
  planEnabled: boolean,
  model: string | undefined,
  effort: string | undefined,
  forceReset = false,
): CollaborationMode | undefined {
  if (!planEnabled && !forceReset) return undefined;
  // `settings.model` is required, and there is no way to spell "leave it
  // alone": blanking it fails the turn with "The '' model is not supported",
  // and omitting it fails the whole request with `Invalid request: missing
  // field \`model\``. With no model to name, the only valid request is one
  // that carries no collaboration block at all — which leaves a fork on the
  // thread's own mode, the outcome the absent model was reaching for.
  if (!model) return undefined;
  return {
    mode: planEnabled ? "plan" : "default",
    settings: {
      model,
      reasoning_effort:
        effort || (planEnabled ? "medium" : null),
      developer_instructions: null,
    },
  };
}

export function buildCodexReviewTarget(
  target: WorkRunReviewRequest["target"],
): CodexAppServerParams<"review/start">["target"] {
  if (target.type === "uncommittedChanges") {
    return { type: "uncommittedChanges" };
  }
  if (target.type === "baseBranch") {
    if (!target.branch) {
      throw new Error(
        "A base branch is required for a base-branch review",
      );
    }
    return { type: "baseBranch", branch: target.branch };
  }
  if (target.type === "commit") {
    if (!target.sha) {
      throw new Error(
        "A commit SHA is required for a commit review",
      );
    }
    return {
      type: "commit",
      sha: target.sha,
      title: target.title ?? null,
    };
  }
  if (!target.instructions) {
    throw new Error(
      "Instructions are required for a custom review",
    );
  }
  return {
    type: "custom",
    instructions: target.instructions,
  };
}

function mainsContext(
  runId: string,
  execution: RunExecutionContext,
): MainsToolContext {
  return {
    workspaceId: execution.workspaceId,
    rootPath: execution.cwd,
    runId,
  };
}

function reviewPromptEvent(
  request: WorkRunReviewRequest,
): WorkRunEvent {
  const targetLabel =
    request.target.type === "uncommittedChanges"
      ? "Review uncommitted changes"
      : request.target.type === "baseBranch"
        ? `Changes vs ${request.target.branch ?? "base branch"}`
        : request.target.type === "commit"
          ? `Commit ${request.target.sha?.substring(0, 7) ?? ""}${request.target.title ? ` — ${request.target.title}` : ""}`
          : "Code Changes";
  return {
    type: "artifact",
    kind: "user-prompt",
    content: targetLabel,
    metadata: {
      source: "user",
      isReview: true,
      reviewTarget: request.target.type,
      delivery: "inline",
    },
  };
}

/**
 * Owns Codex thread/session acquisition and produces prepared sessions whose
 * turns are executed by the Codex run coordinator.
 */
export function createCodexSessionAcquisition(
  options: CodexSessionAcquisitionOptions,
) {
  const {
    config,
    ensureServer,
    runCoordinator,
    findPersistedSession,
    findPersistedSubAgents,
    persistSession,
    establishGoal,
  } = options;
  const logger =
    options.logger ?? createLogger("[CodexSessionAcquisition]");
  // Read through `config` on every use, never snapshot: the driver refreshes
  // this same object in place when provider settings change
  // (`ProviderDriver.updateConfig`).
  const timeout = () => config.timeout ?? 3_600_000;

  function resolveSessionModel(
    requestedModel: string | undefined,
    responseModel: string | null | undefined,
    operation: "thread/start" | "thread/resume" | "thread/fork",
  ): string | undefined {
    const model = responseModel || requestedModel || undefined;
    if (!model) {
      logger.warn(
        `${operation} returned no model; continuing without an explicit turn model or collaboration-mode pin`,
      );
    }
    return model;
  }

  async function effectiveModel(
    requestedModel: string | null | undefined,
  ): Promise<string | undefined> {
    if (options.resolveModel) {
      const resolved = await options.resolveModel(requestedModel);
      if (resolved) return resolved;
    }
    return (
      requestedModel ||
      config.defaultModel ||
      (await options.resolveDefaultModel?.()) ||
      undefined
    );
  }

  /**
   * Thread settings for one run: the provider config with the run's
   * mode-resolved `configSnapshot` on top. The merge lives here rather than at
   * each call site — create, resume, and fork all need it, and three copies is
   * how `sandbox` ended up re-derived after every spread.
   */
  async function threadSettingsFor(overrides: Record<string, unknown> = {}, cwd?: string, mode?: string,
    mateApprovalMode?: WorkRunRequest["mateApprovalMode"], mateMcpServers?: readonly string[], mateIntegrations?: WorkRunRequest["mateIntegrations"]) {
    const sandboxMode =
      typeof overrides.sandboxMode === "string"
        ? (overrides.sandboxMode as CodexAdapterConfig["sandboxMode"])
        : config.sandboxMode;
    const additionalDirectories = Array.isArray(overrides.additionalDirectories)
      ? overrides.additionalDirectories as string[]
      : config.additionalDirectories ?? [];
    let permissionProfile = typeof overrides.permissionProfile === "string" ? overrides.permissionProfile : config.permissionProfile ?? "";
    const approvalPolicy = mateApprovalMode ?? config.approvalMode ?? "on-request";
    const approvalsReviewer = isCodexApprovalReviewer(config.approvalsReviewer) ? config.approvalsReviewer : undefined;
    const server = await ensureServer(cwd);
    const catalog = await readCodexPermissions(server, cwd);
    if (mode === "chat") permissionProfile = catalog.profiles.some((profile) => profile.id === ":read-only" && profile.allowed) ? ":read-only" : "";
    const sandbox = mode === "chat" ? "read-only" : mapSandboxMode(sandboxMode);
    validateCodexPermissions(catalog, { sandboxMode: sandbox, permissionProfile, approvalsReviewer }, approvalPolicy);
    if (permissionProfile && additionalDirectories.length) throw new Error("Named permission profiles control writable directories. Remove additional directory overrides or choose a legacy sandbox mode.");
    const nativeConfig = permissionProfile ? { model_reasoning_summary: "auto" } : buildCodexConfigOverrides(
      config.networkAccessEnabled !== false,
      additionalDirectories,
    );
    const webSearchMode = config.webSearchMode === "disabled" || config.webSearchMode === "cached"
      ? config.webSearchMode : "live";
    const plugins = mateIntegrations?.length ? await options.readMatePlugins?.(server, mateIntegrations) : undefined;
    return {
      approvalPolicy,
      ...(approvalsReviewer && { approvalsReviewer }),
      ...(permissionProfile ? { permissions: permissionProfile } : { sandbox }),
      config: {
        ...nativeConfig,
        web_search: webSearchMode,
        ...(mateMcpServers && await options.readMateMcpConfig(server, mateMcpServers, cwd, plugins)),
      },
    };
  }

  /**
   * Plan / goal for one run: the mode-resolved snapshot over the provider
   * config, same precedence as `threadSettingsFor`. Both flags live on the
   * shared provider row and are toggled from the developer composer, so a
   * Code space that left plan on must not plan a Work or Chat run — and that
   * has to hold on resume and fork too, not just the first turn.
   */
  function runTogglesFor(overrides: Record<string, unknown> = {}) {
    return {
      planMode:
        typeof overrides.planMode === "boolean"
          ? overrides.planMode
          : (config.planMode ?? false),
      goalMode:
        typeof overrides.goalMode === "boolean"
          ? overrides.goalMode
          : (config.goalMode ?? false),
    };
  }

  function turnSettingsFor(overrides: Record<string, unknown> = {}) {
    return {
      effort: typeof overrides.modelReasoningEffort === "string" ? overrides.modelReasoningEffort :
        typeof overrides.effortLevel === "string" ? overrides.effortLevel : config.modelReasoningEffort,
      serviceTier: typeof overrides.serviceTier === "string" ? overrides.serviceTier : config.serviceTier,
    };
  }

  function makeSession(
    runId: string,
    model: string | undefined,
    startTurn: () => Promise<void>,
    options: Pick<CodexRunSession, "goalStatus" | "preExecuteEvent">,
  ): CodexRunSession {
    return {
      runId,
      startTurn,
      model,
      timeout: timeout(),
      ...options,
    };
  }

  async function createSession(
    request: WorkRunRequest,
  ): Promise<AcquiredSession> {
    const { runId } = request;
    let model = await effectiveModel(request.model);
    const server = await ensureServer();
    const overrides = (
      request.configSnapshot ?? {}
    ) as Record<string, unknown>;
    const toggles = runTogglesFor(overrides);
    const settings = await threadSettingsFor(overrides, request.execution.cwd, request.mode, request.mateApprovalMode, request.mateMcpServers, request.mateIntegrations);
    const threadStartParams: CodexThreadStartParams = {
      cwd: request.execution.cwd,
      ...settings,
      ...(model ? { model } : {}),
      ...buildDeveloperInstructionsParam(request.extraInstructions),
      dynamicTools: toCodexDynamicTools(request.mode, !!request.configSnapshot?.assistantId),
    };

    logger.info(
      `Starting thread (model: ${model || "default"}, cwd: ${request.execution.cwd})`,
    );
    const threadResult = await server.sendRequest(
      "thread/start",
      threadStartParams,
    );
    model = resolveSessionModel(model, threadResult.model, "thread/start");
    const threadId = threadResult.thread.id;
    if (threadId) {
      await assertCodexMateMcpScope(server, threadId, settings.config);
      runCoordinator.attachThread(runId, threadId);
    }

    const goal = await establishGoal(
      server,
      threadId,
      toggles.goalMode,
      request.goal,
      request.execution.cwd,
      true,
    );
    runCoordinator.registerRun({
      runId,
      threadId: threadId ?? null,
      mode: request.mode,
      mainsCtx: mainsContext(runId, request.execution),
      assistantId: typeof request.configSnapshot?.assistantId === "string" ? request.configSnapshot.assistantId : null,
    });

    const { effort, serviceTier } = turnSettingsFor(overrides);
    const collaborationMode = buildCollaborationMode(
      toggles.planMode,
      model,
      effort,
    );
    const outputSchema = resolveOutputSchema(config);
    const turnStartParams: CodexTurnStartParams = {
      threadId: threadId ?? "",
      ...resolveProviderTurnLineage(request.providerTurnLineage),
      input: buildCodexTurnInput(request.goal, request),
      ...(model ? { model } : {}),
      ...(effort !== undefined ? { effort: effort || null } : {}),
      ...(serviceTier !== undefined ? { serviceTier: serviceTier || null } : {}),
      ...(outputSchema ? { outputSchema } : {}),
      ...(collaborationMode ? { collaborationMode } : {}),
    };
    const startTurn = async () => {
      await server.sendRequest("turn/start", turnStartParams);
    };
    return {
      session: makeSession(runId, model, startTurn, {
        goalStatus: toggles.planMode || outputSchema ? undefined : goal?.status ?? null,
      }),
      prompt: request.goal,
      sessionId: threadId,
      model,
    };
  }

  async function resumeSession(
    request: WorkRunContinueRequest,
  ): Promise<AcquiredSession> {
    const { runId, message } = request;
    let model = await effectiveModel(request.model);
    const server = await ensureServer();
    let threadId =
      runCoordinator.getSessionThread(runId) ??
      await findPersistedSession(runId);
    if (threadId) {
      runCoordinator.attachThread(runId, threadId);
    }
    if (!threadId) {
      throw new Error(
        `No session found for run ${runId}. Cannot resume.`,
      );
    }

    // Same precedence as createSession: the run's config snapshot beats the
    // provider config, so a resumed chat run keeps its read-only sandbox.
    const resumeOverrides = (
      request.configSnapshot ?? {}
    ) as Record<string, unknown>;
    const settings = await threadSettingsFor(resumeOverrides, request.execution.cwd, request.mode, request.mateApprovalMode, request.mateMcpServers, request.mateIntegrations);
    try {
      const resumeResult = await resumeCodexThreadWithConfig(server, {
        threadId,
        excludeTurns: true,
        cwd: request.execution.cwd,
        ...settings,
        ...(model ? { model } : {}),
        ...buildDeveloperInstructionsParam(request.extraInstructions),
      });
      model = resolveSessionModel(
        model,
        resumeResult.model,
        "thread/resume",
      );
    } catch (resumeError) {
      if (isCodexArchivedThreadError(resumeError)) {
        throw normalizeCodexResumeError(resumeError);
      }
      if (request.hasForkHistory || !isCodexMissingThreadError(resumeError)) {
        throw normalizeCodexResumeError(resumeError);
      }
      logger.warn(
        `Thread resume failed (${codexErrorMessage(resumeError)}), starting new thread`,
      );
      const threadStartParams: CodexThreadStartParams = {
        cwd: request.execution.cwd,
        ...settings,
        ...(model ? { model } : {}),
        ...buildDeveloperInstructionsParam(request.extraInstructions),
        dynamicTools: toCodexDynamicTools(request.mode, !!request.configSnapshot?.assistantId),
      };
      const threadResult = await server.sendRequest(
        "thread/start",
        threadStartParams,
      );
      model = resolveSessionModel(
        model,
        threadResult.model,
        "thread/start",
      );
      threadId = threadResult.thread.id;
      runCoordinator.attachThread(runId, threadId);
    }
    await assertCodexMateMcpScope(server, threadId, settings.config);

    const persistedSubAgents =
      !runCoordinator.hasSessionSubAgentState(runId) && findPersistedSubAgents
        ? await findPersistedSubAgents(runId)
        : [];
    const currentThreadId = runCoordinator.getSessionThread(runId) ?? threadId;
    const resumeToggles = runTogglesFor(resumeOverrides);
    const goal = await establishGoal(
      server,
      currentThreadId,
      resumeToggles.goalMode,
      message,
      request.execution.cwd,
      false,
    );
    runCoordinator.registerRun({
      runId,
      threadId: currentThreadId,
      mode: request.mode,
      mainsCtx: mainsContext(runId, request.execution),
      assistantId: typeof request.configSnapshot?.assistantId === "string" ? request.configSnapshot.assistantId : null,
      subAgents: persistedSubAgents,
    });
    const interruptedSubAgents =
      runCoordinator.getInterruptedSubAgents(runId);

    const { effort, serviceTier } = turnSettingsFor(resumeOverrides);
    const collaborationMode = buildCollaborationMode(
      resumeToggles.planMode,
      model,
      effort,
      true,
    );
    const outputSchema = resolveOutputSchema(config);
    const turnStartParams: CodexTurnStartParams = {
      threadId: currentThreadId,
      ...resolveProviderTurnLineage(request.providerTurnLineage),
      input: buildCodexTurnInput(
        message,
        request,
        interruptedSubAgents,
      ),
      ...(request.clientUserMessageId ? { clientUserMessageId: request.clientUserMessageId } : {}),
      ...(model ? { model } : {}),
      ...(effort !== undefined ? { effort: effort || null } : {}),
      ...(serviceTier !== undefined ? { serviceTier: serviceTier || null } : {}),
      ...(outputSchema ? { outputSchema } : {}),
      ...(collaborationMode ? { collaborationMode } : {}),
    };
    const startTurn = async () => {
      const tracked = request.clientUserMessageId && request.onInputAccepted
        ? runCoordinator.trackInput(runId, request.clientUserMessageId, request.onInputAccepted)
        : undefined;
      try {
        const result = await server.sendRequest("turn/start", turnStartParams);
        await tracked?.accept(result.turn.id);
      } catch (error) {
        if (!tracked?.accepted) throw error;
        await tracked.accept(tracked.acceptance!);
      } finally {
        tracked?.finish();
      }
    };
    return {
      session: makeSession(runId, model, startTurn, {
        goalStatus: resumeToggles.planMode || outputSchema ? undefined : goal?.status ?? null,
      }),
      prompt: message,
      sessionId: threadId,
      model,
    };
  }

  async function forkThread(request: IdleForkRequest) {
    const { runId, sourceRunId } = request;
    let model = await effectiveModel(request.model);
    logger.info(
      `Forking session from run ${sourceRunId} into new run ${runId}`,
    );
    const server = await ensureServer();
    const sourceThreadId =
      runCoordinator.getSessionThread(sourceRunId) ??
      await findPersistedSession(sourceRunId);
    if (!sourceThreadId) {
      throw new Error(
        `No session found for source run ${sourceRunId}. Cannot fork.`,
      );
    }
    runCoordinator.attachThread(sourceRunId, sourceThreadId);

    const forkOverrides = (
      request.configSnapshot ?? {}
    ) as Record<string, unknown>;
    const settings = await threadSettingsFor(forkOverrides, request.execution.cwd, request.mode, request.mateApprovalMode, request.mateMcpServers, request.mateIntegrations);
    const forkResult = await server.sendRequest("thread/fork", {
      threadId: sourceThreadId,
      ...(request.lastTurnId ? { lastTurnId: request.lastTurnId } : {}),
      deferGoalContinuation: true,
      excludeTurns: true,
      cwd: request.execution.cwd,
      ...settings,
      ...(model ? { model } : {}),
      ...buildDeveloperInstructionsParam(request.extraInstructions),
    });
    model = resolveSessionModel(model, forkResult.model, "thread/fork");
    const forkedThreadId = forkResult.thread.id;
    if (!forkedThreadId || forkedThreadId === sourceThreadId) {
      throw new Error("Codex did not create a separate thread for the fork.");
    }
    await assertCodexMateMcpScope(server, forkedThreadId, settings.config);
    return { server, forkedThreadId, model, forkOverrides };
  }

  async function forkIdleSession(request: IdleForkRequest) {
    const { server, forkedThreadId, model } = await forkThread(request);
    // No run, goal, or input listener owns this thread yet. Release its writer
    // so that the first explicit message can resume with the user's settings.
    await server.sendRequest("thread/unsubscribe", { threadId: forkedThreadId }, 5_000)
      .catch((error) => logger.warn(`Unable to unsubscribe from fork: ${codexErrorMessage(error)}`));
    return { sessionId: forkedThreadId, model };
  }

  async function forkSession(
    request: WorkRunForkRequest,
  ): Promise<AcquiredSession> {
    const { runId, message } = request;
    const { server, forkedThreadId, model, forkOverrides } = await forkThread(request);
    runCoordinator.attachThread(runId, forkedThreadId);
    const forkToggles = runTogglesFor(forkOverrides);
    const goal = await establishGoal(
      server,
      forkedThreadId,
      forkToggles.goalMode,
      message,
      request.execution.cwd,
      false,
    );
    runCoordinator.registerRun({
      runId,
      threadId: forkedThreadId,
      mode: request.mode,
      mainsCtx: mainsContext(runId, request.execution),
      assistantId: typeof request.configSnapshot?.assistantId === "string" ? request.configSnapshot.assistantId : null,
    });

    const { effort, serviceTier } = turnSettingsFor(forkOverrides);
    const collaborationMode = buildCollaborationMode(
      forkToggles.planMode,
      model,
      effort,
      true,
    );
    const outputSchema = resolveOutputSchema(config);
    const turnStartParams: CodexTurnStartParams = {
      threadId: forkedThreadId,
      input: buildCodexTurnInput(message, request),
      ...(model ? { model } : {}),
      ...(effort !== undefined ? { effort: effort || null } : {}),
      ...(serviceTier !== undefined ? { serviceTier: serviceTier || null } : {}),
      ...(outputSchema ? { outputSchema } : {}),
      ...(collaborationMode ? { collaborationMode } : {}),
    };
    const startTurn = async () => {
      await server.sendRequest("turn/start", turnStartParams);
    };
    return {
      session: makeSession(runId, model, startTurn, {
        goalStatus: forkToggles.planMode || outputSchema ? undefined : goal?.status ?? null,
      }),
      prompt: message,
      sessionId: forkedThreadId,
      model,
    };
  }

  async function reviewSession(
    request: WorkRunReviewRequest,
  ): Promise<AcquiredSession> {
    const { runId } = request;
    const target = buildCodexReviewTarget(request.target);
    let model = await effectiveModel(request.model);
    const server = await ensureServer();
    const settings = await threadSettingsFor(request.configSnapshot ?? {}, request.execution.cwd);
    const threadStartParams: CodexThreadStartParams = {
      cwd: request.execution.cwd,
      ...settings,
      ...(model ? { model } : {}),
      dynamicTools: toCodexDynamicTools(),
    };

    logger.info(
      `Starting review thread (model: ${model || "default"}, cwd: ${request.execution.cwd})`,
    );
    const threadResult = await server.sendRequest(
      "thread/start",
      threadStartParams,
    );
    model = resolveSessionModel(model, threadResult.model, "thread/start");
    const threadId = threadResult.thread.id;
    runCoordinator.registerRun({
      runId,
      threadId: threadId ?? null,
      mainsCtx: mainsContext(runId, request.execution),
    });

    const reviewStartParams:
      CodexAppServerParams<"review/start"> = {
        threadId,
        target,
        delivery: "inline",
      };
    const startTurn = async () => {
      logger.info(
        `Starting review: target=${request.target.type}, delivery=inline`,
      );
      const result = await server.sendRequest(
        "review/start",
        reviewStartParams,
      );
      const reviewThreadId = result.reviewThreadId;
      runCoordinator.attachThread(
        runId,
        reviewThreadId,
        result.turn.id,
      );
      if (reviewThreadId !== threadId) {
        void persistSession(runId, reviewThreadId).catch(
          (error) =>
            logger.warn(
              "Failed to persist unexpected review thread:",
              error instanceof Error
                ? error.message
                : error,
            ),
        );
      }
    };

    return {
      session: makeSession(
        runId,
        model,
        startTurn,
        { preExecuteEvent: reviewPromptEvent(request) },
      ),
      prompt: "",
      sessionId: threadId,
      model,
    };
  }

  async function compactSession(request: WorkRunCompactRequest): Promise<AcquiredSession> {
    const { runId, sessionId: threadId } = request;
    const server = await ensureServer();
    const settings = await threadSettingsFor(request.configSnapshot ?? {}, request.execution.cwd,
      request.mode, request.mateApprovalMode, request.mateMcpServers, request.mateIntegrations);
    let resumed;
    try {
      resumed = await resumeCodexThreadWithConfig(server, {
        threadId, excludeTurns: true, cwd: request.execution.cwd, ...settings,
        ...(request.model ? { model: request.model } : {}),
      });
    } catch (error) {
      throw normalizeCodexResumeError(error);
    }
    try {
      if (resumed.thread.id !== threadId || resumed.thread.status.type === "active") {
        throw new Error("The Codex conversation is unavailable or already responding.");
      }
      await assertCodexMateMcpScope(server, threadId, settings.config);
    } catch (error) {
      await server.sendRequest("thread/unsubscribe", { threadId }, 5_000).catch(() => {});
      throw error;
    }
    runCoordinator.registerRun({ runId, threadId, mode: request.mode, mainsCtx: mainsContext(runId, request.execution) });
    const startTurn = async () => { await server.sendRequest("thread/compact/start", { threadId }); };
    const session: CodexRunSession = { ...makeSession(runId, resumed.model, startTurn, {}), kind: "compaction" };
    return { session, prompt: "" };
  }

  async function prepareRealtimeSession(request: WorkRunRealtimeRequest) {
    let threadId = runCoordinator.getSessionThread(request.runId) ??
      await findPersistedSession(request.runId);
    const server = await ensureServer();
    if (threadId && runCoordinator.hasLiveTurn(request.runId)) {
      if (request.voiceTools) throw new Error("Wait for the current response to finish before starting voice coordination.");
      return { server, threadId, model: request.model, dispose: undefined };
    }
    const bridge = request.voiceTools ? new MainsMcpStdioServer({
      ...mainsContext(request.runId, request.execution), voiceTools: request.voiceTools,
    }, request.mode, { provider: PROVIDER_IDS.codex, scope: "voice" }) : undefined;
    try {
      await bridge?.start();
      let model = await effectiveModel(request.model);
      const overrides = request.configSnapshot ?? {};
      const settings = await threadSettingsFor(overrides, request.execution.cwd, request.mode, request.mateApprovalMode, request.mateMcpServers, request.mateIntegrations);
      const turn = turnSettingsFor(overrides);
      const voiceServer = bridge ? {
        command: bridge.mcpConfig.command, args: bridge.mcpConfig.args,
        env: Object.fromEntries(bridge.mcpConfig.env.map(({ name, value }) => [name, value])),
        enabled: true, startup_timeout_sec: 10, tool_timeout_sec: 60,
        // The voice tools use the owning run's Mains services.
        default_tools_approval_mode: "approve",
      } : undefined;
      const params = {
        cwd: request.execution.cwd, ...settings,
        config: { ...settings.config,
          ...(turn.effort ? { model_reasoning_effort: turn.effort } : {}),
          ...(turn.serviceTier ? { service_tier: turn.serviceTier } : {}),
          ...(voiceServer && (request.mateMcpServers
            ? { mcp_servers: { ...settings.config.mcp_servers, mains_voice: voiceServer } }
            : { "mcp_servers.mains_voice": voiceServer })),
        },
        ...(model ? { model } : {}),
        ...buildDeveloperInstructionsParam(request.extraInstructions),
      };
      if (threadId) {
        try {
          const resumed = await resumeCodexThreadWithConfig(server, { threadId, excludeTurns: true, ...params });
          model = resolveSessionModel(model, resumed.model, "thread/resume");
        } catch (error) { throw normalizeCodexResumeError(error); }
        await assertCodexMateMcpScope(server, threadId, params.config);
      } else {
        const started = await server.sendRequest("thread/start", { ...params, dynamicTools: toCodexDynamicTools(request.mode, !!request.configSnapshot?.assistantId) });
        model = resolveSessionModel(model, started.model, "thread/start");
        threadId = started.thread.id;
        if (!threadId) throw new Error("Codex did not create a conversation for voice chat.");
        await assertCodexMateMcpScope(server, threadId, params.config);
        await persistSession(request.runId, threadId);
      }
      runCoordinator.attachThread(request.runId, threadId);
      runCoordinator.registerRun({
        runId: request.runId, threadId,
        mode: request.mode,
        mainsCtx: { workspaceId: request.execution.workspaceId, rootPath: request.execution.cwd, runId: request.runId },
        assistantId: typeof request.configSnapshot?.assistantId === "string" ? request.configSnapshot.assistantId : null,
        subAgents: !runCoordinator.hasSessionSubAgentState(request.runId)
          ? await findPersistedSubAgents?.(request.runId)
          : [],
      });
      // Loading voice context must not send a turn or overwrite a tracked goal.
      return { server, threadId, model, dispose: bridge ? () => bridge.stop() : undefined };
    } catch (error) { await bridge?.stop(); throw error; }
  }

  return {
    prepareRealtimeSession,
    createSession,
    forkSession,
    forkIdleSession,
    resumeSession,
    compactSession,
    reviewSession,
  };
}

export type CodexSessionAcquisition = ReturnType<
  typeof createCodexSessionAcquisition
>;
