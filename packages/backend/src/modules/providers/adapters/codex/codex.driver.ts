import { providerProcessPath, providerLoginCommand } from "../../providers.utils";
// ─────────────────────────────────────────────────────────────
// OpenAI Codex ProviderDriver
//
// SDK-specific seam for `codex app-server` (JSON-RPC over stdio). Wrapped by
// `createWorkRunAdapter()` in work-run-core.ts to expose the WorkRunAdapter
// interface.
//
// Codex is the only driver that exercises all four acquisition verbs
// (createSession + resumeSession + forkSession + reviewSession). Each acquires
// a thread via `thread/start|resume|fork`; `executePrompt` then sends the
// turn (`turn/start` for chat, `review/start` for review) and awaits
// completion through the Codex run coordinator.
//
// Per-run state (streaming buffers, fileChange tracking, sub-agent metadata)
// stays inside the per-driver Codex run coordinator keyed by runId.
// CodexRunSession is
// a thin wrapper carrying runId + a `startTurn` callback that fires the
// right `turn/start` or `review/start` request.
// ─────────────────────────────────────────────────────────────

import { spawnProvider as spawn, killProviderProcess } from "../provider-process";
import { PROVIDER_IDLE_MS } from "../provider-idle";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { findCodexBinaryPath } from "../../providers.utils";
import { CHANNELS } from "@mains/contracts/channels";
import { emit } from "../../../../ipc-kit";
import { PROVIDER_IDS } from "@mains/contracts/provider-ids";
import type { CodexConnectionResult, CodexConnectionStep } from "@mains/contracts/codex-connection";
import type { ProviderConnectorsUpdatedEvent } from "@mains/contracts/provider-connectors";
import type { McpServerOauthLoginCompletedNotification } from "./codex-app-server-protocol/generated/v2/McpServerOauthLoginCompletedNotification";
import { getBackendRuntime } from "../../../../runtime/backend-runtime";
import type { ResourceScope } from "../../../../runtime/resource-lifecycle";
import { createCodexServerLifecycle } from "./codex-server-lifecycle";
import { createCodexGoalLifecycle } from "./codex-goal-lifecycle";
import { createCodexFollowUpSuggestions } from "./codex-follow-up-suggestions";
export { relativizeGoalMentions } from "../../../../../shared/provider-goal-lifecycle";
import type {
  CliUpdateResult,
  AccountInfo,
  CodexAdapterConfig,
  DriverOutcome,
  ProviderDriver,
  RateLimitInfo,
  WorkRunContextItem,
} from "../../../../../shared/adapter.types";
import {
  getCodexReserveModelSlugs,
} from "../../../../../shared/codex-model-availability";
import { runsRepo } from "../../../runs/runs.repo";
import { adoptConfig, createLogger, resolveCatalogDefaultId } from "../adapter.shared";
import type { CodexAppServerParams } from "./codex-app-server-protocol/rpc";
import { CodexAppServer } from "./codex-app-server.client";
import { getCodexInputStatus, type CodexInputHistoryCapabilities } from "./codex-input-history";
import { codexMcpResourceTarget, createCodexMcpApps } from "./codex-mcp-apps";
import { assertCodexMateMcpScope, codexMateMcpConfig, readCodexMateMcpServers } from "./codex-mate-mcp";
import { readCodexMatePlugins, readCodexMatePluginSkills } from "./codex-mate-plugins";
import { readCodexHomeCards } from "./codex-home-cards";
import { generateCodexHomeCardImage, isolatedCodexConfig } from "./codex-home-card-image";
import {
  createCodexCapabilities,
  mapRateLimitSnapshot,
} from "./codex-capabilities";
import {
  createCodexRunCoordinator,
  type CodexRunSession,
} from "./codex-run-coordinator";
import {
  createCodexSessionAcquisition,
  isCodexMissingThreadError,
  isCodexUnavailableThreadError,
  resumeCodexThreadWithConfig,
} from "./codex-session-acquisition";
import type { CodexSubAgentRunMeta } from "./codex-event-mapper";
import { createCodexRealtime } from "./codex-realtime";

export {
  CODEX_ARCHIVED_CHAT_MESSAGE,
  buildCodexReviewTarget,
  buildCollaborationMode,
  buildDeveloperInstructionsParam,
  isCodexArchivedThreadError,
  isCodexUnavailableThreadError,
  mapSandboxMode,
  normalizeCodexResumeError,
} from "./codex-session-acquisition";

/** App-server schema version this driver is developed and tested against. */
/** TODO: Move from here */
export const CODEX_APP_SERVER_PROTOCOL_VERSION = "0.179.0";
/** Oldest CLI whose app-server contract Mains accepts. */
export const CODEX_MIN_CLI_VERSION = "0.153.0";
const CODEX_RATE_LIMIT_SUMMARY_VERSION = "0.167.0";
const CODEX_MCP_SERVER_FILTER_VERSION = "0.167.0";
const CODEX_MCP_CONNECTOR_FILTER_VERSION = "0.174.0";
const CODEX_ANSWER_MODERATION_VERSION = "0.169.0";
const CODEX_REALTIME_HISTORY_VERSION = "0.171.0";
const CODEX_ACCOUNT_VOICE_SETTINGS_VERSION = "0.174.0";
const CODEX_VOICE_PREVIEW_LANGUAGE_VERSION = "0.176.0";
const CODEX_STEER_METADATA_VERSION = "0.177.0";
const CODEX_HISTORY_IMAGE_DEFERRAL_VERSION = "0.178.0";
const CONNECTION_CHECK_RPC_TIMEOUT_MS = 10_000;

function parseCodexCliVersion(output: string): string | null {
  return output.match(/\b\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?/)?.[0] ?? null;
}

