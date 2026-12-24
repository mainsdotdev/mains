import { providersRepo } from "./providers.repo";
import { createHash } from "node:crypto";
import { rememberSkillDocuments } from "./skill-document-paths";
import { detectInstalledClis } from "./providers.utils";
import type {
  CreateProviderPayload,
  UpdateProviderPayload,
  UpdateRunSettingsPayload,
  ProviderResponse,
  DetectedClisResponse,
} from "./providers.dto";
import { isEffortLevel } from "@mains/contracts/effort-levels";
import { isProviderId, LEGACY_COPILOT_PROVIDER_ID, PROVIDER_IDS } from "@mains/contracts/provider-ids";
import type { RateLimitReadMode } from "@mains/contracts/provider-usage";
import type { SetCodexHookEnabledInput } from "@mains/contracts/codex-hooks";
import { CLAUDE_OUTPUT_STYLES, type ClaudeOutputStyle, type MobileProviderSettings } from "@mains/contracts/mobile-provider-settings";
import type { MobileGoalChange, MobileGoalSummary } from "@mains/contracts/provider-goals";
import { mobileClaudeOutputStyle, mobileProviderAccount, mobileProviderCli, mobileProviderUsage } from "./providers.mobile-settings";
import { ACCOUNT_ID } from "../account";
import { runsService, type RunResponse } from "../runs";
import { assertWorkspacePathExists, workspaceService } from "../workspace";
import {
  permissionConfigKeyFor,
  permissionModeIdsFor,
  RUN_SETTING_CONFIG_KEYS,
} from "@mains/contracts/run-settings";
import {
  listModelsForProvider,
  listCommandsForProvider,
  listSkillsForProvider,
  getAccountInfoForProvider,
  createWorkAdapter,
  updateCliForProvider,
  listPluginsForProvider,
  listInstalledPluginsForProvider,
  readPluginForProvider,
  installPluginForProvider,
  uninstallPluginForProvider,
  setPluginEnabledForProvider,
  getCodexPermissionsForProvider,
  listCodexHooksForProvider,
  setCodexHookEnabledForProvider,
  getCodexMemorySettingsForProvider,
  setCodexMemorySettingForProvider,
  resetCodexMemoriesForProvider,
  updatePluginForProvider,
  listConnectorsForProvider,
  startConnectorOAuthForProvider,
  getRateLimitsForProvider,
  listRealtimeVoicesForProvider,
  selectRealtimeVoiceForProvider,
  consumeRateLimitResetCreditForProvider,
  setGoalForProvider,
  getGoalForProvider,
  clearGoalForProvider,
  refreshWorkAdapterConfig,
  type ModelInfo,
  type CommandInfo,
  type SkillInfo,
  type PluginListResponse,
  type PluginDetail,
  type AccountInfo,
  type CliUpdateResult,
  type ConnectorOAuthStartResult,
  type ConnectorOverview,
} from "./adapters";
import type { CodexMemorySetting, CodexMemorySettings, PluginScope } from "../../../shared/adapter.types";
import type {
  ConsumeRateLimitResetCreditOutcome,
  ConsumeRateLimitResetCreditParams,
  RateLimitInfo,
  GoalInfo,
  GoalMutationOrigin,
  GoalSetParams,
  GoalWriteGuard,
} from "../../../shared/adapter.types";

// Older runs still reference the retired row. Keep it in storage and out of
// provider discovery, configuration and execution, even if it was enabled.
function isCurrentProvider(provider: ProviderResponse): boolean {
  return provider.id !== LEGACY_COPILOT_PROVIDER_ID;
}

function assertCurrentProviderId(id: string): void {
  if (id === LEGACY_COPILOT_PROVIDER_ID) throw new Error("This provider is no longer supported");
}

/** Resolve a provider and require it to be enabled — the shared preamble of
 * every adapter-backed operation. */
async function requireEnabledProvider(id: string): Promise<ProviderResponse> {
  assertCurrentProviderId(id);
  const provider = await providersRepo.findById(id);
  if (!provider) throw new Error("Provider not found");
  if (!provider.isEnabled) throw new Error("Provider is not enabled");
  return provider;
}

