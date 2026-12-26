import { baseApi } from "./baseApi";
import { appEvents } from "@/lib/transport/events";
import type { RootState } from "../index";
import { providerAccountCacheKey, providerCatalogConfigKey } from "@mains/backend/shared/provider-catalog";
import type { CodexPermissionCatalog } from "@mains/contracts/codex-permissions";
import { CODEX_CONNECTION_CHECK_TIMEOUT_MS, type CodexConnectionResult } from "@mains/contracts/codex-connection";
import type { CodexHookCatalog, SetCodexHookEnabledInput } from "@mains/contracts/codex-hooks";
import { PROVIDER_IDS } from "@mains/contracts/provider-ids";
import type { EffortLevel } from "@mains/contracts/effort-levels";
import type { ModelServiceTier } from "@mains/contracts/run-settings";
import type { DetectedClis } from "@mains/contracts/provider-cli";
import type { RealtimeVoiceCatalog } from "@mains/contracts/realtime";
import type { GoalMutationOrigin, GoalSetParams } from "@mains/contracts/provider-goals";
export type { GoalSetParams } from "@mains/contracts/provider-goals";
export type { DetectedClis } from "@mains/contracts/provider-cli";
import { CHANNELS } from "../../../../shared/ipc-kit/channels";
import type {
  PluginAvailability,
  PluginDisabledReason,
} from "../../../../shared/plugin-install-availability";
import type {
  AccountInfo,
  ConsumeRateLimitResetCreditOutcome,
  ConsumeRateLimitResetCreditParams,
  CodexMemorySetting,
  CodexMemorySettings,
  ConnectorMcpServerInfo,
  ConnectorOAuthStartResult,
  RateLimitInfo,
} from "../../../../shared/adapter.types";

export type {
  AccountInfo,
  RateLimitInfo,
  RateLimitSnapshotInfo,
  RateLimitWindow,
  SpendControlLimitInfo,
  ConsumeRateLimitResetCreditOutcome,
  ConsumeRateLimitResetCreditParams,
  ConnectorInfo,
  ConnectorMcpServerInfo,
  ConnectorOAuthStartResult,
  ConnectorOverview,
} from "../../../../shared/adapter.types";

/** A Codex thread goal (mirrors `GoalInfo` in shared/adapter.types). */
export interface GoalInfo {
  threadId: string;
  objective: string;
  status: string;
  tokenBudget?: number;
  tokensUsed?: number;
  timeUsedSeconds?: number;
  createdAt?: number;
  updatedAt?: number;
}

export type ProviderKind = "llm_runtime" | "agent_runtime";

export interface ProviderConfig {
  baseUrl?: string;
  apiKey?: string;
  timeout?: number;
  maxRetries?: number;
  [key: string]: unknown;
}

export interface ProviderCapabilities {
  streaming?: boolean;
  functionCalling?: boolean;
  vision?: boolean;
  embeddings?: boolean;
  [key: string]: unknown;
}