function describeConnectionError(error: unknown, apiKey?: string): string {
  let message = error instanceof Error ? error.message : "Codex returned an unexpected error.";
  for (const secret of [apiKey, process.env.OPENAI_API_KEY, process.env.CODEX_API_KEY]) {
    if (secret) message = message.split(secret).join("[redacted]");
  }
  return message.replace(/\b(?:Bearer\s+[^\s"',;]+|sk-[\w-]+)\b/gi, "[redacted]")
    .replace(/([?&](?:access_token|refresh_token|api_key|client_secret|code)=)[^\s&"']+/gi, "$1[redacted]")
    .replace(/\s+/g, " ").trim().slice(0, 500) || "Codex returned an unexpected error.";
}

function compareCodexVersions(left: string, right: string): number | null {
  const parse = (value: string): [number, number, number] | null => {
    const match = value.match(/^(\d+)\.(\d+)\.(\d+)/);
    return match
      ? [Number(match[1]), Number(match[2]), Number(match[3])]
      : null;
  };
  const leftParts = parse(left);
  const rightParts = parse(right);
  if (!leftParts || !rightParts) return null;
  for (let index = 0; index < leftParts.length; index += 1) {
    if (leftParts[index] !== rightParts[index]) {
      return leftParts[index] < rightParts[index] ? -1 : 1;
    }
  }
  return 0;
}

const codexLogger = createLogger("[CodexDriver]");
const { info: logInfo, error: logError, warn: logWarn } = codexLogger;

// ─────────────────────────────────────────────────────────────
// Rate-limit live push
// ─────────────────────────────────────────────────────────────

/** Push a fresh rate-limit snapshot to every client via the event bus. */
function broadcastRateLimits(providerId: string, rateLimits: RateLimitInfo | null): void {
  if (!rateLimits) return;
  emit(CHANNELS.providers.rateLimitsUpdated, { providerId, rateLimits });
}

// ─────────────────────────────────────────────────────────────
// Adapter factory
// ─────────────────────────────────────────────────────────────

/** Reconstruct resumable child-thread state from the persisted spawn rows. */
export function mapPersistedCodexSubAgents(
  calls: Array<{
    toolId: string | null;
    metadata: unknown;
  }>,
): CodexSubAgentRunMeta[] {
  const byThreadId = new Map<string, CodexSubAgentRunMeta>();
  for (const call of calls) {
    const lifecycle = (
      call.metadata as Record<string, unknown> | null
    )?.subagent as
      | {
          phase?: string;
          agentId?: string;
          agentType?: string;
          prompt?: string;
          result?: string;
        }
      | undefined;
    if (
      !lifecycle?.agentId ||
      !call.toolId ||
      byThreadId.has(lifecycle.agentId)
    ) {
      continue;
    }
    const terminalPhase =
      lifecycle.phase === "completed" ||
      lifecycle.phase === "failed" ||
      lifecycle.phase === "stopped"
        ? lifecycle.phase
        : undefined;
    const normalizedAgentType = lifecycle.agentType?.trim();
    const nickname =
      normalizedAgentType &&
      normalizedAgentType.toLowerCase() !== "agent" &&
      normalizedAgentType.toLowerCase() !== "subagent"
        ? normalizedAgentType
        : undefined;
    byThreadId.set(lifecycle.agentId, {
      threadId: lifecycle.agentId,
      nickname,
      prompt: lifecycle.prompt,
      spawnItemId: call.toolId,
      terminalEmitted: terminalPhase !== undefined,
      terminalPhase,
      lastMessage: lifecycle.result,
    });
  }
  return [...byThreadId.values()];
}

/**
 * Creates a Codex driver using `codex app-server` JSON-RPC protocol.
 * Spawns `codex app-server` as a subprocess and communicates via
 * newline-delimited JSON-RPC over stdin/stdout.
 *
 * Key advantage over @openai/codex-sdk: model selection works per-turn,
 * bypassing ~/.codex/config.toml precedence issues.
 */
export function createCodexDriver(config: CodexAdapterConfig): ProviderDriver {
  let appServer: CodexAppServer | null = null;
  const serverLifecycle = createCodexServerLifecycle(() => appServer?.isRunning ?? false, {
    timeoutMs: PROVIDER_IDLE_MS,
    busy: () => !!appServer?.hasPendingRequests || runCoordinator.hasServerWork() ||
      realtime.hasSession || mcpApps.hasOpenSessions || capabilities.hasPendingOAuth,
    onCloseError: (error) => logError("Idle app-server close failed:", error),
  });
  const usingServer = serverLifecycle.track;
  let codexVersionPromise: Promise<string | null> | null = null;
  let codexCompatibilityPromise: Promise<void> | null = null;
  const mcpThreadResumePromises = new Map<string, Promise<void>>();
  const serversWithRealtimeHistory = new WeakSet<CodexAppServer>();
  const serversWithMcpEnvironments = new WeakSet<CodexAppServer>();
  const inputHistoryCapabilities = new WeakMap<CodexAppServer, CodexInputHistoryCapabilities>();
  const suggestFollowUp = createCodexFollowUpSuggestions();
  // One-shot generation model (titles, commit messages, PR bodies): Codex's
  // "fast and affordable agentic coding model" tier, at medium effort.
  const titleGenerationModel = "gpt-6-luna";
  const runCoordinator = createCodexRunCoordinator({
    getDefaultModel: () => config.defaultModel,
    logger: codexLogger,
  });
  const goals = createCodexGoalLifecycle({
    ensureServer: () => ensureServer(), getRunningServer,
    resolveThread: async (runId) => runCoordinator.getSessionThread(runId) ?? (await runsRepo.findRunById(runId))?.sessionId ?? undefined,
    findRunId: (threadId) => runCoordinator.findRunIdForThread(threadId),
    publish: (runId, goal) => {
      emit(CHANNELS.providers.goalUpdated, { providerId: PROVIDER_IDS.codex, runId, goal }, { runId });
      emit(CHANNELS.providers.mobileGoalChanged, { runId }, { runId });
    },
    warn: logWarn, error: logError, unavailable: isCodexUnavailableThreadError,
  });
  const sessionAcquisition = createCodexSessionAcquisition({
    readMatePlugins: (server, ids) => readCodexMatePlugins(server, capabilities, ids),
    config,
    ensureServer: (cwd) => ensureServer(cwd),
    runCoordinator,
    findPersistedSession: async (runId) =>
      (await runsRepo.findRunById(runId))?.sessionId ??
      undefined,
    findPersistedSubAgents: async (runId) => {
      const calls = await runsRepo.findToolCallsByRun(runId);
      return mapPersistedCodexSubAgents(calls);
    },
    persistSession: async (runId, threadId) => {
      await runsRepo.updateRun(runId, { sessionId: threadId });
    },
    establishGoal: goals.establish,
    resolveModel: resolveRunModel,
    resolveDefaultModel: catalogDefaultModel,
    logger: codexLogger,
  });
  const realtime = createCodexRealtime({
    sessions: sessionAcquisition, runs: runCoordinator,
    supportsHistory: (server) => serversWithRealtimeHistory.has(server),
    getTimeout: () => config.timeout ?? 3_600_000,
    getVoice: (server) => capabilities.usesAccountVoicePreferences(server) ? undefined : config.realtimeVoice,
  });
  const capabilities = createCodexCapabilities({
    getDefaultModel: () => config.defaultModel,
    ensureServer: (cwd) => ensureServer(cwd),
    getRunningServer,
    getCliHealth: () => getCodexCliHealth(),
    logger: codexLogger,
  });
  const mcpApps = createCodexMcpApps({
    ensureServer: () => ensureServer(),
    getLaunchTarget: capabilities.getMcpAppLaunchTarget,
    readCatalog: capabilities.readMcpAppCatalog,
  });

  /**
   * A persisted renderer selection can outlive the ordinary usage allowance.
   *
   * Codex exposes the Reserve bucket and model slug to app-server clients,
   * but Mains has no Reserve accept/recovery action through this protocol.
   * Starting `gpt-5.6-luna` directly therefore still consumes the exhausted
   * ordinary bucket and fails with a generic usage-limit error. Stop before
   * creating a misleading thread until app-server gains that recovery verb.
   *
   * Upstream: https://github.com/openai/codex/issues/45132
   */
  async function resolveRunModel(
    requestedModel: string | null | undefined,
  ): Promise<string | undefined> {
    const preferredModel = requestedModel || config.defaultModel || undefined;
    await ensureServer();
    const rateLimits = await capabilities.getRateLimits("summary");
    if (rateLimits?.ordinaryUsageAllowed === false) {
      if (getCodexReserveModelSlugs(rateLimits).length > 0) {
        throw new Error(
          "Luna Reserve is available on this account, but Mains cannot start Reserve turns yet. Continue in the Codex app or wait for the normal usage limit to reset.",
        );
      }
      throw new Error(
        "Your Codex usage limit has been reached. Wait for the normal usage limit to reset.",
      );
    }
    return preferredModel ?? catalogDefaultModel();
  }

  /**
   * The catalog's own default — what the other drivers reach through
   * `resolveCatalogDefaultId`, and what a turn falls back to when neither the
   * run nor the config names a model. Cached briefly: `model/list` is a round
   * trip to the app-server, and the answer only moves when models rotate.
   */
  const CATALOG_DEFAULT_TTL_MS = 5 * 60_000;
  let catalogDefault: { at: number; value: Promise<string | undefined> } | null =
    null;
  function catalogDefaultModel(): Promise<string | undefined> {
    const now = Date.now();
    if (catalogDefault && now - catalogDefault.at < CATALOG_DEFAULT_TTL_MS) {
      return catalogDefault.value;
    }
    const value = capabilities
      .listModels()
      .then((models) => {
        const flagged = models.find((model) => model.isDefault)?.id;
        return resolveCatalogDefaultId(
          models.map((model) => model.id),
          config.defaultModel,
          flagged ? [flagged] : [],
        );
      })
      .catch((error: unknown) => {
        codexLogger.warn(
          `Could not resolve a default model from the catalog: ${error instanceof Error ? error.message : String(error)}`,
        );
        catalogDefault = null;
        return undefined;
      });
    catalogDefault = { at: now, value };
    return value;
  }

  // ─────────────────────────────────────────────────────────────
  // Find codex binary
  // ─────────────────────────────────────────────────────────────

  function findCodexBinary(): string {
    if (config.binary) return config.binary;

    const resolved = findCodexBinaryPath();
    if (resolved) return resolved;

    throw new Error(
      "Codex CLI not found. Please install Codex and ensure `codex` is in your PATH, " +
      "or set config.binary to the full path of the codex executable."
    );
  }

  /**
   * Build the spawn env: HOME, an extended PATH (nvm node bins + common dirs so
   * the packaged app can find `codex`), and the OpenAI/Codex API key.
   */
  function buildCodexEnv(binaryPath: string): Record<string, string> {
    const env: Record<string, string> = {};
    env.HOME = os.homedir();

    env.PATH = providerProcessPath(binaryPath);

    if (config.apiKey) {
      env.OPENAI_API_KEY = config.apiKey;
    } else if (process.env.OPENAI_API_KEY) {
      env.OPENAI_API_KEY = process.env.OPENAI_API_KEY;
    } else if (process.env.CODEX_API_KEY) {
      env.CODEX_API_KEY = process.env.CODEX_API_KEY;
    }
    return env;
  }

  /** Run a one-shot `codex <args>` CLI command (not the app-server). */
  function runCodexCli(
    args: string[],
    timeoutMs: number,
  ): Promise<{ stdout: string; stderr: string; code: number | null }> {
    const binaryPath = findCodexBinary();
    const env = { ...process.env, ...buildCodexEnv(binaryPath) };
    return new Promise((resolve) => {
      const child = spawn(binaryPath, args, {
        env,
        stdio: ["ignore", "pipe", "pipe"],
        timeout: timeoutMs,
      });
      let stdout = "";
      let stderr = "";
      child.stdout?.on("data", (d: Buffer) => (stdout += d.toString()));
      child.stderr?.on("data", (d: Buffer) => (stderr += d.toString()));
      child.on("close", (code) => resolve({ stdout, stderr, code }));
      child.on("error", (err) =>
        resolve({ stdout, stderr: String(err instanceof Error ? err.message : err), code: null }),
      );
    });
  }

  /** Read the installed Codex CLI version (e.g. "0.153.0" from "codex-cli 0.153.0"). */
  async function getCodexVersion(): Promise<string | null> {
    const pending = (codexVersionPromise ??= (async () => {
      try {
        const { stdout } = await runCodexCli(["--version"], 8000);
        return (parseCodexCliVersion(stdout) ?? stdout.trim()) || null;
      } catch {
        return null;
      }
    })());
    const version = await pending;
    // A CLI missing now may be installed while Mains runs: probe again next time.
    if (version === null && codexVersionPromise === pending) codexVersionPromise = null;
    return version;
  }

  function ensureCompatibleCodexVersion(): Promise<void> {
    codexCompatibilityPromise ??= (async () => {
      const version = await getCodexVersion();
      if (!version) {
        logWarn(
          "Could not determine the Codex CLI version; app-server compatibility is unverified.",
        );
        // Verify once a version can be read instead of skipping it for good.
        codexCompatibilityPromise = null;
        return;
      }

      const minimumComparison = compareCodexVersions(
        version,
        CODEX_MIN_CLI_VERSION,
      );
      if (minimumComparison !== null && minimumComparison < 0) {
        throw new Error(
          `Codex CLI ${version} is not supported. Mains requires ${CODEX_MIN_CLI_VERSION} or newer.`,
        );
      }

      const schemaComparison = compareCodexVersions(
        version,
        CODEX_APP_SERVER_PROTOCOL_VERSION,
      );
      if (schemaComparison !== null && schemaComparison > 0) {
        logWarn(
          `Codex CLI ${version} is newer than Mains' tested app-server schema ${CODEX_APP_SERVER_PROTOCOL_VERSION}; continuing in forward-compatible mode.`,
        );
      }
    })();
    return codexCompatibilityPromise;
  }

  async function getCodexCliHealth(): Promise<
    NonNullable<AccountInfo["cli"]>
  > {
    const version = await getCodexVersion();
    const minimumComparison = version
      ? compareCodexVersions(version, CODEX_MIN_CLI_VERSION)
      : null;
    const schemaComparison = version
      ? compareCodexVersions(version, CODEX_APP_SERVER_PROTOCOL_VERSION)
      : null;
    const compatibility =
      !version || minimumComparison === null || schemaComparison === null
        ? "unknown"
        : minimumComparison < 0
          ? "unsupported"
          : schemaComparison > 0
            ? "newer"
            : "supported";
    return {
      version,
      channel: null,
      outdated: compatibility === "unsupported",
      compatibility,
      minimumVersion: CODEX_MIN_CLI_VERSION,
      testedProtocolVersion: CODEX_APP_SERVER_PROTOCOL_VERSION,
      ...(process.platform === "win32"
        ? { authLoginCommand: providerLoginCommand(findCodexBinary(), ["login"]) }
        : {}),
    };
  }

  // ─────────────────────────────────────────────────────────────
  // Ensure app-server is running
  // ─────────────────────────────────────────────────────────────

  async function startServer(scope: ResourceScope, cwd?: string, verifiedVersion?: string): Promise<CodexAppServer> {
    if (!verifiedVersion) await ensureCompatibleCodexVersion();
    scope.assertActive();
    const binaryPath = findCodexBinary();
    const spawnCwd = cwd ?? os.homedir();
    logInfo(`Starting app-server: ${binaryPath} app-server (cwd: ${spawnCwd}, HOME=${process.env.HOME}, homedir=${os.homedir()})`);

    const server = new CodexAppServer(codexLogger);
    const env = buildCodexEnv(binaryPath);

    // Register ownership before the first await. Abort settles an in-flight
    // handshake; rollback still waits for the actual child close.
    const cancel = () => { void server.stop().catch(() => {}); };
    scope.signal.addEventListener("abort", cancel, { once: true });
    scope.defer(async () => {
      scope.signal.removeEventListener("abort", cancel);
      await server.stop();
      if (appServer === server) appServer = null;
    });
    server.setOnClose(() => {
      if (appServer !== server) return;
      appServer = null;
      if (serverLifecycle.ready) {
        void serverLifecycle.retire().catch((error) => logError("App-server cleanup failed:", error));
      }
      mcpThreadResumePromises.clear();
      mcpApps.clear();
      capabilities.onServerClosed();
      goals.serverClosed();
      realtime.serverClosed();
      runCoordinator.handleServerClose();
    });

    await server.start(binaryPath, spawnCwd, env);
    scope.assertActive();
    appServer = server;

    // Handshake: initialize → initialized (required before any other RPC)
    const cliVersion = verifiedVersion ?? await getCodexVersion();
    scope.assertActive();
    const initializeResponse = await server.sendRequest("initialize", {
      clientInfo: {
        name: "mains",
        title: "Mains Desktop",
        version: getBackendRuntime().getAppVersion(),
      },
      capabilities: {
        experimentalApi: true,
        requestAttestation: false,
        ...(cliVersion && (compareCodexVersions(cliVersion, "0.167.0") ?? -1) >= 0
          ? { requiredHumanApproval: true }
          : {}),
        mcpServerOpenaiFormElicitation: true,
        extensions: { "openai/form": {} },
      },
    });
    scope.assertActive();
    if (
      typeof initializeResponse.userAgent !== "string" ||
      typeof initializeResponse.codexHome !== "string" ||
      typeof initializeResponse.platformFamily !== "string" ||
      typeof initializeResponse.platformOs !== "string"
    ) {
      throw new Error(
        `Codex app-server initialize response is incompatible with protocol ${CODEX_APP_SERVER_PROTOCOL_VERSION}`,
      );
    }
    // Use the running process's version when available; the CLI file can be
    // updated between the version probe and app-server startup.
    const serverVersion = initializeResponse.userAgent.match(/^[^/\s]+\/(\d+\.\d+\.\d+(?:-[\w.-]+)?)/)?.[1] ?? cliVersion;
    const moderationComparison = serverVersion ? compareCodexVersions(serverVersion, CODEX_ANSWER_MODERATION_VERSION) : null;
    runCoordinator.installDispatcher(server, (moderationComparison ?? 0) >= 0);
    const supportsStable = (minimum: string) => !!serverVersion &&
      (compareCodexVersions(serverVersion, minimum) ?? -1) >= 0 && !serverVersion.startsWith(`${minimum}-`);
    if (supportsStable(CODEX_MCP_SERVER_FILTER_VERSION)) {
      const connectors = supportsStable(CODEX_MCP_CONNECTOR_FILTER_VERSION);
      if (connectors) serversWithMcpEnvironments.add(server);
      capabilities.enableMcpFilters(server, connectors ? "connector" : "server");
    }
    if (supportsStable(CODEX_RATE_LIMIT_SUMMARY_VERSION)) {
      capabilities.enableRateLimitSummary(server);
    }
    if (serverVersion && (compareCodexVersions(serverVersion, CODEX_REALTIME_HISTORY_VERSION) ?? -1) >= 0) {
      serversWithRealtimeHistory.add(server);
    }
    inputHistoryCapabilities.set(server, {
      steerMetadata: supportsStable(CODEX_STEER_METADATA_VERSION),
      deferImages: supportsStable(CODEX_HISTORY_IMAGE_DEFERRAL_VERSION),
    });
    const voiceVersion = serverVersion ? compareCodexVersions(serverVersion, CODEX_ACCOUNT_VOICE_SETTINGS_VERSION) : null;
    if (serverVersion && voiceVersion !== null && voiceVersion >= 0) {
      capabilities.enableAccountVoicePreferences(server, {
        maySupportLegacyVoice: serverVersion.startsWith(`${CODEX_ACCOUNT_VOICE_SETTINGS_VERSION}-`),
        supportsPreviewLanguage: supportsStable(CODEX_VOICE_PREVIEW_LANGUAGE_VERSION),
      });
    }
    server.sendNotification("initialized");

    // Background handler: captures notifications that arrive after turn completes
    // (e.g. thread/name/updated for auto-generated titles)
    server.setBackgroundHandler((method, params) => {
      realtime.handleNotification(method, params);
      if (method === "skills/changed") {
        emit(CHANNELS.providers.skillsUpdated, { providerId: PROVIDER_IDS.codex });
      }
      if (method === "thread/name/updated" || method === "thread/nameUpdated") {
        const p = params as Record<string, unknown> | undefined;
        const threadName = p?.threadName as string | undefined;
        const threadId = p?.threadId as string | undefined;
        if (threadName && threadId) {
          const runId =
            runCoordinator.findRunIdForThread(threadId);
          if (runId) {
            runsRepo.updateRun(runId, { title: threadName }, { generatedTitle: true }).catch((err) =>
              logError("Failed to update run title:", err),
            );
          }
        }
      }

      // Live rate-limit snapshot — push to the renderer so the Codex settings
      // panel (and any future indicator) refreshes immediately instead of
      // waiting for its 60s poll. Account-scoped, so it lives in the background
      // handler and fires regardless of run lifecycle.
      if (method === "account/rateLimits/updated") {
        const rl = (params as Record<string, unknown> | undefined)?.rateLimits as
          | Record<string, unknown>
          | undefined;
        broadcastRateLimits(PROVIDER_IDS.codex, mapRateLimitSnapshot(rl));
        // `model/list` is a catalog. The Codex adapter combines it with the
        // account snapshot, so a usage change also changes the effective list.
        emit(CHANNELS.providers.modelsUpdated, {
          providerId: PROVIDER_IDS.codex,
        });
      }

      if (
        method === "app/list/updated" ||
        method === "mcpServer/oauthLogin/completed" ||
        method === "mcpServer/startupStatus/updated"
      ) {
        const update: ProviderConnectorsUpdatedEvent = {
          providerId: PROVIDER_IDS.codex,
        };
        if (method === "mcpServer/oauthLogin/completed") {
          const completed = params as McpServerOauthLoginCompletedNotification;
          capabilities.connectorOAuthCompleted(server, completed);
          serverLifecycle.armIdle();
          update.oauthLogin = {
            serverName: completed.name,
            ...(completed.loginId ? { loginId: completed.loginId } : {}),
            success: completed.success,
            ...(completed.error ? { error: completed.error } : {}),
          };
        }
        emit(CHANNELS.providers.connectorsUpdated, update);
      }

      if (method === "thread/goal/updated" || method === "thread/goal/cleared") {
        goals.notification(server, method, params);
      }
    });

    logInfo("App-server initialized successfully");
    return server;
  }

  // Every read of an existing transport uses the same readiness rule.
  function getRunningServer(): CodexAppServer | null {
    return serverLifecycle.ready && appServer?.isRunning ? appServer : null;
  }

  function ensureServer(cwd?: string, verifiedVersion?: string): Promise<CodexAppServer> {
    return serverLifecycle.start((scope) => startServer(scope, cwd, verifiedVersion));
  }

  async function testCodexConnection(): Promise<CodexConnectionResult> {
    const steps: CodexConnectionResult["steps"] = [];
    const apiKey = config.apiKey;
    let step: CodexConnectionStep = "cli";
    try {
      const { stdout, stderr, code } = await runCodexCli(["--version"], 8_000);
      if (code === null && /\bENOENT\b/.test(stderr)) {
        throw new Error("The configured Codex executable was not found. Check its path or install the Codex CLI.");
      }
      if (code === null && /\b(?:EACCES|EPERM)\b/.test(stderr)) {
        throw new Error("The configured Codex executable could not be launched. Check its file permissions.");
      }
      const version = code === 0 ? parseCodexCliVersion(stdout) : null;
      if (!version) throw new Error("Could not read the Codex CLI version. Check that the configured executable runs.");
      if ((compareCodexVersions(version, CODEX_MIN_CLI_VERSION) ?? -1) < 0) {
        throw new Error("Codex CLI " + version + " is unsupported. Update to " + CODEX_MIN_CLI_VERSION + " or newer.");
      }
      steps.push({ step, status: "passed", detail: version });

      step = "appServer";
      const server = await ensureServer(undefined, version);
      if (!server.isRunning) throw new Error("The Codex App Server closed before it was ready.");
      steps.push({ step, status: "passed", detail: "App Server initialized." });

      step = "account";
      const account = await server.sendRequest("account/read", { refreshToken: false }, CONNECTION_CHECK_RPC_TIMEOUT_MS);
      if (typeof account?.requiresOpenaiAuth !== "boolean" ||
          (account.account !== null && typeof account.account?.type !== "string")) {
        throw new Error("The Codex App Server returned an invalid account response.");
      }
      if (!account.account && account.requiresOpenaiAuth) {
        throw new Error("Sign in to Codex, then test the connection again.");
      }
      steps.push({ step, status: "passed", detail: account.account
        ? "Account detected."
        : "The configured provider does not require OpenAI sign-in." });

      step = "models";
      const models = await server.sendRequest("model/list", { limit: 1 }, CONNECTION_CHECK_RPC_TIMEOUT_MS);
      if (!Array.isArray(models?.data)) throw new Error("The Codex App Server returned an invalid model catalog.");
      if (!models.data.some((model) => typeof model?.id === "string" && model.id.trim() && !model.hidden)) {
        throw new Error("Codex returned no selectable models.");
      }
      steps.push({ step, status: "passed", detail: "Model catalog available." });
    } catch (error) {
      steps.push({ step, status: "failed", detail: describeConnectionError(error, apiKey) });
    }
    return { steps };
  }

  async function findThreadIdForRun(runId: string): Promise<string | null> {
    return (
      runCoordinator.getSessionThread(runId) ??
      (await runsRepo.findRunById(runId))?.sessionId ??
      null
    );
  }

  async function resumeMcpThread(
    server: CodexAppServer,
    threadId: string,
    mateMcpServers?: readonly string[],
  ): Promise<void> {
    const pending = mcpThreadResumePromises.get(threadId);
    if (pending) return pending;

    const resume = (async () => {
      if (!mateMcpServers) {
        await server.sendRequest("thread/resume", { threadId, excludeTurns: true });
        return;
      }
      const { thread: { cwd } } = await server.sendRequest("thread/read", { threadId, includeTurns: false });
      const config = await codexMateMcpConfig(server, mateMcpServers, cwd);
      await resumeCodexThreadWithConfig(server, { threadId, excludeTurns: true, cwd, config });
      await assertCodexMateMcpScope(server, threadId, config);
    })();
    mcpThreadResumePromises.set(threadId, resume);
    try {
      await resume;
    } finally {
      if (mcpThreadResumePromises.get(threadId) === resume) {
        mcpThreadResumePromises.delete(threadId);
      }
    }
  }

  async function withLoadedMcpThread<Result>(
    threadId: string,
    operation: (server: CodexAppServer) => Promise<Result>,
    readWithoutThread?: (server: CodexAppServer) => Promise<Result>,
    mateMcpServers?: readonly string[],
    environmentId?: string,
  ): Promise<Result> {
    const server = await ensureServer();
    // A card saved by a newer CLI must not silently call a same-named
    // registration in another environment after a downgrade.
    if (environmentId && !serversWithMcpEnvironments.has(server)) {
      throw new Error("This app needs a Codex version that supports MCP environments.");
    }
    try {
      return await operation(server);
    } catch (error) {
      if (!isCodexMissingThreadError(error)) throw error;
      // A hosted app's resource can be read through its explicit account target.
      // This lets old cards reload when another Codex client owns the thread writer.
      if (readWithoutThread && !environmentId) return readWithoutThread(server);
      await resumeMcpThread(server, threadId, mateMcpServers);
      return operation(server);
    }
  }

  // ─────────────────────────────────────────────────────────────
  // WorkRunAdapter implementation
  // ─────────────────────────────────────────────────────────────

  return {
    createSession: usingServer(sessionAcquisition.createSession),
    resumeSession: usingServer(sessionAcquisition.resumeSession),
    compactSession: usingServer(sessionAcquisition.compactSession),
    forkSession: usingServer(sessionAcquisition.forkSession),
    forkIdleSession: usingServer(sessionAcquisition.forkIdleSession),
    reviewSession: usingServer(sessionAcquisition.reviewSession),
    startRealtime: usingServer(realtime.start),
    stopRealtime: usingServer(realtime.stop),
    abortNativeRun: usingServer((runId) => runCoordinator.abortNativeRun(getRunningServer(), runId)),

    steerRun: usingServer((request) => runCoordinator.steerRun(getRunningServer(), request)),
    suggestFollowUp: usingServer((threadId, turnId) => suggestFollowUp(getRunningServer(), threadId, turnId)),

    getInputStatus: usingServer(async (runId, clientUserMessageId, sessionId) => {
      const threadId = runCoordinator.getSessionThread(runId) ?? sessionId;
      if (!threadId || !clientUserMessageId) return { accepted: false };
      const server = await ensureServer();
      return getCodexInputStatus(server, threadId, clientUserMessageId, inputHistoryCapabilities.get(server));
    }),

    executePrompt: usingServer(async (
      sessionParam,
      _prompt,
      onEvent,
      signal,
    ): Promise<DriverOutcome> => {
      return runCoordinator.executeTurn(
        getRunningServer(),
        sessionParam as CodexRunSession,
        onEvent,
        signal,
      );
    }),

    cleanup: usingServer(async (sessionParam): Promise<void> => {
      const session = sessionParam as CodexRunSession;
      await runCoordinator.cleanupRun(
        getRunningServer(),
        session.runId,
      );
    }),

    async canResumeSession(runId: string): Promise<boolean> {
      if (runCoordinator.getSessionThread(runId)) return true;
      // DB fallback
      const run = await runsRepo.findRunById(runId);
      if (run?.sessionId) {
        runCoordinator.attachThread(runId, run.sessionId);
        return true;
      }
      return false;
    },

    archiveSession: usingServer(async (runId: string): Promise<void> => {
      await realtime.stopRun(runId);
      const threadId = await findThreadIdForRun(runId);
      if (!threadId) return;

      const server = await ensureServer();
      await server.sendRequest("thread/archive", { threadId });
      runCoordinator.deleteRun(runId);
    }),

    unarchiveSession: usingServer(async (runId: string): Promise<void> => {
      const threadId = await findThreadIdForRun(runId);
      if (!threadId) return;

      const server = await ensureServer();
      await server.sendRequest("thread/unarchive", { threadId });
      runCoordinator.attachThread(runId, threadId);
    }),

    detachSession: runCoordinator.deleteRun,

    deleteSession: usingServer(async (runId: string): Promise<void> => {
      await realtime.stopRun(runId);
      const threadId = await findThreadIdForRun(runId);
      if (threadId) {
        const server = await ensureServer();
        await server.sendRequest("thread/delete", { threadId });
      }
      runCoordinator.deleteRun(runId);
    }),

    listMcpAppEntrypoints: usingServer(capabilities.listMcpAppEntrypoints),
    openMcpAppSession: usingServer(mcpApps.open),
    callMcpAppSessionTool: usingServer(mcpApps.callTool),
    closeMcpAppSession: usingServer(mcpApps.close),
    readMobileHomeCards: usingServer((current, sources, mode) => readCodexHomeCards(ensureServer, capabilities.readHomeCardTargets, current, sources, mode)),
    listHomeCardSources: usingServer(async () => {
      const sources = await capabilities.readHomeCardTargets();
      return [...sources.values()].map(({ id, name }) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
    }),
    generateHomeCardImage(subject, model, signal) {
      const binary = findCodexBinary();
      return generateCodexHomeCardImage(binary, { ...process.env, ...buildCodexEnv(binary) }, model, subject, signal);
    },

    readMcpAppResource: usingServer(async (request) => {
      const selection = request.mateMcpServers;
      const threadId = await findThreadIdForRun(request.runId);
      if (!threadId) {
        throw new Error(`No Codex thread found for run ${request.runId}`);
      }
      const cliVersion = await getCodexVersion();
      const targetVersionComparison = cliVersion
        ? compareCodexVersions(cliVersion, "0.157.1")
        : null;
      const target = !selection && targetVersionComparison !== null && targetVersionComparison >= 0
        ? codexMcpResourceTarget(request)
        : undefined;
      const params: CodexAppServerParams<"mcpServer/resource/read"> = {
        threadId,
        server: request.server,
        ...(request.environmentId ? { environmentId: request.environmentId } : {}),
        uri: request.uri,
        ...(request.originCallId
          ? { originCallId: request.originCallId }
          : {}),
        ...(!selection && request.connectorId
          ? { connectorId: request.connectorId }
          : {}),
        ...(target ? { target } : {}),
      };
      return withLoadedMcpThread(
        threadId,
        (server) => server.sendRequest("mcpServer/resource/read", params),
        target
          ? (server) => server.sendRequest("mcpServer/resource/read", {
              server: request.server,
              uri: request.uri,
              connectorId: request.connectorId,
              target,
            })
          : undefined,
        selection, request.environmentId,
      );
    }),

    callMcpAppTool: usingServer(async (request) => {
      const threadId = await findThreadIdForRun(request.runId);
      if (!threadId) {
        throw new Error(`No Codex thread found for run ${request.runId}`);
      }
      const params: CodexAppServerParams<"mcpServer/tool/call"> = {
        threadId,
        server: request.server,
        ...(request.environmentId ? { environmentId: request.environmentId } : {}),
        tool: request.tool,
        ...(request.arguments !== undefined
          ? {
              arguments: request.arguments as CodexAppServerParams<"mcpServer/tool/call">["arguments"],
            }
          : {}),
        ...(request.meta !== undefined
          ? {
              _meta: request.meta as CodexAppServerParams<"mcpServer/tool/call">["_meta"],
            }
          : {}),
      };
      return withLoadedMcpThread(threadId, (server) =>
        server.sendRequest("mcpServer/tool/call", params, 60_000),
        undefined, request.mateMcpServers, request.environmentId,
      );
    }),

    // Settings writes land here instead of rebuilding the driver: a second
    // instance would spawn a second `codex app-server`, and the first still
    // holds the writer lock on every thread it opened, so the next
    // `thread/resume` fails with "already has an active writer".
    updateConfig(next) {
      if (config.binary !== (next as CodexAdapterConfig).binary) {
        codexVersionPromise = null;
        codexCompatibilityPromise = null;
      }
      adoptConfig(config, next as CodexAdapterConfig);
    },

    invalidateCatalogs() {
      catalogDefault = null;
      capabilities.invalidateCatalogs();
    },

    async shutdown(): Promise<void> {
      serverLifecycle.suspendIdle();
      realtime.serverClosed();
      const closingTurns = runCoordinator.shutdown();
      capabilities.shutdown();
      goals.shutdown();
      mcpApps.clear();

      // The adapter aborts live turns before calling shutdown. Keep the transport
      // available for their bounded interrupt acknowledgements.
      try { await closingTurns; }
      finally { await serverLifecycle.close(); }

      logInfo("Shutdown complete");
    },

    listModels: usingServer(capabilities.listModels),
    listRealtimeVoices: usingServer(capabilities.listRealtimeVoices),
    selectRealtimeVoice: usingServer(capabilities.selectRealtimeVoice),

    getAccountInfo: usingServer(capabilities.getAccountInfo),
    testCodexConnection: usingServer(testCodexConnection),

    async updateCli(): Promise<CliUpdateResult> {
      const { stdout, stderr, code } = await runCodexCli(["update"], 120000);
      // The binary may have changed — drop the cached version/compatibility
      // probes so the next health check (and version gate) re-reads it.
      codexVersionPromise = null;
      codexCompatibilityPromise = null;
      return { success: code === 0, output: `${stdout}${stderr}`.trim() };
    },

    getRateLimits: usingServer((mode) => capabilities.getRateLimits(mode, serverLifecycle.canWakeFromIdle)),
    getCodexPermissions: usingServer(capabilities.getCodexPermissions),
    listCodexHooks: usingServer(capabilities.listCodexHooks),
    setCodexHookEnabled: usingServer(capabilities.setCodexHookEnabled),
    getCodexMemorySettings: usingServer(capabilities.getCodexMemorySettings),
    setCodexMemorySetting: usingServer(capabilities.setCodexMemorySetting),
    resetCodexMemories: usingServer(capabilities.resetCodexMemories),

    consumeRateLimitResetCredit: usingServer(capabilities.consumeRateLimitResetCredit),

    setGoal: usingServer(goals.set),
    getGoal: usingServer((runId) => goals.get(runId, serverLifecycle.canWakeFromIdle)),
    clearGoal: usingServer(goals.clear),

    listSkills: usingServer(capabilities.listSkills),

    async generateTitle(goal: string, context?: WorkRunContextItem[], signal?: AbortSignal): Promise<string> {
      signal?.throwIfAborted();
      try {
        const binaryPath = findCodexBinary();

        let contextSnippet = "";
        if (context && context.length > 0) {
          contextSnippet = context
            .map((ctx) => {
              const header = ctx.ref ? `[${ctx.kind}: ${ctx.ref}]` : `[${ctx.kind}]`;
              return `${header} ${(ctx.content || "").substring(0, 200)}`;
            })
            .join("\n")
            .substring(0, 500);
        }

        const titlePrompt = [
          "Generate a concise title (2-5 words) that summarizes what the user wants.",
          "Rules:",
          "- Reply with ONLY the title text, nothing else",
          "- Use title case: capitalize the first letter of each word, e.g. \"Fix Login Redirect\", \"Add Dark Mode\", \"Hello Greeting\"",
          "- Do NOT use generic descriptions of the request type, e.g. NOT \"Title Generation\"",
          "- No quotes, no punctuation at the end, no prefixes",
          "",
          `User message: ${goal}`,
          contextSnippet ? `\nContext:\n${contextSnippet}` : "",
        ].filter(Boolean).join("\n");

        const titleText = await new Promise<string>((resolve, reject) => {
          const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mains-codex-title-"));
          const outputPath = path.join(tmpDir, "title.txt");
          let settled = false;
          let stdout = "";
          let stderr = "";

          const cleanup = () => {
            try {
              fs.rmSync(tmpDir, { recursive: true, force: true });
            } catch {
              // Ignore temp cleanup failures.
            }
          };

          const env: Record<string, string | undefined> = {
            ...process.env,
            HOME: os.homedir(),
            PATH: providerProcessPath(binaryPath),
          };
          if (config.apiKey) {
            env.OPENAI_API_KEY = config.apiKey;
          } else if (process.env.OPENAI_API_KEY) {
            env.OPENAI_API_KEY = process.env.OPENAI_API_KEY;
          } else if (process.env.CODEX_API_KEY) {
            env.CODEX_API_KEY = process.env.CODEX_API_KEY;
          }

          const args = [
            "exec",
            "--ephemeral",
            "--skip-git-repo-check",
            "--ignore-rules",
            "--sandbox", "read-only",
            "--color", "never",
            "--output-last-message", outputPath,
            "--model", titleGenerationModel,
            // ~/.codex/config.toml leaks into ephemeral execs: a user-level
            // reasoning effort can be unsupported by the title model (400),
            // and configured MCP servers stall/spam a one-shot run.
            "--ignore-user-config",
            "-c", "model_reasoning_effort=medium",
            "-",
          ];

          const child = spawn(binaryPath, args, {
            cwd: os.homedir(),
            env,
            stdio: ["pipe", "pipe", "pipe"],
          });

          const stop = () => { killProviderProcess(child); };
          signal?.addEventListener("abort", stop, { once: true });
          const timer = setTimeout(() => {
            try { stop(); } catch { /* already exited */ }
            finish(() => {
              cleanup();
              reject(new Error("Codex title generation timed out"));
            });
          }, 15000);

          function finish(fn: () => void) {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            signal?.removeEventListener("abort", stop);
            fn();
          }

          child.stdout?.on("data", (d: Buffer) => { stdout += d.toString(); });
          child.stderr?.on("data", (d: Buffer) => { stderr += d.toString(); });
          child.on("error", (err) => {
            finish(() => {
              cleanup();
              reject(err);
            });
          });
          child.on("close", (code) => {
            finish(() => {
              try {
                const output = fs.existsSync(outputPath)
                  ? fs.readFileSync(outputPath, "utf-8").trim()
                  : stdout.trim();
                cleanup();
                if (code === 0 && output) {
                  resolve(output);
                } else {
                  reject(new Error(stderr.trim() || `Exit code ${code}`));
                }
              } catch (err) {
                cleanup();
                reject(err);
              }
            });
          });

          child.stdin?.end(titlePrompt);
        });

        const title = titleText
          .split("\n")[0]
          .trim()
          .replace(/^(title:\s*)/i, "")
          .replace(/^["'`]|["'`]$/g, "")
          .replace(/[.!?]$/, "")
          .trim();

        if (!title) throw new Error("Empty title generated");

        return title.slice(0, 50);
      } catch (err) {
        signal?.throwIfAborted();
        logWarn("Title generation failed, using fallback:", err);
        return goal.slice(0, 50);
      }
    },

    async generateText(
      prompt: string,
      opts?: { system?: string; model?: string; effort?: string; signal?: AbortSignal; isolated?: boolean },
    ): Promise<string> {
      if (opts?.signal?.aborted) throw new Error("Text generation canceled");
      const binaryPath = findCodexBinary();
      const fullPrompt = opts?.system
        ? `${opts.system}\n\n${prompt}`
        : prompt;

      return await new Promise<string>((resolve, reject) => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mains-codex-gen-"));
        const outputPath = path.join(tmpDir, "out.txt");
        let settled = false;
        let stdout = "";
        let stderr = "";

        const cleanup = () => {
          try {
            fs.rmSync(tmpDir, { recursive: true, force: true });
          } catch {
            // Ignore temp cleanup failures.
          }
        };

        const env: Record<string, string | undefined> = {
          ...process.env,
          HOME: os.homedir(),
          PATH: providerProcessPath(binaryPath),
        };
        if (config.apiKey) {
          env.OPENAI_API_KEY = config.apiKey;
        } else if (process.env.OPENAI_API_KEY) {
          env.OPENAI_API_KEY = process.env.OPENAI_API_KEY;
        } else if (process.env.CODEX_API_KEY) {
          env.CODEX_API_KEY = process.env.CODEX_API_KEY;
        }

        const args = [
          "exec",
          "--ephemeral",
          "--skip-git-repo-check",
          "--ignore-rules",
          "--sandbox", "read-only",
          "--color", "never",
          "--output-last-message", outputPath,
          "--model", opts?.model ?? titleGenerationModel,
          // Same overrides as title generation — see comment there.
          "--ignore-user-config",
          "-c", `model_reasoning_effort=${JSON.stringify(opts?.effort || "medium")}`,
          ...(opts?.isolated ? isolatedCodexConfig() : []),
          "-",
        ];

        const child = spawn(binaryPath, args, {
          cwd: opts?.isolated ? tmpDir : os.homedir(),
          env,
          stdio: ["pipe", "pipe", "pipe"],
        });

        const timer = setTimeout(() => {
          try { killProviderProcess(child); } catch { /* already exited */ }
          finish(() => {
            cleanup();
            reject(new Error("Codex text generation timed out"));
          });
        }, 30000);

        function finish(fn: () => void) {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          opts?.signal?.removeEventListener("abort", cancel);
          fn();
        }

        function cancel() {
          try { killProviderProcess(child); } catch { /* already exited */ }
          finish(() => { cleanup(); reject(new Error("Text generation canceled")); });
        }
        opts?.signal?.addEventListener("abort", cancel, { once: true });
        if (opts?.signal?.aborted) cancel();
        child.stdout?.on("data", (d: Buffer) => { stdout += d.toString(); });
        child.stderr?.on("data", (d: Buffer) => { stderr += d.toString(); });
        child.on("error", (err) => {
          finish(() => {
            cleanup();
            reject(err);
          });
        });
        child.on("close", (code) => {
          finish(() => {
            try {
              const output = fs.existsSync(outputPath)
                ? fs.readFileSync(outputPath, "utf-8").trim()
                : stdout.trim();
              cleanup();
              if (code === 0 && output) {
                resolve(output);
              } else {
                reject(Object.assign(new Error(stderr.trim() || `Exit code ${code}`), { cause: code }));
              }
            } catch (err) {
              cleanup();
              reject(err);
            }
          });
        });

        child.stdin?.end(fullPrompt);
      });
    },

    listPlugins: usingServer(capabilities.listPlugins),
    listInstalledPlugins: usingServer((workspacePath) => capabilities.listInstalledPlugins(false, workspacePath)),
    readPlugin: usingServer(capabilities.readPlugin),
    installPlugin: usingServer(capabilities.installPlugin),
    uninstallPlugin: usingServer(capabilities.uninstallPlugin),
    setPluginEnabled: usingServer(capabilities.setPluginEnabled),
    listConnectors: usingServer(capabilities.listConnectors),
    listMateMcpServers: usingServer(async () => Object.keys(await readCodexMateMcpServers(await ensureServer()))),
    listMateIntegrations: usingServer(async () => (await readCodexMatePlugins(await ensureServer(), capabilities)).plugins.map(plugin => plugin.option)),
    listMatePluginSkills: usingServer(ids => readCodexMatePluginSkills(capabilities, ids)),
    startConnectorOAuth: usingServer(capabilities.startConnectorOAuth),
  };
}