async function codexHookWorkspace(workspaceId?: string): Promise<string | undefined> {
  if (workspaceId === undefined) return undefined;
  if (typeof workspaceId !== "string" || !workspaceId) throw new Error("Invalid hook workspace.");
  const workspace = await workspaceService.get(workspaceId);
  if (!workspace || workspace.accountId !== ACCOUNT_ID || workspace.isReplica || workspace.isArchived) {
    throw new Error("This workspace is unavailable on the selected backend.");
  }
  assertWorkspacePathExists(workspace.rootPath, workspace.name);
  return workspace.rootPath;
}

function validateGoalRunId(runId: string): void {
  if (typeof runId !== "string" || !runId || runId.length > 256) throw new Error("Invalid conversation ID.");
}

function eligibleGoalRun(run: RunResponse | null): run is RunResponse {
  return !!run && run.accountId === ACCOUNT_ID && run.providerId === PROVIDER_IDS.codex && !run.isReplica && !run.isArchived;
}

function goalRevision(runId: string, goal: GoalInfo): string {
  return createHash("sha256").update(JSON.stringify([runId, goal.threadId, goal.createdAt, goal.objective, goal.status])).digest("hex");
}

function parseMobileGoalChange(input: unknown): MobileGoalChange {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("Invalid goal change.");
  const { action, expectedRevision, objective } = input as Record<string, unknown>;
  const fields = action === "edit" ? ["action", "expectedRevision", "objective"] : ["action", "expectedRevision"];
  if (Object.keys(input).some((key) => !fields.includes(key)) || typeof expectedRevision !== "string" || !/^[a-f0-9]{64}$/.test(expectedRevision)) {
    throw new Error("Invalid goal change.");
  }
  if (action === "edit") {
    if (typeof objective !== "string" || !objective.trim() || Array.from(objective.trim()).length > 2048) {
      throw new Error("Enter a goal objective of up to 2,048 characters.");
    }
    return { action, expectedRevision, objective: objective.trim() };
  }
  if (action === "pause" || action === "resume" || action === "clear") return { action, expectedRevision };
  throw new Error("Invalid goal change.");
}