export interface Provider {
  id: string;
  kind: ProviderKind;
  displayName: string;
  isEnabled: boolean;
  config: ProviderConfig | null;
  capabilities: ProviderCapabilities | null;
  defaultModel: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface CreateProviderPayload {
  id: string;
  kind: ProviderKind;
  displayName: string;
  isEnabled?: boolean;
  config?: ProviderConfig;
  capabilities?: ProviderCapabilities;
  defaultModel?: string;
}

export interface UpdateProviderPayload {
  displayName?: string;
  isEnabled?: boolean;
  config?: ProviderConfig;
  capabilities?: ProviderCapabilities;
  defaultModel?: string;
}

export interface ModelInfo {
  id: string;
  displayName: string;
  version?: string;
  isDefault?: boolean;
  /** Writes titles, commit messages and pull requests while their model is Automatic. */
  isTextDefault?: boolean;
  capabilities?: {
    streaming?: boolean;
    vision?: boolean;
    functionCalling?: boolean;
    reasoning?: boolean;
  };
  contextWindow?: number;
  supportsFastMode?: boolean;
  supportsEffort?: boolean;
  supportedEffortLevels?: EffortLevel[];
  /**
   * Speed options advertised by `model/list`, shared with the backend.
   */
  serviceTiers?: ModelServiceTier[];
  description?: string;
  metadata?: Record<string, unknown>;
}

export interface CommandInfo {
  name: string;
  description?: string;
  argumentHint?: string;
  userFacing?: boolean;
}

export interface SkillInfo {
  name: string;
  pluginId?: string | null;
  description?: string;
  argumentHint?: string;
  userInvokable?: boolean;
  modelInvocable?: boolean;
  source?: "user" | "project";
  model?: string;
  forked?: boolean;
  agent?: string;
  path?: string;
  mentionPath?: string;
  displayName?: string;
  shortDescription?: string;
  iconSmall?: string;
  iconLarge?: string;
  brandColor?: string;
  defaultPrompt?: string;
  scope?: "user" | "project" | "system" | string;
  enabled?: boolean;
}

export interface PluginInterfaceInfo {
  displayName?: string;
  shortDescription?: string;
  longDescription?: string;
  developerName?: string;
  category?: string;
  capabilities: string[];
  websiteUrl?: string;
  defaultPrompt?: string[];
  brandColor?: string;
  composerIcon?: string;
  logo?: string;
  screenshots: string[];
  privacyPolicyUrl?: string;
  termsOfServiceUrl?: string;
}

export interface PluginInfo {
  id: string;
  name: string;
  source: { type: string; path: string };
  installed: boolean;
  enabled: boolean;
  installPolicy: "NOT_AVAILABLE" | "AVAILABLE" | "INSTALLED_BY_DEFAULT";
  availability?: PluginAvailability;
  disabledReason?: PluginDisabledReason | null;
  eligiblePlanTypes?: string[] | null;
  installedAt?: number | null;
  authPolicy: "ON_INSTALL" | "ON_USE";
  interface: PluginInterfaceInfo | null;
  /** Marketplace install count (popularity), when known. */
  installs?: number;
  /** True when an installed plugin has a newer version available. */
  updateAvailable?: boolean;
}

/** Plugin install scope (maps to the CLI `--scope` flag). */
export type PluginScope = "user" | "project" | "local";

export interface MarketplaceInfo {
  name: string;
  path: string;
  interface: { displayName?: string } | null;
  plugins: PluginInfo[];
}

export interface PluginListResponse {
  marketplaces: MarketplaceInfo[];
  marketplaceLoadErrors: Array<{ marketplacePath: string; message: string }>;
  remoteSyncError: string | null;
  featuredPluginIds: string[];
}

export interface PluginSkillSummary {
  name: string;
  displayName?: string;
  path?: string;
  description?: string;
  shortDescription?: string;
  enabled: boolean;
}

export interface PluginAppSummary {
  id: string;
  name: string;
  needsAuth: boolean;
  description?: string;
  installUrl?: string;
  isAccessible?: boolean;
  isEnabled?: boolean;
  /** Grouping label from the marketplace, e.g. "Team communication". */
  category?: string;
  /** Remote logo URL resolved from the codex connector directory cache. */
  iconUrl?: string;
  /** Runtime state from app/installed; absent when the CLI lacks that RPC. */
  installed?: boolean;
  runtimeEnabled?: boolean;
  callable?: boolean;
}

export interface PluginDetailResponse {
  marketplaceName: string;
  marketplacePath: string;
  summary: PluginInfo;
  description: string | null;
  skills: PluginSkillSummary[];
  apps: PluginAppSummary[];
  mcpServers: string[];
  /** Live status for mcpServers when the provider exposes runtime inventory. */
  mcpServerStatuses?: ConnectorMcpServerInfo[];
  /** Marketplace-reported install count — only known for catalog-indexed plugins. */
  uniqueInstalls?: number | null;
  /** ISO timestamp of the plugin's last marketplace update, if known. */
  lastUpdated?: string | null;
}

export interface CliUpdateResult {
  success: boolean;
  output: string;
}

function providerDiscoveryTags(id: string) {
  return ([
    "ProviderModels", "ProviderCommands", "ProviderSkills", "ProviderPlugins",
    "ProviderInstalledPlugins", "ProviderRateLimits", "ProviderMemory",
    "ProviderHooks",
  ] as const).map((type) => ({ type, id }));
}

function cachedProvider(state: RootState, id: string): Provider | undefined {
  return providersApi.endpoints.getProviderById.select(id)(state).data
    ?? providersApi.endpoints.getProviders.select()(state).data?.find((provider) => provider.id === id);
}

export const providersApi = baseApi.injectEndpoints({
  endpoints: (builder) => ({
    getProviders: builder.query<Provider[], void>({
      query: () => ({
        handler: CHANNELS.providers.getAll,
      }),
      providesTags: ["Providers"],
    }),

    getProviderById: builder.query<Provider, string>({
      query: (id) => ({
        handler: CHANNELS.providers.getById,
        args: [id],
      }),
      providesTags: (_result, _error, id) => [{ type: "Providers", id }],
    }),

    getProvidersByKind: builder.query<Provider[], ProviderKind>({
      query: (kind) => ({
        handler: CHANNELS.providers.getByKind,
        args: [kind],
      }),
      providesTags: ["Providers"],
    }),

    getEnabledProviders: builder.query<Provider[], void>({
      query: () => ({
        handler: CHANNELS.providers.getEnabled,
      }),
      providesTags: ["Providers"],
    }),

    createProvider: builder.mutation<string, CreateProviderPayload>({
      query: (payload) => ({
        handler: CHANNELS.providers.create,
        args: [payload],
      }),
      invalidatesTags: ["Providers"],
    }),

    updateProvider: builder.mutation<
      Provider,
      { id: string; payload: UpdateProviderPayload }
    >({
      query: ({ id, payload }) => ({
        handler: CHANNELS.providers.update,
        args: [id, payload],
      }),
      invalidatesTags: (_result, _error, { id }) => [
        "Providers",
        { type: "Providers", id },
      ],
      async onQueryStarted({ id, payload }, { dispatch, getState, queryFulfilled }) {
        if (!payload.config) return;
        const previous = cachedProvider(getState() as RootState, id);
        try {
          const { data } = await queryFulfilled;
          // Each edit writes the whole config, so the next one must not start from the replaced copy.
          dispatch(providersApi.util.updateQueryData("getProviderById", id, () => data));
          if (!previous || providerCatalogConfigKey(previous.config) !== providerCatalogConfigKey(data.config)) {
            dispatch(baseApi.util.invalidateTags([
              ...providerDiscoveryTags(id), { type: "ProviderAccountInfo", id },
            ]));
          }
        } catch { /* A failed settings write leaves the existing catalogs valid. */ }
      },
    }),

    deleteProvider: builder.mutation<void, string>({
      query: (id) => ({
        handler: CHANNELS.providers.delete,
        args: [id],
      }),
      invalidatesTags: ["Providers"],
    }),

    enableProvider: builder.mutation<void, string>({
      query: (id) => ({
        handler: CHANNELS.providers.enable,
        args: [id],
      }),
      invalidatesTags: (_result, _error, id) => [
        "Providers",
        { type: "Providers", id },
      ],
    }),

    disableProvider: builder.mutation<void, string>({
      query: (id) => ({
        handler: CHANNELS.providers.disable,
        args: [id],
      }),
      invalidatesTags: (_result, _error, id) => [
        "Providers",
        { type: "Providers", id },
      ],
    }),

    getProviderModels: builder.query<ModelInfo[], string>({
      query: (id) => ({
        handler: CHANNELS.providers.getModels,
        args: [id],
      }),
      providesTags: (_result, _error, id) => [{ type: "ProviderModels", id }],
    }),

    getProviderRealtimeVoices: builder.query<RealtimeVoiceCatalog | null, string>({
      query: (id) => ({
        handler: CHANNELS.providers.getRealtimeVoices,
        args: [id],
      }),
      providesTags: (_result, _error, id) => [{ type: "ProviderAccountInfo", id }],
      keepUnusedDataFor: 300,
    }),

    selectProviderRealtimeVoice: builder.mutation<Provider, { id: string; voice: string }>({
      query: ({ id, voice }) => ({
        handler: CHANNELS.providers.updateRunSettings,
        args: [id, { realtimeVoice: voice }],
      }),
      invalidatesTags: (_result, _error, { id }) => [
        { type: "Providers", id },
        { type: "ProviderAccountInfo", id },
      ],
    }),

    getCodexPermissions: builder.query<CodexPermissionCatalog, { id: string; workspacePath?: string }>({
      query: ({ id, workspacePath }) => ({ handler: CHANNELS.providers.getCodexPermissions, args: [id, workspacePath] }),
      providesTags: (_result, _error, { id }) => [{ type: "Providers", id }],
    }),
    listCodexHooks: builder.query<CodexHookCatalog, string | undefined>({
      query: (workspaceId) => ({
        handler: CHANNELS.providers.listCodexHooks,
        args: workspaceId === undefined ? [] : [workspaceId],
      }),
      providesTags: [
        { type: "ProviderHooks", id: PROVIDER_IDS.codex },
        { type: "ProviderInstalledPlugins", id: PROVIDER_IDS.codex },
      ],
    }),
    setCodexHookEnabled: builder.mutation<void, SetCodexHookEnabledInput>({
      query: (input) => ({ handler: CHANNELS.providers.setCodexHookEnabled, args: [input] }),
      invalidatesTags: [{ type: "ProviderHooks", id: PROVIDER_IDS.codex }],
    }),
    getCodexMemorySettings: builder.query<CodexMemorySettings, string>({
      query: (id) => ({
        handler: CHANNELS.providers.getCodexMemorySettings,
        args: [id],
      }),
      providesTags: (_result, _error, id) => [{ type: "ProviderMemory", id }],
    }),

    setCodexMemorySetting: builder.mutation<
      void,
      { providerId: string; setting: CodexMemorySetting; enabled: boolean }
    >({
      query: ({ providerId, setting, enabled }) => ({
        handler: CHANNELS.providers.setCodexMemorySetting,
        args: [providerId, setting, enabled],
      }),
      invalidatesTags: (_result, _error, { providerId }) => [
        { type: "ProviderMemory", id: providerId },
      ],
    }),

    resetCodexMemories: builder.mutation<void, string>({
      query: (id) => ({
        handler: CHANNELS.providers.resetCodexMemories,
        args: [id],
      }),
      invalidatesTags: (_result, _error, id) => [
        { type: "ProviderMemory", id },
      ],
    }),

    getProviderCommands: builder.query<
      CommandInfo[],
      { id: string; workspacePath?: string }
    >({
      query: ({ id, workspacePath }) => ({
        handler: CHANNELS.providers.getCommands,
        args: [id, workspacePath],
      }),
      providesTags: (_result, _error, { id, workspacePath }) => [
        { type: "ProviderCommands", id },
        { type: "ProviderCommands", id: `${id}:${workspacePath ?? ""}` },
      ],
    }),

    getProviderSkills: builder.query<
      SkillInfo[],
      { id: string; workspacePath?: string }
    >({
      async onCacheEntryAdded({ id, workspacePath }, { dispatch, cacheEntryRemoved }) {
        const off = appEvents.providers.onSkillsUpdated(({ providerId }) => {
          if (providerId === id) dispatch(baseApi.util.invalidateTags([
            { type: "ProviderSkills", id: `${id}:${workspacePath ?? ""}` },
          ]));
        });
        try { await cacheEntryRemoved; } finally { off(); }
      },
      query: ({ id, workspacePath }) => ({
        handler: CHANNELS.providers.getSkills,
        args: [id, workspacePath],
      }),
      providesTags: (_result, _error, { id, workspacePath }) => [
        { type: "ProviderSkills", id },
        { type: "ProviderSkills", id: `${id}:${workspacePath ?? ""}` },
      ],
    }),

    getProviderAccountInfo: builder.query<AccountInfo, string>({
      query: (id) => ({
        handler: CHANNELS.providers.getAccountInfo,
        args: [id],
      }),
      providesTags: (_result, _error, id) => [{ type: "ProviderAccountInfo", id }],
      async onQueryStarted(id, { dispatch, getCacheEntry, queryFulfilled }) {
        const previous = getCacheEntry().data;
        try {
          const { data } = await queryFulfilled;
          if (!previous || providerAccountCacheKey(previous) !== providerAccountCacheKey(data)) {
            dispatch(baseApi.util.invalidateTags(providerDiscoveryTags(id)));
          }
        } catch { /* Keep discovery after an unsuccessful account probe. */ }
      },
      // Answering this spawns the provider CLI (version + auth status). The
      // composer subscribes to it as a signed-out preflight, so keep results
      // around well past the 60s default to avoid a CLI spawn per remount.
      keepUnusedDataFor: 300,
    }),

    testCodexConnection: builder.mutation<CodexConnectionResult, void>({
      query: () => ({
        handler: CHANNELS.providers.testCodexConnection,
        timeoutMs: CODEX_CONNECTION_CHECK_TIMEOUT_MS,
      }),
    }),

    updateProviderCli: builder.mutation<CliUpdateResult, string>({
      query: (id) => ({
        handler: CHANNELS.providers.updateCli,
        args: [id],
      }),
      invalidatesTags: (result, _error, id) => result?.success
        ? [...providerDiscoveryTags(id), { type: "ProviderAccountInfo", id }]
        : [],
    }),

    getProviderPlugins: builder.query<PluginListResponse, string>({
      query: (id) => {
        const requestId = crypto.randomUUID();
        return {
          handler: CHANNELS.providers.getPlugins,
          args: [id, requestId],
          cancel: { handler: CHANNELS.providers.cancelPluginCatalog, args: [id, requestId] },
        };
      },
      providesTags: (_result, _error, id) => [{ type: "ProviderPlugins", id }],
      keepUnusedDataFor: 900,
    }),

    getProviderInstalledPlugins: builder.query<PluginListResponse, string>({
      query: (id) => ({
        handler: CHANNELS.providers.getInstalledPlugins,
        args: [id],
      }),
      providesTags: (_result, _error, id) => [
        { type: "ProviderInstalledPlugins", id },
      ],
      keepUnusedDataFor: 300,
    }),

    startProviderConnectorOAuth: builder.mutation<
      ConnectorOAuthStartResult,
      { providerId: string; serverName: string }
    >({
      query: ({ providerId, serverName }) => ({
        handler: CHANNELS.providers.startConnectorOAuth,
        args: [providerId, serverName],
      }),
    }),

    readProviderPlugin: builder.query<
      PluginDetailResponse,
      { providerId: string; pluginName: string; marketplacePath: string; pluginId?: string }
    >({
      query: ({ providerId, pluginName, marketplacePath, pluginId }) => ({
        handler: CHANNELS.providers.readPlugin,
        args: pluginId ? [providerId, pluginName, marketplacePath, pluginId] : [providerId, pluginName, marketplacePath],
      }),
      providesTags: (_result, _error, { providerId }) => [{ type: "ProviderPlugins", id: providerId }],
    }),

    installProviderPlugin: builder.mutation<
      void,
      { providerId: string; pluginId: string; scope?: PluginScope }
    >({
      query: ({ providerId, pluginId, scope }) => ({
        handler: CHANNELS.providers.installPlugin,
        args: [providerId, pluginId, scope],
      }),
      invalidatesTags: (_r, _e, { providerId }) => [
        { type: "ProviderPlugins", id: providerId },
        { type: "ProviderInstalledPlugins", id: providerId },
        { type: "ProviderSkills", id: providerId },
        { type: "ProviderCommands", id: providerId },
      ],
    }),

    uninstallProviderPlugin: builder.mutation<void, { providerId: string; pluginId: string }>({
      query: ({ providerId, pluginId }) => ({
        handler: CHANNELS.providers.uninstallPlugin,
        args: [providerId, pluginId],
      }),
      invalidatesTags: (_r, _e, { providerId }) => [
        { type: "ProviderPlugins", id: providerId },
        { type: "ProviderInstalledPlugins", id: providerId },
        { type: "ProviderSkills", id: providerId },
        { type: "ProviderCommands", id: providerId },
      ],
    }),

    setProviderPluginEnabled: builder.mutation<
      void,
      { providerId: string; pluginId: string; enabled: boolean }
    >({
      query: ({ providerId, pluginId, enabled }) => ({
        handler: CHANNELS.providers.setPluginEnabled,
        args: [providerId, pluginId, enabled],
      }),
      invalidatesTags: (_r, _e, { providerId }) => [
        { type: "ProviderPlugins", id: providerId },
        { type: "ProviderInstalledPlugins", id: providerId },
        { type: "ProviderSkills", id: providerId },
        { type: "ProviderCommands", id: providerId },
      ],
    }),

    updateProviderPlugin: builder.mutation<void, { providerId: string; pluginId: string }>({
      query: ({ providerId, pluginId }) => ({
        handler: CHANNELS.providers.updatePlugin,
        args: [providerId, pluginId],
      }),
      invalidatesTags: (_r, _e, { providerId }) => [
        { type: "ProviderPlugins", id: providerId },
        { type: "ProviderInstalledPlugins", id: providerId },
        { type: "ProviderSkills", id: providerId },
        { type: "ProviderCommands", id: providerId },
      ],
    }),

    getProviderRateLimits: builder.query<RateLimitInfo | null, string>({
      query: (id) => ({
        handler: CHANNELS.providers.getRateLimits,
        args: id === PROVIDER_IDS.codex ? [id, "summary"] : [id],
      }),
      providesTags: (_result, _error, providerId) => [
        { type: "ProviderRateLimits", id: providerId },
      ],
    }),

    // Only visible settings with available credits need titles, expiry and IDs.
    // Cache separately so minute-by-minute usage polls never replay this lookup.
    getCodexResetCreditDetails: builder.query<
      RateLimitInfo["rateLimitResetCredits"] | null,
      { accountId?: string; availableCount: number }
    >({
      query: () => ({ handler: CHANNELS.providers.getRateLimits, args: [PROVIDER_IDS.codex] }),
      transformResponse: (usage: RateLimitInfo | null, _meta, expected) => {
        const details = usage?.rateLimitResetCredits;
        return details && usage?.accountId === expected.accountId && details.availableCount === expected.availableCount
          ? details : null;
      },
      keepUnusedDataFor: 0,
      providesTags: [{ type: "ProviderRateLimits", id: PROVIDER_IDS.codex }],
    }),

    consumeProviderRateLimitResetCredit: builder.mutation<
      ConsumeRateLimitResetCreditOutcome,
      { providerId: string; params: ConsumeRateLimitResetCreditParams }
    >({
      query: ({ providerId, params }) => ({
        handler: CHANNELS.providers.consumeRateLimitResetCredit,
        args: [providerId, params],
      }),
      invalidatesTags: (_result, _error, { providerId }) => [
        { type: "ProviderRateLimits", id: providerId },
        { type: "ProviderModels", id: providerId },
      ],
    }),

    getProviderGoal: builder.query<GoalInfo | null, { providerId: string; runId: string }>({
      query: ({ providerId, runId }) => ({
        handler: CHANNELS.providers.getGoal,
        args: [providerId, runId],
      }),
    }),

    setProviderGoal: builder.mutation<
      GoalInfo | null,
      { providerId: string; runId: string; params: GoalSetParams }
    >({
      query: ({ providerId, runId, params }) => ({
        handler: CHANNELS.providers.setGoal,
        args: [providerId, runId, params],
      }),
    }),

    clearProviderGoal: builder.mutation<boolean, { providerId: string; runId: string; origin?: GoalMutationOrigin }>({
      query: ({ providerId, runId, origin = "user" }) => ({
        handler: CHANNELS.providers.clearGoal,
        args: [providerId, runId, origin],
      }),
    }),

    detectInstalledClis: builder.query<DetectedClis, void>({
      query: () => ({
        handler: CHANNELS.providers.detectInstalled,
      }),
    }),
  }),
});

export const {
  useGetProvidersQuery,
  useLazyGetProvidersQuery,
  useGetProviderByIdQuery,
  useLazyGetProviderByIdQuery,
  useGetProvidersByKindQuery,
  useLazyGetProvidersByKindQuery,
  useGetEnabledProvidersQuery,
  useLazyGetEnabledProvidersQuery,
  useCreateProviderMutation,
  useUpdateProviderMutation,
  useDeleteProviderMutation,
  useEnableProviderMutation,
  useDisableProviderMutation,
  useGetProviderModelsQuery,
  useGetProviderRealtimeVoicesQuery,
  useSelectProviderRealtimeVoiceMutation,
  useGetCodexPermissionsQuery,
  useListCodexHooksQuery,
  useSetCodexHookEnabledMutation,
  useGetCodexMemorySettingsQuery,
  useSetCodexMemorySettingMutation,
  useResetCodexMemoriesMutation,
  useLazyGetProviderModelsQuery,
  useGetProviderCommandsQuery,
  useLazyGetProviderCommandsQuery,
  useGetProviderSkillsQuery,
  useLazyGetProviderSkillsQuery,
  useGetProviderAccountInfoQuery,
  useTestCodexConnectionMutation,
  useUpdateProviderCliMutation,
  useGetProviderPluginsQuery,
  useLazyGetProviderPluginsQuery,
  useGetProviderInstalledPluginsQuery,
  useStartProviderConnectorOAuthMutation,
  useReadProviderPluginQuery,
  useInstallProviderPluginMutation,
  useUninstallProviderPluginMutation,
  useSetProviderPluginEnabledMutation,
  useUpdateProviderPluginMutation,
  useGetProviderRateLimitsQuery,
  useGetCodexResetCreditDetailsQuery,
  useConsumeProviderRateLimitResetCreditMutation,
  useGetProviderGoalQuery,
  useLazyGetProviderGoalQuery,
  useSetProviderGoalMutation,
  useClearProviderGoalMutation,
  useDetectInstalledClisQuery,
} = providersApi;
