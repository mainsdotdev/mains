import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PROVIDER_IDS } from "@mains/contracts/provider-ids";
import { RUN_INPUT_ERRORS } from "@mains/contracts/run-input";
import { ANTIGRAVITY_ARTIFACT_DIRECTORY } from "@mains/contracts/runs";
import { ANTIGRAVITY_PERMISSION_MODE_IDS, DEFAULT_ANTIGRAVITY_PERMISSION_MODE } from "@mains/contracts/run-settings";
import type {
  AccountInfo,
  AcquiredSession,
  AntigravityAdapterConfig,
  CliUpdateResult,
  CommandInfo,
  DriverOutcome,
  ModelInfo,
  ProviderDriver,
  RateLimitInfo,
  WorkRunContinueRequest,
  WorkRunEvent,
  WorkRunForkRequest,
  WorkRunRequest,
  WorkRunSteerRequest,
} from "../../../../../shared/adapter.types";
import { createAsyncResourceLifecycle } from "../../../../runtime/async-resource-lifecycle";
import { saveNativeTitle } from "../../../runs/native-title";
import { runsRepo } from "../../../runs/runs.repo";
import { requestToolApproval } from "../../../runs/user-input-broker";
import {
  findAntigravityBinaryPath,
  providerLoginCommand,
  providerProcessPath,
} from "../../providers.utils";
import { adoptConfig, createLogger, emitUserPromptArtifact } from "../adapter.shared";
import { ACP_FORM_CLIENT_CAPABILITIES, respondToAcpForm } from "../acp/acp-elicitation";
import {
  acpChoices,
  currentModelIdFromConfigOptions,
  effortLevelsFromConfigOptions,
  finishAcpMessage,
  finishAcpTurn,
  mapStopReasonToOutcome,
  modelsFromConfigOptions,
  projectSessionUpdate,
  type AcpConfigOption,
  type AcpPermissionOption,
  type AcpTurnProjection,
} from "../acp/acp-events";
import { AcpCanceledError, createAcpLifecycle, type AcpRuntimeScope } from "../acp/acp-lifecycle";
import { buildAcpPrompt, splitAcpImageAttachments, type AcpImageBlock } from "../acp/acp-prompt";
import { AcpStdioServer } from "../acp/acp-stdio";
import { generateAcpText, selectAcpTextModel } from "../acp/acp-text-generation";
import { createInputReceipt } from "../input-receipt-lifecycle";
import { MainsMcpStdioServer } from "../mains-mcp-server";
import { observeAntigravityCommands } from "./antigravity-commands";
import { parseAntigravityUsage } from "./antigravity-usage";

const MINIMUM_VERSION = "1.5.1";
const MINIMUM_FORK_VERSION = "1.5.23";
const LABEL = "Antigravity";
const log = createLogger("[AntigravityDriver]");
const CONVERSATION_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const AUTH_REQUIRED = /authentication required|auth_required|not authenticated|unauthorized/i;
const SLASH_COMMAND = /^\/[\w.:-]+(?=\s|$)/u;
const USAGE_COMMAND = "/usage";

interface AcpInitialization {
  protocolVersion?: number;
  agentInfo?: { version?: string };
  agentCapabilities?: {
    sessionCapabilities?: { delete?: unknown; close?: unknown; fork?: unknown };
    promptCapabilities?: { image?: boolean };
  };
}

interface AcpSessionOptions {
  configOptions?: AcpConfigOption[];
  modes?: { currentModeId?: string; availableModes?: Array<{ id: string }> };
}

interface AcpSessionSetup extends AcpSessionOptions {
  sessionId?: string;
}

type SessionSource = { method: "session/resume" | "session/fork"; sessionId: string };
type AntigravityRunRequest = WorkRunRequest | WorkRunContinueRequest | WorkRunForkRequest;

interface AntigravitySession {
  runId: string;
  sessionId: string;
  owner: AcpRuntimeScope;
  mcp: MainsMcpStdioServer;
  autoUnavailable: boolean;
  acceptsImages: boolean;
  images: AcpImageBlock[];
  promptContext?: string;
  initialInput?: {
    id: string;
    onAccepted: WorkRunContinueRequest["onInputAccepted"];
  };
}

interface AcpPromptResult { stopReason: string; usage?: DriverOutcome["usage"] }
type ConfirmedInput = { turnId: string; delivery: "queue" | "steer" };
type Steer = (request: WorkRunSteerRequest) => Promise<{ turnId: string }>;

type Discovery = { account: AccountInfo; models: ModelInfo[] };

