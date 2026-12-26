import type { InitializeParams } from "./generated/InitializeParams";
import type { InitializeResponse } from "./generated/InitializeResponse";
import type { RealtimeVoice } from "./generated/RealtimeVoice";
import type { ThreadRealtimeStartParams } from "./generated/v2/ThreadRealtimeStartParams";
import type { ThreadRealtimeStartResponse } from "./generated/v2/ThreadRealtimeStartResponse";
import type { ThreadRealtimeStopParams } from "./generated/v2/ThreadRealtimeStopParams";
import type { ThreadRealtimeStopResponse } from "./generated/v2/ThreadRealtimeStopResponse";
import type { ThreadRealtimeListParams } from "./generated/v2/ThreadRealtimeListParams";
import type { ThreadRealtimeListResponse } from "./generated/v2/ThreadRealtimeListResponse";
import type { ThreadRealtimeListVoicesParams } from "./generated/v2/ThreadRealtimeListVoicesParams";
import type { ThreadRealtimeListVoicesResponse } from "./generated/v2/ThreadRealtimeListVoicesResponse";
import type { AccountVoiceSettingsReadParams } from "./generated/v2/AccountVoiceSettingsReadParams";
import type { AccountVoiceSettingsReadResponse } from "./generated/v2/AccountVoiceSettingsReadResponse";
import type { AccountVoiceSettingsWriteParams } from "./generated/v2/AccountVoiceSettingsWriteParams";
import type { AccountVoiceSettingsWriteResponse } from "./generated/v2/AccountVoiceSettingsWriteResponse";
import type { AppsInstalledParams } from "./generated/v2/AppsInstalledParams";
import type { AppsInstalledResponse } from "./generated/v2/AppsInstalledResponse";
import type { AppsListParams } from "./generated/v2/AppsListParams";
import type { AppsListResponse } from "./generated/v2/AppsListResponse";
import type { AppsReadParams } from "./generated/v2/AppsReadParams";
import type { AppsReadResponse } from "./generated/v2/AppsReadResponse";
import type { ConfigBatchWriteParams } from "./generated/v2/ConfigBatchWriteParams";
import type { ConfigReadParams } from "./generated/v2/ConfigReadParams";
import type { ConfigValueWriteParams } from "./generated/v2/ConfigValueWriteParams";
import type { ConfigWriteResponse } from "./generated/v2/ConfigWriteResponse";
import type { HooksListParams } from "./generated/v2/HooksListParams";
import type { HooksListResponse } from "./generated/v2/HooksListResponse";
import type { ConsumeAccountRateLimitResetCreditParams } from "./generated/v2/ConsumeAccountRateLimitResetCreditParams";
import type { ConsumeAccountRateLimitResetCreditResponse } from "./generated/v2/ConsumeAccountRateLimitResetCreditResponse";
import type { ExperimentalFeatureListParams } from "./generated/v2/ExperimentalFeatureListParams";
import type { ExperimentalFeatureListResponse } from "./generated/v2/ExperimentalFeatureListResponse";
import type { GetAccountParams } from "./generated/v2/GetAccountParams";
import type { GetAccountRateLimitsParams } from "./generated/v2/GetAccountRateLimitsParams";
import type { GetAccountRateLimitsResponse } from "./generated/v2/GetAccountRateLimitsResponse";
import type { GetAccountResponse } from "./generated/v2/GetAccountResponse";
import type { ListMcpServerStatusParams } from "./generated/v2/ListMcpServerStatusParams";
import type { ListMcpServerStatusResponse } from "./generated/v2/ListMcpServerStatusResponse";
import type { McpServerOauthLoginParams } from "./generated/v2/McpServerOauthLoginParams";
import type { McpServerOauthLoginResponse } from "./generated/v2/McpServerOauthLoginResponse";
import type { McpResourceReadParams } from "./generated/v2/McpResourceReadParams";
import type { McpResourceReadResponse } from "./generated/v2/McpResourceReadResponse";
import type { McpServerToolCallParams } from "./generated/v2/McpServerToolCallParams";
import type { McpServerToolCallResponse } from "./generated/v2/McpServerToolCallResponse";
import type { ModelListParams } from "./generated/v2/ModelListParams";
import type { ModelListResponse } from "./generated/v2/ModelListResponse";
import type { PluginInstallParams } from "./generated/v2/PluginInstallParams";
import type { PluginInstallResponse } from "./generated/v2/PluginInstallResponse";
import type { PluginInstalledParams } from "./generated/v2/PluginInstalledParams";
import type { PluginInstalledResponse } from "./generated/v2/PluginInstalledResponse";
import type { PluginListParams } from "./generated/v2/PluginListParams";
import type { PluginListResponse } from "./generated/v2/PluginListResponse";
import type { PluginReadParams } from "./generated/v2/PluginReadParams";
import type { PluginReadResponse } from "./generated/v2/PluginReadResponse";
import type { PluginUninstallParams } from "./generated/v2/PluginUninstallParams";
import type { PluginUninstallResponse } from "./generated/v2/PluginUninstallResponse";
import type { ReviewStartParams } from "./generated/v2/ReviewStartParams";
import type { ReviewStartResponse } from "./generated/v2/ReviewStartResponse";
import type { SkillsListParams } from "./generated/v2/SkillsListParams";
import type { SkillsListResponse } from "./generated/v2/SkillsListResponse";
import type { ThreadArchiveParams } from "./generated/v2/ThreadArchiveParams";
import type { ThreadArchiveResponse } from "./generated/v2/ThreadArchiveResponse";
import type { ThreadCompactStartParams } from "./generated/v2/ThreadCompactStartParams";
import type { ThreadCompactStartResponse } from "./generated/v2/ThreadCompactStartResponse";
import type { ThreadDeleteParams } from "./generated/v2/ThreadDeleteParams";
import type { ThreadDeleteResponse } from "./generated/v2/ThreadDeleteResponse";
import type { ThreadForkParams } from "./generated/v2/ThreadForkParams";
import type { ThreadForkResponse } from "./generated/v2/ThreadForkResponse";
import type { ThreadGoalClearParams } from "./generated/v2/ThreadGoalClearParams";
import type { ThreadGoalClearResponse } from "./generated/v2/ThreadGoalClearResponse";
import type { ThreadGoalGetParams } from "./generated/v2/ThreadGoalGetParams";
import type { ThreadGoalGetResponse } from "./generated/v2/ThreadGoalGetResponse";
import type { ThreadGoalSetParams } from "./generated/v2/ThreadGoalSetParams";
import type { ThreadGoalSetResponse } from "./generated/v2/ThreadGoalSetResponse";
import type { ThreadItemsListParams } from "./generated/v2/ThreadItemsListParams";
import type { ThreadItemsListResponse } from "./generated/v2/ThreadItemsListResponse";
import type { ThreadMetadataListParams } from "./generated/v2/ThreadMetadataListParams";
import type { ThreadMetadataListResponse } from "./generated/v2/ThreadMetadataListResponse";
import type { ThreadReadParams } from "./generated/v2/ThreadReadParams";
import type { ThreadReadResponse } from "./generated/v2/ThreadReadResponse";
import type { ThreadTurnsListParams } from "./generated/v2/ThreadTurnsListParams";
import type { ThreadTurnsListResponse } from "./generated/v2/ThreadTurnsListResponse";
import type { ThreadResumeParams } from "./generated/v2/ThreadResumeParams";
import type { ThreadResumeResponse } from "./generated/v2/ThreadResumeResponse";
import type { ThreadSampleParams } from "./generated/v2/ThreadSampleParams";
import type { ThreadSampleResponse } from "./generated/v2/ThreadSampleResponse";
import type { ThreadStartParams } from "./generated/v2/ThreadStartParams";
import type { ThreadStartResponse } from "./generated/v2/ThreadStartResponse";
import type { ThreadUnarchiveParams } from "./generated/v2/ThreadUnarchiveParams";
import type { ThreadUnarchiveResponse } from "./generated/v2/ThreadUnarchiveResponse";
import type { ThreadUnsubscribeParams } from "./generated/v2/ThreadUnsubscribeParams";
import type { ThreadUnsubscribeResponse } from "./generated/v2/ThreadUnsubscribeResponse";
import type { TurnInterruptParams } from "./generated/v2/TurnInterruptParams";
import type { TurnInterruptResponse } from "./generated/v2/TurnInterruptResponse";
import type { TurnSteerParams } from "./generated/v2/TurnSteerParams";
import type { TurnSteerResponse } from "./generated/v2/TurnSteerResponse";
import type { TurnStartParams } from "./generated/v2/TurnStartParams";
import type { TurnStartResponse } from "./generated/v2/TurnStartResponse";

