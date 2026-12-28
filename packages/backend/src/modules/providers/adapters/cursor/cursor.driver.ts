import { CursorAcpError, CursorAcpServer } from "./cursor-acp";
import { trackCursorContextUsage } from "./cursor-context-usage";
import { captureCursorImage } from "./cursor-images";
import { requestGrokQuestionAnswers } from "./cursor-questions";
import { createCursorLifecycle, CursorCanceledError, type CursorRunOwner, type CursorPromptOwner } from "./cursor-lifecycle";
import { readCursorUsage } from "./cursor-usage";
import { providerProcessPath, providerLoginCommand } from "../../providers.utils";
// ─────────────────────────────────────────────────────────────
// Cursor ProviderDriver
//
// SDK-specific seam for Cursor. Speaks ACP (JSON-RPC 2.0 over stdio) to a
// `cursor agent acp` subprocess. Wrapped by `createWorkRunAdapter()` in
// work-run-core.ts to expose the WorkRunAdapter interface.
//
// What this file owns:
//   - ACP initialization and session protocol semantics.
//   - Event/permission mapping for owned prompts and Mains MCP bridges.
// Native transport lives in cursor-acp.ts; runtime, bridge and prompt ownership
// transitions live in cursor-lifecycle.ts.
//   - Per-run streaming buffers (on the Session object).
//   - ACP session/update → WorkRunEvent mapping (mapNotification, normalizeToolCall).
//   - Server-request handlers for permission approval & cursor extensions.
//   - SDK-shape concerns: session/new, session/load, session/prompt, session/cancel, model/list.
//
// What lives in Core:
//   - runId → session map for abort dispatch
//   - status emission, artifact collection, sessionId persistence
//   - cleanup ordering, cancelPendingRequests
// ─────────────────────────────────────────────────────────────

import { spawnProvider as spawn } from "../provider-process";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import { randomUUID } from "node:crypto";
import { CHANNELS } from "@mains/contracts/channels";
import { PROVIDER_IDS } from "@mains/contracts/provider-ids";
import { emit } from "../../../../ipc-kit";
import { getBackendRuntime } from "../../../../runtime/backend-runtime";
import { createAsyncResourceLifecycle } from "../../../../runtime/async-resource-lifecycle";
import { findCursorBinaryPath } from "../../providers.utils";
import type {
  AcquiredSession,
  CliUpdateResult,
  AccountInfo,
  CommandInfo,
  CursorAdapterConfig,
  DriverOutcome,
  ModelInfo,
  ProviderDriver,
  RateLimitInfo,
  WorkRunContinueRequest,
  WorkRunEvent,
  WorkRunEventHandler,
  WorkRunForkRequest,
  WorkRunPlanStep,
  WorkRunRequest,
} from "../../../../../shared/adapter.types";
import { cancelPendingRequest, requestToolApproval } from "../../../runs/user-input-broker";
import { saveNativeTitle } from "../../../runs/native-title";
import { managedRunDir } from "../../../runs/run-execution";
import { runsRepo } from "../../../runs/runs.repo";
import {
  adoptConfig,
  createLogger,
  appendPromptSections,
  attachmentPromptParts,
  formatContextSection,
  resolveCatalogDefaultId,
} from "../adapter.shared";
import { generateAcpText, textEffortLevel } from "../acp/acp-text-generation";
import { MainsMcpStdioServer } from "../mains-mcp-server";
import { CURSOR_CLOSED_ITERABLE_DIAGNOSTIC, CursorMessageStream } from "./cursor-message-stream";
import type { ModeId } from "@mains/contracts/modes";
import { AUTOMATIC_TEXT_MODELS } from "@mains/contracts/text-generation";
import type { MainsToolContext } from "../mains-tools.core";

// ─────────────────────────────────────────────────────────────
// Per-run session state (handed back to Core as the opaque `session`)
// ─────────────────────────────────────────────────────────────

interface CursorToolCall {
  title?: string;
  kind?: string;
  rawInput?: Record<string, unknown>;
  locations?: Array<{ path?: string; line?: number }>;
  content?: Array<Record<string, unknown>>;
  rawOutput?: unknown;
}

interface CursorSession {
  runId: string;
  sessionId: string;
  cwd: string;
  agentMessage: CursorMessageStream;
  agentMessageIndex: number;
  agentMessageStreamId: string;
  mcpServer: MainsMcpStdioServer;
  owner: CursorRunOwner<CursorAcpServer>;
  /** Streamed ephemerally, never persisted. */
  agentThoughtBuffer: string;
  /**
   * ACP `tool_call_update` notifications are deltas — only changed fields
   * are present (per spec: "All fields except toolCallId are optional in
   * updates"). Cursor streams arguments in status-less updates after opening
   * an empty card. Retain every delta until the terminal event arrives.
   */
  toolCallCache: Map<string, CursorToolCall>;
  /**
   * Tool call IDs we deliberately skipped (e.g. cursor extension TODOs,
   * create_plan, MCP). Their `tool_call_update` deltas must also be skipped,
   * even when title/kind aren't re-sent and we can't pattern-match again.
   */
  skippedToolCallIds: Set<string>;
}

interface CursorForkParams {
  sourceSessionId: string;
  sourceCwd: string;
  newCwd: string;
}

const GROK_COMMAND_APPROVAL_FIELDS = new Set([
  "variant", "command", "description", "is_background", "cwd", "resolvedWorkingDirectory",
]);

function grokCommandApprovalScope(cs: CursorSession, toolCall: Record<string, unknown> | undefined) {
  const input = toolCall?.rawInput as Record<string, unknown> | undefined;
  const metadata = toolCall?._meta as Record<string, unknown> | undefined;
  const requester = metadata?.["x.ai/requestingSessionId"];
  // This scope covers direct, foreground Bash requests with visible execution arguments.
  if (toolCall?.kind !== "execute" || input?.variant !== "Bash" ||
      (requester !== undefined && requester !== cs.sessionId) ||
      (input.is_background !== undefined && input.is_background !== false) ||
      Object.keys(input).some((key) => !GROK_COMMAND_APPROVAL_FIELDS.has(key))) return;
  const { command, cwd, resolvedWorkingDirectory } = input;
  if (cwd != null && resolvedWorkingDirectory != null && cwd !== resolvedWorkingDirectory) return;
  const directory = cwd ?? resolvedWorkingDirectory ?? cs.cwd;
  if (typeof command !== "string" || !command.trim() ||
      typeof directory !== "string" || !path.isAbsolute(directory)) return;
  return { directory, key: JSON.stringify([cs.sessionId, cs.cwd, directory, command]) };
}

const { info: logInfo, error: logError, warn: logWarn } = createLogger("[CursorDriver]");

// ─────────────────────────────────────────────────────────────
// ACP server process manager
// ─────────────────────────────────────────────────────────────


export type CursorEffortLevel = "low" | "medium" | "high" | "xhigh" | "max";

/** A single ACP session config option (select/boolean tunable). */
export interface CursorConfigOption {
  id: string;
  name?: string;
  category?: string;
  type?: string;
  currentValue?: unknown;
  options?: Array<
    | { value?: string; name?: string; label?: string }
    | { options?: Array<{ value?: string; name?: string; label?: string }> }
  >;
}

interface CursorSelectChoice {
  value: string;
  name: string;
}

/** The user's tunable selections, resolved from per-run snapshot + provider config. */
export interface CursorSelection {
  effort?: string;
  fastMode?: boolean;
  thinking?: boolean;
}

/** Flatten a `select` config option's (possibly grouped) choices to `{value, name}`. */
export function flattenCursorSelectOptions(
  option: CursorConfigOption | undefined,
): CursorSelectChoice[] {
  if (!option || option.type !== "select" || !Array.isArray(option.options)) return [];
  const out: CursorSelectChoice[] = [];
  for (const entry of option.options) {
    if (!entry || typeof entry !== "object") continue;
    if ("value" in entry && typeof entry.value === "string") {
      const name = entry.name ?? entry.label ?? entry.value;
      out.push({ value: entry.value.trim(), name: name.trim() });
      continue;
    }
    if ("options" in entry && Array.isArray(entry.options)) {
      for (const nested of entry.options) {
        if (nested && typeof nested === "object" && typeof nested.value === "string") {
          const name = nested.name ?? nested.label ?? nested.value;
          out.push({ value: nested.value.trim(), name: name.trim() });
        }
      }
    }
  }
  return out;
}

/** Normalize a cursor reasoning token to mains' canonical effort vocabulary. */
export function normalizeCursorReasoning(value: unknown): CursorEffortLevel | undefined {
  const n = typeof value === "string" ? value.trim().toLowerCase() : "";
  switch (n) {
    case "low":
    case "medium":
    case "high":
    case "max":
      return n;
    case "xhigh":
    case "extra-high":
    case "extra high":
      return "xhigh";
    default:
      return undefined;
  }
}

function configOptionCategory(o: CursorConfigOption): string {
  return (o.category ?? "").trim().toLowerCase();
}

function idOrNameMatches(o: CursorConfigOption, ...keywords: string[]): boolean {
  const id = o.id.trim().toLowerCase();
  const name = (o.name ?? "").trim().toLowerCase();
  return keywords.some((k) => id === k || name === k || name.includes(k));
}

export function findCursorModelOption(
  opts: CursorConfigOption[],
): CursorConfigOption | undefined {
  return opts.find((o) => o.category === "model");
}

export function findCursorEffortOption(
  opts: CursorConfigOption[],
): CursorConfigOption | undefined {
  const candidates = opts.filter(
    (o) => o.type === "select" && idOrNameMatches(o, "effort", "reasoning"),
  );
  return (
    candidates.find((o) => configOptionCategory(o) === "model_option") ??
    candidates.find((o) => o.id.trim().toLowerCase() === "effort") ??
    candidates.find((o) => configOptionCategory(o) === "thought_level") ??
    candidates[0]
  );
}

export function findCursorFastOption(
  opts: CursorConfigOption[],
): CursorConfigOption | undefined {
  return opts.find(
    (o) =>
      o.category === "model_config" &&
      (o.id.trim().toLowerCase() === "fast" ||
        (o.name ?? "").trim().toLowerCase() === "fast" ||
        (o.name ?? "").trim().toLowerCase().includes("fast mode")),
  );
}

export function findCursorThinkingOption(
  opts: CursorConfigOption[],
): CursorConfigOption | undefined {
  return opts.find(
    (o) =>
      o.category === "model_config" &&
      (o.id.trim().toLowerCase() === "thinking" ||
        (o.name ?? "").trim().toLowerCase().includes("thinking")),
  );
}

/** Distinct, normalized effort levels advertised by a config-option set (UI order preserved). */
export function extractCursorEffortLevels(
  opts: CursorConfigOption[] | undefined,
): CursorEffortLevel[] {
  if (!opts || opts.length === 0) return [];
  const opt = findCursorEffortOption(opts);
  if (!opt) return [];
  const seen = new Set<CursorEffortLevel>();
  const out: CursorEffortLevel[] = [];
  for (const c of flattenCursorSelectOptions(opt)) {
    const lvl = normalizeCursorReasoning(c.value) ?? normalizeCursorReasoning(c.name);
    if (lvl && !seen.has(lvl)) {
      seen.add(lvl);
      out.push(lvl);
    }
  }
  return out;
}

/** Resolve the advertised `select` value for a requested effort level (or undefined). */
export function resolveCursorEffortValue(
  opt: CursorConfigOption,
  requested: CursorEffortLevel,
): string | undefined {
  return flattenCursorSelectOptions(opt).find(
    (c) =>
      normalizeCursorReasoning(c.value) === requested ||
      normalizeCursorReasoning(c.name) === requested,
  )?.value;
}

/** Resolve the advertised value (select or native boolean) for a requested toggle. */
export function resolveCursorBooleanValue(
  opt: CursorConfigOption,
  requested: boolean,
): string | boolean | undefined {
  if (opt.type === "boolean") return requested;
  return flattenCursorSelectOptions(opt).find(
    (c) => c.value.trim().toLowerCase() === String(requested),
  )?.value;
}


