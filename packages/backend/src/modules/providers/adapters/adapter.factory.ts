// ─────────────────────────────────────────────────────────────
// Work Run Adapter Factory
// Creates appropriate adapter based on provider configuration
// ─────────────────────────────────────────────────────────────

import { createPluginMutationLifecycle, type PluginMutation } from "../../../../shared/plugin-mutation-lifecycle";
import { ResourceCleanupError } from "../../../runtime/resource-lifecycle";
import type { ProviderResponse } from "../providers.dto";
import type { RateLimitReadMode } from "@mains/contracts/provider-usage";
import { providerAccountCacheKey, providerCatalogConfigKey } from "../../../../shared/provider-catalog";
import type {
  WorkRunAdapter,
  AdapterConfig,
  CopilotAdapterConfig,
  ClaudeCodeAdapterConfig,
  CodexAdapterConfig,
  CursorAdapterConfig,
  OpenCodeAdapterConfig,
  AntigravityAdapterConfig,
  ModelInfo,
  CommandInfo,
  SkillInfo,
  PluginListResponse,
  PluginDetail,
  PluginScope,
  AccountInfo,
  ConsumeRateLimitResetCreditParams,
  ConsumeRateLimitResetCreditOutcome,
  ConnectorOAuthStartResult,
  ConnectorOverview,
} from "../../../../shared/adapter.types";
import { createClaudeDriver } from "./claude/claude.driver";
import { createCodexDriver } from "./codex/codex.driver";
import { createCopilotDriver } from "./copilot/copilot.driver";
import { createCursorDriver } from "./cursor/cursor.driver";
import { createAntigravityDriver } from "./antigravity/antigravity.driver";
import { createOpenCodeDriver } from "./opencode/opencode.driver";
import { createWorkRunAdapter } from "./work-run-core";
import {
  PROVIDER_IDS,
  SUPPORTED_PROVIDER_IDS,
  type ProviderId,
  isProviderId,
} from "@mains/contracts/provider-ids";

/**
 * Known provider IDs that support work runs.
 * Re-exported from the canonical provider-ids registry for legacy call sites
 * that still import from this module.
 */
export const SUPPORTED_WORK_PROVIDERS = SUPPORTED_PROVIDER_IDS;
export type SupportedWorkProvider = ProviderId;

export const isSupportedWorkProvider = isProviderId as (
  providerId: string,
) => providerId is SupportedWorkProvider;

/**
 * Cache of adapter instances by provider ID
 * We reuse adapters to maintain connection state
 */
const adapterCache = new Map<string, WorkRunAdapter>();
const catalogConfigKeys = new WeakMap<WorkRunAdapter, string>();
const accountKeys = new WeakMap<WorkRunAdapter, string>();

function refreshAdapterConfig(adapter: WorkRunAdapter, config: AdapterConfig): void {
  const next = providerCatalogConfigKey(config);
  const previous = catalogConfigKeys.get(adapter);
  adapter.updateConfig?.(config);
  catalogConfigKeys.set(adapter, next);
  if (previous !== undefined && previous !== next) adapter.invalidateCatalogs?.();
}

/**
 * The adapter config for a provider: its stored `config` blob plus the
 * `defaultModel` column, which lives outside it.
 */