import type { PermissionProfileListParams } from "./generated/v2/PermissionProfileListParams";
import type { PermissionProfileListResponse } from "./generated/v2/PermissionProfileListResponse";
import type { ConfigRequirementsReadResponse } from "./generated/v2/ConfigRequirementsReadResponse";

interface RpcMethod<Params, Result> {
  params: Params;
  result: Result;
}

/**
 * Typed request/result pairs for every app-server RPC currently emitted by
 * codex.driver.ts, against the checked-in generated bindings. The snapshot is
 * generated with `--experimental`, so experimental fields the driver actually
 * sends — `collaborationMode` on turn/start, `dynamicTools` on thread/start —
 * are typed here rather than patched in at the call site.
 */
export interface CodexAppServerRpc {
  initialize: RpcMethod<InitializeParams, InitializeResponse>;
  "app/installed": RpcMethod<AppsInstalledParams, AppsInstalledResponse>;
  "app/list": RpcMethod<AppsListParams, AppsListResponse>;
  "app/read": RpcMethod<AppsReadParams, AppsReadResponse>;
  "account/read": RpcMethod<GetAccountParams, GetAccountResponse>;
  "account/voiceSettings/read": RpcMethod<
    AccountVoiceSettingsReadParams | undefined,
    AccountVoiceSettingsReadResponse
  >;
  "account/voiceSettings/write": RpcMethod<
    AccountVoiceSettingsWriteParams,
    AccountVoiceSettingsWriteResponse
  >;
  "account/rateLimits/read": RpcMethod<
    GetAccountRateLimitsParams | undefined,
    GetAccountRateLimitsResponse
  >;
  "account/rateLimitResetCredit/consume": RpcMethod<
    ConsumeAccountRateLimitResetCreditParams,
    ConsumeAccountRateLimitResetCreditResponse
  >;
  "experimentalFeature/list": RpcMethod<
    ExperimentalFeatureListParams,
    ExperimentalFeatureListResponse
  >;
  "skills/list": RpcMethod<SkillsListParams, SkillsListResponse>;