export function splitCursorModelSpec(model: string | null | undefined): {
  baseId: string | undefined;
  fast?: boolean;
} {
  const trimmed = typeof model === "string" ? model.trim() : "";
  if (!trimmed) return { baseId: undefined };
  const bracket = trimmed.indexOf("[");
  if (bracket < 0) return { baseId: trimmed };
  const baseId = trimmed.slice(0, bracket).trim() || undefined;
  const suffix = trimmed.slice(bracket).toLowerCase();
  if (/\bfast\s*=\s*true\b/.test(suffix)) return { baseId, fast: true };
  if (/\bfast\s*=\s*false\b/.test(suffix)) return { baseId, fast: false };
  return { baseId };
}

/**
 * Per-model capabilities mined from that model's `configOptions`.
 *
 * IMPORTANT: cursor-agent only exposes the *active* model's effort/fast options,
 * and effort availability is genuinely per-model (e.g. `composer-2.5` exposes
 * `fast` but no reasoning effort; `claude-opus-4-8` exposes `effort`
 * low/medium/high/xhigh/max; `gpt-5.5` exposes `reasoning` none/low/…/extra-high).
 * So caps must be discovered by selecting each model — they cannot be inferred
 * from a single response. This is the cache value the background probe fills.
 */
export interface CursorModelCaps {
  effortLevels: CursorEffortLevel[];
  hasFast: boolean;
}

/** Mine a single model's capabilities from its (post-selection) config options. */
export function extractCursorModelCaps(
  configOptions: CursorConfigOption[] | undefined,
): CursorModelCaps {
  return {
    effortLevels: extractCursorEffortLevels(configOptions),
    hasFast: configOptions ? !!findCursorFastOption(configOptions) : false,
  };
}

/** Build a `ModelInfo` from a model id/name and its discovered capabilities. */
export function buildCursorModelInfo(
  id: string,
  displayName: string,
  isDefault: boolean,
  caps: CursorModelCaps | undefined,
): ModelInfo {
  const effortLevels = caps?.effortLevels ?? [];
  return {
    id,
    displayName: displayName || id,
    isDefault,
    ...(effortLevels.length > 0
      ? { supportsEffort: true, supportedEffortLevels: effortLevels }
      : {}),
    ...(caps?.hasFast ? { supportsFastMode: true } : {}),
  };
}

/** Merge per-run snapshot overrides over provider config into a resolved selection. */
export function resolveCursorSelection(
  overrides: Record<string, unknown>,
  config: Pick<CursorAdapterConfig, "effortLevel" | "fastMode" | "thinking">,
): CursorSelection {
  const effort =
    typeof overrides.effortLevel === "string" ? overrides.effortLevel || undefined :
      (typeof overrides.reasoning === "string" && overrides.reasoning) || config.effortLevel || undefined;
  const fastMode =
    typeof overrides.fastMode === "boolean"
      ? overrides.fastMode
      : typeof config.fastMode === "boolean"
        ? config.fastMode
        : undefined;
  const thinking =
    typeof overrides.thinking === "boolean"
      ? overrides.thinking
      : typeof overrides.thinkingMode === "boolean"
        ? overrides.thinkingMode
        : typeof config.thinking === "boolean"
          ? config.thinking
          : undefined;
  return { effort, fastMode, thinking };
}

interface CursorModeRequestSender {
  sendRequest(method: string, params?: unknown): Promise<unknown>;
}

/**
 * Apply the requested ACP session mode even when it is Cursor's default
 * "agent" mode. ACP sessions may retain a previous "plan" mode across resume,
 * so omitting the default is not equivalent to resetting the session.
 */
export async function applyCursorSessionMode(
  server: CursorModeRequestSender,
  sessionId: string,
  mode: string | undefined,
): Promise<boolean> {
  if (!mode) return false;
  await server.sendRequest("session/set_mode", {
    sessionId,
    modeId: mode,
  });
  return true;
}

// ─────────────────────────────────────────────────────────────
// Driver factory
// ─────────────────────────────────────────────────────────────