function buildAdapterConfig(provider: ProviderResponse): AdapterConfig {
  switch (provider.id) {
    case PROVIDER_IDS.copilot:
      return {
        ...(provider.config as CopilotAdapterConfig | null),
        defaultModel: provider.defaultModel ?? undefined,
      } satisfies CopilotAdapterConfig;

    case PROVIDER_IDS.claude:
      return {
        ...(provider.config as ClaudeCodeAdapterConfig | null),
        defaultModel: provider.defaultModel ?? undefined,
      } satisfies ClaudeCodeAdapterConfig;

    case PROVIDER_IDS.codex:
      return {
        ...(provider.config as CodexAdapterConfig | null),
        defaultModel: provider.defaultModel ?? undefined,
      } satisfies CodexAdapterConfig;

    case PROVIDER_IDS.cursor:
      return {
        ...(provider.config as CursorAdapterConfig | null),
        defaultModel: provider.defaultModel ?? undefined,
      } satisfies CursorAdapterConfig;

    case PROVIDER_IDS.antigravity:
      return {
        ...(provider.config as AntigravityAdapterConfig | null),
        defaultModel: provider.defaultModel ?? undefined,
      } satisfies AntigravityAdapterConfig;

    case PROVIDER_IDS.opencode:
      return {
        ...(provider.config as OpenCodeAdapterConfig | null),
        defaultModel: provider.defaultModel ?? undefined,
      } satisfies OpenCodeAdapterConfig;

    default:
      throw new Error(
        `Provider "${provider.id}" is not supported for work runs. ` +
          `Supported providers: ${SUPPORTED_WORK_PROVIDERS.join(", ")}`,
      );
  }
}

function pluginListToSkillInfo(pluginList: PluginListResponse): SkillInfo[] {
  const skills: SkillInfo[] = [];

  for (const marketplace of pluginList.marketplaces) {
    for (const plugin of marketplace.plugins) {
      if (!plugin.installed) continue;

      skills.push({
        name: plugin.name,
        pluginId: plugin.id,
        mentionPath: `plugin://${plugin.id}`,
        description:
          plugin.interface?.shortDescription ||
          plugin.interface?.longDescription ||
          undefined,
        userInvokable: true,
        displayName: plugin.interface?.displayName || plugin.name,
        shortDescription: plugin.interface?.shortDescription,
        iconSmall: plugin.interface?.composerIcon || plugin.interface?.logo,
        iconLarge: plugin.interface?.logo || plugin.interface?.composerIcon,
        brandColor: plugin.interface?.brandColor,
        defaultPrompt: plugin.interface?.defaultPrompt?.[0],
        scope: "plugin",
        enabled: plugin.enabled,
      });
    }
  }

  return skills;
}

function mergeSkillsWithInstalledPlugins(
  skills: SkillInfo[],
  pluginList: PluginListResponse,
): SkillInfo[] {
  const seenNames = new Set(skills.map((skill) => skill.name));
  const pluginSkills = pluginListToSkillInfo(pluginList).filter((pluginSkill) => {
    if (seenNames.has(pluginSkill.name)) return false;
    seenNames.add(pluginSkill.name);
    return true;
  });

  return [...skills, ...pluginSkills];
}

/**
 * Create or retrieve a work run adapter for the given provider
 *
 * @param provider - The provider configuration from the database
 * @returns WorkRunAdapter instance
 * @throws Error if provider is not supported or not enabled
 */
export function createWorkAdapter(provider: ProviderResponse): WorkRunAdapter {
  if (!provider.isEnabled) {
    throw new Error(
      `Provider "${provider.displayName}" (${provider.id}) is not enabled. ` +
        "Please enable it in settings before starting a work run."
    );
  }

  if (provider.kind !== "agent_runtime") {
    throw new Error(
      `Provider "${provider.displayName}" (${provider.id}) is of kind "${provider.kind}". ` +
        "Work runs require an agent_runtime provider."
    );
  }

  const config = buildAdapterConfig(provider);

  // A cached adapter is refreshed, never replaced. Drivers own long-lived
  // resources — Codex's `codex app-server`, Cursor's ACP server — and a second
  // instance would spawn a second process alongside the first, which still
  // holds the writer lock on every thread it opened.
  const cached = adapterCache.get(provider.id);
  if (cached) {
    refreshAdapterConfig(cached, config);
    return cached;
  }

  let adapter: WorkRunAdapter;

  switch (provider.id) {
    case PROVIDER_IDS.copilot:
      adapter = createWorkRunAdapter(
        createCopilotDriver(config as CopilotAdapterConfig),
      );
      break;

    case PROVIDER_IDS.claude:
      adapter = createWorkRunAdapter(
        createClaudeDriver(config as ClaudeCodeAdapterConfig),
      );
      break;

    case PROVIDER_IDS.codex:
      adapter = createWorkRunAdapter(
        createCodexDriver(config as CodexAdapterConfig),
      );
      break;

    case PROVIDER_IDS.cursor:
      adapter = createWorkRunAdapter(
        createCursorDriver(config as CursorAdapterConfig),
      );
      break;

    case PROVIDER_IDS.antigravity:
      adapter = createWorkRunAdapter(
        createAntigravityDriver(config as AntigravityAdapterConfig),
      );
      break;

    case PROVIDER_IDS.opencode:
      adapter = createWorkRunAdapter(
        createOpenCodeDriver(config as OpenCodeAdapterConfig),
      );
      break;

    default:
      throw new Error(
        `Provider "${provider.id}" is not supported for work runs. ` +
          `Supported providers: ${SUPPORTED_WORK_PROVIDERS.join(", ")}`
      );
  }

  // Cache the adapter
  adapterCache.set(provider.id, adapter);
  catalogConfigKeys.set(adapter, providerCatalogConfigKey(config));

  return adapter;
}

