import { ipcMain } from "../../ipc-kit/ipc-main";
import { handle } from "../../ipc-kit/handle";
import type { IpcInvokeContext } from "../../ipc-kit/handler-registry";
import { ok, fail } from "@mains/contracts/service-response";
import type { RateLimitReadMode } from "@mains/contracts/provider-usage";
import { providersService, providerForPairedDevice } from "./providers.service";
import { skillsForPairedDevice } from "./providers.device-projection";
import { readMobilePluginIcons } from "./providers.mobile-plugin-icons";
import type {
  CreateProviderPayload,
  UpdateProviderPayload,
  UpdateRunSettingsPayload,
  ProviderKind,
} from "./providers.dto";
import type {
  ConsumeRateLimitResetCreditParams,
  CodexMemorySetting,
  PluginScope,
} from "../../../shared/adapter.types";
import { CHANNELS } from "@mains/contracts/channels";
import type { SetCodexHookEnabledInput } from "@mains/contracts/codex-hooks";

const catalogRequests = new Map<string, AbortController>();
function catalogRequestKey(ctx: IpcInvokeContext & { sender?: { id: number } }, id: string, requestId: string): string {
  return JSON.stringify([ctx.clientId ?? ctx.sender?.id ?? "local", id, requestId]);
}

// ─────────────────────────────────────────────────────────────
// IPC Channel Names
// ─────────────────────────────────────────────────────────────
// IPC Handlers
// ─────────────────────────────────────────────────────────────
export function registerProvidersIpc(): void {
  ipcMain.handle(
    CHANNELS.providers.getAll,
    handle(() => providersService.getAll()),
  );

  ipcMain.handle(
    CHANNELS.providers.getById,
    handle((id: string) => providersService.getById(id)),
  );

  ipcMain.handle(
    CHANNELS.providers.getByKind,
    handle((kind: ProviderKind) => providersService.getByKind(kind)),
  );

  // Hand-written rather than `handle()`: the invoke context says whether the
  // caller is a paired device, which is shown a credential-free provider row.
  ipcMain.handle(CHANNELS.providers.getEnabled, async (ctx: IpcInvokeContext) => {
    try {
      const list = await providersService.getEnabled();
      return ok(ctx?.deviceId
        ? list.filter((provider) => provider.id !== ctx.hiddenProviderId).map((provider) => providerForPairedDevice(provider))
        : list);
    } catch (error) {
      return fail(error instanceof Error ? error.message : "Failed to list providers");
    }
  });

  ipcMain.handle(
    CHANNELS.providers.create,
    handle((payload: CreateProviderPayload) => providersService.create(payload)),
  );

  ipcMain.handle(
    CHANNELS.providers.update,
    handle((id: string, payload: UpdateProviderPayload) => providersService.update(id, payload)),
  );

  // This command is reachable by paired devices, so project its returned row
  // just as getEnabled does. The service keeps the full config on the Mac.
  const updateRunSettings = handle((id: string, patch: UpdateRunSettingsPayload) =>
    providersService.updateRunSettings(id, patch),
  );
  ipcMain.handle(
    CHANNELS.providers.updateRunSettings,
    async (ctx: IpcInvokeContext, id: string, patch: UpdateRunSettingsPayload) => {
      const result = await updateRunSettings(ctx, id, patch);
      return result.success && ctx?.deviceId
        ? ok(providerForPairedDevice(result.data, patch.realtimeVoice !== undefined))
        : result;
    },
  );

  ipcMain.handle(
    CHANNELS.providers.delete,
    handle((id: string) => providersService.delete(id)),
  );

  ipcMain.handle(
    CHANNELS.providers.enable,
    handle((id: string) => providersService.enable(id)),
  );

  ipcMain.handle(
    CHANNELS.providers.disable,
    handle((id: string) => providersService.disable(id)),
  );

  ipcMain.handle(
    CHANNELS.providers.getModels,
    handle((id: string) => providersService.getModels(id)),
  );

  ipcMain.handle(
    CHANNELS.providers.getCommands,
    handle((id: string, workspacePath?: string) => providersService.getCommands(id, workspacePath)),
  );

  const getSkills = handle((id: string, workspacePath?: string) => providersService.getSkills(id, workspacePath));
  ipcMain.handle(CHANNELS.providers.getSkills, async (ctx: IpcInvokeContext, id: string, workspacePath?: string) => {
    const result = await getSkills(ctx, id, workspacePath);
    return result.success && ctx?.deviceId ? ok(skillsForPairedDevice(result.data)) : result;
  });

  ipcMain.handle(
    CHANNELS.providers.getRateLimits,
    handle((id: string, mode?: RateLimitReadMode) => providersService.getRateLimits(id, mode)),
  );

  ipcMain.handle(CHANNELS.providers.getMobileSettings, handle((id: unknown) => providersService.getMobileSettings(id)));
  ipcMain.handle(CHANNELS.providers.setMobileClaudeOutputStyle, handle((style: unknown) => providersService.setMobileClaudeOutputStyle(style)));

  ipcMain.handle(
    CHANNELS.providers.getRealtimeVoices,
    handle((id: string) => providersService.getRealtimeVoices(id)),
  );

  ipcMain.handle(CHANNELS.providers.getCodexPermissions, handle((id: string, cwd?: string) => providersService.getCodexPermissions(id, cwd)));
  ipcMain.handle(CHANNELS.providers.listCodexHooks, handle((workspaceId?: string) => providersService.listCodexHooks(workspaceId)));
  ipcMain.handle(CHANNELS.providers.setCodexHookEnabled, handle((input: SetCodexHookEnabledInput) => providersService.setCodexHookEnabled(input)));
  ipcMain.handle(
    CHANNELS.providers.getCodexMemorySettings,
    handle((id: string) => providersService.getCodexMemorySettings(id)),
  );

  ipcMain.handle(
    CHANNELS.providers.setCodexMemorySetting,
    handle((id: string, setting: CodexMemorySetting, enabled: boolean) =>
      providersService.setCodexMemorySetting(id, setting, enabled)),
  );

  ipcMain.handle(
    CHANNELS.providers.resetCodexMemories,
    handle((id: string) => providersService.resetCodexMemories(id)),
  );

  ipcMain.handle(
    CHANNELS.providers.consumeRateLimitResetCredit,
    handle((id: string, params: ConsumeRateLimitResetCreditParams) =>
      providersService.consumeRateLimitResetCredit(id, params),
    ),
  );

  ipcMain.handle(
    CHANNELS.providers.setGoal,
    handle((id: string, runId: string, params: import("../../../shared/adapter.types").GoalSetParams) => providersService.setGoal(id, runId, params)),
  );

  ipcMain.handle(
    CHANNELS.providers.getGoal,
    handle((id: string, runId: string) => providersService.getGoal(id, runId)),
  );
  ipcMain.handle(
    CHANNELS.providers.getMobileGoalSummary,
    handle((runId: string) => providersService.getMobileGoalSummary(runId)),
  );
  ipcMain.handle(
    CHANNELS.providers.changeMobileGoal,
    handle((runId: string, input: unknown) => providersService.changeMobileGoal(runId, input)),
  );

  ipcMain.handle(
    CHANNELS.providers.clearGoal,
    handle((id: string, runId: string, origin?: import("@mains/contracts/provider-goals").GoalMutationOrigin) => providersService.clearGoal(id, runId, origin)),
  );

  ipcMain.handle(
    CHANNELS.providers.getAccountInfo,
    handle((id: string) => providersService.getAccountInfo(id)),
  );
  ipcMain.handle(CHANNELS.providers.testCodexConnection, handle(() => providersService.testCodexConnection()));

  ipcMain.handle(
    CHANNELS.providers.updateCli,
    handle((id: string) => providersService.updateCli(id)),
  );

  ipcMain.handle(
    CHANNELS.providers.getPlugins,
    async (ctx: IpcInvokeContext, id: string, requestId?: string) => {
      if (!requestId) return handle(() => providersService.getPlugins(id))(ctx);
      if (typeof requestId !== "string" || requestId.length > 128) return fail("Invalid catalog request id");
      const key = catalogRequestKey(ctx, id, requestId);
      if (catalogRequests.has(key)) return fail("Catalog request already in progress");
      const controller = new AbortController();
      catalogRequests.set(key, controller);
      try {
        const result = await handle(async () => {
          try { return await providersService.getPlugins(id, controller.signal); }
          catch (error) { if (controller.signal.aborted) return null; throw error; }
        })(ctx);
        return controller.signal.aborted ? fail("Plugin catalog request cancelled") : result;
      } finally {
        if (catalogRequests.get(key) === controller) catalogRequests.delete(key);
      }
    },
  );

  ipcMain.handle(
    CHANNELS.providers.cancelPluginCatalog,
    (ctx: IpcInvokeContext, id: string, requestId: string) => {
      catalogRequests.get(catalogRequestKey(ctx, id, requestId))?.abort();
      return ok(undefined);
    },
  );

  ipcMain.handle(
    CHANNELS.providers.getInstalledPlugins,
    handle((id: string) => providersService.getInstalledPlugins(id)),
  );
  const getMobilePluginIcons = handle(readMobilePluginIcons);
  ipcMain.handle(
    CHANNELS.providers.getMobilePluginIcons,
    (ctx: IpcInvokeContext, vendorIds: unknown) => getMobilePluginIcons(ctx, vendorIds, ctx?.connectionSignal),
  );

  ipcMain.handle(
    CHANNELS.providers.getConnectors,
    handle((id: string, forceRefresh?: boolean) =>
      providersService.getConnectors(id, forceRefresh),
    ),
  );

  ipcMain.handle(
    CHANNELS.providers.startConnectorOAuth,
    handle((id: string, serverName: string) =>
      providersService.startConnectorOAuth(id, serverName),
    ),
  );

  ipcMain.handle(
    CHANNELS.providers.readPlugin,
    handle((id: string, pluginName: string, marketplacePath: string, pluginId?: string) =>
      providersService.readPlugin(id, pluginName, marketplacePath, pluginId)),
  );

  ipcMain.handle(
    CHANNELS.providers.installPlugin,
    handle((id: string, pluginId: string, scope?: PluginScope) => providersService.installPlugin(id, pluginId, scope)),
  );

  ipcMain.handle(
    CHANNELS.providers.uninstallPlugin,
    handle((id: string, pluginId: string) => providersService.uninstallPlugin(id, pluginId)),
  );

  ipcMain.handle(
    CHANNELS.providers.setPluginEnabled,
    handle((id: string, pluginId: string, enabled: boolean) => providersService.setPluginEnabled(id, pluginId, enabled)),
  );

  ipcMain.handle(
    CHANNELS.providers.updatePlugin,
    handle((id: string, pluginId: string) => providersService.updatePlugin(id, pluginId)),
  );

  ipcMain.handle(
    CHANNELS.providers.detectInstalled,
    handle(() => providersService.detectInstalled()),
  );
}