export function createCursorDriver(config: CursorAdapterConfig): ProviderDriver {
  const grokCommandApprovals = new Map<string, Set<string>>();
  const lifecycle = createCursorLifecycle({
    create: () => new CursorAcpServer(), initialize: initializeServer, ready: wireServer,
    retired: () => {
      catalogGeneration++;
      commandCacheByCwd.clear();
      grokCommandApprovals.clear();
    },
  });

  const grokServers = new WeakSet<CursorAcpServer>();
  const noSessionInfo = new WeakSet<CursorAcpServer>();

  // Cross-run memos
  const sessionIdMap = new Map<string, string>(); // runId → cursor sessionId

  function rememberSession(runId: string, sessionId: string): void {
    if (sessionIdMap.get(runId) !== sessionId) grokCommandApprovals.delete(runId);
    sessionIdMap.set(runId, sessionId);
  }

  function forgetSession(runId: string): void {
    sessionIdMap.delete(runId);
    grokCommandApprovals.delete(runId);
  }

  // Per-model capability cache (modelId → caps). Effort/fast are per-model and
  // cost a ~1.5s round-trip each to discover, so we cache them, persist across
  // launches, and fill them in the background. `capsAttempted` prevents
  // re-probing models that failed/returned nothing within a single session.
  const modelCapsCache = new Map<string, CursorModelCaps>();
  const capsAttempted = new Set<string>();
  let capsCacheLoaded = false;
  let enrichmentInFlight = false;
  const CAPS_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

  // Slash commands, cached per cwd. Cursor streams them via the
  // `available_commands_update` notification (not in the session/new response).
  const commandCacheByCwd = new Map<string, CommandInfo[]>();
  let catalogGeneration = 0;

  const quota = createAsyncResourceLifecycle<RateLimitInfo | null>({
    ttlMs: 90_000,
    retryMs: 1_000,
    async load(_key, { signal }) {
      const binary = config.binary || findCursorBinaryPath();
      if (!binary) return null;
      return readCursorUsage(binary, { ...process.env, ...buildAcpEnv(binary) }, signal);
    },
  });

  function findCursorBinary(): string {
    if (config.binary) return config.binary;
    const resolved = findCursorBinaryPath();
    if (resolved) return resolved;
    throw new Error(
      (process.platform === "win32"
        ? "Cursor Agent CLI not found. Install it from https://cursor.com/docs/cli/installation and restart Mains.\n"
        : "Cursor Agent CLI not found. Install it with: curl https://cursor.com/install -fsS | bash\n") +
        "Or set config.binary to the full path of the `agent` executable.",
    );
  }

  /**
   * Each run owns a bridge passed directly in ACP's mcpServers configuration.
   * Starting another run must not replace a live run's tool dispatch context.
   */
  async function acquireCursorSession(
    ctx: MainsToolContext,
    mode: ModeId | undefined,
    acquire: (bridge: MainsMcpStdioServer, server: CursorAcpServer, owner: CursorRunOwner<CursorAcpServer>) => Promise<AcquiredSession>,
  ): Promise<AcquiredSession> {
    const runId = ctx.runId;
    if (!runId) throw new Error("Cursor MCP bridge requires a run id");
    return lifecycle.acquire(runId, () => new MainsMcpStdioServer(ctx, mode), acquire);
  }

  function buildAcpEnv(binaryPath: string): Record<string, string> {
    const env: Record<string, string> = {};
    env.HOME = os.homedir();

    env.PATH = providerProcessPath(binaryPath);

    if (config.apiKey) {
      env.CURSOR_API_KEY = config.apiKey;
    } else if (process.env.CURSOR_API_KEY) {
      env.CURSOR_API_KEY = process.env.CURSOR_API_KEY;
    }
    return env;
  }

  /**
   * Initialize a shared or probe transport under its lifecycle owner. Every
   * awaited handshake step checks that shutdown has not retired the owner.
   */
  async function initializeServer(server: CursorAcpServer, check: () => void): Promise<void> {
    const binaryPath = findCursorBinary();
    await server.start(binaryPath, buildAcpEnv(binaryPath));
    check();

    // ACP handshake
    const initResult = (await server.sendRequest("initialize", {
      protocolVersion: 1,
      clientInfo: { name: "mains", title: "Mains Desktop", version: "1.0.0" },
      clientCapabilities: {
        // Opt into the parameterized model picker so `session/new` and
        // `session/set_config_option` return a `configOptions` array (model +
        // reasoning effort + fast/thinking tunables). Drives effort discovery
        // in listModels and effort application in configureSession.
        _meta: { parameterizedModelPicker: true },
        cursorExtensions: {
          askQuestion: true,
          createPlan: true,
          updateTodos: true,
          task: true,
          generateImage: true,
        },
      },
    })) as Record<string, unknown>;
    check();
    server.sendNotification("initialized");
    // Only this CLI generation has `agent sessions delete`. An older one would
    // read those words as a prompt.
    const vendor = (initResult?.agentCapabilities as { _meta?: Record<string, unknown> } | undefined)?._meta;
    if (vendor && Object.keys(vendor).some((key) => key.startsWith("x.ai/"))) grokServers.add(server);

    const authMethods = initResult?.authMethods as Array<{ id: string }> | undefined;
    if (authMethods && authMethods.length > 0) {
      const methodId = authMethods[0].id;
      await server.sendRequest("authenticate", { methodId });
    }
    check();
  }

  function wireServer(server: CursorAcpServer): void {
    const ownerFor = (method: string, params: unknown) => {
      const call = params as { sessionId?: unknown; toolCallId?: unknown } | null;
      return lifecycle.ownerFor(server, call?.sessionId, method === "cursor/generate_image" ? call?.toolCallId : undefined);
    };
    server.setNotificationHandler((method, params) => ownerFor(method, params)?.onNotification(method, params));
    server.setServerRequestHandler((id, method, params) => {
      const owner = ownerFor(method, params);
      // Some Cursor builds send this fire-and-forget extension via extMethod,
      // which still needs a JSON-RPC acknowledgement. Both forms share the
      // owning prompt's ordered projection and finalization barrier.
      if (owner && method === "cursor/generate_image") {
        owner.onNotification(method, params);
        server.respondToRequest(id, {});
      } else if (owner) owner.onRequest(id, method, params);
      else server.respondToRequestError(id, -32000, "No active Cursor session for this request");
    });

    logInfo("ACP server initialized and authenticated");
  }

  // ─────────────────────────────────────────────────────────────
  // Model capability discovery (background, isolated process)
  // ─────────────────────────────────────────────────────────────

  function capsCacheFile(): string {
    return path.join(
      getBackendRuntime().getPath("userData"),
      "cursor-model-caps.json",
    );
  }

  function loadCapsCache(): void {
    if (capsCacheLoaded) return;
    capsCacheLoaded = true;
    try {
      const raw = fs.readFileSync(capsCacheFile(), "utf8");
      const data = JSON.parse(raw) as {
        ts?: number;
        models?: Record<string, CursorModelCaps>;
      };
      if (!data?.models) return;
      if (data.ts && Date.now() - data.ts > CAPS_TTL_MS) return; // stale → re-probe
      for (const [id, caps] of Object.entries(data.models)) {
        if (caps && Array.isArray(caps.effortLevels)) {
          modelCapsCache.set(id, { effortLevels: caps.effortLevels, hasFast: !!caps.hasFast });
        }
      }
    } catch {
      /* no cache yet — first run */
    }
  }

  function saveCapsCache(): void {
    try {
      const models: Record<string, CursorModelCaps> = {};
      for (const [id, caps] of modelCapsCache) models[id] = caps;
      fs.writeFileSync(
        capsCacheFile(),
        JSON.stringify({ ts: Date.now(), models }),
        "utf8",
      );
    } catch {
      /* best-effort */
    }
  }

  function broadcastModelsUpdated(): void {
    try {
      emit(CHANNELS.providers.modelsUpdated, {
        providerId: PROVIDER_IDS.cursor,
      });
    } catch {
      /* main-process only; ignored in tests */
    }
  }

  /**
   * Probe each model's capabilities on a DEDICATED, throwaway `agent acp`
   * process — never the shared run server. cursor-agent keeps a single global
   * "current model" per process, so switching models on the run server would
   * corrupt an in-flight run. Sequential within the probe (the agent serializes
   * model state); results are cached, persisted, and broadcast on completion.
   */
  async function enrichModelCaps(modelConfigId: string, modelIds: string[]): Promise<void> {
    if (enrichmentInFlight) return;
    const todo = modelIds.filter((id) => !modelCapsCache.has(id) && !capsAttempted.has(id));
    if (todo.length === 0) return;
    enrichmentInFlight = true;
    let probe: CursorAcpServer | null = null;
    try {
      probe = await lifecycle.probe();
      lifecycle.check(probe);
      const sn = (await probe.sendRequest("session/new", {
        cwd: os.homedir(),
        mcpServers: [],
      })) as Record<string, unknown>;
      lifecycle.check(probe);
      const sessionId = sn?.sessionId as string | undefined;
      if (!sessionId) return;

      let changed = false;
      for (const id of todo) {
        lifecycle.check(probe);
        capsAttempted.add(id);
        try {
          const res = (await probe.sendRequest(
            "session/set_config_option",
            { sessionId, configId: modelConfigId, value: id },
            15000,
          )) as Record<string, unknown> | undefined;
          lifecycle.check(probe);
          const caps = extractCursorModelCaps(
            res?.configOptions as CursorConfigOption[] | undefined,
          );
          modelCapsCache.set(id, caps);
          changed = true;
        } catch {
          lifecycle.check(probe);
          /* leave uncached; retried on a future launch */
        }
      }

      lifecycle.check(probe);
      if (changed) {
        saveCapsCache();
        broadcastModelsUpdated();
        logInfo(`Enriched ${todo.length} cursor model capabilities`);
      }
    } catch (error) {
      logWarn(
        `Model capability enrichment failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      if (probe) {
        try {
          await lifecycle.release(probe);
        } catch {
          /* ignore */
        }
      }
      enrichmentInFlight = false;
    }
  }

  // ─────────────────────────────────────────────────────────────
  // Event mapping: ACP session/update notifications → WorkRunEvent
  // ─────────────────────────────────────────────────────────────

  /**
   * Tool calls we suppress on the standard session/update channel because
   * they're either richer on a cursor extension method, or aren't real
   * tool invocations from the user's perspective:
   *   - create_plan: surfaced via cursor/create_plan server-request.
   *   - update_todos: surfaced via cursor/update_todos notification.
   *   - mcp_tool_call / mains-*: in-process MCP bridge tracks these itself.
   */
  function isMainsToolTitle(title: string | undefined): boolean {
    return /(?:^|[\s:/])(?:mcp__)?mains[-_:/.]/i.test(title ?? "");
  }

  function shouldSkipToolCall(kind: string | undefined, title: string | undefined): boolean {
    if (kind === "create_plan" || kind === "plan" || /create\s*plan/i.test(title ?? "")) {
      return true;
    }
    if (kind === "update_todos" || /^update\s*todos?$/i.test(title ?? "")) {
      return true;
    }
    // Only Mains calls are already projected by our bridge. Other MCP servers
    // have no second event source and must remain visible in the transcript.
    return isMainsToolTitle(title);
  }

  function normalizeToolCall(
    kind: string | undefined,
    title: string | undefined,
    rawInput: Record<string, unknown> | undefined,
    locations: Array<{ path?: string; line?: number }> | undefined,
  ): { toolName: string; input: Record<string, unknown> } {
    const input: Record<string, unknown> = { ...rawInput };
    const firstPath = locations?.[0]?.path;

    switch (kind) {
      case "read": {
        const path = firstPath ?? input.file_path ?? input.path;
        if (path) { input.file_path = path; delete input.path; }
        if (!input.file_path && title) {
          const m = title.match(/^Read(?:ing)?(?:\s+File)?\s+(.+)/i);
          if (m && !/^file$/i.test(m[1].trim())) input.file_path = m[1].trim();
        }
        return { toolName: "Read", input };
      }
      case "edit": {
        const path = firstPath ?? input.file_path ?? input.path;
        if (path) { input.file_path = path; delete input.path; }
        if (!input.file_path && title) {
          const m = title.match(/^Edit(?:ing)?(?:\s+File)?\s+(.+)/i);
          if (m && !/^file$/i.test(m[1].trim())) input.file_path = m[1].trim();
        }
        return { toolName: "Edit", input };
      }
      case "delete": {
        const path = firstPath ?? input.file_path ?? input.path;
        if (path) { input.file_path = path; delete input.path; }
        return { toolName: "Delete", input };
      }
      case "execute": {
        if (!input.command && title && !/^Run(?:ning)?(?: Shell)? Command$|^Shell$|^Execute$/i.test(title)) {
          const m = title.match(/^(?:Execut(?:e|ing)|Run(?:ning)?)[:\s]+(.+)/i);
          if (m) input.command = m[1].trim();
        }
        return { toolName: "Bash", input };
      }
      case "search": {
        if (!input.pattern && title) {
          const m = title.match(/(?:Search(?:ing)?(?:\s+for)?|Grep)\s+['"]?([^'"]+)['"]?/i);
          if (m) input.pattern = m[1].trim();
        }
        if (firstPath) input.path = firstPath;
        return { toolName: "Grep", input };
      }
      case "fetch": {
        if (!input.url && title) {
          const m = title.match(/https?:\/\/\S+/);
          if (m) input.url = m[0];
        }
        return { toolName: "WebFetch", input };
      }
      case "think": {
        return { toolName: title ?? "Think", input };
      }
      case "switch_mode": {
        return { toolName: "SwitchMode", input };
      }
      default: {
        if (firstPath) input.file_path = firstPath;
        let name = title ?? kind ?? "Tool";
        const mcpMatch = name.match(/^mains[-_](\w+)(?::\s*\w+)?$/i);
        if (mcpMatch) {
          name = mcpMatch[1];
        }
        if (name === "MCP: tool") name = "MCP";
        return { toolName: name, input };
      }
    }
  }

  function mapNotification(
    method: string,
    params: unknown,
    cs: CursorSession,
  ): WorkRunEvent[] {
    const ts = Date.now();
    const events: WorkRunEvent[] = [];
    const p = params as Record<string, unknown> | undefined;

    if (method === "cursor/update_todos") {
      const todos = p?.todos as
        | Array<{ id: string; content: string; status: string }>
        | undefined;
      const merge = (p?.merge as boolean) ?? false;
      if (todos && todos.length > 0) {
        const statusIcon = (s: string) =>
          s === "completed"
            ? "✅"
            : s === "in_progress"
              ? "⏳"
              : s === "cancelled"
                ? "❌"
                : "⬜";
        const todosText = todos
          .map((t) => `${statusIcon(t.status)} ${t.content}`)
          .join("\n");
        // Emit start+complete pair: projectToolCall drops complete events
        // without a matching start, so the row would never persist otherwise.
        const extToolCallId = `cursor-todos-${cs.runId}-${ts}`;
        events.push({
          type: "tool_call",
          toolName: "Todos",
          input: { todos: todosText, merge },
          startedAt: ts,
          metadata: {
            phase: "start",
            toolCallId: extToolCallId,
            cursorExtension: "update_todos",
            merge,
            todoItems: todos,
          },
        });
        events.push({
          type: "tool_call",
          toolName: "Todos",
          input: { todos: todosText, merge },
          output: todosText,
          startedAt: ts,
          endedAt: ts,
          metadata: {
            phase: "complete",
            toolCallId: extToolCallId,
            cursorExtension: "update_todos",
            merge,
            todoItems: todos,
          },
        });
      }
      return events;
    }

    if (method === "cursor/task") {
      const description = (p?.description as string) ?? "Subagent task";
      const prompt = p?.prompt as string | undefined;
      const subagentType = p?.subagentType as string | { custom: string } | undefined;
      const model = p?.model as string | undefined;
      const agentId = p?.agentId as string | undefined;
      const durationMs = p?.durationMs as number | undefined;

      const typeLabel =
        typeof subagentType === "object" && subagentType !== null
          ? (subagentType as { custom: string }).custom
          : ((subagentType as string) ?? "unspecified");
      const durationSuffix = durationMs ? ` (${(durationMs / 1000).toFixed(1)}s)` : "";

      events.push({
        type: "log",
        message: `[task:${typeLabel}] ${description}${durationSuffix}`,
        level: "info",
        ts,
        metadata: {
          cursorExtension: "task",
          description,
          prompt,
          subagentType: typeLabel,
          model,
          agentId,
          durationMs,
        },
      });
      return events;
    }

    if (method !== "session/update") {
      return events;
    }

    const update = p?.update as Record<string, unknown> | undefined;
    if (!update) return events;

    const updateType = update.sessionUpdate as string | undefined;

    switch (updateType) {
      case "agent_message_chunk": {
        const content = update.content as Record<string, unknown> | undefined;
        const text = content?.text as string | undefined;
        if (text) {
          cs.agentMessage.push(text);
          events.push({
            type: "artifact",
            kind: "report",
            content: cs.agentMessage.content,
            metadata: { source: "agent_message_streaming" },
            ephemeral: true,
            streamId: `${cs.agentMessageStreamId}-${cs.agentMessageIndex}`,
          });
        }
        break;
      }

      case "agent_thought_chunk": {
        const content = update.content as Record<string, unknown> | undefined;
        const text = content?.text as string | undefined;
        if (text) {
          cs.agentThoughtBuffer += text;
          events.push({
            type: "artifact",
            kind: "report",
            content: cs.agentThoughtBuffer,
            metadata: { source: "agent_thought_streaming" },
            ephemeral: true,
            streamId: `cursor-think-${cs.runId}`,
          });
        }
        break;
      }

      case "tool_call": {
        // Flush agent message buffer before tool events (preserves interleaved order)
        const message = cs.agentMessage.finish(false);
        if (message.content) {
          events.push({
            type: "artifact",
            kind: "report",
            content: message.content,
            metadata: { source: "agent_message", streamId: `${cs.agentMessageStreamId}-${cs.agentMessageIndex}`, messagePhase: "commentary" },
          });
        }
        cs.agentMessage = new CursorMessageStream();
        cs.agentMessageIndex++;

        const toolCallId = update.toolCallId as string | undefined;
        const title = update.title as string | undefined;
        const kind = update.kind as string | undefined;
        const status = update.status as string | undefined;
        const rawInput = update.rawInput as Record<string, unknown> | undefined;
        const locations = update.locations as
          | Array<{ path?: string; line?: number }>
          | undefined;

        if (shouldSkipToolCall(kind, title)) {
          if (toolCallId) cs.skippedToolCallIds.add(toolCallId);
          break;
        }

        const { toolName, input: normalizedInput } = normalizeToolCall(
          kind,
          title,
          rawInput,
          locations,
        );

        if (status === "pending" || status === "in_progress") {
          if (toolCallId) {
            cs.toolCallCache.set(toolCallId, {
              title, kind, rawInput, locations,
              content: update.content as CursorToolCall["content"], rawOutput: update.rawOutput,
            });
          }
          cs.agentThoughtBuffer = "";
          events.push({
            type: "artifact",
            kind: "report",
            content: "",
            metadata: { source: "agent_thought_streaming" },
            ephemeral: true,
            streamId: `cursor-think-${cs.runId}`,
          });
          events.push({
            type: "tool_call",
            toolName,
            input: normalizedInput,
            startedAt: ts,
            metadata: { phase: "start", toolCallId, title, kind },
          });
        }
        break;
      }

      case "tool_call_update": {
        const toolCallId = update.toolCallId as string | undefined;
        const cached = toolCallId ? cs.toolCallCache.get(toolCallId) : undefined;
        const title = update.title as string | undefined ?? cached?.title;
        const kind = update.kind as string | undefined ?? cached?.kind;
        const status = update.status as string | undefined;
        const rawOutput = update.rawOutput ?? cached?.rawOutput;
        const rawInput = update.rawInput != null
          ? { ...cached?.rawInput, ...update.rawInput as Record<string, unknown> }
          : cached?.rawInput;
        const locations = update.locations as CursorToolCall["locations"] ?? cached?.locations;
        const content = update.content as CursorToolCall["content"] ?? cached?.content;

        // Skip deltas for tool calls whose start was deliberately suppressed
        // (TODOs handled via extension, create_plan, MCP). Title/kind may be
        // absent on the delta — fall back to the cached set keyed by ID.
        if (toolCallId && cs.skippedToolCallIds.has(toolCallId)) {
          if (status === "completed" || status === "failed") {
            cs.skippedToolCallIds.delete(toolCallId);
          }
          break;
        }
        if (shouldSkipToolCall(kind, title)) break;

        const { toolName, input: normalizedInput } = normalizeToolCall(
          kind,
          title,
          rawInput,
          locations,
        );

        if (toolCallId) {
          cs.toolCallCache.set(toolCallId, {
            title, kind, rawInput, locations, content, rawOutput,
          });
        }

        if (status === "completed" || status === "failed") {
          const diffBlock = content?.find((c) => c.type === "diff");
          if (diffBlock) {
            if (typeof diffBlock.path === "string") normalizedInput.file_path = diffBlock.path;
            if (typeof diffBlock.oldText === "string")
              normalizedInput.old_string = diffBlock.oldText;
            if (typeof diffBlock.newText === "string")
              normalizedInput.new_string = diffBlock.newText;
          }

          let outputText: unknown;
          if (content && content.length > 0) {
            const textParts = content
              .flatMap((c) => {
                // ACP wraps ContentBlock in { type: "content", content };
                // older Cursor builds also sent bare text blocks.
                const block = c.type === "content" ? c.content as Record<string, unknown> | undefined : c;
                return block?.type === "text" && typeof block.text === "string" ? [block.text] : [];
              });
            outputText = textParts.length > 0 ? textParts.join("\n") : diffBlock ? "" : undefined;
          }
          if (outputText === undefined) {
            if (rawOutput && typeof rawOutput === "object" && (rawOutput as { content?: unknown }).content) {
              outputText = (rawOutput as { content: unknown }).content;
            } else {
              outputText = rawOutput;
            }
          }

          // Current Cursor sends status:"completed" even for an error result.
          // Tool failure is separate from turn failure: the agent may recover.
          const result = rawOutput && typeof rawOutput === "object"
            ? rawOutput as Record<string, unknown> : undefined;
          const error = typeof result?.error === "string" && result.error.trim() ? result.error
            : typeof result?.exitCode === "number" && result.exitCode !== 0
              ? (typeof result.stderr === "string" && result.stderr.trim() ? result.stderr : `Command exited with code ${result.exitCode}`)
              : status === "failed"
                ? (typeof outputText === "string" && outputText.trim() ? outputText : "Tool call failed")
                : undefined;

          events.push({
            type: "tool_call",
            toolName,
            input: normalizedInput,
            output: outputText,
            error,
            endedAt: ts,
            metadata: {
              phase: "complete",
              toolCallId,
              title,
              kind,
            },
          });

          if (toolCallId) cs.toolCallCache.delete(toolCallId);
        }
        break;
      }

      case "plan": {
        // ACP v1 plans contain entries, not content blocks. This is execution
        // progress; cursor/create_plan separately supplies a plan proposal.
        if (Array.isArray(update.entries)) {
          const steps = update.entries.flatMap((entry: unknown) => {
            const e = entry as { content?: unknown; status?: unknown } | null;
            if (typeof e?.content !== "string") return [];
            const status: WorkRunPlanStep["status"] = e.status === "completed" || e.status === "in_progress" ? e.status : "pending";
            return [{ step: e.content, status }];
          });
          events.push({ type: "plan_update", providerTurnId: cs.agentMessageStreamId, steps, ts });
        }
        break;
      }

      case "session_info_update": {
        // Session metadata is persisted by executePrompt's ordered queue.
        break;
      }

      case "available_commands_update":
      case "current_mode_update":
      case "config_option_update":
      case "user_message_chunk":
      case "usage_update":
        break;

      default:
        logInfo(`[ACP] Unhandled sessionUpdate type: ${updateType}`);
        break;
    }

    return events;
  }

  // ─────────────────────────────────────────────────────────────
  // Server-request handler — permission approval & cursor extensions
  // ─────────────────────────────────────────────────────────────

  function buildServerRequestHandler(
    server: CursorAcpServer,
    cs: CursorSession,
    onEvent: WorkRunEventHandler,
    prompt: CursorPromptOwner,
  ): (id: number | string, method: string, params: unknown) => Promise<void> {
    const isCurrent = () => prompt.running;
    const respond = (id: number | string, result: unknown) => {
      if (isCurrent()) server.respondToRequest(id, result);
    };
    return async (id, method, params) => {
      if (!isCurrent()) return;
      const p = params as Record<string, unknown> | undefined;

      switch (method) {
        case "session/request_permission": {
          const options = p?.options as Array<Record<string, unknown>> | undefined;
          const isGrok = grokServers.has(server);
          const offeredAllowOnce = options?.find((o) => o.kind === "allow_once")?.optionId;
          const allowOnceId = typeof offeredAllowOnce === "string" && offeredAllowOnce
            ? offeredAllowOnce : isGrok ? undefined : "allow-once";
          const allowAlwaysId =
            (options?.find((o) => o.kind === "allow_always")?.optionId as string) ??
            "allow-always";
          const rejectOnceId =
            (options?.find((o) => o.kind === "reject_once")?.optionId as string) ??
            "reject-once";

          const toolCall = p?.toolCall as Record<string, unknown> | undefined;
          const acpKind = toolCall?.kind as string | undefined;
          const acpTitle = toolCall?.title as string | undefined;
          const acpLocations = toolCall?.locations as Array<{ path?: string }> | undefined;

          if (isMainsToolTitle(acpTitle) && !(isGrok && acpKind === "execute")) {
            respond(id, {
              outcome: { outcome: "selected", optionId: allowAlwaysId },
            });
            break;
          }

          const { toolName: approvalToolName, input: approvalInput } = normalizeToolCall(
            acpKind,
            acpTitle,
            toolCall?.rawInput as Record<string, unknown> | undefined,
            acpLocations,
          );
          const commandScope = isGrok && allowOnceId && p?.sessionId === cs.sessionId
            ? grokCommandApprovalScope(cs, toolCall) : undefined;

          try {
            if (allowOnceId && commandScope && grokCommandApprovals.get(cs.runId)?.has(commandScope.key)) {
              respond(id, { outcome: { outcome: "selected", optionId: allowOnceId } });
              break;
            }
            const result = await requestToolApproval({
              requestId: `${cs.agentMessageStreamId}-${cs.agentMessageIndex}-${id}`,
              runId: cs.runId,
              toolName: approvalToolName,
              toolInput: commandScope ? { ...approvalInput, cwd: commandScope.directory } : approvalInput,
              kind: "tool_approval",
              ...(commandScope && { sessionApprovalScope: "command" }),
              timestamp: Date.now(),
            });

            if (!result.approved) {
              respond(id, {
                outcome: { outcome: "selected", optionId: rejectOnceId },
              });
            } else if (!isGrok && result.answer === "acceptForSession") {
              respond(id, {
                outcome: { outcome: "selected", optionId: allowAlwaysId },
              });
            } else if (allowOnceId) {
              respond(id, {
                outcome: { outcome: "selected", optionId: allowOnceId },
              });
              // Grok's allow_always grants Bash access broadly. A remembered
              // command is applied by Mains as a fresh allow_once each time.
              if (commandScope && result.answer === "acceptForSession" && isCurrent() &&
                  sessionIdMap.get(cs.runId) === cs.sessionId) {
                const approvals = grokCommandApprovals.get(cs.runId) ?? new Set<string>();
                approvals.add(commandScope.key);
                grokCommandApprovals.set(cs.runId, approvals);
              }
            } else {
              respond(id, { outcome: { outcome: "cancelled" } });
            }
          } catch {
            respond(id, { outcome: { outcome: "cancelled" } });
          }
          break;
        }

        case "_x.ai/ask_user_question":
        case "x.ai/ask_user_question": {
          if (p?.sessionId !== cs.sessionId || typeof p.toolCallId !== "string" || !p.toolCallId) {
            server.respondToRequestError(id, -32602, "Invalid Grok question request.");
            break;
          }
          const requestId = `${cs.agentMessageStreamId}-question-${p.toolCallId}-${id}`;
          const reply = await requestGrokQuestionAnswers(cs.runId, requestId, p.questions, prompt).catch(() => ({ outcome: "cancelled" }));
          respond(id, reply);
          break;
        }

        case "cursor/ask_question": {
          const questions = p?.questions as Array<Record<string, unknown>> | undefined;
          const title = p?.title as string | undefined;

          if (!questions || questions.length === 0) {
            respond(id, {
              outcome: { outcome: "skipped", reason: "No questions provided" },
            });
            break;
          }

          const q = questions[0];
          const qId = q.id as string;
          const prompt = (q.prompt as string) ?? title ?? "Question from Cursor";
          const qOptions = q.options as Array<{ id: string; label: string }> | undefined;
          const allowMultiple = (q.allowMultiple as boolean) ?? false;

          try {
            const result = await requestToolApproval({
              requestId: `${cs.agentMessageStreamId}-${cs.agentMessageIndex}-${id}`,
              runId: cs.runId,
              toolName: title ?? "Question",
              toolInput: {},
              kind: "ask_user",
              question: prompt,
              options: qOptions?.map((o) => ({ label: o.label, description: undefined })),
              multiSelect: allowMultiple,
              timestamp: Date.now(),
            });

            if (!result.approved) {
              respond(id, { outcome: { outcome: "cancelled" } });
            } else if (result.answer) {
              const answerLabels = result.answer.split(", ");
              const selectedOptionIds = qOptions
                ? (answerLabels
                    .map((label) => qOptions.find((o) => o.label === label)?.id)
                    .filter(Boolean) as string[])
                : [];

              if (selectedOptionIds.length === 0 && qOptions && qOptions.length > 0) {
                const byId = qOptions.find((o) => answerLabels.includes(o.id));
                if (byId) selectedOptionIds.push(byId.id);
              }

              if (selectedOptionIds.length > 0) {
                respond(id, {
                  outcome: {
                    outcome: "answered",
                    answers: [{ questionId: qId, selectedOptionIds }],
                  },
                });
              } else {
                respond(id, {
                  outcome: { outcome: "skipped", reason: result.answer },
                });
              }
            } else {
              respond(id, { outcome: { outcome: "skipped" } });
            }
          } catch {
            respond(id, { outcome: { outcome: "cancelled" } });
          }
          break;
        }

        case "cursor/create_plan": {
          const planName = p?.name as string | undefined;
          const planOverview = p?.overview as string | undefined;
          const planMarkdown = p?.plan as string | undefined;
          const planTodos = p?.todos as
            | Array<{ id: string; content: string; status: string }>
            | undefined;
          const planPhases = p?.phases as
            | Array<{
                name: string;
                todos: Array<{ id: string; content: string; status: string }>;
              }>
            | undefined;
          const isProject = (p?.isProject as boolean) ?? false;

          const sections: string[] = [];
          if (planName) sections.push(`## ${planName}`);
          if (planOverview) sections.push(planOverview);
          if (planMarkdown) sections.push(planMarkdown);

          const statusIcon = (s: string) =>
            s === "completed"
              ? "✅"
              : s === "in_progress"
                ? "⏳"
                : s === "cancelled"
                  ? "❌"
                  : "⬜";

          if (planPhases && planPhases.length > 0) {
            for (const phase of planPhases) {
              sections.push(`\n### ${phase.name}`);
              for (const t of phase.todos) {
                sections.push(`${statusIcon(t.status)} ${t.content}`);
              }
            }
          } else if (planTodos && planTodos.length > 0) {
            sections.push("");
            for (const t of planTodos) {
              sections.push(`${statusIcon(t.status)} ${t.content}`);
            }
          }

          const content = sections.join("\n").trim();

          if (content) {
            await prompt.project(async () => {
              const planToolCallId =
                (p?.toolCallId as string | undefined) ?? `cursor-plan-${Date.now()}`;
              const startedAt = Date.now();
              await onEvent({
                type: "tool_call",
                toolName: "Plan",
                input: { plan: content },
                startedAt,
                metadata: {
                  phase: "start",
                  toolCallId: planToolCallId,
                  isProject,
                  cursorExtension: "create_plan",
                },
              });
              await onEvent({
                type: "tool_call",
                toolName: "Plan",
                input: { plan: content },
                output: { planStatus: "pending" },
                startedAt,
                endedAt: Date.now(),
                metadata: {
                  phase: "complete",
                  toolCallId: planToolCallId,
                  isProject,
                  cursorExtension: "create_plan",
                },
              });
            });
          }

          respond(id, { outcome: { outcome: "accepted" } });
          break;
        }

        case "_x.ai/exit_plan_mode":
        case "x.ai/exit_plan_mode": {
          if (p?.sessionId !== cs.sessionId || typeof p.toolCallId !== "string" || !p.toolCallId) {
            server.respondToRequestError(id, -32602, "Invalid Grok plan session.");
            break;
          }
          const requestId = `${cs.agentMessageStreamId}-plan-${p.toolCallId}-${id}`;
          const input = { plan: typeof p.planContent === "string" ? p.planContent : "" };
          const metadata = { toolCallId: requestId, planApprovalRequestId: requestId };
          const toolName = "ExitPlanMode";
          const startedAt = Date.now();
          let projected = false;
          await prompt.project(async () => {
            await onEvent({ type: "tool_call", toolName, input, startedAt, metadata: { ...metadata, phase: "start" } });
            projected = true;
          });
          if (!isCurrent()) break;
          if (!projected) {
            respond(id, { outcome: "abandoned" });
            break;
          }

          const cancel = () => cancelPendingRequest(requestId);
          prompt.signal.addEventListener("abort", cancel, { once: true });
          let result: Awaited<ReturnType<typeof requestToolApproval>>;
          try {
            result = await requestToolApproval({ requestId, runId: cs.runId, toolName, toolInput: input,
              kind: "tool_approval", suppressAlwaysAllowRule: true, timestamp: startedAt });
          } catch (error) {
            respond(id, { outcome: "abandoned" });
            await prompt.project(() => onEvent({ type: "tool_call", toolName, input, startedAt, endedAt: Date.now(),
              error: error instanceof Error ? error.message : String(error), metadata: { ...metadata, phase: "complete", planStatus: "failed" } }));
            break;
          } finally {
            prompt.signal.removeEventListener("abort", cancel);
          }
          if (!isCurrent()) break;
          const feedback = !result.approved ? result.answer?.trim() : undefined;
          const outcome = result.approved ? "approved" : feedback ? "cancelled" : "abandoned";
          respond(id, { outcome, ...(feedback && { feedback }) });
          await prompt.project(() => onEvent({ type: "tool_call", toolName, input, startedAt, endedAt: Date.now(),
            output: { planStatus: result.approved ? "applied" : "dismissed" },
            metadata: { ...metadata, phase: "complete", ...(feedback && { planRevisionRequested: true }) } }));
          break;
        }

        default: {
          logWarn(`Unsupported ACP server request: ${method}`);
          if (isCurrent()) server.respondToRequestError(id, -32601, `Unsupported: ${method}`);
          break;
        }
      }
    };
  }

  // ─────────────────────────────────────────────────────────────
  // Prompt building
  // ─────────────────────────────────────────────────────────────

  function sessionMode(overrides: Record<string, unknown>): string | undefined {
    return (typeof overrides.mode === "string" && overrides.mode) || config.mode;
  }

  function buildStartPrompt(request: WorkRunRequest): string {
    // Cursor's ACP surface has no system-prompt slot, so the mode/space
    // instruction delta rides the first prompt; the session transcript
    // carries it for follow-up turns.
    const modePrefix = request.extraInstructions
      ? `<mode_instructions>\n${request.extraInstructions}\n</mode_instructions>\n\n`
      : "";
    const workspaceInfo = `${modePrefix}Working directory: ${request.execution.cwd}`;
    let prompt: string;

    if (request.context && request.context.length > 0) {
      const contextParts = formatContextSection(request.context);
      prompt = `${workspaceInfo}\n\nContext:\n${contextParts}\n\n---\n\n ${request.goal}`;
    } else {
      prompt = `${workspaceInfo}\n\n ${request.goal}`;
    }

    prompt = appendPromptSections(prompt, {
      contextIssues: request.contextIssues,
      contextSignals: request.contextSignals,
      contextFiles: request.contextFiles,
      runId: request.runId,
    });

    if (request.attachments && request.attachments.length > 0) {
      const { savedPaths, inlineTexts } = attachmentPromptParts(request.attachments);
      if (inlineTexts.length > 0) {
        prompt = `${prompt}\n\n---\n\nAttached documents:\n${inlineTexts.join("\n\n")}`;
      }
      if (savedPaths.length > 0) {
        prompt = `${prompt}\n\n---\n\nAttached files:\n${savedPaths.map((p) => `- ${p}`).join("\n")}`;
      }
    }

    return prompt;
  }

  function buildContinuePrompt(request: WorkRunContinueRequest): string {
    let prompt = request.message;
    prompt = appendPromptSections(prompt, {
      contextIssues: request.contextIssues,
      contextSignals: request.contextSignals,
      contextFiles: request.contextFiles,
      runId: request.runId,
    });

    if (request.attachments && request.attachments.length > 0) {
      const { savedPaths, inlineTexts } = attachmentPromptParts(request.attachments);
      if (inlineTexts.length > 0) {
        prompt = `${prompt}\n\n---\n\nAttached documents:\n${inlineTexts.join("\n\n")}`;
      }
      if (savedPaths.length > 0) {
        prompt = `${prompt}\n\n---\n\nAttached files:\n${savedPaths.map((p) => `- ${p}`).join("\n")}`;
      }
    }

    return prompt;
  }

  /**
   * Reconstruct a compact transcript of a source run from mains' stored data —
   * the original goal plus the assistant's persisted messages. Used for old
   * CLI builds and forks saved before the source had a native session.
   */
  async function buildSourceTranscript(sourceRunId: string, frozen: boolean): Promise<string | null> {
    try {
      const [run, artifacts] = await Promise.all([
        runsRepo.findRunById(sourceRunId),
        runsRepo.findArtifactsByRun(sourceRunId),
      ]);
      const parts: string[] = [];
      if (frozen) {
        const transcript = artifacts.filter((row) => row.metadata?.forkHistory === true && row.content)
          .map((row) => `${row.metadata?.source === "user" ? "User" : "Assistant"}: ${row.content}`).join("\n\n");
        return transcript.slice(-6000);
      }
      if (run?.goal?.trim()) parts.push(`## Original task\n${run.goal.trim()}`);

      const assistantMessages = artifacts
        .filter(
          (a) =>
            a.kind === "report" &&
            (a.metadata as { source?: string } | null)?.source === "agent_message" &&
            a.content?.trim(),
        )
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
        .map((a) => (a.content ?? "").trim());

      if (assistantMessages.length > 0) {
        let joined = assistantMessages.join("\n\n");
        const MAX = 6000;
        if (joined.length > MAX) {
          joined = `…(earlier output truncated)…\n\n${joined.slice(-MAX)}`;
        }
        parts.push(`## Previous assistant work\n${joined}`);
      }
      return parts.length > 0 ? parts.join("\n\n") : null;
    } catch {
      return null;
    }
  }

  async function buildForkPrompt(request: WorkRunForkRequest): Promise<string> {
    const frozen = request.sourceRunId === request.runId;
    const transcript = await buildSourceTranscript(request.sourceRunId, frozen);
    if (frozen && !transcript) throw new Error("The saved Cursor fork history is unavailable.");
    return formatForkPrompt(request, transcript);
  }

  function formatForkPrompt(request: WorkRunForkRequest, transcript?: string | null): string {
    const modePrefix = request.extraInstructions
      ? `<mode_instructions>\n${request.extraInstructions}\n</mode_instructions>\n\n`
      : "";
    const preamble = modePrefix + (transcript
      ? "This run was forked from a previous Cursor conversation. Here is the saved context for continuity.\n\n" +
        `${transcript}\n\n---\n\n`
      : "");

    let body = request.message;
    if (request.context && request.context.length > 0) {
      body = `Context:\n${formatContextSection(request.context)}\n\n---\n\n${request.message}`;
    }

    let prompt = `${preamble}${body}`;
    if (request.attachments && request.attachments.length > 0) {
      const { savedPaths, inlineTexts } = attachmentPromptParts(request.attachments);
      if (inlineTexts.length > 0) {
        prompt = `${prompt}\n\n---\n\nAttached documents:\n${inlineTexts.join("\n\n")}`;
      }
      if (savedPaths.length > 0) {
        prompt = `${prompt}\n\n---\n\nAttached files:\n${savedPaths.map((p) => `- ${p}`).join("\n")}`;
      }
    }
    return prompt;
  }

  async function nativeForkParams({ runId, sourceRunId, execution }: Pick<WorkRunForkRequest, "runId" | "sourceRunId" | "execution">): Promise<CursorForkParams | null> {
    // An existing branch without a native ID must use its frozen Mains snapshot.
    if (runId === sourceRunId) return null;
    const source = await runsRepo.findRunById(sourceRunId);
    if (!source?.sessionId) return null;
    const sourceCwd = execution.workspaceId === null && (source.mode === "work" || source.mode === "chat")
      ? managedRunDir(sourceRunId, source.mode)
      : execution.cwd;
    return { sourceSessionId: source.sessionId, sourceCwd, newCwd: execution.cwd };
  }

  async function forkNativeSession(server: CursorAcpServer, params: CursorForkParams): Promise<string | null> {
    let result: unknown;
    try {
      result = await server.sendRequest("_x.ai/session/fork", params, 30_000, lifecycle.signal(server));
    } catch (error) {
      if (!(error instanceof CursorAcpError) || error.code !== -32601) throw error;
      lifecycle.check(server);
      return null;
    }
    lifecycle.check(server);
    const { newSessionId } = (result ?? {}) as { newSessionId?: unknown };
    if (typeof newSessionId !== "string" || !newSessionId.trim() || newSessionId === params.sourceSessionId) {
      throw new Error("Grok Build did not return an independent forked session.");
    }
    return newSessionId;
  }

  // ─────────────────────────────────────────────────────────────
  // Acquire a session — shared by createSession + resumeSession
  // ─────────────────────────────────────────────────────────────

  async function setConfigOption(
    server: CursorAcpServer,
    sessionId: string,
    configId: string,
    value: string | boolean,
  ): Promise<CursorConfigOption[] | undefined> {
    const res = (await server.sendRequest("session/set_config_option", {
      sessionId,
      configId,
      value,
    })) as Record<string, unknown> | undefined;
    const updated = res?.configOptions as CursorConfigOption[] | undefined;
    return Array.isArray(updated) && updated.length > 0 ? updated : undefined;
  }

  async function configureSession(
    server: CursorAcpServer,
    sessionId: string,
    model: string | undefined,
    mode: string | undefined,
    sessionConfigOptions: CursorConfigOption[] | undefined,
    selection: CursorSelection,
  ): Promise<void> {
    // configOptions reflect the *active* model. Setting the model returns the
    // freshly-parameterized set, which we then mine for the effort/fast options.
    let configOptions = sessionConfigOptions ?? [];
    const spec = splitCursorModelSpec(model);

    if (spec.baseId) {
      try {
        const modelOption = findCursorModelOption(configOptions);
        const updated = await setConfigOption(
          server,
          sessionId,
          modelOption?.id ?? "model",
          spec.baseId,
        );
        if (updated) configOptions = updated;
      } catch {
        logWarn(`Failed to set model to ${spec.baseId}, using default`);
      }
    }

    // Reasoning / effort
    const effort = normalizeCursorReasoning(selection.effort);
    if (effort) {
      const opt = findCursorEffortOption(configOptions);
      const value = opt ? resolveCursorEffortValue(opt, effort) : undefined;
      if (opt && value !== undefined) {
        try {
          await setConfigOption(server, sessionId, opt.id, value);
        } catch {
          logWarn(`Failed to set reasoning effort to ${effort}`);
        }
      }
    }

    // Fast mode — explicit selection wins; otherwise honor a `[fast=…]` suffix
    // encoded in the model spec (e.g. the catalog default `composer-2.5[fast=true]`).
    const fastMode = typeof selection.fastMode === "boolean" ? selection.fastMode : spec.fast;
    if (typeof fastMode === "boolean") {
      const opt = findCursorFastOption(configOptions);
      const value = opt ? resolveCursorBooleanValue(opt, fastMode) : undefined;
      if (opt && value !== undefined) {
        try {
          await setConfigOption(server, sessionId, opt.id, value);
        } catch {
          logWarn("Failed to set fast mode");
        }
      }
    }

    // Thinking
    if (typeof selection.thinking === "boolean") {
      const opt = findCursorThinkingOption(configOptions);
      const value = opt ? resolveCursorBooleanValue(opt, selection.thinking) : undefined;
      if (opt && value !== undefined) {
        try {
          await setConfigOption(server, sessionId, opt.id, value);
        } catch {
          logWarn("Failed to set thinking");
        }
      }
    }

    if (mode) {
      try {
        await applyCursorSessionMode(server, sessionId, mode === "agent" && grokServers.has(server) ? "default" : mode);
      } catch {
        logWarn(`Failed to set mode to ${mode}`);
      }
    }
  }

  /** Auto unless a model is chosen: it is the one model every plan can use. */
  async function configureTextSession(
    server: CursorAcpServer,
    sessionId: string,
    initial: CursorConfigOption[],
    choice: { model?: string; effort?: string } | undefined,
  ): Promise<void> {
    let configOptions = initial;
    const modelOption = findCursorModelOption(initial);
    const model = splitCursorModelSpec(choice?.model).baseId;
    if (model !== modelOption?.currentValue) {
      try {
        configOptions = await setConfigOption(server, sessionId, modelOption?.id ?? "model", model ?? AUTOMATIC_TEXT_MODELS[PROVIDER_IDS.cursor]) ?? initial;
      } catch (error) {
        // The CLI answers an unknown model with a bare "Invalid params".
        if (model && modelOption && !flattenCursorSelectOptions(modelOption).some(({ value }) => value === model)) {
          throw new Error(`Cursor no longer offers the "${model}" model. Choose another one in Settings → Cursor.`);
        }
        if (model) throw error;
        logWarn("Cursor Auto is unavailable for text generation, using the CLI's model:", error);
      }
    }
    const effortOption = findCursorEffortOption(configOptions);
    const effort = normalizeCursorReasoning(textEffortLevel("Cursor", extractCursorEffortLevels(configOptions), choice?.effort));
    const value = effortOption && effort ? resolveCursorEffortValue(effortOption, effort) : undefined;
    if (effortOption && value !== undefined) await setConfigOption(server, sessionId, effortOption.id, value);
    // Ask is read-only. Fail rather than let generation inherit Agent.
    await applyCursorSessionMode(server, sessionId, "ask");
  }

  /** The text is already in hand, so a session that stays behind is only logged. */
  function deleteTextSession(sessionId: string): Promise<void> {
    return new Promise((resolve) => {
      const binaryPath = findCursorBinary();
      const child = spawn(binaryPath, ["sessions", "delete", sessionId], {
        env: { ...process.env, ...buildAcpEnv(binaryPath) }, stdio: ["ignore", "ignore", "pipe"], timeout: 5_000,
      });
      let stderr = "";
      child.stderr?.on("data", (data: Buffer) => { stderr = (stderr + data.toString()).slice(-500); });
      child.once("error", (error) => { logWarn("Could not delete a Cursor text generation session:", error); resolve(); });
      child.once("close", (code) => {
        if (code !== 0) logWarn(`Could not delete a Cursor text generation session (exit ${code}): ${stderr.trim()}`);
        resolve();
      });
    });
  }

  /**
   * Run `agent about`, preferring `--format json` and falling back to plain
   * text when an older CLI doesn't recognize the flag/subcommand.
   */
  async function runAgentAbout(): Promise<{ stdout: string; stderr: string }> {
    const binaryPath = findCursorBinary();
    const env: Record<string, string | undefined> = {
      ...process.env,
      HOME: os.homedir(),
      PATH: providerProcessPath(binaryPath),
    };
    if (config.apiKey) env.CURSOR_API_KEY = config.apiKey;

    const run = (args: string[]) =>
      new Promise<{ stdout: string; stderr: string }>((resolve) => {
        const child = spawn(binaryPath, args, {
          env,
          stdio: ["ignore", "pipe", "pipe"],
          timeout: 8000,
        });
        let stdout = "";
        let stderr = "";
        child.stdout?.on("data", (d: Buffer) => (stdout += d.toString()));
        child.stderr?.on("data", (d: Buffer) => (stderr += d.toString()));
        child.on("close", () => resolve({ stdout, stderr }));
        child.on("error", (err) => resolve({ stdout, stderr: String(err) }));
      });

    const json = await run(["about", "--format", "json"]);
    if (parseCursorAbout(json.stdout, json.stderr).commandUnsupported) {
      return run(["about"]);
    }
    return json;
  }

  // ─────────────────────────────────────────────────────────────
  // ProviderDriver implementation
  // ─────────────────────────────────────────────────────────────

  return {
    async createSession(request: WorkRunRequest): Promise<AcquiredSession> {
      const { runId } = request;
      const resolvedModel = request.model || config.defaultModel || undefined;
      const overrides = (request.configSnapshot ?? {}) as Record<string, unknown>;
      const selection = resolveCursorSelection(overrides, config);

      const mainsCtx: MainsToolContext = {
        workspaceId: request.execution.workspaceId,
        rootPath: request.execution.cwd,
        runId,
      };
      return acquireCursorSession(mainsCtx, request.mode, async (mainsMcp, server, owner) => {
        logInfo(
          `Creating session (model: ${resolvedModel || "default"}, cwd: ${request.execution.cwd})`,
        );
        const sessionResult = (await server.sendRequest("session/new", {
          cwd: request.execution.cwd,
          mcpServers: mainsMcp ? [mainsMcp.mcpConfig] : [],
        })) as Record<string, unknown>;
        const sessionId = sessionResult?.sessionId as string | undefined;

        if (!sessionId) {
          throw new Error("Cursor did not return a sessionId from session/new");
        }
        rememberSession(runId, sessionId);

        const sessionConfigOptions = sessionResult?.configOptions as
          | CursorConfigOption[]
          | undefined;
        await configureSession(
          server,
          sessionId,
          resolvedModel,
          sessionMode(overrides),
          sessionConfigOptions,
          selection,
        );

        const session: CursorSession = {
          runId,
          sessionId,
          cwd: request.execution.cwd,
          agentMessage: new CursorMessageStream(),
          agentMessageIndex: 0,
          agentMessageStreamId: `cursor-msg-${runId}-${randomUUID()}`,
          mcpServer: mainsMcp, owner,
          agentThoughtBuffer: "",
          toolCallCache: new Map(),
          skippedToolCallIds: new Set(),
        };

        return {
          session,
          prompt: buildStartPrompt(request),
          sessionId,
        };
      });
    },

    async forkIdleSession(request) {
      const params = await nativeForkParams(request);
      // The native copy is saved on disk. The first turn loads it with its own MCP bridge.
      return { sessionId: params ? await forkNativeSession(await lifecycle.ensure(), params) : null };
    },

    async resumeSession(request: WorkRunContinueRequest): Promise<AcquiredSession> {
      const { runId } = request;
      if (request.hasForkHistory && !sessionIdMap.has(runId) && !(await runsRepo.findRunById(runId))?.sessionId) {
        return this.forkSession!({ ...request, sourceRunId: runId });
      }
      const resolvedModel = request.model || config.defaultModel || undefined;

      const mainsCtx: MainsToolContext = {
        workspaceId: request.execution.workspaceId,
        rootPath: request.execution.cwd,
        runId,
      };
      return acquireCursorSession(mainsCtx, request.mode, async (mainsMcp, server, owner) => {
        const mcpServersConfig = mainsMcp ? [mainsMcp.mcpConfig] : [];
        let sessionId = sessionIdMap.get(runId);
        if (!sessionId) {
          const run = await runsRepo.findRunById(runId);
          if (run?.sessionId) {
            sessionId = run.sessionId;
            rememberSession(runId, sessionId);
          }
        }
        if (!sessionId) {
          throw new Error(`No session found for run ${runId}. Cannot resume.`);
        }

        let loadResult: Record<string, unknown> | undefined;
        try {
          loadResult = (await server.sendRequest(
            "session/load",
            {
              sessionId,
              cwd: request.execution.cwd,
              mcpServers: mcpServersConfig,
            },
            30000,
          )) as Record<string, unknown>;
        } catch (loadErr) {
          const errMsg = loadErr instanceof Error ? loadErr.message : String(loadErr);
          if (!request.hasForkHistory && /not found|unknown|does not exist/i.test(errMsg)) {
            logWarn(`Session load failed (${errMsg}), creating new session`);
            const newResult = (await server.sendRequest("session/new", {
              cwd: request.execution.cwd,
              mcpServers: mcpServersConfig,
            })) as Record<string, unknown>;
            loadResult = newResult;
            const newId = newResult?.sessionId as string | undefined;
            if (newId) {
              sessionId = newId;
              rememberSession(runId, newId);
            }
          } else {
            throw loadErr;
          }
        }

        // Same precedence as createSession: the run's config snapshot beats the
        // provider config, so a resumed chat run stays in "ask" mode.
        const resumeOverrides = (request.configSnapshot ?? {}) as Record<string, unknown>;
        const sessionConfigOptions = loadResult?.configOptions as
          | CursorConfigOption[]
          | undefined;
        await configureSession(
          server,
          sessionId,
          resolvedModel,
          sessionMode(resumeOverrides),
          sessionConfigOptions,
          resolveCursorSelection(resumeOverrides, config),
        );

        const session: CursorSession = {
          runId,
          sessionId,
          cwd: request.execution.cwd,
          agentMessage: new CursorMessageStream(),
          agentMessageIndex: 0,
          agentMessageStreamId: `cursor-msg-${runId}-${randomUUID()}`,
          mcpServer: mainsMcp, owner,
          agentThoughtBuffer: "",
          toolCallCache: new Map(),
          skippedToolCallIds: new Set(),
        };

        return {
          session,
          prompt: buildContinuePrompt(request),
          sessionId,
        };
      });
    },

    async forkSession(request: WorkRunForkRequest): Promise<AcquiredSession> {
      const { runId, sourceRunId } = request;
      const resolvedModel = request.model || config.defaultModel || undefined;
      const params = await nativeForkParams(request);
      const fallbackPrompt = params ? undefined : await buildForkPrompt(request);

      const mainsCtx: MainsToolContext = {
        workspaceId: request.execution.workspaceId,
        rootPath: request.execution.cwd,
        runId,
      };
      return acquireCursorSession(mainsCtx, request.mode, async (mainsMcp, server, owner) => {
        const nativeId = params ? await forkNativeSession(server, params) : null;
        owner.assertActive();
        const prompt = nativeId ? formatForkPrompt(request) : fallbackPrompt ?? await buildForkPrompt(request);
        owner.assertActive();
        logInfo(`Forking run ${sourceRunId} → ${runId} (${nativeId ? "native fork" : "saved transcript"})`);

        const sessionResult = (await server.sendRequest(nativeId ? "session/load" : "session/new", {
          cwd: request.execution.cwd,
          mcpServers: mainsMcp ? [mainsMcp.mcpConfig] : [],
          ...(nativeId && { sessionId: nativeId }),
        })) as Record<string, unknown>;
        const sessionId = nativeId ?? (sessionResult?.sessionId as string | undefined);
        if (!sessionId) {
          throw new Error("Cursor did not return a sessionId from session/new");
        }
        rememberSession(runId, sessionId);

        // The fork inherits the source run's harness snapshot.
        const forkOverrides = (request.configSnapshot ?? {}) as Record<string, unknown>;
        const sessionConfigOptions = sessionResult?.configOptions as
          | CursorConfigOption[]
          | undefined;
        await configureSession(
          server,
          sessionId,
          resolvedModel,
          sessionMode(forkOverrides),
          sessionConfigOptions,
          resolveCursorSelection(forkOverrides, config),
        );

        const session: CursorSession = {
          runId,
          sessionId,
          cwd: request.execution.cwd,
          agentMessage: new CursorMessageStream(),
          agentMessageIndex: 0,
          agentMessageStreamId: `cursor-msg-${runId}-${randomUUID()}`,
          mcpServer: mainsMcp, owner,
          agentThoughtBuffer: "",
          toolCallCache: new Map(),
          skippedToolCallIds: new Set(),
        };

        return {
          session,
          prompt,
          sessionId,
        };
      });
    },

    async executePrompt(
      session,
      prompt,
      onEvent,
      signal,
    ): Promise<DriverOutcome> {
      const cs = session as CursorSession;
      const timeout = config.timeout ?? 3_600_000;
      if (signal.aborted) return { status: "canceled" };

      const server = cs.owner.server;
      try { cs.owner.assertActive(); }
      catch (error) { return { status: "failed", summary: error instanceof Error ? error.message : String(error) }; }
      if (!server || !server.isRunning) {
        return { status: "failed", summary: "ACP server not running" };
      }

      // Wire abort: when signal fires, send session/cancel notification
      let execution!: CursorPromptOwner;
      const sendCancel = () => {
        if (server.isRunning) {
          try {
            server.sendNotification("session/cancel", { sessionId: cs.sessionId });
          } catch (err) {
            logError("Failed to cancel session:", err);
          }
        }
      };

      const onAbort = () => {
        if (execution.signal.aborted) return;
        execution.cancel(); sendCancel();
      };
      const emitQueued: WorkRunEventHandler = (event) => execution.project(() => onEvent(event));
      const isGrok = grokServers.has(server);
      const contextUsage = trackCursorContextUsage(cs.sessionId, isGrok, (event) => { void emitQueued(event); });
      const refreshContext = async (usageSignal: AbortSignal) => {
        if (!isGrok || noSessionInfo.has(server) || usageSignal.aborted) return;
        try {
          await contextUsage.refresh(() => server.sendRequest("_x.ai/session/info", { sessionId: cs.sessionId }, 1_500, usageSignal), usageSignal);
        } catch (error) {
          if (error instanceof CursorAcpError && error.code === -32601) noSessionInfo.add(server);
        }
      };
      const toolCalls = new Set<string>();
      try {
        execution = cs.owner.begin(cs.sessionId, {
          ownsToolCall: (id) => toolCalls.has(id),
          onNotification(method, params) {
            if (method === "session/update") contextUsage.observe(params);
            if (method === "cursor/generate_image") {
              void execution.project(async () => {
                const event = await captureCursorImage(cs.runId, cs.cwd, params);
                if (event) await onEvent(event);
              });
              return;
            }
            const p = params as { update?: { sessionUpdate?: string; title?: unknown; toolCallId?: unknown } } | undefined;
            if (method === "session/update" && p?.update?.sessionUpdate === "tool_call" && typeof p.update.toolCallId === "string") {
              toolCalls.add(p.update.toolCallId);
            }
            if (method === "session/update" && p?.update?.sessionUpdate === "session_info_update") {
              const title = typeof p.update.title === "string"
                ? p.update.title.replace(/(?:<\|eos\|>)+\s*$/, "").trim() : "";
              if (title) {
                void execution.project(() => saveNativeTitle(cs.runId, title));
              }
              return;
            }
            for (const event of mapNotification(method, params, cs)) {
              void emitQueued(event);
            }
          },
          onRequest: (id, method, params) => {
            void buildServerRequestHandler(server, cs, onEvent, execution)(id, method, params).catch((error) => logError("Cursor request handler failed:", error));
          },
        });
      } catch (error) {
        return { status: "failed", summary: error instanceof Error ? error.message : String(error) };
      }
      signal.addEventListener("abort", onAbort, { once: true });
      if (signal.aborted) onAbort();

      let outcome!: DriverOutcome;
      const stopPolling = new AbortController();
      let contextPoll: ReturnType<typeof setInterval> | undefined;
      try {
        cs.mcpServer.setEventHandler(emitQueued);
        if (isGrok && !noSessionInfo.has(server)) {
          const pollSignal = AbortSignal.any([execution.signal, stopPolling.signal]);
          let polling = false;
          const poll = () => {
            if (polling) return;
            polling = true;
            void refreshContext(pollSignal).finally(() => { polling = false; });
          };
          poll();
          // Some Grok builds only include the streamed context count on occasional updates.
          contextPoll = setInterval(poll, 5_000);
        }
        try {
          const promptResult = (await execution.run(() => server.sendRequest(
            "session/prompt",
            { sessionId: cs.sessionId, prompt: [{ type: "text", text: prompt }] },
            timeout, execution.signal,
          ))) as Record<string, unknown>;
          const stopReason = promptResult?.stopReason as string | undefined;
          outcome = { ...mapStopReasonToOutcome(stopReason), stopReason };
        } catch (err) {
          outcome = signal.aborted || execution.signal.reason instanceof CursorCanceledError ? { status: "canceled" } : {
            status: "failed", summary: err instanceof Error ? err.message : String(err),
          };
          // A timed-out prompt may still be executing in Cursor.
          if (server.isRunning && !execution.signal.aborted) {
            execution.cancel(err instanceof Error ? err : new Error(String(err)));
            sendCancel();
          }
        }
        clearInterval(contextPoll);
        stopPolling.abort();
        if (execution.running) await refreshContext(execution.signal);
        await execution.drain();
        cs.mcpServer.setEventHandler(null);

        // Flush remaining agent message buffer
        const message = cs.agentMessage.finish();
        if (message.failure && outcome.status !== "canceled") {
          // Cursor can append this close error after delivering a reply. ACP
          // also returns end_turn for real failures, so only tolerate this exact
          // diagnostic with final prose, no pending tools and a normal RPC end.
          const completedReply = message.failure === CURSOR_CLOSED_ITERABLE_DIAGNOSTIC &&
            outcome.status === "succeeded" && outcome.stopReason === "end_turn" &&
            !!message.content.trim() && cs.toolCallCache.size === 0 && !signal.aborted;
          if (completedReply) {
            logInfo("Cursor closed its response stream after end_turn; retaining the completed reply");
          } else {
            outcome = { ...outcome, status: "failed", summary: message.failure };
          }
        }
        if (message.content) {
          await onEvent({
            type: "artifact",
            kind: "report",
            content: message.content,
            metadata: { source: "agent_message", streamId: `${cs.agentMessageStreamId}-${cs.agentMessageIndex}`,
              ...(outcome.status === "succeeded" && outcome.stopReason === "end_turn" && !signal.aborted
                ? { messagePhase: "final_answer" } : {}) },
          });
        }
      } finally {
        clearInterval(contextPoll);
        stopPolling.abort();
        try {
          try { await execution.drain(); }
          finally {
            cs.mcpServer.setEventHandler(null);
            cs.agentMessage = new CursorMessageStream();
            cs.agentThoughtBuffer = "";
            cs.toolCallCache.clear(); cs.skippedToolCallIds.clear();
            for (const [source, streamId] of [
              ["agent_message_streaming", `${cs.agentMessageStreamId}-${cs.agentMessageIndex}`],
              ["agent_thought_streaming", `cursor-think-${cs.runId}`],
            ]) {
              await onEvent({ type: "artifact", kind: "report", content: "", metadata: { source }, ephemeral: true, streamId });
            }
            cs.agentMessageIndex++;
          }
        } finally {
          signal.removeEventListener("abort", onAbort);
          await execution.finish();
        }
      }
      if (execution.signal.aborted) {
        const reason: unknown = execution.signal.reason;
        return reason instanceof CursorCanceledError ? { status: "canceled" } : {
          status: "failed", summary: reason instanceof Error ? reason.message : String(reason),
        };
      }
      return outcome;
    },

    async cleanup(session): Promise<void> {
      const cs = session as CursorSession;
      await cs.owner.close();
      // Session identity survives so session/load can resume with a fresh bridge.
    },

    async canResumeSession(runId: string): Promise<boolean> {
      if (sessionIdMap.has(runId)) return true;
      const run = await runsRepo.findRunById(runId);
      if (run?.sessionId) {
        rememberSession(runId, run.sessionId);
        return true;
      }
      return !!run && runsRepo.hasForkHistory(runId);
    },

    detachSession: forgetSession,

    async deleteSession(runId: string): Promise<void> {
      forgetSession(runId);
    },

    // Same reason as Codex: this driver owns a long-lived ACP server process,
    // so config changes refresh the instance instead of replacing it.
    updateConfig(next) {
      adoptConfig(config, next as CursorAdapterConfig);
    },

    invalidateCatalogs() {
      catalogGeneration++;
      commandCacheByCwd.clear();
      quota.invalidate();
      // Effort/fast capabilities are model metadata, independent of the account.
    },

    async shutdown(): Promise<void> {
      quota.dispose();
      await lifecycle.shutdown();
      sessionIdMap.clear();

      logInfo("Shutdown complete");
    },

    async listModels(): Promise<ModelInfo[]> {
      try {
        lifecycle.assertRunning();
        loadCapsCache();
        const server = await lifecycle.ensure();
        lifecycle.check(server);
        const result = (await server.sendRequest("session/new", {
          cwd: os.homedir(),
          mcpServers: [],
        })) as Record<string, unknown>;

        lifecycle.check(server);
        const configOptions = result?.configOptions as CursorConfigOption[] | undefined;
        const modelOption = configOptions ? findCursorModelOption(configOptions) : undefined;
        const modelConfigId = modelOption?.id ?? "model";

        // Model choices: prefer the parameterized model option; fall back to the
        // legacy flat `models.availableModels` list (older CLI / untrusted cwd).
        let choices = flattenCursorSelectOptions(modelOption);
        const modelsObj = result?.models as Record<string, unknown> | undefined;
        const legacyModels = modelsObj?.availableModels as
          | Array<Record<string, unknown>>
          | undefined;
        if (choices.length === 0 && Array.isArray(legacyModels)) {
          choices = legacyModels
            .map((m) => ({
              value: String(m.modelId ?? m.id ?? ""),
              name: String(m.name ?? m.modelId ?? ""),
            }))
            .filter((c) => c.value);
        }
        if (choices.length === 0) return [];

        const currentModelId =
          (typeof modelOption?.currentValue === "string"
            ? modelOption.currentValue.trim()
            : undefined) ?? (modelsObj?.currentModelId as string | undefined);

        // The current model's options are already in this response — cache for free.
        if (currentModelId && configOptions) {
          modelCapsCache.set(currentModelId, extractCursorModelCaps(configOptions));
        }

        const seen = new Set<string>();
        const deduped: Array<{ id: string; name: string }> = [];
        for (const c of choices) {
          const id = c.value.trim();
          if (!id || seen.has(id)) continue;
          seen.add(id);
          deduped.push({ id, name: c.name });
        }

        // Match the catalog default against the *base* id (defaults may carry a
        // `[fast=true]` suffix the advertised model values don't have).
        //
        // Cursor advertises its plan-agnostic auto-routing model under the id
        // `default` (display name "Auto") — not `auto`, which is only the CLI
        // *flag* spelling.
        //
        // `currentModelId` is deliberately NOT a fallback here. The CLI persists
        // it globally, and `enrichModelCaps` rewrites it once per model as it
        // probes capabilities, so it settles on whichever id happened to be
        // probed last — it surfaced in the picker as a random model. The
        // catalog's first entry is a real preference-order signal; that value
        // is not.
        const defaultBase = resolveCatalogDefaultId(
          deduped.map((c) => c.id),
          config.defaultModel
            ? splitCursorModelSpec(config.defaultModel).baseId
            : undefined,
          ["default", "auto"],
        );

        const models = deduped.map((c) =>
          buildCursorModelInfo(c.id, c.name, c.id === defaultBase, modelCapsCache.get(c.id)),
        );

        // Discover the remaining models' capabilities in the background (isolated
        // process). On completion it persists the cache and emits `modelsUpdated`,
        // prompting the renderer to refetch with full effort/fast metadata.
        const missing = deduped.map((c) => c.id).filter((id) => !modelCapsCache.has(id));
        if (missing.length > 0) {
          void enrichModelCaps(modelConfigId, missing);
        }

        return models;
      } catch (error) {
        logError("Failed to list models:", error);
        const msg = error instanceof Error ? error.message : String(error);
        if (/auth|login|unauthorized|token/i.test(msg)) {
          throw new Error('Not authenticated. Run "agent login" to sign in.');
        }
        return [];
      }
    },

    async listCommands(workspacePath?: string): Promise<CommandInfo[]> {
      const generation = catalogGeneration;
      const cwd = workspacePath || os.homedir();
      const cached = commandCacheByCwd.get(cwd);
      if (cached) return cached;

      // Cursor streams commands via the `available_commands_update` notification
      // shortly after `session/new`. Probe on a dedicated, throwaway process so
      // we don't disturb the shared run server's notification routing.
      let probe: CursorAcpServer | null = null;
      try {
        probe = await lifecycle.probe();
        const p = probe;
        lifecycle.check(p);
        const signal = lifecycle.signal(p);
        const commands = await new Promise<CommandInfo[]>((resolve) => {
          let settled = false;
          const finish = (cmds: CommandInfo[]) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer); signal.removeEventListener("abort", onAbort);
            resolve(cmds);
          };
          const onAbort = () => finish([]);
          const timer = setTimeout(() => finish([]), 6000);
          signal.addEventListener("abort", onAbort, { once: true });
          if (signal.aborted) onAbort();
          p.setNotificationHandler((method, params) => {
            if (method !== "session/update") return;
            const update = (params as Record<string, unknown>)?.update as
              | Record<string, unknown>
              | undefined;
            if (update?.sessionUpdate === "available_commands_update") {
              clearTimeout(timer);
              finish(parseCursorCommands(update.availableCommands));
            }
          });
          p.sendRequest("session/new", { cwd, mcpServers: [] }).catch(() => {
            clearTimeout(timer);
            finish([]);
          });
        });
        lifecycle.check(p);
        if (commands.length > 0 && generation === catalogGeneration) commandCacheByCwd.set(cwd, commands);
        return commands;
      } catch (error) {
        logWarn(
          `listCommands failed: ${error instanceof Error ? error.message : String(error)}`,
        );
        return [];
      } finally {
        if (probe) {
          try {
            await lifecycle.release(probe);
          } catch {
            /* ignore */
          }
        }
      }
    },

    async getRateLimits(): Promise<RateLimitInfo | null> {
      return (await quota.read()).value;
    },

    async getAccountInfo(): Promise<AccountInfo> {
      try {
        const { stdout, stderr } = await runAgentAbout();
        const info = parseCursorAbout(stdout, stderr);
        const cli = {
          version: info.version,
          ...(process.platform === "win32"
            ? { authLoginCommand: providerLoginCommand(findCursorBinary(), ["login"]) }
            : {}),
          channel: readCursorCliChannel(),
          // Only flag genuinely-old CLIs (where `agent about` itself is
          // unsupported); recent CLIs run the parameterized picker without `lab`.
          outdated: info.commandUnsupported,
        };
        if (info.authenticated && info.email) {
          return {
            account: {
              type: "cursor",
              email: info.email,
              planType: info.subscriptionTier ?? "",
            },
            requiresOpenaiAuth: false,
            cli,
          };
        }
        return { account: null, requiresOpenaiAuth: false, cli };
      } catch (error) {
        logWarn(
          `getAccountInfo failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      return { account: null, requiresOpenaiAuth: false };
    },

    async updateCli(): Promise<CliUpdateResult> {
      const binaryPath = findCursorBinary();
      const env: Record<string, string | undefined> = {
        ...process.env,
        HOME: os.homedir(),
        PATH: providerProcessPath(binaryPath),
      };

      return new Promise<CliUpdateResult>((resolve) => {
        const child = spawn(binaryPath, ["update"], {
          env,
          stdio: ["ignore", "pipe", "pipe"],
          timeout: 120000,
        });
        let out = "";
        child.stdout?.on("data", (d: Buffer) => (out += d.toString()));
        child.stderr?.on("data", (d: Buffer) => (out += d.toString()));
        child.on("close", (code) => resolve({ success: code === 0, output: out.trim() }));
        child.on("error", (err) =>
          resolve({ success: false, output: String(err instanceof Error ? err.message : err) }),
        );
      });
    },

    nativeTitles: true,

    async generateText(prompt, options): Promise<string> {
      options?.signal?.throwIfAborted();
      // The CLI keeps one current model per process, so a live chat's process
      // must never be borrowed for a one-shot with its own model.
      const server = await lifecycle.probe();
      const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "mains-cursor-gen-"));
      let sessionId: string | undefined;
      try {
        return await generateAcpText({
          label: "Cursor", prompt, options, lifetime: lifecycle.signal(server),
          client: {
            sendRequest: (method, params, timeoutMs, signal) => server.sendRequest(method, params, timeoutMs, signal),
            respond: (id, result) => server.respondToRequest(id, result),
            respondError: (id, code, message) => server.respondToRequestError(id, code, message),
          },
          onNotification: (handler) => server.setNotificationHandler(handler),
          onRequest: (handler) => server.setServerRequestHandler(handler),
          createMessage: () => new CursorMessageStream(),
          async open(signal) {
            const opened = await server.sendRequest("session/new", { cwd, mcpServers: [] }, 30_000, signal) as {
              sessionId?: string; configOptions?: CursorConfigOption[];
            };
            if (!opened?.sessionId) throw new Error("Cursor did not return a text generation session id");
            sessionId = opened.sessionId;
            await configureTextSession(server, sessionId, opened.configOptions ?? [], options);
            signal.throwIfAborted();
            return sessionId;
          },
        });
      } finally {
        try { await lifecycle.release(server); }
        finally {
          if (sessionId && grokServers.has(server)) {
            await deleteTextSession(sessionId);
            // The CLI keeps the prompt in a folder named after the session's cwd, which only this call used.
            fs.rmSync(path.join(process.env.GROK_HOME || path.join(os.homedir(), ".grok"), "sessions", encodeURIComponent(cwd)),
              { recursive: true, force: true });
          }
          fs.rmSync(cwd, { recursive: true, force: true });
        }
      }
    },
  };
}

// ─────────────────────────────────────────────────────────────
// Pure helpers exported for testing
// ─────────────────────────────────────────────────────────────

/**
 * Map cursor's `available_commands_update` payload (`[{name, description}]`)
 * to canonical `CommandInfo[]`, deduped by name.
 */
export function parseCursorCommands(raw: unknown): CommandInfo[] {
  if (!Array.isArray(raw)) return [];
  const out: CommandInfo[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    const name =
      typeof (entry as { name?: unknown }).name === "string"
        ? (entry as { name: string }).name.trim()
        : "";
    if (!name || seen.has(name)) continue;
    seen.add(name);
    const rawDesc = (entry as { description?: unknown }).description;
    out.push({
      name,
      description: typeof rawDesc === "string" ? rawDesc.trim() || undefined : undefined,
      userFacing: true,
    });
  }
  return out;
}

/** Map cursor's stopReason taxonomy to a DriverOutcome. */
export function mapStopReasonToOutcome(stopReason: string | undefined): {
  status: DriverOutcome["status"];
  summary?: string;
} {
  if (stopReason === "cancelled") return { status: "canceled" };
  if (stopReason === "refusal")
    return { status: "failed", summary: "Agent refused the request" };
  if (stopReason === "max_tokens")
    return { status: "succeeded", summary: "Response truncated (max tokens)" };
  return { status: "succeeded" };
}


/** Parsed view of `agent about` output. `email` is null unless truly signed in. */
export interface CursorAboutInfo {
  version: string | null;
  email: string | null;
  subscriptionTier: string | null;
  authenticated: boolean;
  /** The CLI is too old to support `about` / `--format json`. */
  commandUnsupported: boolean;
}

const CURSOR_NOT_LOGGED_IN_RE = /^not logged in$|login required|authentication required/i;

function stripCursorAnsi(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/\x1b\[[0-9;]*[A-Za-z]|\x1b\].*?\x07/g, "");
}

/** Pull a value from `agent about` plain-text output: `CLI Version   2026.05.09`. */
function extractCursorAboutField(plain: string, key: string): string | undefined {
  return new RegExp(`^${key}\\s{2,}(.+)$`, "mi").exec(plain)?.[1]?.trim();
}

function normalizeCursorEmail(raw: string | undefined): string | null {
  const email = (raw ?? "").trim();
  return email && !CURSOR_NOT_LOGGED_IN_RE.test(email) ? email : null;
}

/** Best-effort read of the `channel` field from `~/.cursor/cli-config.json` (or null). */
function readCursorCliChannel(): string | null {
  try {
    const raw = fs.readFileSync(path.join(os.homedir(), ".cursor", "cli-config.json"), "utf8");
    const json = JSON.parse(raw) as { channel?: unknown };
    return typeof json.channel === "string" && json.channel.trim() ? json.channel.trim() : null;
  } catch {
    return null;
  }
}

/** Parse `agent about` output (JSON form preferred, plain-text key/value fallback). */
export function parseCursorAbout(stdout: string, stderr = ""): CursorAboutInfo {
  const trimmed = (stdout ?? "").trim();

  // Preferred: `--format json`
  if (trimmed.startsWith("{")) {
    try {
      const j = JSON.parse(trimmed) as Record<string, unknown>;
      const version = typeof j.cliVersion === "string" ? j.cliVersion.trim() : null;
      const tier =
        typeof j.subscriptionTier === "string" ? j.subscriptionTier.trim() || null : null;
      const email = normalizeCursorEmail(
        typeof j.userEmail === "string" ? j.userEmail : undefined,
      );
      return {
        version,
        subscriptionTier: tier,
        email,
        authenticated: !!email,
        commandUnsupported: false,
      };
    } catch {
      /* fall through to text parsing */
    }
  }

  const combined = `${stdout ?? ""}\n${stderr ?? ""}`;
  const lower = combined.toLowerCase();
  if (
    lower.includes("unknown command") ||
    lower.includes("unrecognized command") ||
    lower.includes("unexpected argument") ||
    lower.includes("unknown option '--format'") ||
    lower.includes("unrecognized option '--format'")
  ) {
    return {
      version: null,
      email: null,
      subscriptionTier: null,
      authenticated: false,
      commandUnsupported: true,
    };
  }

  const plain = stripCursorAnsi(combined);
  const version = extractCursorAboutField(plain, "CLI Version") ?? null;
  const tier = extractCursorAboutField(plain, "Subscription Tier") ?? null;
  const email = normalizeCursorEmail(extractCursorAboutField(plain, "User Email"));
  return {
    version,
    subscriptionTier: tier,
    email,
    authenticated: !!email,
    commandUnsupported: false,
  };
}