/**
 * Push a provider's latest config into its cached adapter, if one exists.
 * Called on every `providers.update` so a settings change reaches a live
 * driver immediately, without dropping the instance (and its processes).
 */
export function refreshWorkAdapterConfig(provider: ProviderResponse): void {
  const cached = adapterCache.get(provider.id);
  if (!cached?.updateConfig) return;
  if (!isProviderId(provider.id)) return;
  refreshAdapterConfig(cached, buildAdapterConfig(provider));
}

/**
 * Get an existing adapter from cache without creating a new one
 */
export function getWorkAdapter(providerId: string): WorkRunAdapter | undefined {
  return adapterCache.get(providerId);
}

/**
 * Shutdown and remove an adapter from cache
 */
export async function shutdownWorkAdapter(providerId: string): Promise<void> {
  const adapter = adapterCache.get(providerId);
  if (adapter) {
    await adapter.shutdown?.();
    if (adapterCache.get(providerId) === adapter) adapterCache.delete(providerId);
  }
}

/**
 * Shutdown all cached adapters
 * Should be called on app quit
 */
export async function shutdownAllWorkAdapters(): Promise<void> {
  const results = await Promise.allSettled([...adapterCache.keys()].map(shutdownWorkAdapter));
  const errors = results.filter((result) => result.status === "rejected").map((result) => result.reason);
  if (errors.length) throw new ResourceCleanupError(errors, "Failed to shut down provider adapters", shutdownAllWorkAdapters);
}

/**
 * Clear adapter cache (for testing or reinitialization)
 */
export function clearAdapterCache(): void {
  adapterCache.clear();
}

/**
 * List available models for a provider
 *
 * @param provider - The provider configuration from the database
 * @returns Promise resolving to array of ModelInfo
 * @throws Error if provider doesn't support model listing
 */
export async function listModelsForProvider(provider: ProviderResponse): Promise<ModelInfo[]> {
  const adapter = createWorkAdapter(provider);

  if (!adapter.listModels) {
    throw new Error(
      `Provider "${provider.displayName}" (${provider.id}) does not support listing models.`
    );
  }

  return adapter.listModels();
}

/**
 * List available commands for a provider
 *
 * @param provider - The provider configuration from the database
 * @returns Promise resolving to array of CommandInfo
 */
export async function listCommandsForProvider(
  provider: ProviderResponse,
  workspacePath?: string,
): Promise<CommandInfo[]> {
  const adapter = createWorkAdapter(provider);

  if (!adapter.listCommands) {
    // Return empty array if provider doesn't support commands
    return [];
  }

  return adapter.listCommands(workspacePath);
}

/**
 * List available skills for a provider
 * Skills are SKILL.md files plus installed provider plugins that can be invoked from the prompt.
 *
 * @param provider - The provider configuration from the database
 * @param workspacePath - Optional workspace path for discovering project skills
 * @returns Promise resolving to array of SkillInfo
 */