export function unregisterProvidersIpc(): void {
  for (const controller of catalogRequests.values()) controller.abort();
  catalogRequests.clear();
  [
    CHANNELS.providers.getAll,
    CHANNELS.providers.getById,
    CHANNELS.providers.getByKind,
    CHANNELS.providers.getEnabled,
    CHANNELS.providers.create,
    CHANNELS.providers.update,
    CHANNELS.providers.updateRunSettings,
    CHANNELS.providers.delete,
    CHANNELS.providers.enable,
    CHANNELS.providers.disable,
    CHANNELS.providers.getModels,
    CHANNELS.providers.getCommands,
    CHANNELS.providers.getSkills,
    CHANNELS.providers.getRateLimits,
  CHANNELS.providers.getMobileSettings,
  CHANNELS.providers.setMobileClaudeOutputStyle,
    CHANNELS.providers.consumeRateLimitResetCredit,
    CHANNELS.providers.getRealtimeVoices,
    CHANNELS.providers.getCodexPermissions,
    CHANNELS.providers.listCodexHooks,
    CHANNELS.providers.setCodexHookEnabled,
    CHANNELS.providers.getCodexMemorySettings,
    CHANNELS.providers.setCodexMemorySetting,
    CHANNELS.providers.resetCodexMemories,
    CHANNELS.providers.setGoal,
    CHANNELS.providers.getGoal,
    CHANNELS.providers.getMobileGoalSummary,
    CHANNELS.providers.changeMobileGoal,
    CHANNELS.providers.clearGoal,
    CHANNELS.providers.getAccountInfo,
    CHANNELS.providers.testCodexConnection,
    CHANNELS.providers.updateCli,
    CHANNELS.providers.getPlugins,
    CHANNELS.providers.cancelPluginCatalog,
    CHANNELS.providers.getInstalledPlugins,
    CHANNELS.providers.getMobilePluginIcons,
    CHANNELS.providers.getConnectors,
    CHANNELS.providers.startConnectorOAuth,
    CHANNELS.providers.readPlugin,
    CHANNELS.providers.installPlugin,
    CHANNELS.providers.uninstallPlugin,
    CHANNELS.providers.setPluginEnabled,
    CHANNELS.providers.updatePlugin,
    CHANNELS.providers.detectInstalled,
  ].forEach((channel) => ipcMain.removeHandler(channel));
}