function isOutdated(version: string | undefined): boolean {
  const match = version?.match(/^(\d+)\.(\d+)\.(\d+)/);
  if (!match) return false;
  const [, major, minor, patch] = match.map(Number);
  return major < 1 || (major === 1 && (minor < 5 || (minor === 5 && patch < 1)));
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function assertSupported(init: AcpInitialization): void {
  if (isOutdated(init.agentInfo?.version)) {
    throw new Error(`Antigravity requires CLI version ${MINIMUM_VERSION} or later.`);
  }
}

function signInError(error: unknown): unknown {
  if (!AUTH_REQUIRED.test(messageOf(error))) return error;
  return Object.assign(new Error("Antigravity needs a sign-in. Run `agy acp --login` on this computer and try again."), { cause: error });
}

function permissionOptions({ configOptions, modes }: AcpSessionOptions) {
  const config = configOptions?.find((option) => option.category === "mode" || option.id === "mode");
  return {
    configId: config?.id,
    current: config?.currentValue ?? modes?.currentModeId,
    ids: config?.id ? acpChoices(config).map((choice) => choice.value) : (modes?.availableModes ?? []).map((choice) => choice.id),
  };
}

function thoughtOption(options: AcpConfigOption[] | undefined): AcpConfigOption | undefined {
  return options?.find((option) => option.category === "thought_level" || option.id === "effort");
}

export function createAntigravityDriver(initial: AntigravityAdapterConfig = {}): ProviderDriver {
  const config = { ...initial };
  function requireBinary(): string {
    const binary = config.binary?.trim() || findAntigravityBinaryPath();
    if (!binary) throw new Error("Install Antigravity CLI (agy) on this computer.");
    return binary;
  }

  const runtimes = new WeakMap<AcpRuntimeScope, { init: AcpInitialization; binary: string; cwd: string }>();
  const activeSteers = new Map<string, Steer>();
  // Keep a small recovery window for a native ACK whose history write or IPC
  // reply failed. Normal retries use the durable user-prompt receipt.
  const confirmedInputs = new Map<string, ConfirmedInput>();
  function confirmInput(runId: string, inputId: string, receipt: ConfirmedInput) {
    confirmedInputs.set(JSON.stringify([runId, inputId]), receipt);
    if (confirmedInputs.size > 256) confirmedInputs.delete(confirmedInputs.keys().next().value!);
  }
  const lifecycle = createAcpLifecycle({
    label: LABEL,
    create: () => new AcpStdioServer(LABEL),
    async initialize(scope) {
      const binary = requireBinary();
      const cwd = scope.cwd ?? await mkdtemp(path.join(os.tmpdir(), "mains-gemini-"));
      if (!scope.cwd) scope.defer(() => rm(cwd, { recursive: true, force: true }));
      scope.check();
      await scope.native.start(binary, { PATH: providerProcessPath(binary) }, scope.signal, cwd);
      const init = await scope.connection.sendRequest("initialize", {
        protocolVersion: 1,
        clientInfo: { name: "mains", title: "Mains" },
        clientCapabilities: ACP_FORM_CLIENT_CAPABILITIES,
      }, 15_000) as AcpInitialization;
      // Some agy releases report 2 with the ACP v1 response shape.
      if (init.protocolVersion !== 1 && !(init.protocolVersion === 2 && init.agentInfo)) {
        throw new Error("Antigravity CLI returned an unsupported ACP handshake.");
      }
      runtimes.set(scope, { init, binary, cwd });
    },
  });
  const catalog = createAsyncResourceLifecycle<Discovery>({
    ttlMs: 60_000,
    retryMs: 1_000,
    cacheIf: (entry) => entry.account.account !== null,
    load: (_key, context) => lifecycle.temporary(async (scope) => {
      context.assertCurrent();
      const runtime = runtimes.get(scope)!;
      const version = runtime.init.agentInfo?.version;
      const outdated = isOutdated(version);
      const account: AccountInfo = {
        account: null,
        requiresOpenaiAuth: false,
        cli: {
          version: version ?? null,
          channel: null,
          outdated,
          compatibility: outdated ? "unsupported" : version ? "supported" : "unknown",
          minimumVersion: MINIMUM_VERSION,
          source: "configured",
          updateMethod: "cli",
          authLoginCommand: providerLoginCommand(runtime.binary, ["acp", "--login"]),
        },
      };
      if (outdated) return { account, models: [] };

      const signal = AbortSignal.any([scope.signal, context.signal, AbortSignal.timeout(45_000)]);
      let session: AcpSessionSetup & { sessionId: string };
      try {
        session = await openSession(scope, runtime.cwd, [], undefined, signal);
      } catch (error) {
        if (AUTH_REQUIRED.test(messageOf(error))) return { account, models: [] };
        throw error;
      }
      try {
        const models = modelsFromConfigOptions(session.configOptions);
        const selected = currentModelIdFromConfigOptions(session.configOptions);
        const modelOption = session.configOptions?.find((entry) => entry.category === "model" || entry.id === "model");
        // Thought levels belong to the selected model. Probe using the disposable session.
        if (modelOption?.id) {
          for (const model of models) {
            if (model.id === selected) continue;
            signal.throwIfAborted();
            const next = await setConfigOption(scope, session.sessionId, modelOption.id, model.id, signal).catch(() => {
              signal.throwIfAborted();
              return undefined;
            });
            const levels = effortLevelsFromConfigOptions(next?.configOptions);
            if (levels.length) {
              model.supportsEffort = true;
              model.supportedEffortLevels = levels;
            }
          }
        }
        const { ids } = permissionOptions(session);
        return {
          account: {
            ...account, account: { type: "antigravity" },
            antigravityPermissionModes: ANTIGRAVITY_PERMISSION_MODE_IDS.filter((mode) => ids.includes(mode)),
          },
          models,
        };
      } finally {
        await releaseDiscoverySession(scope, session.sessionId);
      }
    }),
  });

  const commandCatalog = createAsyncResourceLifecycle<CommandInfo[]>({
    ttlMs: 60_000,
    evictOnExpiry: true,
    load: (cwd, context) => lifecycle.temporary(async (scope) => {
      const runtime = runtimes.get(scope)!;
      if (isOutdated(runtime.init.agentInfo?.version)) return [];
      const signal = AbortSignal.any([scope.signal, context.signal]);
      const observer = observeAntigravityCommands(scope);
      let sessionId: string | undefined;
      try {
        ({ sessionId } = await openSession(scope, runtime.cwd, [], undefined, signal));
        return await observer.read(sessionId, signal);
      } catch (error) {
        if (AUTH_REQUIRED.test(messageOf(error))) return [];
        throw error;
      } finally {
        observer.stop();
        if (sessionId) await releaseDiscoverySession(scope, sessionId);
      }
    }, cwd || undefined),
  });

  const quota = createAsyncResourceLifecycle<RateLimitInfo | null>({
    ttlMs: 30_000,
    retryMs: 1_000,
    load: (_key, context) => lifecycle.control(async (scope) => {
      const binary = requireBinary();
      const cwd = await mkdtemp(path.join(os.tmpdir(), "mains-agy-usage-"));
      scope.defer(() => rm(cwd, { recursive: true, force: true }));
      const signal = AbortSignal.any([scope.signal, context.signal]);
      signal.throwIfAborted();
      return new Promise<RateLimitInfo | null>((resolve, reject) => {
        execFile(binary, ["usage", "--json"], {
          cwd, env: { ...process.env, PATH: providerProcessPath(binary) }, signal,
          timeout: 20_000, windowsHide: true,
        }, (error, stdout, stderr) => {
          if (signal.aborted) { reject(signal.reason); return; }
          if (error) {
            if (/unknown (?:command|subcommand)|unrecognized (?:command|subcommand)|unexpected argument ['"]?usage|authentication required|not (?:signed|logged) in|not (?:available|supported)[^\n]*api key/i.test(`${stderr}\n${stdout}`)) {
              resolve(null);
            } else reject(new Error("Could not read Antigravity account quota."));
            return;
          }
          try { resolve(parseAntigravityUsage(stdout)); }
          catch { reject(new Error("Antigravity returned an unreadable quota response.")); }
        });
      });
    }),
  });

  async function releaseDiscoverySession(scope: AcpRuntimeScope, sessionId: string): Promise<void> {
    const { init, binary } = runtimes.get(scope)!;
    const capabilities = init.agentCapabilities?.sessionCapabilities;
    let deleted = false;
    if (scope.connection.isRunning && capabilities?.delete != null) {
      deleted = await scope.connection.sendRequest("session/delete", { sessionId }, 3_000).then(() => true, () => false);
    }
    if (deleted) return;
    if (scope.connection.isRunning && capabilities?.close != null) {
      await scope.connection.sendRequest("session/close", { sessionId }, 3_000).catch(() => {});
    }
    scope.defer(() => deleteConversation(binary, sessionId));
  }

  async function openSession(
    scope: AcpRuntimeScope,
    cwd: string,
    mcpServers: Array<MainsMcpStdioServer["mcpConfig"]>,
    source?: SessionSource,
    signal?: AbortSignal,
  ): Promise<AcpSessionSetup & { sessionId: string }> {
    const method = source?.method ?? "session/new";
    const capabilities = runtimes.get(scope)?.init.agentCapabilities?.sessionCapabilities;
    if (method === "session/fork" && capabilities?.fork == null) {
      throw new Error(`This Antigravity CLI does not support ACP forks. Update to version ${MINIMUM_FORK_VERSION} or later.`);
    }
    const params = { cwd, mcpServers, ...(source && { sessionId: source.sessionId }) };
    const request = () => scope.connection.sendRequest(method, params, 30_000, signal) as Promise<AcpSessionSetup>;
    let opened: AcpSessionSetup;
    try {
      opened = await request();
    } catch (error) {
      // Cached CLI credentials are handled natively. An explicit API key can be selected headlessly.
      if (!AUTH_REQUIRED.test(messageOf(error)) || !process.env.GEMINI_API_KEY) throw error;
      await scope.connection.sendRequest("authenticate", { methodId: "gemini-api-key" }, 15_000, signal);
      opened = await request();
    }
    const id = opened?.sessionId ?? (method === "session/resume" ? source?.sessionId : undefined);
    if (method === "session/fork" && (typeof id !== "string" || !id.trim() || id === source?.sessionId)) {
      throw new Error("Antigravity did not return a new forked session.");
    }
    if (typeof id !== "string" || !id || (method === "session/resume" && id !== source?.sessionId)) {
      throw new Error("Antigravity did not return the expected session.");
    }
    return { ...opened, sessionId: id };
  }

  async function savedSessionId(runId: string): Promise<string> {
    const id = (await runsRepo.findRunById(runId))?.sessionId;
    if (!id) throw new Error("No Antigravity session is stored for this chat.");
    return id;
  }

  function openConversation(
    scope: AcpRuntimeScope,
    cwd: string,
    mcpServers: Array<MainsMcpStdioServer["mcpConfig"]>,
    source?: SessionSource,
  ) {
    return openSession(scope, cwd, mcpServers, source).catch((error: unknown) => {
      if (source && /unknown session|session[^\n]*(?:not found|does not exist)/i.test(messageOf(error))) {
        throw Object.assign(new Error("The Antigravity session is no longer available. Start a new chat to continue."), { cause: error });
      }
      throw signInError(error);
    });
  }

  function setConfigOption(
    owner: AcpRuntimeScope,
    sessionId: string,
    configId: string,
    value: string,
    signal?: AbortSignal,
  ): Promise<AcpSessionOptions> {
    return owner.connection.sendRequest("session/set_config_option", { sessionId, configId, value }, 10_000, signal) as Promise<AcpSessionOptions>;
  }

  async function applySelection(
    owner: AcpRuntimeScope,
    session: AcpSessionSetup & { sessionId: string },
    request: AntigravityRunRequest,
  ): Promise<{ model: string | undefined; autoUnavailable: boolean }> {
    let options = session.configOptions;
    const model = request.model || config.defaultModel;
    let selected = currentModelIdFromConfigOptions(options);
    const modelOption = options?.find((option) => option.category === "model" || option.id === "model");
    if (model && model !== selected && modelOption?.id) {
      const configured = await setConfigOption(owner, session.sessionId, modelOption.id, model);
      options = configured.configOptions ?? options;
      selected = currentModelIdFromConfigOptions(configured.configOptions) ?? model;
    }
    const snapshot = request.configSnapshot;
    const effort = typeof snapshot?.effortLevel === "string" ? snapshot.effortLevel : config.effortLevel;
    const thinking = thoughtOption(options);
    if (effort && thinking?.id && thinking.currentValue !== effort && acpChoices(thinking).some((choice) => choice.value === effort)) {
      const configured = await setConfigOption(owner, session.sessionId, thinking.id, effort);
      options = configured.configOptions ?? options;
    }

    const requestedMode = snapshot?.mode ?? config.mode ?? DEFAULT_ANTIGRAVITY_PERMISSION_MODE;
    const preferredMode = ANTIGRAVITY_PERMISSION_MODE_IDS.find((value) => value === requestedMode) ?? "default";
    const { configId, current: currentMode, ids } = permissionOptions({ ...session, configOptions: options });
    const autoUnavailable = preferredMode === "auto" && currentMode !== "auto" && !ids.includes("auto");
    const mode = autoUnavailable ? "default" : preferredMode;

    if (currentMode !== mode) {
      if (ids.includes(mode)) {
        if (configId) {
          const configured = await setConfigOption(owner, session.sessionId, configId, mode);
          const appliedMode = permissionOptions(configured ?? {}).current;
          if (appliedMode !== undefined && appliedMode !== mode) {
            throw new Error(`Antigravity returned permission mode "${appliedMode}" after selecting "${mode}".`);
          }
        } else {
          await owner.connection.sendRequest("session/set_mode", { sessionId: session.sessionId, modeId: mode }, 10_000);
        }
      } else if (mode !== "default" || currentMode !== undefined) {
        throw new Error(`Permission mode "${mode}" is unavailable for this Antigravity session.`);
      }
    }
    return { model: selected, autoUnavailable };
  }

  async function acquire(
    request: AntigravityRunRequest,
    message: string,
    source?: SessionSource,
  ): Promise<AcquiredSession> {
    const execution = request.execution;
    if (!execution.cwd) throw new Error("Antigravity requires a Code workspace.");
    const cwd = path.resolve(execution.cwd);
    const usage = message.trim() === USAGE_COMMAND;
    const slashCommand = SLASH_COMMAND.test(message.trimStart());
    if (usage && request.attachments?.length) throw new Error("Run /usage without attachments.");
    return lifecycle.acquire(request.runId, () => new MainsMcpStdioServer({
      workspaceId: execution.workspaceId,
      rootPath: cwd,
      runId: request.runId,
    }, "developer", { provider: PROVIDER_IDS.antigravity }), async (owner, mcp) => {
      const { init } = runtimes.get(owner)!;
      assertSupported(init);
      const observer = usage ? observeAntigravityCommands(owner) : undefined;
      let opened: AcpSessionSetup & { sessionId: string };
      try {
        opened = await openConversation(owner, cwd, [mcp.mcpConfig], source);
        const commands = await observer?.read(opened.sessionId, owner.signal);
        if (commands && !commands.some(({ name }) => name === "usage")) {
          if (source?.method !== "session/resume") await releaseDiscoverySession(owner, opened.sessionId);
          throw new Error("This Antigravity CLI does not offer /usage over ACP. Update the CLI and try again.");
        }
      } finally { observer?.stop(); }
      const { model, autoUnavailable } = usage
        ? { model: currentModelIdFromConfigOptions(opened.configOptions), autoUnavailable: false }
        : await applySelection(owner, opened, request);
      const acceptsImages = init.agentCapabilities?.promptCapabilities?.image === true;
      const { images, files } = await splitAcpImageAttachments(request.attachments, acceptsImages, owner.signal);
      const text = usage ? "" : buildAcpPrompt(slashCommand ? "" : message, {
        ...request,
        attachments: files,
        cwd,
        extraInstructions: ["systemPrompt" in request ? request.systemPrompt : undefined, request.extraInstructions].filter(Boolean).join("\n\n"),
      });
      return {
        session: {
          runId: request.runId, sessionId: opened.sessionId, owner, mcp, autoUnavailable, acceptsImages, images,
          promptContext: slashCommand ? text.trim() : undefined,
          ...("clientUserMessageId" in request && request.clientUserMessageId ? {
            initialInput: { id: request.clientUserMessageId, onAccepted: request.onInputAccepted },
          } : {}),
        } satisfies AntigravitySession,
        sessionId: opened.sessionId,
        model,
        prompt: usage ? USAGE_COMMAND : slashCommand ? message.trimStart() : text,
      };
    }, cwd);
  }

  /**
   * ACP cannot delete a conversation, and the CLI's own command leaves the
   * transcript behind. The text is already in hand, so a failure is only logged.
   */
  async function deleteConversation(binary: string, sessionId: string): Promise<void> {
    await new Promise<void>((resolve) => {
      execFile(binary, ["conversations", "clean", "--yes", sessionId], {
        env: { ...process.env, PATH: providerProcessPath(binary) }, timeout: 5_000, windowsHide: true,
      }, (error) => {
        if (error) log.warn("Could not delete a temporary Antigravity conversation:", error);
        resolve();
      });
    });
    // The folder also holds every real chat, so only an exact conversation id may name what goes.
    if (!CONVERSATION_ID.test(sessionId)) return;
    await rm(path.join(os.homedir(), ANTIGRAVITY_ARTIFACT_DIRECTORY, sessionId), { recursive: true, force: true })
      .catch((error: unknown) => log.warn("Could not delete a temporary Antigravity transcript:", error));
  }

  return {
    nativeTitles: true,

    async generateText(prompt, options): Promise<string> {
      options?.signal?.throwIfAborted();
      return lifecycle.temporary(async (scope) => {
        const { init, binary, cwd } = runtimes.get(scope)!;
        assertSupported(init);
        return generateAcpText({
          label: LABEL, client: scope.connection, prompt, options, lifetime: scope.signal,
          onNotification: scope.listen, onRequest: scope.requests,
          async open(signal) {
            const session = await openSession(scope, cwd, [], undefined, signal).catch((error: unknown) => { throw signInError(error); });
            // Runs after the CLI stops, so nothing can write the conversation back.
            scope.defer(() => deleteConversation(binary, session.sessionId));
            await selectAcpTextModel(LABEL, scope.connection, session,
              { model: options?.model, effort: options?.effort, cliDefault: config.defaultModel }, signal);
            // Fail if Plan is missing; generation must not inherit an editing mode.
            const { configId, ids } = permissionOptions(session);
            if (!ids.includes("plan")) throw new Error("Antigravity has no read-only mode for text generation.");
            if (configId) await setConfigOption(scope, session.sessionId, configId, "plan", signal);
            else await scope.connection.sendRequest("session/set_mode", { sessionId: session.sessionId, modeId: "plan" }, 10_000, signal);
            return session.sessionId;
          },
        });
      });
    },

    createSession: (request) => acquire(request, request.goal),

    async resumeSession(request) {
      const sessionId = await savedSessionId(request.runId);
      return acquire(request, request.message, { method: "session/resume", sessionId });
    },

    async forkIdleSession(request) {
      if (!request.execution.cwd) throw new Error("Antigravity requires a Code workspace.");
      const cwd = path.resolve(request.execution.cwd);
      const sessionId = await savedSessionId(request.sourceRunId);
      return lifecycle.temporary(async (scope) => {
        const { init } = runtimes.get(scope)!;
        assertSupported(init);
        // Fork the saved conversation in the same workspace. The first prompt
        // resumes the fork and attaches its own run-scoped Mains MCP server.
        const fork = await openConversation(scope, cwd, [], { method: "session/fork", sessionId });
        if (init.agentCapabilities?.sessionCapabilities?.close != null) {
          await scope.connection.sendRequest("session/close", { sessionId: fork.sessionId }, 3_000)
            .catch((error: unknown) => log.warn("Could not close the Antigravity fork:", error));
        }
        return { sessionId: fork.sessionId };
      }, cwd);
    },

    async forkSession(request) {
      const sessionId = await savedSessionId(request.sourceRunId);
      return acquire(request, request.message, { method: "session/fork", sessionId });
    },

    async canResumeSession(runId) {
      return Boolean((await runsRepo.findRunById(runId))?.sessionId);
    },

    async steerRun(request) {
      const steer = activeSteers.get(request.runId);
      if (!steer) throw new Error(RUN_INPUT_ERRORS.noActiveTurn);
      const saved = await runsRepo.findInputArtifact(request.runId, request.clientUserMessageId);
      const savedTurnId = saved?.metadata?.providerTurnId;
      if (saved?.metadata?.delivery === "steer" && typeof savedTurnId === "string") return { turnId: savedTurnId };
      const confirmed = confirmedInputs.get(JSON.stringify([request.runId, request.clientUserMessageId]));
      if (confirmed?.delivery === "steer") return { turnId: confirmed.turnId };
      if (activeSteers.get(request.runId) !== steer) throw new Error(RUN_INPUT_ERRORS.turnChanged);
      return steer(request);
    },

    async getInputStatus(runId, clientUserMessageId) {
      const receipt = confirmedInputs.get(JSON.stringify([runId, clientUserMessageId]));
      return receipt ? { accepted: true, ...receipt } : { accepted: false };
    },

    async executePrompt(nativeSession, prompt, onEvent, signal): Promise<DriverOutcome> {
      const { runId, sessionId, owner, mcp, autoUnavailable, acceptsImages, images, initialInput, promptContext } = nativeSession as AntigravitySession;
      if (signal.aborted) return { status: "canceled" };
      const acp = owner.connection;
      const streamPrefix = `antigravity-${runId}-${randomUUID()}`;
      const projection: AcpTurnProjection = {
        runId, text: "", thought: "", generation: 0, streamPrefix,
        thoughtStreamId: `${streamPrefix}-thought`, tools: new Map(),
      };
      const delivery = owner.begin(sessionId, {
        onNotification(method, params) {
          if (method !== "session/update") return;
          const update = (params as { update?: Record<string, unknown> })?.update;
          if (!update) return;
          if (update.sessionUpdate === "session_info_update") {
            const title = typeof update.title === "string" ? update.title.trim() : "";
            if (title) void delivery.project(() => saveNativeTitle(runId, title));
            return;
          }
          if (update.sessionUpdate === "agent_message_chunk" || update.sessionUpdate === "agent_thought_chunk" || update.sessionUpdate === "tool_call") {
            confirmInitialInputOnActivity();
          }
          for (const event of projectSessionUpdate(projection, update)) {
            void delivery.project(() => onEvent(event));
          }
        },
        onRequest(id, method, params) {
          const requestId = `${streamPrefix}-${id}`;
          if (method === "elicitation/create") {
            confirmInitialInputOnActivity();
            void respondToAcpForm(acp, delivery, { id, requestId, runId, providerName: LABEL, params })
              .catch(() => { /* The session can close before the reply reaches stdin. */ });
            return;
          }
          if (method !== "session/request_permission") {
            acp.respondError(id, -32601, `Unsupported Antigravity request ${method}`);
            return;
          }
          confirmInitialInputOnActivity();
          const body = params as { options?: AcpPermissionOption[]; toolCall?: { title?: string; rawInput?: unknown } };
          const input = body.toolCall?.rawInput;
          const title = body.toolCall?.title;
          void requestToolApproval({
            requestId,
            runId,
            kind: "tool_approval",
            toolName: typeof title === "string" ? title : LABEL,
            toolInput: input && typeof input === "object" && !Array.isArray(input) ? input as Record<string, unknown> : undefined,
            suppressAlwaysAllowRule: true,
            timestamp: Date.now(),
          }).then((decision) => {
            if (!delivery.running) return;
            const kind = decision.approved ? "allow_once" : "reject_once";
            const optionId = Array.isArray(body.options)
              ? body.options.find((option) => option.kind === kind)?.optionId
              : undefined;
            acp.respond(id, { outcome: optionId ? { outcome: "selected", optionId } : { outcome: "cancelled" } });
          }, () => {
            if (delivery.running) acp.respond(id, { outcome: { outcome: "cancelled" } });
          }).catch(() => { /* The session closed before the reply reached its stdin. */ });
        },
      });
      const nativeTurn = { pending: 0, sequence: 0, latest: undefined as { sequence: number; result: AcpPromptResult } | undefined };
      const completions = new Set<Promise<void>>();
      const steerInputs = new Map<string, Promise<{ turnId: string }>>();
      const turnId = delivery.id;
      const initialReceipt = initialInput ? createInputReceipt(async () => {
        confirmInput(runId, initialInput.id, { turnId, delivery: "queue" });
        await initialInput.onAccepted?.(turnId);
      }) : undefined;

      function confirmInitialInputOnActivity() {
        // Resume has no replay. The first live agent output or tool request
        // can acknowledge the initial queued prompt before its RPC completes.
        if (initialReceipt && !initialReceipt.accepted && nativeTurn.pending) {
          const receipt = initialReceipt.accept(turnId);
          void receipt.catch(() => {});
          void delivery.project(() => receipt);
        }
      }

      // Antigravity steers via a second session/prompt. It can end the old
      // RPC before the new one streams, so all admitted requests own this
      // same Mains turn until their replies and input receipts have drained.
      function submit(text: string, inlineImages: AcpImageBlock[], context?: string, accepted?: () => Promise<void>) {
        const sequence = ++nativeTurn.sequence;
        nativeTurn.pending += 1;
        const reply = acp.sendRequest("session/prompt", {
          sessionId, prompt: [
            { type: "text", text },
            ...(context ? [{ type: "text", text: context, annotations: { audience: ["assistant"] } }] : []),
            ...inlineImages,
          ],
        }, config.timeout ?? 3_600_000, delivery.signal).finally(() => { nativeTurn.pending -= 1; });
        const input = reply.then(async (value) => {
          const result = value as AcpPromptResult | undefined;
          if (typeof result?.stopReason !== "string") throw new Error("Antigravity returned an incomplete reply; delivery is unknown.");
          await accepted?.();
          if (!nativeTurn.latest || sequence > nativeTurn.latest.sequence) nativeTurn.latest = { sequence, result };
          return { turnId };
        });
        const drained = input.then(() => {}, () => {});
        completions.add(drained);
        void drained.then(() => completions.delete(drained));
        return input;
      }

      const steer: Steer = (request) => {
        if (request.message.trim() === USAGE_COMMAND) return Promise.reject(new Error("Run /usage after the current turn finishes."));
        const existing = steerInputs.get(request.clientUserMessageId);
        if (existing) return existing;
        if (!delivery.running || !nativeTurn.pending) return Promise.reject(new Error(RUN_INPUT_ERRORS.noActiveTurn));
        const input = (async () => {
          const { images: inlineImages, files } = await splitAcpImageAttachments(request.attachments, acceptsImages, delivery.signal);
          if (!delivery.running || !nativeTurn.pending) throw new Error(RUN_INPUT_ERRORS.turnChanged);
          const slash = SLASH_COMMAND.test(request.message.trimStart());
          const text = buildAcpPrompt(slash ? "" : request.message, { ...request, cwd: owner.cwd, attachments: files });
          const prior = finishAcpMessage(projection, "commentary");
          if (prior) void delivery.project(() => onEvent(prior));
          return submit(slash ? request.message.trimStart() : text, inlineImages, slash ? text.trim() : undefined, async () => {
            confirmInput(runId, request.clientUserMessageId, { turnId, delivery: "steer" });
            await emitUserPromptArtifact(onEvent, request.message, {
              ...request, contextSkills: request.skills, providerTurnId: turnId, delivery: "steer",
            });
          });
        })();
        steerInputs.set(request.clientUserMessageId, input);
        return input;
      };
      const cancel = () => {
        delivery.cancel(new AcpCanceledError("Antigravity turn stopped; pending input delivery is unknown."));
        if (acp.isRunning) {
          try { acp.sendNotification("session/cancel", { sessionId }); }
          catch { /* Cleanup still owns the child process. */ }
        }
      };
      signal.addEventListener("abort", cancel, { once: true });
      mcp.setEventHandler((event) => delivery.project(() => onEvent(event)));
      try {
        if (signal.aborted) cancel();
        if (autoUnavailable) {
          await delivery.project(() => onEvent({
            type: "log", level: "info", message: "Antigravity is using Ask because Auto is unavailable for this session.",
          }));
        }
        delivery.signal.throwIfAborted();
        activeSteers.set(runId, steer);
        const primaryError = await submit(prompt, images, promptContext, initialReceipt ? () => initialReceipt.accept(turnId) : undefined)
          .then(() => undefined, (error: unknown) => error);
        while (completions.size) await Promise.all([...completions]);
        const result = nativeTurn.latest?.result;
        if (!result) throw primaryError ?? new Error("Antigravity did not complete the prompt.");
        await delivery.drain();
        delivery.signal.throwIfAborted();
        const outcome = mapStopReasonToOutcome(result.stopReason, LABEL);
        const final = finishAcpTurn(projection, outcome.status === "succeeded");
        if (final) await onEvent(final);
        if (prompt === USAGE_COMMAND && outcome.status === "succeeded") quota.invalidate();
        return { ...outcome, stopReason: result.stopReason, usage: result.usage };
      } catch (error) {
        if (signal.aborted || delivery.signal.reason instanceof AcpCanceledError) {
          return { status: "canceled" };
        }
        return { status: "failed", summary: messageOf(error) };
      } finally {
        if (activeSteers.get(runId) === steer) activeSteers.delete(runId);
        try {
          await delivery.drain();
          const previews: Array<Pick<Extract<WorkRunEvent, { type: "artifact" }>, "streamId" | "metadata">> = [];
          if (projection.text) previews.push({
            streamId: `${streamPrefix}-${projection.generation}`,
            metadata: { source: "agent_message_streaming" },
          });
          if (projection.thought) previews.push({
            streamId: projection.thoughtStreamId,
            metadata: { source: "agent_thought_streaming" },
          });
          for (const preview of previews) {
            await onEvent({ type: "artifact", kind: "report", content: "", ephemeral: true, ...preview });
          }
        } finally {
          mcp.setEventHandler(null);
          signal.removeEventListener("abort", cancel);
          await delivery.finish();
        }
      }
    },

    cleanup: (session) => (session as AntigravitySession).owner.close(),
    async listModels() {
      const { value } = await catalog.read();
      // The saved preference can change without invalidating native discovery.
      const selected = config.defaultModel && value.models.some((model) => model.id === config.defaultModel)
        ? config.defaultModel : value.models.find((model) => model.isDefault)?.id;
      return value.models.map((model) => ({ ...model, isDefault: model.id === selected }));
    },
    async getAccountInfo() { return (await catalog.read()).value.account; },
    async listCommands(workspacePath) {
      return (await commandCatalog.read(workspacePath ? path.resolve(workspacePath) : "")).value;
    },
    async getRateLimits() { return (await quota.read()).value; },
    updateCli() {
      return lifecycle.control(({ signal }) => {
        const binary = requireBinary();
        return new Promise<CliUpdateResult>((resolve) => {
          execFile(binary, ["update"], {
            env: { ...process.env, PATH: providerProcessPath(binary) },
            timeout: 120_000,
            signal,
            windowsHide: true,
          }, (error, stdout, stderr) => {
            const output = [stdout.trim(), stderr.trim()].filter(Boolean).join("\n");
            resolve({ success: !error, output: output || error?.message || "" });
          });
        });
      });
    },
    updateConfig(next) { adoptConfig(config, next as AntigravityAdapterConfig); },
    invalidateCatalogs() { catalog.invalidate(); commandCatalog.invalidate(); quota.invalidate(); },
    async shutdown() { catalog.dispose(); commandCatalog.dispose(); quota.dispose(); await lifecycle.shutdown(); confirmedInputs.clear(); },
  };
}