export async function listSkillsForProvider(
  provider: ProviderResponse,
  workspacePath?: string,
): Promise<SkillInfo[]> {
  const adapter = createWorkAdapter(provider);

  let skills: SkillInfo[] = [];
  if (!adapter.listSkills) {
    // Return installed plugins only if the provider doesn't support native skills.
    skills = [];
  } else {
    skills = await adapter.listSkills(workspacePath);
  }

  if (!adapter.listPlugins) {
    return skills;
  }

  const plugins = adapter.listInstalledPlugins
    ? await adapter.listInstalledPlugins(workspacePath)
    : await adapter.listPlugins();
  return mergeSkillsWithInstalledPlugins(skills, plugins);
}

/**
 * Get rate limit info for a provider
 */
export async function getAccountInfoForProvider(provider: ProviderResponse): Promise<AccountInfo> {
  const adapter = createWorkAdapter(provider);
  if (!adapter.getAccountInfo) {
    return { account: null, requiresOpenaiAuth: false };
  }
  const info = await adapter.getAccountInfo();
  const next = providerAccountCacheKey(info);
  // The first check also retires discovery warmed before account state was known.
  if (accountKeys.get(adapter) !== next) adapter.invalidateCatalogs?.();
  accountKeys.set(adapter, next);
  return info;
}

/**
 * Update a provider's CLI to the latest version (e.g. `agent update`).
 */
export async function updateCliForProvider(
  provider: ProviderResponse,
): Promise<import("../../../../shared/adapter.types").CliUpdateResult> {
  const adapter = createWorkAdapter(provider);
  if (!adapter.updateCli) {
    return { success: false, output: `Provider "${provider.displayName}" does not support CLI updates.` };
  }
  const result = await adapter.updateCli();
  if (result.success) adapter.invalidateCatalogs?.();
  return result;
}

export async function listPluginsForProvider(provider: ProviderResponse, signal?: AbortSignal): Promise<PluginListResponse> {
  signal?.throwIfAborted();
  const adapter = createWorkAdapter(provider);
  if (!adapter.listPlugins) {
    return { marketplaces: [], marketplaceLoadErrors: [], remoteSyncError: null, featuredPluginIds: [] };
  }
  return adapter.listPlugins(signal);
}

export async function listInstalledPluginsForProvider(
  provider: ProviderResponse,
): Promise<PluginListResponse> {
  const adapter = createWorkAdapter(provider);
  const plugins = adapter.listInstalledPlugins
    ? await adapter.listInstalledPlugins()
    : adapter.listPlugins
      ? await adapter.listPlugins()
      : { marketplaces: [], marketplaceLoadErrors: [], remoteSyncError: null, featuredPluginIds: [] };

  return {
    ...plugins,
    featuredPluginIds: [],
    marketplaces: plugins.marketplaces
      .map((marketplace) => ({
        ...marketplace,
        plugins: marketplace.plugins.filter((plugin) => plugin.installed),
      }))
      .filter((marketplace) => marketplace.plugins.length > 0),
  };
}

export async function readPluginForProvider(provider: ProviderResponse, pluginName: string, marketplacePath: string, pluginId?: string): Promise<PluginDetail> {
  const adapter = createWorkAdapter(provider);
  if (!adapter.readPlugin) {
    throw new Error(`Provider "${provider.displayName}" does not support reading plugin details.`);
  }
  return pluginId ? adapter.readPlugin(pluginName, marketplacePath, pluginId) : adapter.readPlugin(pluginName, marketplacePath);
}