  "permissionProfile/list": RpcMethod<PermissionProfileListParams, PermissionProfileListResponse>;
  "configRequirements/read": RpcMethod<undefined, ConfigRequirementsReadResponse>;
  "hooks/list": RpcMethod<HooksListParams, HooksListResponse>;
  "config/batchWrite": RpcMethod<ConfigBatchWriteParams, ConfigWriteResponse>;
  "config/value/write": RpcMethod<ConfigValueWriteParams, ConfigWriteResponse>;
  "config/read": RpcMethod<
    ConfigReadParams,
    { config: {
      features?: { memories?: boolean } | null;
      memories?: { disable_on_external_context?: boolean } | null;
      mcp_servers?: NonNullable<ThreadStartParams["config"]> | null;
      apps?: NonNullable<ThreadStartParams["config"]> | null;
    } }
  >;
  "memory/reset": RpcMethod<undefined, Record<string, never>>;
  "model/list": RpcMethod<ModelListParams, ModelListResponse>;
  "mcpServer/oauth/login": RpcMethod<
    McpServerOauthLoginParams,
    McpServerOauthLoginResponse
  >;
  "mcpServer/resource/read": RpcMethod<
    McpResourceReadParams,
    McpResourceReadResponse
  >;
  "mcpServer/tool/call": RpcMethod<
    McpServerToolCallParams,
    McpServerToolCallResponse
  >;
  "mcpServerStatus/list": RpcMethod<
    ListMcpServerStatusParams,
    ListMcpServerStatusResponse
  >;
  "plugin/install": RpcMethod<PluginInstallParams, PluginInstallResponse>;
  "plugin/installed": RpcMethod<PluginInstalledParams, PluginInstalledResponse>;
  "plugin/list": RpcMethod<PluginListParams, PluginListResponse>;
  "plugin/read": RpcMethod<PluginReadParams, PluginReadResponse>;
  "plugin/uninstall": RpcMethod<
    PluginUninstallParams,
    PluginUninstallResponse
  >;
  "review/start": RpcMethod<ReviewStartParams, ReviewStartResponse>;
  "thread/archive": RpcMethod<ThreadArchiveParams, ThreadArchiveResponse>;
  "thread/compact/start": RpcMethod<ThreadCompactStartParams, ThreadCompactStartResponse>;
  "thread/delete": RpcMethod<ThreadDeleteParams, ThreadDeleteResponse>;
  "thread/fork": RpcMethod<ThreadForkParams, ThreadForkResponse>;
  "thread/goal/clear": RpcMethod<
    ThreadGoalClearParams,
    ThreadGoalClearResponse
  >;
  "thread/goal/get": RpcMethod<ThreadGoalGetParams, ThreadGoalGetResponse>;
  "thread/goal/set": RpcMethod<ThreadGoalSetParams, ThreadGoalSetResponse>;
  "thread/items/list": RpcMethod<ThreadItemsListParams, ThreadItemsListResponse>;
  "thread/metadata/list": RpcMethod<ThreadMetadataListParams, ThreadMetadataListResponse>;
  "thread/read": RpcMethod<ThreadReadParams, ThreadReadResponse>;
  "thread/turns/list": RpcMethod<ThreadTurnsListParams, ThreadTurnsListResponse>;
  // Servers before 0.174 accept a per-call voice. Newer servers use account preferences.
  "thread/realtime/start": RpcMethod<
    ThreadRealtimeStartParams & { voice?: RealtimeVoice | null },
    ThreadRealtimeStartResponse
  >;
  "thread/realtime/stop": RpcMethod<ThreadRealtimeStopParams, ThreadRealtimeStopResponse>;
  "thread/realtime/list": RpcMethod<ThreadRealtimeListParams, ThreadRealtimeListResponse>;
  "thread/realtime/listVoices": RpcMethod<ThreadRealtimeListVoicesParams, ThreadRealtimeListVoicesResponse>;
  "thread/resume": RpcMethod<ThreadResumeParams, ThreadResumeResponse>;
  "thread/sample": RpcMethod<ThreadSampleParams, ThreadSampleResponse>;
  "thread/start": RpcMethod<ThreadStartParams, ThreadStartResponse>;
  "thread/unarchive": RpcMethod<ThreadUnarchiveParams, ThreadUnarchiveResponse>;
  "thread/unsubscribe": RpcMethod<
    ThreadUnsubscribeParams,
    ThreadUnsubscribeResponse
  >;
  "turn/interrupt": RpcMethod<TurnInterruptParams, TurnInterruptResponse>;
  "turn/start": RpcMethod<TurnStartParams, TurnStartResponse>;
  "turn/steer": RpcMethod<TurnSteerParams, TurnSteerResponse>;
}

export type CodexAppServerMethod = keyof CodexAppServerRpc;
export type CodexAppServerParams<Method extends CodexAppServerMethod> =
  CodexAppServerRpc[Method]["params"];
export type CodexAppServerResult<Method extends CodexAppServerMethod> =
  CodexAppServerRpc[Method]["result"];