// ─────────────────────────────────────────────────────────────
// Providers Service
//
// Throw-style: methods return plain values and throw on failure; the
// ServiceResponse envelope is applied by handle() at the IPC seam.
// Single-item reads return null for absence (see CONTEXT.md
// "absence rule").
// ─────────────────────────────────────────────────────────────
export const providersService = {
  async getAll(): Promise<ProviderResponse[]> {
    return (await providersRepo.findAll()).filter(isCurrentProvider);
  },

  async getById(id: string): Promise<ProviderResponse | null> {
    return id === LEGACY_COPILOT_PROVIDER_ID ? null : providersRepo.findById(id);
  },

  async getByKind(
    kind: "llm_runtime" | "agent_runtime",
  ): Promise<ProviderResponse[]> {
    return (await providersRepo.findByKind(kind)).filter(isCurrentProvider);
  },

  async getEnabled(): Promise<ProviderResponse[]> {
    return (await providersRepo.findEnabled()).filter(isCurrentProvider);
  },

  async create(payload: CreateProviderPayload): Promise<string> {
    assertCurrentProviderId(payload.id);
    const existing = await providersRepo.findById(payload.id);
    if (existing) {
      throw new Error("Provider with this ID already exists");
    }

    return providersRepo.insert(payload);
  },

  async update(
    id: string,
    payload: UpdateProviderPayload,
  ): Promise<ProviderResponse> {
    assertCurrentProviderId(id);
    const updated = await providersRepo.update(id, payload);
    if (!updated) {
      throw new Error("Provider not found");
    }

    // Push the new config into the live adapter. Dropping it from the cache
    // instead would strand the driver's long-lived processes: the replacement
    // Codex app-server can't resume a thread the orphan still has open
    // ("already has an active writer").
    refreshWorkAdapterConfig(updated);

    return updated;
  },

  /**
   * Edit the settings the composer's toolbar changes — effort, permission /
   * sandbox mode, fast mode, Codex's goal and plan modes — as one narrow,
   * patch-shaped write. The desktop toolbar still goes through `update` with
   * the whole config; this exists for paired devices, which must neither
   * round-trip credentials nor reach the rest of the config. Mirrors the
   * renderer's `use-provider-models.ts` handlers: Codex stores
   * effort as `modelReasoningEffort` and infers thinking from it. Claude and
   * Cursor keep `thinkingMode` + `effortLevel` (an explicit level turns
   * ultracode off); fast mode is Codex's "fast" service tier and a boolean
   * elsewhere; goal and plan are Codex-only and mutually exclusive.
   */
  async updateRunSettings(
    id: string,
    patch: UpdateRunSettingsPayload,
  ): Promise<ProviderResponse> {
    assertCurrentProviderId(id);
    const voice = patch.realtimeVoice;
    if (voice !== undefined && (id !== PROVIDER_IDS.codex || typeof voice !== "string" || !voice || voice.length > 128)) {
      throw new Error("Invalid Codex voice");
    }

    const changes: Record<string, unknown> = {};
    if (patch.effortLevel !== undefined) {
      if (typeof patch.effortLevel !== "string") {
        throw new Error("Invalid effort level: expected a string");
      }
      // App-server effort identifiers are opaque; preserve them on this path
      // just as the conversation settings and model catalog do.
      const opaqueEffort = id === PROVIDER_IDS.codex || id === PROVIDER_IDS.opencode || id === PROVIDER_IDS.antigravity || id === PROVIDER_IDS.pi;
      const level = opaqueEffort
        ? patch.effortLevel
        : patch.effortLevel.trim().toLowerCase();
      if (!opaqueEffort && level && !isEffortLevel(level)) {
        throw new Error(`Unknown effort level "${patch.effortLevel}"`);
      }
      if (id === PROVIDER_IDS.codex) {
        changes.modelReasoningEffort = level || undefined;
        changes.thinkingMode = !!level;
      } else {
        changes.effortLevel = level || undefined;
        changes.thinkingMode = !!level;
        changes.ultracode = false;
      }
    }

    if (patch.permissionMode !== undefined) {
      const mode = String(patch.permissionMode);
      const key = permissionConfigKeyFor(id);
      if (!key || !permissionModeIdsFor(id).includes(mode)) {
        throw new Error(`Unknown permission mode "${mode}" for ${id}`);
      }
      changes[key] = mode;
      if (id === PROVIDER_IDS.codex) changes.permissionProfile = "";
    }

    if (patch.fastMode !== undefined) {
      const on = patch.fastMode === true;
      if (id === PROVIDER_IDS.codex) {
        changes.serviceTier = on ? "fast" : undefined;
      } else {
        changes.fastMode = on;
      }
    }

    if (patch.goalMode !== undefined) {
      if (id !== PROVIDER_IDS.codex) throw new Error("Goal mode is a Codex setting");
      changes.goalMode = patch.goalMode === true;
      if (changes.goalMode) changes.planMode = false;
    }

    if (patch.planMode !== undefined) {
      if (id !== PROVIDER_IDS.codex) {
        throw new Error('Plan mode is a Codex toggle; elsewhere it is the "plan" permission mode');
      }
      changes.planMode = patch.planMode === true;
      if (changes.planMode) changes.goalMode = false;
    }

    let accountVoice: string | undefined;
    if (voice !== undefined) {
      const provider = await requireEnabledProvider(id);
      const scope = await selectRealtimeVoiceForProvider(provider, voice);
      if (scope === "account") accountVoice = voice;
      else changes.realtimeVoice = voice;
    }

    // Apply the settings over the latest row after any native account request.
    const provider = await providersRepo.findById(id);
    if (!provider) throw new Error("Provider not found");
    let updated = provider;
    if (accountVoice === undefined || Object.keys(changes).length > 0) {
      const config = { ...provider.config };
      for (const [key, value] of Object.entries(changes)) {
        if (value === undefined) delete config[key];
        else config[key] = value;
      }
      updated = await providersService.update(id, { config });
    }
    // Older phones confirm the selection from the returned provider row.
    return accountVoice === undefined
      ? updated
      : { ...updated, config: { ...updated.config, realtimeVoice: accountVoice } };
  },

  async delete(id: string): Promise<void> {
    assertCurrentProviderId(id);
    await providersRepo.delete(id);
  },

  async enable(id: string): Promise<void> {
    assertCurrentProviderId(id);
    await providersRepo.setEnabled(id, true);
  },

  async disable(id: string): Promise<void> {
    assertCurrentProviderId(id);
    await providersRepo.setEnabled(id, false);
  },

  async getModels(id: string): Promise<ModelInfo[]> {
    const provider = await requireEnabledProvider(id);
    return listModelsForProvider(provider);
  },

  async getCommands(
    id: string,
    workspacePath?: string,
  ): Promise<CommandInfo[]> {
    const provider = await requireEnabledProvider(id);
    return listCommandsForProvider(provider, workspacePath);
  },

  async getSkills(id: string, workspacePath?: string): Promise<SkillInfo[]> {
    const provider = await requireEnabledProvider(id);
    const skills = await listSkillsForProvider(provider, workspacePath);
    await rememberSkillDocuments(id, workspacePath, skills);
    return skills;
  },

  async getRateLimits(id: string, mode?: RateLimitReadMode): Promise<RateLimitInfo | null> {
    const provider = await requireEnabledProvider(id);
    if (id === PROVIDER_IDS.codex && mode === "summary") return getRateLimitsForProvider(provider, mode);
    return getRateLimitsForProvider(provider);
  },

  async getRealtimeVoices(id: string): Promise<import("@mains/contracts/realtime").RealtimeVoiceCatalog | null> {
    const provider = await requireEnabledProvider(id);
    const catalog = await listRealtimeVoicesForProvider(provider);
    const localVoice = provider.config?.realtimeVoice;
    // Older paired clients use defaultVoice as the effective selection.
    return catalog && !catalog.accountPreference && typeof localVoice === "string" && catalog.voices.includes(localVoice)
      ? { ...catalog, defaultVoice: localVoice }
      : catalog;
  },

  async consumeRateLimitResetCredit(
    id: string,
    params: ConsumeRateLimitResetCreditParams,
  ): Promise<ConsumeRateLimitResetCreditOutcome> {
    if (
      !params ||
      typeof params.idempotencyKey !== "string" ||
      !params.idempotencyKey.trim()
    ) {
      throw new Error("A reset idempotency key is required.");
    }
    const provider = await requireEnabledProvider(id);
    return consumeRateLimitResetCreditForProvider(provider, params);
  },

  async setGoal(
    id: string,
    runId: string,
    params: GoalSetParams,
  ): Promise<GoalInfo | null> {
    const provider = await requireEnabledProvider(id);
    return setGoalForProvider(provider, runId, params);
  },

  async getGoal(id: string, runId: string): Promise<GoalInfo | null> {
    const provider = await requireEnabledProvider(id);
    return getGoalForProvider(provider, runId);
  },

  async getMobileGoalSummary(runId: string): Promise<MobileGoalSummary | null> {
    validateGoalRunId(runId);
    const run = await runsService.getRunById(runId);
    if (!eligibleGoalRun(run)) return null;
    const goal = await this.getGoal(PROVIDER_IDS.codex, runId);
    if (!goal) return null;
    const root = await runsService.getRunExecutionRoot(runId);
    const current = await runsService.getRunById(runId);
    if (!eligibleGoalRun(current) || (current.sessionId && current.sessionId !== goal.threadId) || current.workspaceId !== run.workspaceId) return null;
    const prefix = root && (root.endsWith("/") ? root : root + "/");
    const objective = Array.from((prefix ? goal.objective.split(prefix).join("") : goal.objective).trim());
    if (!objective.length) return null;
    return {
      objective: objective.slice(0, 2048).join(""),
      ...(objective.length > 2048 ? { objectiveTruncated: true } : {}),
      revision: goalRevision(runId, goal),
      status: goal.status.slice(0, 64),
      ...(goal.tokensUsed !== undefined && Number.isSafeInteger(goal.tokensUsed) && goal.tokensUsed >= 0 ? { tokensUsed: goal.tokensUsed } : {}),
      ...(goal.timeUsedSeconds !== undefined && Number.isSafeInteger(goal.timeUsedSeconds) && goal.timeUsedSeconds >= 0 ? { timeUsedSeconds: goal.timeUsedSeconds } : {}),
    };
  },

  async changeMobileGoal(runId: string, input: unknown): Promise<{ applied: true }> {
    validateGoalRunId(runId);
    const change = parseMobileGoalChange(input);
    const run = await runsService.getRunById(runId);
    if (!eligibleGoalRun(run)) throw new Error("This Codex goal is unavailable.");
    const provider = await requireEnabledProvider(PROVIDER_IDS.codex);
    const guard: GoalWriteGuard = {
      async ownsRun() {
        const current = await runsService.getRunById(runId);
        return eligibleGoalRun(current) && current.workspaceId === run.workspaceId && (!run.sessionId || current.sessionId === run.sessionId);
      },
      matches(goal) {
        if (goalRevision(runId, goal) !== change.expectedRevision) return false;
        switch (change.action) {
          case "edit": return goal.status !== "complete";
          case "pause": return goal.status === "active";
          case "resume": return goal.status === "paused";
          case "clear": return true;
        }
      },
    };
    const applied = change.action === "clear"
      ? await clearGoalForProvider(provider, runId, "user", guard)
      : await setGoalForProvider(provider, runId, change.action === "edit"
        ? { objective: change.objective, origin: "user" }
        : { status: change.action === "pause" ? "paused" : "active", origin: "user" }, guard);
    if (!applied) throw new Error("Couldn’t change this goal. Check its current state and try again.");
    return { applied: true };
  },

  async clearGoal(id: string, runId: string, origin?: GoalMutationOrigin): Promise<boolean> {
    const provider = await requireEnabledProvider(id);
    return clearGoalForProvider(provider, runId, origin);
  },

  async getAccountInfo(id: string): Promise<AccountInfo> {
    const provider = await requireEnabledProvider(id);
    return getAccountInfoForProvider(provider);
  },

  async testCodexConnection() {
    const provider = await requireEnabledProvider(PROVIDER_IDS.codex);
    const adapter = createWorkAdapter(provider);
    if (!adapter.testCodexConnection) throw new Error("Codex connection testing is unavailable.");
    return adapter.testCodexConnection();
  },

  async getMobileSettings(id: unknown): Promise<MobileProviderSettings> {
    if (!isProviderId(id)) throw new Error("Unknown provider");
    const provider = await providersRepo.findById(id);
    const kind = id === PROVIDER_IDS.claude ? "claude" : id;
    const hasUsage = id === PROVIDER_IDS.claude || id === PROVIDER_IDS.codex;
    const [account, usage, installed] = await Promise.all([
      provider?.isEnabled ? getAccountInfoForProvider(provider).catch(() => undefined) : undefined,
      provider?.isEnabled && hasUsage ? getRateLimitsForProvider(provider).catch(() => null) : null,
      providersService.detectInstalled().then(result => result[kind]).catch(() => undefined),
    ]);
    return { id, enabled: provider?.isEnabled === true,
      ...(account && { account: mobileProviderAccount(account.account) }),
      ...(id === PROVIDER_IDS.antigravity && account?.antigravityPermissionModes && { antigravityPermissionModes: account.antigravityPermissionModes }),
      cli: mobileProviderCli(account?.cli, installed), ...(usage && { usage: mobileProviderUsage(id, usage) }),
      ...(id === PROVIDER_IDS.claude && { outputStyle: mobileClaudeOutputStyle(provider?.config?.outputStyle) }) };
  },

  setMobileClaudeOutputStyle(style: unknown): { outputStyle: string | null } {
    if (style !== null && !CLAUDE_OUTPUT_STYLES.some(value => value === style)) throw new Error("Invalid Claude output style");
    const updated = providersRepo.setClaudeOutputStyle(style as ClaudeOutputStyle | null);
    if (!updated) throw new Error("Claude is not enabled on this computer");
    refreshWorkAdapterConfig(updated);
    return { outputStyle: mobileClaudeOutputStyle(updated.config?.outputStyle) };
  },

  async updateCli(id: string): Promise<CliUpdateResult> {
    const provider = await requireEnabledProvider(id);
    return updateCliForProvider(provider);
  },

  async getPlugins(id: string, signal?: AbortSignal): Promise<PluginListResponse> {
    const provider = await requireEnabledProvider(id);
    return listPluginsForProvider(provider, signal);
  },

  async getInstalledPlugins(id: string): Promise<PluginListResponse> {
    const provider = await requireEnabledProvider(id);
    return listInstalledPluginsForProvider(provider);
  },

  async readPlugin(
    id: string,
    pluginName: string,
    marketplacePath: string,
    pluginId?: string,
  ): Promise<PluginDetail> {
    const provider = await requireEnabledProvider(id);
    return readPluginForProvider(provider, pluginName, marketplacePath, pluginId);
  },

  async installPlugin(
    id: string,
    pluginId: string,
    scope?: PluginScope,
  ): Promise<void> {
    const provider = await requireEnabledProvider(id);
    await installPluginForProvider(provider, pluginId, scope);
  },

  async uninstallPlugin(id: string, pluginId: string): Promise<void> {
    const provider = await requireEnabledProvider(id);
    await uninstallPluginForProvider(provider, pluginId);
  },

  async setPluginEnabled(
    id: string,
    pluginId: string,
    enabled: boolean,
  ): Promise<void> {
    const provider = await requireEnabledProvider(id);
    await setPluginEnabledForProvider(provider, pluginId, enabled);
  },

  async getCodexPermissions(id: string, cwd?: string) {
    const provider = await requireEnabledProvider(id);
    if (cwd !== undefined && (typeof cwd !== "string" || !cwd || cwd.length > 32_768)) throw new Error("Invalid permission workspace");
    return getCodexPermissionsForProvider(provider, cwd);
  },

  async listCodexHooks(workspaceId?: string) {
    const provider = await requireEnabledProvider(PROVIDER_IDS.codex);
    return listCodexHooksForProvider(provider, await codexHookWorkspace(workspaceId));
  },

  async setCodexHookEnabled(input: SetCodexHookEnabledInput): Promise<void> {
    if (!input || typeof input.key !== "string" || !input.key ||
        typeof input.revision !== "string" || !input.revision || typeof input.enabled !== "boolean") {
      throw new Error("Invalid Codex hook change.");
    }
    const provider = await requireEnabledProvider(PROVIDER_IDS.codex);
    await setCodexHookEnabledForProvider(provider, input, await codexHookWorkspace(input.workspaceId));
  },

  async getCodexMemorySettings(id: string): Promise<CodexMemorySettings> {
    const provider = await requireEnabledProvider(id);
    return getCodexMemorySettingsForProvider(provider);
  },

  async setCodexMemorySetting(
    id: string,
    setting: CodexMemorySetting,
    enabled: boolean,
  ): Promise<void> {
    const provider = await requireEnabledProvider(id);
    await setCodexMemorySettingForProvider(provider, setting, enabled);
  },

  async resetCodexMemories(id: string): Promise<void> {
    const provider = await requireEnabledProvider(id);
    await resetCodexMemoriesForProvider(provider);
  },

  async updatePlugin(id: string, pluginId: string): Promise<void> {
    const provider = await requireEnabledProvider(id);
    await updatePluginForProvider(provider, pluginId);
  },

  async getConnectors(
    id: string,
    forceRefresh = false,
  ): Promise<ConnectorOverview> {
    const provider = await requireEnabledProvider(id);
    return listConnectorsForProvider(provider, forceRefresh);
  },

  async startConnectorOAuth(
    id: string,
    serverName: string,
  ): Promise<ConnectorOAuthStartResult> {
    const provider = await requireEnabledProvider(id);
    return startConnectorOAuthForProvider(provider, serverName);
  },

  async detectInstalled(): Promise<DetectedClisResponse> {
    const [claude, codex, cursor, opencode, antigravity, pi] = await Promise.all([
      providersRepo.findById(PROVIDER_IDS.claude),
      providersRepo.findById(PROVIDER_IDS.codex),
      providersRepo.findById(PROVIDER_IDS.cursor),
      providersRepo.findById(PROVIDER_IDS.opencode),
      providersRepo.findById(PROVIDER_IDS.antigravity),
      providersRepo.findById(PROVIDER_IDS.pi),
    ]);
    const binary = (provider: typeof claude) =>
      typeof provider?.config?.binary === "string" && provider.config.binary
        ? provider.config.binary
        : undefined;
    return detectInstalledClis({
      claude: binary(claude),
      codex: binary(codex),
      cursor: binary(cursor),
      opencode: binary(opencode),
      antigravity: binary(antigravity),
      pi: binary(pi),
    });
  },
};

/**
 * The provider row a paired device may see. `config` is the Mac's settings
 * blob, credentials included. A device gets the composer's run-settings keys
 * and the confirmed voice on a selection response. Catalog reads supply the
 * current voice independently of the stored legacy setting.
 */
export function providerForPairedDevice(provider: ProviderResponse, includeVoice = false): ProviderResponse {
  if (!provider.config) return provider;
  const config: Record<string, unknown> = {};
  for (const key of RUN_SETTING_CONFIG_KEYS) {
    if (key in provider.config) config[key] = provider.config[key];
  }
  // Voice is a provider preference, not a per-conversation model snapshot.
  if (includeVoice && provider.id === PROVIDER_IDS.codex && typeof provider.config.realtimeVoice === "string") {
    config.realtimeVoice = provider.config.realtimeVoice;
  }
  return { ...provider, config };
}