// This claim outlives a renderer, transport timeout or adapter cache refresh.
// Another client must wait for actual native settlement before mutating this plugin.
const pluginMutations = new Map<string, ReturnType<typeof createPluginMutationLifecycle>>();
function mutatePlugin(provider: ProviderResponse, request: PluginMutation): Promise<void> {
  let owner = pluginMutations.get(provider.id);
  if (!owner) { owner = createPluginMutationLifecycle(); pluginMutations.set(provider.id, owner); }
  return owner.run(request, async (captured) => {
    const adapter = createWorkAdapter(provider);
    const refreshOnFailure = async (work: () => Promise<void>) => {
      try { await work(); }
      catch (error) {
        // A failed install/update can already have changed native files.
        // Re-read inventory instead of retaining the previous cached state.
        adapter.invalidateCatalogs?.();
        throw error;
      }
    };
    switch (captured.type) {
      case "install":
        if (!adapter.installPlugin) throw new Error(`Provider "${provider.displayName}" does not support plugin installation.`);
        return refreshOnFailure(() => adapter.installPlugin!(captured.pluginId, captured.scope));
      case "uninstall":
        if (!adapter.uninstallPlugin) throw new Error(`Provider "${provider.displayName}" does not support plugin uninstallation.`);
        return refreshOnFailure(() => adapter.uninstallPlugin!(captured.pluginId));
      case "setEnabled":
        if (!adapter.setPluginEnabled) throw new Error(`Provider "${provider.displayName}" does not support enabling/disabling plugins.`);
        return refreshOnFailure(() => adapter.setPluginEnabled!(captured.pluginId, captured.enabled));
      case "update":
        if (!adapter.updatePlugin) throw new Error(`Provider "${provider.displayName}" does not support updating plugins.`);
        return refreshOnFailure(() => adapter.updatePlugin!(captured.pluginId));
    }
  });
}

export async function installPluginForProvider(provider: ProviderResponse, pluginId: string, scope?: PluginScope): Promise<void> {
  return mutatePlugin(provider, { type: "install", pluginId, scope });
}

export async function uninstallPluginForProvider(provider: ProviderResponse, pluginId: string): Promise<void> {
  return mutatePlugin(provider, { type: "uninstall", pluginId });
}

export async function setPluginEnabledForProvider(provider: ProviderResponse, pluginId: string, enabled: boolean): Promise<void> {
  return mutatePlugin(provider, { type: "setEnabled", pluginId, enabled });
}

export async function getCodexPermissionsForProvider(provider: ProviderResponse, cwd?: string) {
  const adapter = createWorkAdapter(provider);
  if (!adapter.getCodexPermissions) throw new Error("Codex permission discovery is unavailable.");
  return adapter.getCodexPermissions(cwd);
}

export async function listCodexHooksForProvider(provider: ProviderResponse, cwd?: string) {
  const adapter = createWorkAdapter(provider);
  if (!adapter.listCodexHooks) throw new Error("Codex hooks are unavailable.");
  return adapter.listCodexHooks(cwd);
}

export async function setCodexHookEnabledForProvider(
  provider: ProviderResponse,
  input: import("@mains/contracts/codex-hooks").SetCodexHookEnabledInput,
  cwd?: string,
): Promise<void> {
  const adapter = createWorkAdapter(provider);
  if (!adapter.setCodexHookEnabled) throw new Error("Codex hook settings are unavailable.");
  await adapter.setCodexHookEnabled(input, cwd);
}

export async function getCodexMemorySettingsForProvider(provider: ProviderResponse) {
  const adapter = createWorkAdapter(provider);
  if (!adapter.getCodexMemorySettings) throw new Error("Codex memory settings are unavailable.");
  return adapter.getCodexMemorySettings();
}

export async function setCodexMemorySettingForProvider(
  provider: ProviderResponse,
  setting: import("../../../../shared/adapter.types").CodexMemorySetting,
  enabled: boolean,
): Promise<void> {
  const adapter = createWorkAdapter(provider);
  if (!adapter.setCodexMemorySetting) throw new Error("Codex memory settings are unavailable.");
  await adapter.setCodexMemorySetting(setting, enabled);
}

export async function resetCodexMemoriesForProvider(provider: ProviderResponse): Promise<void> {
  const adapter = createWorkAdapter(provider);
  if (!adapter.resetCodexMemories) throw new Error("Codex memory reset is unavailable.");
  await adapter.resetCodexMemories();
}

export async function updatePluginForProvider(provider: ProviderResponse, pluginId: string): Promise<void> {
  return mutatePlugin(provider, { type: "update", pluginId });
}

export async function listConnectorsForProvider(
  provider: ProviderResponse,
  forceRefresh = false,
): Promise<ConnectorOverview> {
  const adapter = createWorkAdapter(provider);
  if (!adapter.listConnectors) {
    return { supported: false, apps: [], mcpServers: [] };
  }
  return adapter.listConnectors(forceRefresh);
}

export async function startConnectorOAuthForProvider(
  provider: ProviderResponse,
  serverName: string,
): Promise<ConnectorOAuthStartResult> {
  const adapter = createWorkAdapter(provider);
  if (!adapter.startConnectorOAuth) {
    throw new Error(
      `Provider "${provider.displayName}" does not support connector OAuth.`,
    );
  }
  return adapter.startConnectorOAuth(serverName);
}

export async function getRateLimitsForProvider(
  provider: ProviderResponse,
  mode?: RateLimitReadMode,
): Promise<import("../../../../shared/adapter.types").RateLimitInfo | null> {
  const adapter = createWorkAdapter(provider);
  if (!adapter.getRateLimits) return null;
  return mode === "summary" ? adapter.getRateLimits(mode) : adapter.getRateLimits();
}

export async function listRealtimeVoicesForProvider(
  provider: ProviderResponse,
): Promise<import("@mains/contracts/realtime").RealtimeVoiceCatalog | null> {
  const adapter = createWorkAdapter(provider);
  if (!adapter.listRealtimeVoices) return null;
  return adapter.listRealtimeVoices();
}

export async function selectRealtimeVoiceForProvider(
  provider: ProviderResponse,
  voice: string,
): Promise<"account" | "local"> {
  const adapter = createWorkAdapter(provider);
  if (!adapter.selectRealtimeVoice) {
    throw new Error(`Provider "${provider.displayName}" does not support voice selection.`);
  }
  return adapter.selectRealtimeVoice(voice);
}

export async function consumeRateLimitResetCreditForProvider(
  provider: ProviderResponse,
  params: ConsumeRateLimitResetCreditParams,
): Promise<ConsumeRateLimitResetCreditOutcome> {
  const adapter = createWorkAdapter(provider);
  if (!adapter.consumeRateLimitResetCredit) {
    throw new Error(
      `Provider "${provider.displayName}" does not support rate-limit resets.`,
    );
  }
  return adapter.consumeRateLimitResetCredit(params);
}

type GoalInfo = import("../../../../shared/adapter.types").GoalInfo;
type GoalWriteGuard = import("../../../../shared/adapter.types").GoalWriteGuard;
type GoalSetParams = import("../../../../shared/adapter.types").GoalSetParams;
type GoalMutationOrigin = import("@mains/contracts/provider-goals").GoalMutationOrigin;

export async function setGoalForProvider(
  provider: ProviderResponse,
  runId: string,
  params: GoalSetParams,
  guard?: GoalWriteGuard,
): Promise<GoalInfo | null> {
  const adapter = createWorkAdapter(provider);
  if (!adapter.setGoal) return null;
  return adapter.setGoal(runId, params, guard);
}

export async function getGoalForProvider(
  provider: ProviderResponse,
  runId: string,
): Promise<GoalInfo | null> {
  const adapter = createWorkAdapter(provider);
  if (!adapter.getGoal) return null;
  return adapter.getGoal(runId);
}

export async function clearGoalForProvider(
  provider: ProviderResponse,
  runId: string,
  origin?: GoalMutationOrigin,
  guard?: GoalWriteGuard,
): Promise<boolean> {
  const adapter = createWorkAdapter(provider);
  if (!adapter.clearGoal) return false;
  return adapter.clearGoal(runId, origin, guard);
}
