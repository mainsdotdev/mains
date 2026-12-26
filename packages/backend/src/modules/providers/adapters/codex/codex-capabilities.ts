import fs from "node:fs";
import { readCodexPermissions } from "./codex-permissions";
import { listCodexHooks, setCodexHookEnabled } from "./codex-hooks";
import { createCodexVoicePreferences } from "./codex-voice-preferences";
import type { SetCodexHookEnabledInput } from "@mains/contracts/codex-hooks";
import { readSpendControlLimit, type RateLimitReadMode } from "@mains/contracts/provider-usage";
import { setImmediate as yieldToEventLoop } from "node:timers/promises";
import os from "node:os";
import path from "node:path";
import type {
  AccountInfo,
  CodexMemorySetting,
  CodexMemorySettings,
  ConnectorInfo,
  ConnectorOverview,
  ConsumeRateLimitResetCreditOutcome,
  ConsumeRateLimitResetCreditParams,
  ModelInfo,
  PluginDetail,
  PluginInfo,
  PluginListResponse,
  PluginScope,
  RateLimitInfo,
  SkillInfo,
} from "../../../../../shared/adapter.types";
import {
  filterCodexModelsForUsage,
} from "../../../../../shared/codex-model-availability";
import { getPluginInstallBlockReason } from "../../../../../shared/plugin-install-availability";
import {
  createLogger,
  type AdapterLogger,
} from "../adapter.shared";
import type { CodexAppServer } from "./codex-app-server.client";
import type { CodexAppServerResult } from "./codex-app-server-protocol/rpc";
import type { McpServerOauthLoginCompletedNotification } from "./codex-app-server-protocol/generated/v2/McpServerOauthLoginCompletedNotification";
import { awaitResourceResult, createAsyncResourceLifecycle, type ResourceReadContext } from "../../../../runtime/async-resource-lifecycle";
import type { McpServerStatus } from "./codex-app-server-protocol/generated/v2/McpServerStatus";
import { connectedAppAccounts, discoverMcpAppEntrypoints, installedMcpAppEntrypoints, type McpAppPluginSource, type McpAppLaunchTarget } from "./codex-mcp-apps";
import { createCodexMcpInventory, type McpInventoryFilter } from "./codex-mcp-inventory";
import { codexMateMcpConfig, configuredMateMcpServers } from "./codex-mate-mcp";
import type { CodexMatePluginCatalog } from "./codex-mate-plugins";
import { connectedHomeCardTargets, isAtlassianHomeCardPlugin } from "./codex-home-cards";
import { HOME_CARD_SUPPORTED_PLUGINS } from "@mains/contracts/mobile-home-cards";

interface CodexCapabilitiesOptions {
  /**
   * Getter, not a value: the driver refreshes its config object in place when
   * provider settings change, so a snapshot taken here would go stale.
   */
  getDefaultModel?: () => string | undefined;
  ensureServer: (cwd?: string) => Promise<CodexAppServer>;
  getRunningServer: () => CodexAppServer | null;
  getCliHealth: () => Promise<NonNullable<AccountInfo["cli"]>>;
  logger?: AdapterLogger;
}

interface AppDirectoryEntry {
  name?: string;
  description?: string;
  logoUrl?: string;
  installUrl?: string;
  isAccessible?: boolean;
  isEnabled?: boolean;
}

interface RemotePluginReference {
  remotePluginId: string;
  marketplaceName: string;
}

interface ConnectorOAuthAttempt {
  server: CodexAppServer;
  name: string;
  response?: CodexAppServerResult<"mcpServer/oauth/login">;
  early: Set<string | undefined>;
}

const PLUGIN_CATALOG_TTL_MS = 15 * 60 * 1000;
const INSTALLED_PLUGINS_TTL_MS = 5 * 60 * 1000;

function isUnsupportedRpc(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /method not found|unknown method|not supported|unsupported method|experimental api/i.test(message);
}

function rejectsOptionalParams(error: unknown, pattern: RegExp): boolean {
  if (!(error instanceof Error) || !("code" in error)) return false;
  return error.code === -32602 || (error.code === -32600 && pattern.test(error.message));
}

let appDirectoryMemo: {
  mtimeMs: number;
  map: Map<string, AppDirectoryEntry>;
} | null = null;

/** Map one Codex rate-limit snapshot into Mains' provider shape. */
export function mapRateLimitSnapshot(
  rateLimit: Record<string, unknown> | undefined,
): RateLimitInfo | null {
  if (!rateLimit || typeof rateLimit !== "object") return null;
  const primary = rateLimit.primary as Record<string, unknown> | undefined;
  const secondary = rateLimit.secondary as
    | Record<string, unknown>
    | undefined;
  const credits = rateLimit.credits as Record<string, unknown> | undefined;
  const individualLimit = readSpendControlLimit(rateLimit.individualLimit);

  return {
    ...(typeof rateLimit.limitId === "string"
      ? { limitId: rateLimit.limitId }
      : {}),
    ...(typeof rateLimit.limitName === "string"
      ? { limitName: rateLimit.limitName }
      : {}),
    ...(typeof rateLimit.normalModelSlug === "string"
      ? { normalModelSlug: rateLimit.normalModelSlug }
      : {}),
    planType:
      typeof rateLimit.planType === "string"
        ? rateLimit.planType
        : undefined,
    primary: primary
      ? {
          usedPercent: primary.usedPercent as number,
          windowDurationMins:
            typeof primary.windowDurationMins === "number"
              ? primary.windowDurationMins
              : undefined,
          resetsAt:
            typeof primary.resetsAt === "number"
              ? primary.resetsAt
              : undefined,
        }
      : undefined,
    secondary: secondary
      ? {
          usedPercent: secondary.usedPercent as number,
          windowDurationMins:
            typeof secondary.windowDurationMins === "number"
              ? secondary.windowDurationMins
              : undefined,
          resetsAt:
            typeof secondary.resetsAt === "number"
              ? secondary.resetsAt
              : undefined,
        }
      : undefined,
    credits: credits
      ? {
          hasCredits: credits.hasCredits as boolean,
          balance:
            typeof credits.balance === "string"
              ? credits.balance
              : undefined,
          unlimited: credits.unlimited as boolean,
        }
      : undefined,
    // Explicit null clears a previous cap or warning in a live update.
    ...("individualLimit" in rateLimit ? { individualLimit: individualLimit ?? null } : {}),
    ...(typeof rateLimit.spendControlReached === "boolean" || rateLimit.spendControlReached === null
      ? { spendControlReached: rateLimit.spendControlReached }
      : {}),
    ...(typeof rateLimit.rateLimitReachedType === "string"
      ? { rateLimitReachedType: rateLimit.rateLimitReachedType }
      : {}),
  };
}

/** Map the complete account/rateLimits/read response, including new buckets. */
export function mapRateLimitResponse(
  response: Record<string, unknown> | undefined,
): RateLimitInfo | null {
  if (!response) return null;
  const rateLimits = mapRateLimitSnapshot(
    response.rateLimits as Record<string, unknown> | undefined,
  );
  if (!rateLimits) return null;

  const rawBuckets = response.rateLimitsByLimitId as
    | Record<string, unknown>
    | null
    | undefined;
  const rateLimitsByLimitId: NonNullable<
    RateLimitInfo["rateLimitsByLimitId"]
  > = {};
  for (const [limitId, rawSnapshot] of Object.entries(rawBuckets ?? {})) {
    const snapshot = mapRateLimitSnapshot(
      rawSnapshot as Record<string, unknown> | undefined,
    );
    if (snapshot) rateLimitsByLimitId[limitId] = snapshot;
  }

  const rawResetCredits = response.rateLimitResetCredits as
    | Record<string, unknown>
    | null
    | undefined;
  const rawCredits = rawResetCredits?.credits;
  const resetCredits = Array.isArray(rawCredits)
    ? rawCredits.map((rawCredit) => {
        const credit = rawCredit as Record<string, unknown>;
        return {
          id: credit.id as string,
          resetType: credit.resetType as string,
          status: credit.status as string,
          grantedAt: credit.grantedAt as number,
          ...(typeof credit.expiresAt === "number"
            ? { expiresAt: credit.expiresAt }
            : {}),
          ...(typeof credit.title === "string"
            ? { title: credit.title }
            : {}),
          ...(typeof credit.description === "string"
            ? { description: credit.description }
            : {}),
        };
      })
    : undefined;

  return {
    ...rateLimits,
    ...(typeof response.accountId === "string" ? { accountId: response.accountId } : {}),
    ...(typeof response.ordinaryUsageAllowed === "boolean" ||
    response.ordinaryUsageAllowed === null
      ? {
          ordinaryUsageAllowed: response.ordinaryUsageAllowed as
            | boolean
            | null,
        }
      : {}),
    ...(Object.keys(rateLimitsByLimitId).length > 0
      ? { rateLimitsByLimitId }
      : {}),
    ...(rawResetCredits
      ? {
          rateLimitResetCredits: {
            availableCount: Number(rawResetCredits.availableCount ?? 0),
            ...(resetCredits ? { credits: resetCredits } : {}),
          },
        }
      : {}),
  };
}

function fileToDataUrl(
  filePath: string | undefined | null,
): string | undefined {
  if (!filePath) return undefined;
  try {
    const data = fs.readFileSync(filePath);
    const extension = path.extname(filePath).toLowerCase().slice(1);
    const mime =
      extension === "svg"
        ? "image/svg+xml"
        : extension === "png"
          ? "image/png"
          : extension === "jpg" || extension === "jpeg"
            ? "image/jpeg"
            : extension === "gif"
              ? "image/gif"
              : extension === "webp"
                ? "image/webp"
                : "application/octet-stream";
    return `data:${mime};base64,${data.toString("base64")}`;
  } catch {
    return undefined;
  }
}

function loadAppDirectory(): Map<string, AppDirectoryEntry> {
  try {
    const directory = path.join(
      os.homedir(),
      ".codex",
      "cache",
      "codex_app_directory",
    );
    let newestPath: string | null = null;
    let newestMtime = 0;
    for (const fileName of fs.readdirSync(directory)) {
      if (!fileName.endsWith(".json")) continue;
      const filePath = path.join(directory, fileName);
      const stat = fs.statSync(filePath);
      if (stat.mtimeMs > newestMtime) {
        newestMtime = stat.mtimeMs;
        newestPath = filePath;
      }
    }
    if (!newestPath) return new Map();
    if (appDirectoryMemo?.mtimeMs === newestMtime) {
      return appDirectoryMemo.map;
    }

    const data = JSON.parse(fs.readFileSync(newestPath, "utf8")) as {
      connectors?: Array<Record<string, unknown>>;
    };
    const map = new Map<string, AppDirectoryEntry>();
    for (const connector of data.connectors ?? []) {
      const id = connector.id as string | undefined;
      if (!id) continue;
      map.set(id, {
        name: (connector.name as string) ?? undefined,
        description: (connector.description as string) ?? undefined,
        logoUrl: (connector.logoUrl as string) ?? undefined,
        installUrl: (connector.installUrl as string) ?? undefined,
        isAccessible: (connector.isAccessible as boolean) ?? undefined,
        isEnabled: (connector.isEnabled as boolean) ?? undefined,
      });
    }
    appDirectoryMemo = { mtimeMs: newestMtime, map };
    return map;
  } catch {
    return new Map();
  }
}

function hasPluginAssetScheme(candidate: string): boolean {
  // V8 can retain the last regex input. Match only the scheme prefix of a data URL.
  return /^(https?:|data:)/i.test(candidate.slice(0, 6));
}

function pluginAssetUrl(
  ...candidates: Array<string | undefined | null>
): string | undefined {
  for (const candidate of candidates) {
    if (!candidate) continue;
    if (hasPluginAssetScheme(candidate)) return candidate;
    const dataUrl = fileToDataUrl(candidate);
    if (dataUrl) return dataUrl;
  }
  return undefined;
}

/** Resolve catalog artwork asynchronously, at most eight plugins at a time. */
async function mapPluginCatalog(result: Record<string, unknown>, signal?: AbortSignal): Promise<PluginListResponse> {
  const assets = new Map<string, Promise<string | undefined>>();
  async function asset(...candidates: Array<string | null | undefined>): Promise<string | undefined> {
    for (const candidate of candidates) {
      signal?.throwIfAborted();
      if (!candidate) continue;
      if (hasPluginAssetScheme(candidate)) return candidate;
      let read = assets.get(candidate);
      if (!read) {
        read = fs.promises.readFile(candidate, { signal }).then((data) => {
          const extension = path.extname(candidate).toLowerCase();
          const mime = ({ ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg",
            ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp" } as Record<string, string>)[extension]
            ?? "application/octet-stream";
          return `data:${mime};base64,${data.toString("base64")}`;
        }).catch(() => { signal?.throwIfAborted(); return undefined; });
        assets.set(candidate, read);
      }
      const value = await read;
      if (value) return value;
    }
    return undefined;
  }
  const marketplaces: Array<Record<string, unknown>> = [];
  for (const marketplace of (Array.isArray(result.marketplaces) ? result.marketplaces : []) as Array<Record<string, unknown>>) {
    const plugins: Array<Record<string, unknown>> = [];
    const raw = (Array.isArray(marketplace.plugins) ? marketplace.plugins : []) as Array<Record<string, any>>;
    for (let index = 0; index < raw.length; index += 8) {
      await yieldToEventLoop(undefined, { signal });
      plugins.push(...await Promise.all(raw.slice(index, index + 8).map(async (plugin) => {
        const info = plugin.interface;
        if (!info) return plugin;
        const [composerIcon, logo, logoDark, screenshots] = await Promise.all([
          asset(info.composerIcon, info.composerIconUrl), asset(info.logo, info.logoUrl), asset(info.logoDark, info.logoUrlDark),
          Promise.all([...(info.screenshots ?? []), ...(info.screenshotUrls ?? [])].map((value) => asset(value))),
        ]);
        return { ...plugin, interface: { ...info, composerIcon, logo, logoDark,
          composerIconUrl: undefined, logoUrl: undefined, logoUrlDark: undefined,
          screenshots: screenshots.filter(Boolean), screenshotUrls: [],
        } };
      })));
    }
    marketplaces.push({ ...marketplace, plugins });
  }
  signal?.throwIfAborted();
  return mapCodexPluginList({ ...result, marketplaces });
}

function mapPluginAvailability(
  value: unknown,
): PluginInfo["availability"] {
  if (value === "AVAILABLE" || value === "DISABLED_BY_ADMIN") {
    return value;
  }
  // Older experimental plugin payloads wrapped availability in an object.
  if (value && typeof value === "object") {
    const legacyType = (value as { type?: unknown }).type;
    if (legacyType === "available") return "AVAILABLE";
    if (legacyType === "disabledByAdmin") return "DISABLED_BY_ADMIN";
  }
  return undefined;
}

function mapPluginDisabledReason(
  value: unknown,
): PluginInfo["disabledReason"] {
  switch (value) {
    case "disabled_by_admin":
    case "plan_not_eligible":
    case "required_app_unavailable":
    case "unknown":
      return value;
    default:
      return typeof value === "string" ? "unknown" : null;
  }
}

function mapEligiblePlanTypes(value: unknown): string[] | null {
  return Array.isArray(value)
    ? value.filter((plan): plan is string => typeof plan === "string")
    : null;
}

export function mapCodexPluginList(
  result: Record<string, unknown> | null | undefined,
): PluginListResponse {
  const rawMarketplaces = Array.isArray(result?.marketplaces)
    ? (result.marketplaces as Array<Record<string, unknown>>)
    : [];

  return {
    marketplaces: rawMarketplaces.map((marketplace) => {
      const rawPlugins = Array.isArray(marketplace.plugins)
        ? (marketplace.plugins as Array<Record<string, unknown>>)
        : [];

      return {
        name: (marketplace.name as string) ?? "",
        path: (marketplace.path as string | null | undefined) ?? "",
        interface:
          (marketplace.interface as {
            displayName?: string;
          } | null | undefined) ?? null,
        plugins: rawPlugins.map((plugin): PluginInfo => {
          const pluginInterface = plugin.interface as
            | Record<string, unknown>
            | null
            | undefined;
          return {
            id: (plugin.id as string) ?? "",
            name: (plugin.name as string) ?? "",
            source:
              (plugin.source as {
                type: string;
                path: string;
              } | undefined) ?? { type: "local", path: "" },
            installed: (plugin.installed as boolean) ?? false,
            enabled: (plugin.enabled as boolean) ?? false,
            ...(typeof plugin.localVersion === "string" && { localVersion: plugin.localVersion }),
            installPolicy:
              (plugin.installPolicy as PluginInfo["installPolicy"]) ??
              "AVAILABLE",
            availability: mapPluginAvailability(plugin.availability),
            disabledReason: mapPluginDisabledReason(plugin.disabledReason),
            eligiblePlanTypes: mapEligiblePlanTypes(
              plugin.eligiblePlanTypes,
            ),
            installedAt:
              typeof plugin.installedAt === "number"
                ? plugin.installedAt
                : null,
            authPolicy:
              (plugin.authPolicy as PluginInfo["authPolicy"]) ?? "ON_INSTALL",
            interface: pluginInterface
              ? {
                  displayName:
                    (pluginInterface.displayName as string | undefined) ??
                    undefined,
                  shortDescription:
                    (pluginInterface.shortDescription as string | undefined) ??
                    undefined,
                  longDescription:
                    (pluginInterface.longDescription as string | undefined) ??
                    undefined,
                  developerName:
                    (pluginInterface.developerName as string | undefined) ??
                    undefined,
                  category:
                    (pluginInterface.category as string | undefined) ??
                    undefined,
                  capabilities:
                    (pluginInterface.capabilities as string[] | undefined) ??
                    [],
                  websiteUrl:
                    (pluginInterface.websiteUrl as string | undefined) ??
                    undefined,
                  defaultPrompt:
                    (pluginInterface.defaultPrompt as string[] | undefined) ??
                    undefined,
                  brandColor:
                    (pluginInterface.brandColor as string | undefined) ??
                    undefined,
                  composerIcon: pluginAssetUrl(
                    pluginInterface.composerIcon as string | undefined,
                    pluginInterface.composerIconUrl as string | undefined,
                  ),
                  logo: pluginAssetUrl(
                    pluginInterface.logo as string | undefined,
                    pluginInterface.logoUrl as string | undefined,
                  ),
                  logoDark: pluginAssetUrl(
                    pluginInterface.logoDark as string | undefined,
                    pluginInterface.logoUrlDark as string | undefined,
                  ),
                  screenshots: [
                    ...((pluginInterface.screenshots as
                      | string[]
                      | undefined) ?? []),
                    ...((pluginInterface.screenshotUrls as
                      | string[]
                      | undefined) ?? []),
                  ]
                    .map((screenshot) => pluginAssetUrl(screenshot))
                    .filter(Boolean) as string[],
                  privacyPolicyUrl:
                    (pluginInterface.privacyPolicyUrl as string | undefined) ??
                    undefined,
                  termsOfServiceUrl:
                    (pluginInterface.termsOfServiceUrl as string | undefined) ??
                    undefined,
                }
              : null,
          };
        }),
      };
    }),
    marketplaceLoadErrors:
      (result?.marketplaceLoadErrors as
        | PluginListResponse["marketplaceLoadErrors"]
        | undefined) ?? [],
    remoteSyncError:
      (result?.remoteSyncError as string | null | undefined) ?? null,
    featuredPluginIds:
      (result?.featuredPluginIds as string[] | undefined) ?? [],
  };
}

function mapPluginDetail(
  rawPlugin: Record<string, unknown>,
): PluginDetail {
  const summary = rawPlugin.summary as Record<string, unknown>;
  const pluginInterface = summary.interface as
    | Record<string, unknown>
    | undefined;
  const skills =
    (rawPlugin.skills as Array<Record<string, unknown>>) ?? [];
  const apps = (rawPlugin.apps as Array<Record<string, unknown>>) ?? [];
  const appDirectory = loadAppDirectory();

  return {
    marketplaceName: rawPlugin.marketplaceName as string,
    marketplacePath: rawPlugin.marketplacePath as string,
    summary: {
      id: summary.id as string,
      name: summary.name as string,
      source:
        (summary.source as { type: string; path: string }) ?? {
          type: "local",
          path: "",
        },
      installed: (summary.installed as boolean) ?? false,
      enabled: (summary.enabled as boolean) ?? false,
      installPolicy:
        (summary.installPolicy as PluginInfo["installPolicy"]) ?? "AVAILABLE",
      availability: mapPluginAvailability(summary.availability),
      disabledReason: mapPluginDisabledReason(summary.disabledReason),
      eligiblePlanTypes: mapEligiblePlanTypes(summary.eligiblePlanTypes),
      installedAt:
        typeof summary.installedAt === "number"
          ? summary.installedAt
          : null,
      authPolicy:
        (summary.authPolicy as PluginInfo["authPolicy"]) ?? "ON_INSTALL",
      interface: pluginInterface
        ? {
            displayName:
              pluginInterface.displayName as string | undefined,
            shortDescription:
              pluginInterface.shortDescription as string | undefined,
            longDescription:
              pluginInterface.longDescription as string | undefined,
            developerName:
              pluginInterface.developerName as string | undefined,
            category: pluginInterface.category as string | undefined,
            capabilities:
              (pluginInterface.capabilities as string[]) ?? [],
            websiteUrl:
              pluginInterface.websiteUrl as string | undefined,
            defaultPrompt:
              pluginInterface.defaultPrompt as string[] | undefined,
            brandColor:
              pluginInterface.brandColor as string | undefined,
            composerIcon: pluginAssetUrl(
              pluginInterface.composerIcon as string | undefined,
              pluginInterface.composerIconUrl as string | undefined,
            ),
            logo: pluginAssetUrl(
              pluginInterface.logo as string | undefined,
              pluginInterface.logoUrl as string | undefined,
            ),
            logoDark: pluginAssetUrl(
              pluginInterface.logoDark as string | undefined,
              pluginInterface.logoUrlDark as string | undefined,
            ),
            screenshots: [
              ...((pluginInterface.screenshots as string[]) ?? []),
              ...((pluginInterface.screenshotUrls as string[]) ?? []),
            ]
              .map((screenshot) => pluginAssetUrl(screenshot))
              .filter(Boolean) as string[],
            privacyPolicyUrl:
              pluginInterface.privacyPolicyUrl as string | undefined,
            termsOfServiceUrl:
              pluginInterface.termsOfServiceUrl as string | undefined,
          }
        : null,
    },
    description: (rawPlugin.description as string) ?? null,
    skills: skills.map((skill) => {
      const skillInterface = skill.interface as
        | Record<string, unknown>
        | undefined;
      return {
        name: skill.name as string,
        displayName:
          (skillInterface?.displayName as string | undefined) ?? undefined,
        path: skill.path as string | undefined,
        description:
          (skillInterface?.longDescription as string | undefined) ??
          (skill.description as string | undefined),
        shortDescription:
          (skillInterface?.shortDescription as string | undefined) ??
          (skill.shortDescription as string | undefined),
        enabled: (skill.enabled as boolean) ?? false,
      };
    }),
    apps: apps.map((app) => {
      const directoryEntry = appDirectory.get(app.id as string);
      return {
        id: app.id as string,
        name:
          (app.name as string) ||
          directoryEntry?.name ||
          (app.id as string),
        needsAuth: (app.needsAuth as boolean) ?? false,
        description:
          (app.description as string | undefined) ??
          directoryEntry?.description,
        installUrl:
          (app.installUrl as string | undefined) ??
          directoryEntry?.installUrl,
        isAccessible:
          (app.isAccessible as boolean | undefined) ??
          directoryEntry?.isAccessible,
        isEnabled:
          (app.isEnabled as boolean | undefined) ??
          directoryEntry?.isEnabled,
        category: app.category as string | undefined,
        iconUrl: directoryEntry?.logoUrl,
      };
    }),
    mcpServers: (rawPlugin.mcpServers as string[]) ?? [],
  };
}

export function createCodexCapabilities(
  options: CodexCapabilitiesOptions,
) {
  const logger =
    options.logger ?? createLogger("[CodexCapabilities]");
  const voicePreferences = createCodexVoicePreferences(options.ensureServer);
  const summaryReaders = new WeakSet<CodexAppServer>();
  const compactFeatureReaders = new WeakSet<CodexAppServer>();
  const originFreeConfigReaders = new WeakSet<CodexAppServer>();
  const oauthAttempts = new Set<ConnectorOAuthAttempt>();
  let catalogRevision = 0;
  let discoveryScope = new AbortController();

  // Account/configuration changes retire cache entries, not their callers.
  // Rejoin the current entry; caller cancellation and server retirement still win.
  async function readCurrentDiscovery<T>(read: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    const scope = discoveryScope.signal;
    for (;;) {
      scope.throwIfAborted(); signal?.throwIfAborted();
      const revision = catalogRevision;
      try {
        const value = await read();
        scope.throwIfAborted(); signal?.throwIfAborted();
        if (revision === catalogRevision) return value;
      } catch (error) {
        scope.throwIfAborted(); signal?.throwIfAborted();
        if (revision === catalogRevision) throw error;
      }
    }
  }

  const marketplacePathCache = new Map<string, string>();
  const remotePluginRefCache = new Map<
    string,
    RemotePluginReference
  >();
  const pluginFeature = createAsyncResourceLifecycle<void>({
    ttlMs: Infinity,
    async load(_key, context) {
      const server = options.getRunningServer() ?? await options.ensureServer(); context.assertCurrent();
      const cursors = new Set<string>(); let cursor: string | null = null;
      for (;;) {
        context.assertCurrent(); context.retainUntilSettled();
        const compact = compactFeatureReaders.has(server);
        let result: CodexAppServerResult<"experimentalFeature/list">;
        try {
          result = await server.sendRequest("experimentalFeature/list", compact
            ? { names: ["plugins"], compact: true, ...(cursor && { cursor }) }
            : { cursor, limit: 100 });
        } catch (error) {
          if (!compact || !rejectsOptionalParams(error, /unknown (field|parameter).*\b(names|compact)\b/i)) throw error;
          compactFeatureReaders.delete(server);
          cursor = null;
          cursors.clear();
          continue;
        }
        context.assertCurrent();
        for (const feature of result.states ?? result.data) {
          const [name, stage, enabled] = Array.isArray(feature) ? feature : [feature.name, feature.stage, feature.enabled];
          if (name !== "plugins") continue;
          if (!enabled || stage === "removed") throw new Error("Codex plugins feature is disabled or unavailable.");
          return;
        }
        cursor = result.nextCursor;
        if (!cursor) break;
        if (cursors.has(cursor)) throw new Error("Codex returned a repeated feature cursor.");
        cursors.add(cursor);
      }
      throw new Error("Codex plugins feature is disabled or unavailable.");
    },
  });
  const rawCatalog = createAsyncResourceLifecycle<Record<string, unknown>>({
    inFlightOnly: true,
    async load(_key, context) {
      const server = await awaitResourceResult(options.ensureServer(), context.signal); context.assertCurrent();
      await pluginFeature.read("", { signal: context.signal }); context.assertCurrent();
      // This RPC cannot be cancelled. Reuse its identity until it settles,
      // while abandoned consumers never walk assets or publish a mapped cache.
      context.retainUntilSettled();
      return server.sendRequest("plugin/list", {}, 30000) as unknown as Promise<Record<string, unknown>>;
    },
  });
  const pluginCatalog = createAsyncResourceLifecycle<PluginListResponse>({
    ttlMs: PLUGIN_CATALOG_TTL_MS,
    async load(_key, context) {
      const { value: raw } = await rawCatalog.read("", { signal: context.signal }); context.assertCurrent();
      const response = await mapPluginCatalog(raw, context.signal); context.assertCurrent();
      indexPluginReferences(raw);
      return response;
    },
  });
  const installedPlugins = createAsyncResourceLifecycle<PluginListResponse>({
    ttlMs: INSTALLED_PLUGINS_TTL_MS,
    evictOnExpiry: true,
    load: (workspacePath, context) => fetchPluginList("plugin/installed", workspacePath || undefined, context),
  });
  const mcpAppPluginSources = createAsyncResourceLifecycle<Pick<McpAppPluginSource, "connectorIds" | "mcpServers"> & { skills: PluginDetail["skills"] }>({
    ttlMs: Infinity,
    async load(key, context) {
      const [name, marketplacePath] = JSON.parse(key) as [string, string];
      const detail = await readPluginMetadata(name, marketplacePath, context); context.assertCurrent();
      return { connectorIds: detail.apps.map((app) => app.id), mcpServers: detail.mcpServers, skills: detail.skills };
    },
  });
  const mcpInventory = createCodexMcpInventory();
  const appLaunchTargets = new Map<string, McpAppLaunchTarget>();

  // ── Session install overlay ──────────────────────────────────
  // `plugin/installed` is answered from an install registry the app-server
  // snapshots when it boots: a plugin installed from a *remote* marketplace
  // mid-session never appears in it, even though `plugin/list` flips the same
  // plugin to installed=true and `skills/list` starts returning its skills
  // straight away (verified against codex-cli 0.153.0). Since Mains keeps one
  // long-lived app-server per adapter, without this overlay Settings › Plugins
  // and the "@" menu's Plugins section only catch up when the app restarts.
  // Entries are dropped as soon as the server reports the plugin itself.
  const sessionInstalls = new Map<
    string,
    { marketplaceName: string; plugin: PluginInfo }
  >();
  const sessionUninstalls = new Set<string>();

  function findCatalogPlugin(pluginId: string): PluginInfo | undefined {
    for (const marketplace of pluginCatalog.peek()?.value.marketplaces ?? []) {
      const plugin = marketplace.plugins.find(
        (candidate) => candidate.id === pluginId,
      );
      if (plugin) return plugin;
    }
    return undefined;
  }

  function assertPluginCanInstall(pluginId: string): void {
    const plugin = findCatalogPlugin(pluginId);
    if (!plugin) return;
    const blockReason = getPluginInstallBlockReason(plugin);
    if (blockReason) throw new Error(blockReason);
  }

  /** Snapshot the catalog entry for a plugin before its caches are dropped. */
  function captureCatalogEntry(pluginId: string): {
    marketplaceName: string;
    plugin: PluginInfo;
  } {
    for (const marketplace of pluginCatalog.peek()?.value.marketplaces ?? []) {
      const plugin = marketplace.plugins.find(
        (candidate) => candidate.id === pluginId,
      );
      if (plugin) {
        return {
          marketplaceName: marketplace.name,
          // The catalog entry still carries the pre-install flags.
          plugin: { ...plugin, installed: true, enabled: true },
        };
      }
    }
    // The catalog is normally warm (installs are initiated from the plugin
    // browser), but fall back to an id-derived stub so the row still shows.
    const separatorIndex = pluginId.lastIndexOf("@");
    return {
      marketplaceName:
        separatorIndex !== -1 ? pluginId.slice(separatorIndex + 1) : "",
      plugin: {
        id: pluginId,
        name:
          separatorIndex !== -1 ? pluginId.slice(0, separatorIndex) : pluginId,
        source: { type: "remote", path: "" },
        installed: true,
        enabled: true,
        installPolicy: "AVAILABLE",
        authPolicy: "ON_INSTALL",
        interface: null,
      },
    };
  }

  /** Fold this session's installs/uninstalls into a `plugin/installed` reply. */
  function applySessionOverlay(
    list: PluginListResponse,
  ): PluginListResponse {
    if (sessionInstalls.size === 0 && sessionUninstalls.size === 0) {
      return list;
    }
    const marketplaces = list.marketplaces.map((marketplace) => ({
      ...marketplace,
      plugins: marketplace.plugins.filter(
        (plugin) => !sessionUninstalls.has(plugin.id),
      ),
    }));
    for (const [pluginId, entry] of sessionInstalls) {
      const alreadyReported = marketplaces.some((marketplace) =>
        marketplace.plugins.some((plugin) => plugin.id === pluginId),
      );
      if (alreadyReported) continue;
      const plugin: PluginInfo = { ...entry.plugin, installed: true };
      const marketplace = marketplaces.find(
        (candidate) => candidate.name === entry.marketplaceName,
      );
      if (marketplace) {
        marketplace.plugins = [...marketplace.plugins, plugin];
      } else {
        marketplaces.push({
          name: entry.marketplaceName,
          path: "",
          interface: null,
          plugins: [plugin],
        });
      }
    }
    return { ...list, marketplaces };
  }

  function indexPluginReferences(
    result: Record<string, unknown>,
  ): void {
    const marketplaces = Array.isArray(result.marketplaces)
      ? (result.marketplaces as Array<Record<string, unknown>>)
      : [];
    for (const marketplace of marketplaces) {
      const marketplaceName = marketplace.name as string;
      const marketplacePath = marketplace.path as
        | string
        | null
        | undefined;
      if (marketplacePath) {
        marketplacePathCache.set(marketplaceName, marketplacePath);
      }

      const plugins = Array.isArray(marketplace.plugins)
        ? (marketplace.plugins as Array<Record<string, unknown>>)
        : [];
      for (const plugin of plugins) {
        const remotePluginId = plugin.remotePluginId as
          | string
          | undefined;
        if (!remotePluginId) continue;
        const reference = {
          remotePluginId,
          marketplaceName,
        };
        remotePluginRefCache.set(plugin.id as string, reference);
        remotePluginRefCache.set(plugin.name as string, reference);
      }
    }
  }

  async function fetchPluginList(
    method: "plugin/list" | "plugin/installed",
    workspacePath: string | undefined,
    context: ResourceReadContext,
  ): Promise<PluginListResponse> {
    const server = await options.ensureServer(workspacePath);
    context.assertCurrent();
    await pluginFeature.read("", { signal: context.signal });
    context.assertCurrent();
    const result = (await server.sendRequest(
      method,
      workspacePath ? { cwds: [workspacePath] } : {},
      30000,
    )) as unknown as Record<string, unknown>;
    context.assertCurrent();
    const value = await mapPluginCatalog(result, context.signal);
    context.assertCurrent(); indexPluginReferences(result);
    return value;
  }

  function pluginListFailure(
    error: unknown,
    method: "plugin/list" | "plugin/installed",
    staleValue?: PluginListResponse,
  ): PluginListResponse {
    const message =
      error instanceof Error ? error.message : String(error);
    logger.error(`Failed to call ${method}:`, message);
    if (/method not found|unknown method|not supported/i.test(message)) {
      logger.warn(`${method} not supported by this Codex version`);
    }
    if (staleValue) {
      return { ...staleValue, remoteSyncError: message };
    }
    return {
      marketplaces: [],
      marketplaceLoadErrors: [],
      remoteSyncError: message,
      featuredPluginIds: [],
    };
  }

  function invalidatePluginCaches(): void {
    catalogRevision++;
    pluginCatalog.invalidate(); rawCatalog.invalidate(); installedPlugins.invalidate();
    mcpAppPluginSources.invalidate(); mcpInventory.invalidate(); appLaunchTargets.clear();
  }

  async function listModels(): Promise<ModelInfo[]> {
    try {
      const server = await options.ensureServer();
      const catalog: CodexAppServerResult<"model/list">["data"] = [];
      const cursors = new Set<string>();
      let cursor: string | null = null;
      do {
        const page: CodexAppServerResult<"model/list"> = await server.sendRequest(
          "model/list", cursor ? { cursor } : {},
        );
        if (!Array.isArray(page.data)) {
          logger.warn("Invalid models response from app-server");
          return [];
        }
        catalog.push(...page.data);
        cursor = page.nextCursor;
        if (cursor) {
          if (cursors.has(cursor)) throw new Error("Codex model catalog returned a repeated pagination cursor");
          cursors.add(cursor);
        }
      } while (cursor);

      const models = catalog
        .filter((model) => !model.hidden)
        .map((model): ModelInfo => {
          const effortLevels = model.supportedReasoningEfforts.map(
            (effort) => effort.reasoningEffort,
          );
          const serviceTiers =
            model.serviceTiers.length > 0
              ? model.serviceTiers.map((tier) => ({
                  id: tier.id,
                  name: tier.name || tier.id,
                  description: tier.description,
                }))
              : model.additionalSpeedTiers.length > 0
                ? model.additionalSpeedTiers.map((id) => ({
                    id,
                    name: id,
                  }))
                : undefined;
          const displayName = (model.displayName || model.id)
            .replace(/^gpt-/i, "GPT-")
            .replace(/-codex/i, " Codex")
            .replace(/-mini$/i, " Mini")
            .replace(/-max$/i, " Max")
            .replace(/-spark$/i, " Spark");

          return {
            id: model.id,
            displayName,
            isDefault:
              model.isDefault ||
              model.id === options.getDefaultModel?.(),
            description: model.description,
            capabilities: {
              vision: model.inputModalities.includes("image"),
            },
            supportsEffort: effortLevels.length > 0,
            supportedEffortLevels: effortLevels,
            supportsFastMode:
              serviceTiers?.some(
                (tier) =>
                  tier.id === "fast" || tier.id === "priority" || tier.id === "ultrafast",
              ) ?? false,
            serviceTiers,
          };
        });
      return filterCodexModelsForUsage(models, await getRateLimits("summary"));
    } catch (error) {
      const message =
        error instanceof Error ? error.message : String(error);
      if (/not authenticated/i.test(message)) throw error;
      logger.error("Failed to list models:", error);
      return [];
    }
  }

  async function getAccountInfo(): Promise<AccountInfo> {
    const cli = await options.getCliHealth();
    try {
      const server = await options.ensureServer();
      const result = await server.sendRequest("account/read", {});
      return {
        account: result.account,
        requiresOpenaiAuth: result.requiresOpenaiAuth,
        cli,
      };
    } catch (error) {
      logger.error("Failed to read account:", error);
      return { account: null, requiresOpenaiAuth: true, cli };
    }
  }

  async function getRateLimits(mode: RateLimitReadMode = "details", wakeFromIdle = false): Promise<RateLimitInfo | null> {
    try {
      const server = options.getRunningServer() ?? (wakeFromIdle ? await options.ensureServer() : null);
      if (!server) return null;
      if (mode === "summary" && summaryReaders.has(server)) {
        try {
          const result = await server.sendRequest("account/rateLimits/read", { excludeResetCreditDetails: true });
          const usage = mapRateLimitResponse(result);
          const credits = usage?.rateLimitResetCredits;
          if (credits && !credits.credits && credits.availableCount > 0) credits.detailsSkipped = true;
          return usage;
        } catch (error) {
          // Retry only parameter rejections. Remember the older contract on this process.
          if (!rejectsOptionalParams(error, /unknown (field|parameter).*excludeResetCreditDetails|invalid type: map, expected unit/i)) throw error;
          summaryReaders.delete(server);
        }
      }
      return mapRateLimitResponse(await server.sendRequest("account/rateLimits/read", undefined));
    } catch (error) {
      logger.error("Failed to get rate limits:", error);
      return null;
    }
  }

  async function readConfig(server: CodexAppServer, cwd?: string) {
    const params = { includeLayers: false, ...(cwd !== undefined && { cwd }) };
    if (originFreeConfigReaders.has(server)) {
      try {
        return (await server.sendRequest("config/read", { ...params, excludeOrigins: true })).config;
      } catch (error) {
        if (!rejectsOptionalParams(error, /unknown (field|parameter).*\bexcludeOrigins\b/i)) throw error;
        originFreeConfigReaders.delete(server);
      }
    }
    return (await server.sendRequest("config/read", params)).config;
  }

  async function getCodexMemorySettings(): Promise<CodexMemorySettings> {
    const server = await options.ensureServer();
    try {
      const config = await readConfig(server);
      const enabled = config.features?.memories;
      const disabledOnExternalContext =
        config.memories?.disable_on_external_context;
      return {
        supported: true,
        memoriesEnabled: typeof enabled === "boolean" ? enabled : null,
        allowToolAssistedChats:
          typeof disabledOnExternalContext === "boolean"
            ? !disabledOnExternalContext
            : null,
      };
    } catch (error) {
      if (isUnsupportedRpc(error)) {
        return {
          supported: false,
          memoriesEnabled: null,
          allowToolAssistedChats: null,
        };
      }
      throw error;
    }
  }

  async function setCodexMemorySetting(
    setting: CodexMemorySetting,
    enabled: boolean,
  ): Promise<void> {
    if (setting !== "memoriesEnabled" && setting !== "allowToolAssistedChats") {
      throw new Error("Unknown Codex memory setting.");
    }
    if (typeof enabled !== "boolean") {
      throw new Error("Codex memory setting must be a boolean.");
    }
    const server = await options.ensureServer();
    const keyPath = setting === "memoriesEnabled"
      ? "features.memories"
      : "memories.disable_on_external_context";
    try {
      const result = await server.sendRequest("config/value/write", {
        keyPath,
        value: setting === "memoriesEnabled" ? enabled : !enabled,
        mergeStrategy: "upsert",
      });
      if (result.status === "okOverridden") {
        throw new Error("A managed Codex policy overrides this memory setting.");
      }
    } catch (error) {
      if (isUnsupportedRpc(error)) {
        throw new Error("This Codex version cannot update memory settings.");
      }
      throw error;
    }
  }

  async function resetCodexMemories(): Promise<void> {
    const server = await options.ensureServer();
    try {
      await server.sendRequest("memory/reset", undefined);
    } catch (error) {
      if (isUnsupportedRpc(error)) {
        throw new Error("This Codex version cannot delete memories through App Server.");
      }
      throw error;
    }
  }

  async function consumeRateLimitResetCredit(
    params: ConsumeRateLimitResetCreditParams,
  ): Promise<ConsumeRateLimitResetCreditOutcome> {
    const server = await options.ensureServer();
    const result = await server.sendRequest(
      "account/rateLimitResetCredit/consume",
      {
        idempotencyKey: params.idempotencyKey,
        ...(params.creditId ? { creditId: params.creditId } : {}),
      },
    );
    return result.outcome;
  }

  async function listSkills(
    workspacePath?: string,
  ): Promise<SkillInfo[]> {
    try {
      const server = await options.ensureServer(workspacePath);
      const result = await server.sendRequest("skills/list", {
        ...(workspacePath ? { cwds: [workspacePath] } : {}),
        forceReload: true,
      });
      const skills: SkillInfo[] = [];
      for (const entry of result.data) {
        for (const skill of entry.skills) {
          if (!skill.enabled) continue;
          const scope =
            skill.scope === "user"
              ? "user"
              : skill.scope === "repo"
                ? "project"
                : undefined;
          skills.push({
            name: skill.name,
            pluginId: skill.pluginId,
            description:
              skill.interface?.shortDescription ||
              skill.shortDescription ||
              skill.description ||
              "",
            source: scope,
            path: skill.path,
            userInvokable: true,
            displayName: skill.interface?.displayName,
            shortDescription:
              skill.interface?.shortDescription ??
              skill.shortDescription,
            iconSmall: skill.interface?.iconSmall,
            iconLarge: skill.interface?.iconLarge,
            brandColor: skill.interface?.brandColor,
            defaultPrompt: skill.interface?.defaultPrompt,
            scope: skill.scope,
            enabled: skill.enabled,
          });
        }
      }
      return skills;
    } catch (error) {
      logger.error("Failed to list skills:", error);
      return [];
    }
  }

  async function listPlugins(signal?: AbortSignal): Promise<PluginListResponse> {
    signal?.throwIfAborted();
    const revision = catalogRevision;
    const stale = pluginCatalog.peek()?.value;
    try { return (await readCurrentDiscovery(() => pluginCatalog.read("", { signal }), signal)).value; }
    catch (error) { signal?.throwIfAborted(); return pluginListFailure(error, "plugin/list", revision === catalogRevision ? stale : undefined); }
  }

  async function listInstalledPlugins(forceRefresh = false, workspacePath?: string): Promise<PluginListResponse> {
    const key = workspacePath ?? "";
    const revision = catalogRevision;
    const stale = installedPlugins.peek(key)?.value;
    try { return applySessionOverlay((await readCurrentDiscovery(() => installedPlugins.read(key, { force: forceRefresh }))).value); }
    catch (error) { return applySessionOverlay(pluginListFailure(error, "plugin/installed", revision === catalogRevision ? stale : undefined)); }
  }

  /**
   * `plugin/read` describes bundled apps and MCP servers, while their live
   * enabled/authentication state lives on the app and MCP runtime RPCs. Merge
   * the two here so plugin detail is the single connection-management surface.
   */
  async function enrichPluginConnectorState(
    server: CodexAppServer,
    detail: PluginDetail,
  ): Promise<PluginDetail> {
    let apps = detail.apps;
    if (apps.length > 0) {
      try {
        const result = await server.sendRequest("app/installed", {
          // Hosted setup completes in ChatGPT, without a local MCP OAuth event.
          // Connection management needs a fresh runtime snapshot, including
          // when this process has not loaded a tool-using conversation yet.
          forceRefresh: true,
        });
        const runtimeById = new Map(
          result.apps.map((app) => [app.id, app] as const),
        );
        apps = apps.map((app) => {
          const runtime = runtimeById.get(app.id);
          return runtime
            ? {
                ...app,
                installed: true,
                runtimeEnabled: runtime.enabled,
                callable: runtime.callable,
              }
            : {
                ...app,
                installed: false,
                callable: false,
              };
        });
      } catch (error) {
        if (!isUnsupportedRpc(error)) {
          logger.warn("Failed to read plugin app runtime state:", error);
        }
      }
    }

    const wantedNames = new Set(detail.mcpServers);
    const [serverName] = wantedNames;
    // An unfiltered inventory or a named codex_apps read already covers the hosted apps.
    const coversHosted = wantedNames.size > 1 || serverName === "codex_apps";
    let hostedInventory: McpServerStatus[] = [];
    let mcpServerStatuses: NonNullable<PluginDetail["mcpServerStatuses"]> =
      detail.mcpServers.map((name) => ({
        name,
        runtimeStatus: null,
        authStatus: "unknown",
        toolCount: 0,
      }));
    if (detail.mcpServers.length > 0) {
      const runtimeByName = new Map<
        string,
        NonNullable<PluginDetail["mcpServerStatuses"]>[number]
      >();
      try {
        // A native server can own tools unrelated to the plugin's hosted apps.
        // Only codex_apps can be narrowed by a single hosted connector here.
        const filter = wantedNames.size === 1 ? {
          serverName,
          ...(serverName === "codex_apps" && detail.apps.length === 1 ? { connectorId: detail.apps[0].id } : {}),
        } : undefined;
        const inventory = await readCurrentDiscovery(() => loadMcpInventory(filter, server));
        if (coversHosted) hostedInventory = inventory;
        for (const status of inventory) {
          if (!wantedNames.has(status.name)) continue;
          runtimeByName.set(status.name, {
            name: status.name,
            runtimeStatus: status.runtimeStatus,
            authStatus: status.authStatus,
            pluginId: status.pluginId,
            title: status.serverInfo?.title ?? status.serverInfo?.name,
            description: status.serverInfo?.description,
            websiteUrl: status.serverInfo?.websiteUrl,
            toolCount: Object.values(status.tools ?? {}).filter(Boolean)
              .length,
            toolsError: status.toolsError,
          });
        }

        mcpServerStatuses = mcpServerStatuses.map(
          (mcp) => runtimeByName.get(mcp.name) ?? mcp,
        );
      } catch (error) {
        if (!isUnsupportedRpc(error)) {
          logger.warn("Failed to read plugin MCP runtime state:", error);
        }
      }
    }

    // Hosted apps need not declare a bundled MCP server. Reuse any inventory we already
    // read, and avoid starting a full MCP scan just to show accounts on older servers.
    const connected = detail.summary.installed ? apps.filter(app => app.callable) : [];
    if (connected.length && !coversHosted && mcpInventory.supportsNamedReads(server)) {
      try {
        hostedInventory = await readCurrentDiscovery(() => loadMcpInventory({
          serverName: "codex_apps",
          ...(connected.length === 1 && { connectorId: connected[0].id }),
        }, server));
      } catch (error) {
        if (!isUnsupportedRpc(error)) logger.warn("Failed to read connected app accounts:", error);
      }
    }
    for (const app of connected) {
      const accounts = connectedAppAccounts(hostedInventory, app.id);
      if (accounts.length) app.connectedAccounts = accounts;
    }
    return { ...detail, apps, mcpServerStatuses };
  }

  async function readPluginMetadata(
    pluginName: string,
    marketplacePath: string,
    context?: ResourceReadContext,
  ): Promise<PluginDetail> {
    const server = await options.ensureServer(); context?.assertCurrent();
    await pluginFeature.read("", { signal: context?.signal }); context?.assertCurrent();
    const remoteReference = !marketplacePath
      ? remotePluginRefCache.get(pluginName)
      : undefined;
    if (!marketplacePath && !remoteReference) {
      throw new Error(
        `Marketplace not found for plugin "${pluginName}". Try browsing plugins first.`,
      );
    }
    const params = marketplacePath
      ? { pluginName, marketplacePath }
      : {
          pluginName: remoteReference!.remotePluginId,
          remoteMarketplaceName:
            remoteReference!.marketplaceName,
        };
    const result = await server.sendRequest(
      "plugin/read",
      params,
      30000,
    );
    context?.assertCurrent();
    return mapPluginDetail(result.plugin as unknown as Record<string, unknown>);
  }

  async function readPlugin(pluginName: string, marketplacePath: string): Promise<PluginDetail> {
    const server = await options.ensureServer();
    return enrichPluginConnectorState(server, await readPluginMetadata(pluginName, marketplacePath));
  }

  async function installPlugin(
    pluginId: string,
    _scope?: PluginScope,
  ): Promise<void> {
    assertPluginCanInstall(pluginId);
    const server = await options.ensureServer();
    await pluginFeature.read();
    const separatorIndex = pluginId.lastIndexOf("@");
    const marketplaceName =
      separatorIndex !== -1
        ? pluginId.slice(separatorIndex + 1)
        : "";
    const pluginName =
      separatorIndex !== -1
        ? pluginId.slice(0, separatorIndex)
        : pluginId;
    const marketplacePath =
      marketplacePathCache.get(marketplaceName);
    const remoteReference = remotePluginRefCache.get(pluginId);

    if (marketplacePath) {
      await server.sendRequest(
        "plugin/install",
        { pluginName, marketplacePath },
        120000,
      );
      try {
        await server.sendRequest("config/value/write", {
          keyPath: `plugins.${pluginId}.enabled`,
          value: true,
          mergeStrategy: "replace",
        });
      } catch (error) {
        logger.warn(
          "Failed to auto-enable plugin via config:",
          error,
        );
      }
    } else if (remoteReference) {
      await server.sendRequest(
        "plugin/install",
        {
          pluginName: remoteReference.remotePluginId,
          remoteMarketplaceName:
            remoteReference.marketplaceName,
        },
        120000,
      );
    } else {
      throw new Error(
        `Marketplace not found for "${pluginId}". Try browsing plugins first.`,
      );
    }

    // Capture before invalidating — the catalog cache is the only place the
    // plugin's display metadata lives until the app-server is restarted.
    sessionUninstalls.delete(pluginId);
    sessionInstalls.set(pluginId, captureCatalogEntry(pluginId));
    invalidatePluginCaches();
    logger.info(`Plugin installed and enabled: ${pluginId}`);
  }

  async function uninstallPlugin(pluginId: string): Promise<void> {
    const server = await options.ensureServer();
    await pluginFeature.read();
    const separatorIndex = pluginId.lastIndexOf("@");
    const marketplaceName =
      separatorIndex !== -1
        ? pluginId.slice(separatorIndex + 1)
        : "";
    const marketplacePath =
      marketplacePathCache.get(marketplaceName);
    const remoteReference = remotePluginRefCache.get(pluginId);

    if (marketplacePath) {
      await server.sendRequest("plugin/uninstall", { pluginId });
    } else if (remoteReference) {
      await server.sendRequest("plugin/uninstall", {
        pluginId: remoteReference.remotePluginId,
      });
    } else {
      throw new Error(
        `Marketplace not found for "${pluginId}". Try browsing plugins first.`,
      );
    }
    sessionInstalls.delete(pluginId);
    sessionUninstalls.add(pluginId);
    invalidatePluginCaches();
    logger.info(`Plugin uninstalled: ${pluginId}`);
  }

  async function setPluginEnabled(
    pluginId: string,
    enabled: boolean,
  ): Promise<void> {
    const server = await options.ensureServer();
    await pluginFeature.read();
    const separatorIndex = pluginId.lastIndexOf("@");
    const marketplaceName =
      separatorIndex !== -1
        ? pluginId.slice(separatorIndex + 1)
        : "";
    if (
      !marketplacePathCache.get(marketplaceName) &&
      remotePluginRefCache.has(pluginId)
    ) {
      throw new Error(
        "Codex remote plugins can't be enabled/disabled — uninstall the plugin instead.",
      );
    }
    await server.sendRequest("config/value/write", {
      keyPath: `plugins.${pluginId}.enabled`,
      value: enabled,
      mergeStrategy: "replace",
    });
    invalidatePluginCaches();
    logger.info(
      `Plugin ${enabled ? "enabled" : "disabled"}: ${pluginId}`,
    );
  }

  async function listConnectors(
    forceRefresh = false,
  ): Promise<ConnectorOverview> {
    const server = await options.ensureServer();
    const catalog: Array<Record<string, unknown>> = [];

    try {
      let cursor: string | null = null;
      do {
        const page: CodexAppServerResult<"app/list"> =
          await server.sendRequest("app/list", {
            cursor,
            limit: 100,
            forceRefetch: forceRefresh,
          });
        catalog.push(
          ...(page.data as unknown as Array<Record<string, unknown>>),
        );
        cursor = page.nextCursor;
      } while (cursor);
    } catch (error) {
      if (isUnsupportedRpc(error)) {
        logger.warn(
          "Native connector management is unavailable in this Codex version",
        );
        return { supported: false, apps: [], mcpServers: [] };
      }
      throw error;
    }

    const installedById = new Map<
      string,
      {
        runtimeName: string | null;
        enabled: boolean;
        callable: boolean;
      }
    >();
    try {
      const result = await server.sendRequest("app/installed", {
        forceRefresh,
      });
      for (const app of result.apps) installedById.set(app.id, app);
    } catch (error) {
      if (!isUnsupportedRpc(error)) {
        logger.warn("Failed to read installed connectors:", error);
      }
    }

    const detailsById = new Map<string, Record<string, unknown>>();
    try {
      for (let index = 0; index < catalog.length; index += 100) {
        const appIds = catalog
          .slice(index, index + 100)
          .map((app) => app.id as string)
          .filter(Boolean);
        if (appIds.length === 0) continue;
        const result = await server.sendRequest("app/read", {
          appIds,
          includeTools: true,
        });
        for (const app of result.apps) {
          detailsById.set(
            app.id,
            app as unknown as Record<string, unknown>,
          );
        }
      }
    } catch (error) {
      if (!isUnsupportedRpc(error)) {
        logger.warn("Failed to read connector details:", error);
      }
    }

    const apps = catalog
      .map((app): ConnectorInfo => {
        const id = app.id as string;
        const detail = detailsById.get(id);
        const installed = installedById.get(id);
        const branding = app.branding as
          | Record<string, unknown>
          | null
          | undefined;
        const rawTools = detail?.toolSummaries;
        return {
          id,
          name:
            (detail?.name as string | undefined) ??
            (app.name as string | undefined) ??
            id,
          description:
            (detail?.description as string | null | undefined) ??
            (app.description as string | null | undefined),
          logoUrl:
            (detail?.iconUrl as string | null | undefined) ??
            (app.logoUrl as string | null | undefined),
          logoUrlDark:
            (detail?.iconUrlDark as string | null | undefined) ??
            (app.logoUrlDark as string | null | undefined),
          installUrl:
            (detail?.installUrl as string | null | undefined) ??
            (app.installUrl as string | null | undefined),
          distributionChannel:
            (detail?.distributionChannel as string | null | undefined) ??
            (app.distributionChannel as string | null | undefined),
          category: branding?.category as string | null | undefined,
          developer: branding?.developer as string | null | undefined,
          pluginDisplayNames:
            (detail?.pluginDisplayNames as string[] | undefined) ??
            (app.pluginDisplayNames as string[] | undefined) ??
            [],
          isAccessible: Boolean(app.isAccessible),
          isEnabled: Boolean(app.isEnabled),
          installed: Boolean(installed),
          runtimeName: installed?.runtimeName,
          runtimeEnabled: installed?.enabled,
          callable: installed?.callable ?? false,
          tools: Array.isArray(rawTools)
            ? rawTools.map((rawTool) => {
                const tool = rawTool as Record<string, unknown>;
                return {
                  name: tool.name as string,
                  title: tool.title as string | null | undefined,
                  description: (tool.description as string) ?? "",
                  isEnabled: Boolean(tool.isEnabled),
                  disabledReason: tool.disabledReason as
                    | string
                    | null
                    | undefined,
                  isReadOnly: Boolean(tool.isReadOnly),
                };
              })
            : [],
        };
      })
      .sort((left, right) => {
        if (left.callable !== right.callable) return left.callable ? -1 : 1;
        if (left.installed !== right.installed) return left.installed ? -1 : 1;
        return left.name.localeCompare(right.name);
      });

    const mcpServers: ConnectorOverview["mcpServers"] = [];
    try {
      for (const status of await readMcpInventory()) {
        mcpServers.push({
          name: status.name,
          runtimeStatus: status.runtimeStatus,
          authStatus: status.authStatus,
          pluginId: status.pluginId,
          title: status.serverInfo?.title ?? status.serverInfo?.name,
          description: status.serverInfo?.description,
          websiteUrl: status.serverInfo?.websiteUrl,
          toolCount: Object.values(status.tools).filter(Boolean).length,
          toolsError: status.toolsError,
        });
      }
    } catch (error) {
      if (!isUnsupportedRpc(error)) {
        logger.warn("Failed to read MCP server status:", error);
      }
    }

    mcpServers.sort((left, right) => left.name.localeCompare(right.name));
    return { supported: true, apps, mcpServers };
  }

  async function startConnectorOAuth(serverName: string) {
    const server = await options.ensureServer();
    const attempt: ConnectorOAuthAttempt = { server, name: serverName, early: new Set() };
    oauthAttempts.add(attempt);
    try {
      const response = await server.sendRequest("mcpServer/oauth/login", { name: serverName });
      attempt.response = response;
      if (response.loginId ? attempt.early.has(response.loginId) : attempt.early.size > 0) oauthAttempts.delete(attempt);
      attempt.early.clear();
      return response;
    } catch (error) {
      oauthAttempts.delete(attempt);
      throw error;
    }
  }

  function connectorOAuthCompleted(server: CodexAppServer, event: McpServerOauthLoginCompletedNotification) {
    for (const attempt of oauthAttempts) {
      if (attempt.server !== server || attempt.name !== event.name) continue;
      if (!attempt.response) attempt.early.add(event.loginId ?? undefined);
      else if (!attempt.response.loginId || attempt.response.loginId === event.loginId) oauthAttempts.delete(attempt);
    }
  }

  async function loadMcpInventory(filter?: McpInventoryFilter, owner?: CodexAppServer) {
    const scope = discoveryScope.signal;
    const server = owner ?? await options.ensureServer();
    scope.throwIfAborted();
    if (owner && owner !== options.getRunningServer()) throw new Error("The Codex app connection closed");
    return mcpInventory.read(server, filter);
  }

  function readMcpInventory(filter?: McpInventoryFilter) {
    return readCurrentDiscovery(() => loadMcpInventory(filter));
  }

  async function listMatePluginSources(ids?: ReadonlySet<string>) {
    return readCurrentDiscovery(async () => {
      const installed = await listInstalledPlugins(!ids);
      if (installed.remoteSyncError) throw new Error(installed.remoteSyncError);
      const plugins = new Map(installed.marketplaces.flatMap(marketplace => marketplace.plugins
        .filter(plugin => plugin.installed && plugin.enabled && (!ids || ids.has(plugin.id)))
        .map(plugin => [plugin.id, { plugin, marketplacePath: marketplace.path }] as const)));
      const sources: Array<McpAppPluginSource & { inspected: boolean; skills: PluginDetail["skills"] }> = [];
      const entries = [...plugins.values()];
      for (let i = 0; i < entries.length; i += 8) {
        sources.push(...await Promise.all(entries.slice(i, i + 8).map(async ({ plugin, marketplacePath }) => {
          const key = JSON.stringify([marketplacePath ? plugin.name : plugin.id, marketplacePath, plugin.localVersion]);
          try { return { plugin, ...(await mcpAppPluginSources.read(key)).value, inspected: true }; }
          catch { return { plugin, connectorIds: [], mcpServers: [], skills: [], inspected: false }; }
        })));
      }
      return sources;
    });
  }

  function readMcpAppCatalog(owner?: CodexAppServer, filter?: McpInventoryFilter) {
    // A plugin/account change during ownership validation retires the tools too.
    return readCurrentDiscovery(async () => {
      const inventory = await loadMcpInventory(filter, owner);
      const entries = await loadMcpAppEntrypoints(inventory);
      return { inventory, entries };
    });
  }

  async function listMcpAppEntrypoints() {
    const { entries } = await readMcpAppCatalog();
    // Only the complete rail discovery supplies hints. A launch always rechecks
    // ownership and tool visibility against a single fresh inventory.
    appLaunchTargets.clear();
    for (const { id, server, connectorId, environmentId } of entries) {
      appLaunchTargets.set(id, { serverName: server, connectorId, environmentId });
    }
    return entries;
  }

  async function readHomeCardTargets() {
    return readCurrentDiscovery(async () => {
      const server = await options.ensureServer();
      const [installed, inventory, apps] = await Promise.all([
        listInstalledPlugins(true), readMcpInventory(), server.sendRequest("app/installed", { forceRefresh: true })
          .catch(error => { if (!isUnsupportedRpc(error)) throw error; return { apps: [] }; }),
      ]);
      if (installed.remoteSyncError) throw new Error(installed.remoteSyncError);
      const callable = new Set(apps.apps.filter(app => app.enabled && app.callable).map(app => app.id));
      const plugins = installed.marketplaces.flatMap(marketplace => marketplace.plugins
        .filter(plugin => plugin.installed && plugin.enabled &&
          (HOME_CARD_SUPPORTED_PLUGINS.some(name => name === plugin.name) || isAtlassianHomeCardPlugin(plugin.name)))
        .map(plugin => ({ plugin, path: marketplace.path })));
      const owners: McpAppPluginSource[] = [];
      for (let offset = 0; offset < plugins.length; offset += 6) {
        owners.push(...await Promise.all(plugins.slice(offset, offset + 6).map(async ({ plugin, path }) => {
          const key = JSON.stringify([path ? plugin.name : plugin.id, path]);
          try { return { plugin, ...(await mcpAppPluginSources.read(key)).value }; }
          catch { return { plugin, connectorIds: [], mcpServers: [] }; }
        })));
      }
      return connectedHomeCardTargets(inventory, owners, callable);
    });
  }

  async function loadMcpAppEntrypoints(inventory: McpServerStatus[]) {
    const entries = discoverMcpAppEntrypoints(inventory);
    if (!entries.length) return [];
    const installed = await listInstalledPlugins(true);
    if (installed.remoteSyncError) throw new Error(installed.remoteSyncError);
    const plugins = installed.marketplaces.flatMap((marketplace) => marketplace.plugins
      .filter((plugin) => plugin.installed && plugin.enabled)
      .map((plugin) => ({ plugin, marketplacePath: marketplace.path })));
    const sources: McpAppPluginSource[] = plugins.map(({ plugin }) => ({ plugin, connectorIds: [], mcpServers: [] }));
    const sourceById = new Map(sources.map((source) => [source.plugin.id, source]));
    const readSources = async (candidates: typeof plugins) => {
      const results = await Promise.allSettled(candidates.map(async ({ plugin, marketplacePath }) => {
        const key = JSON.stringify([marketplacePath ? plugin.name : plugin.id, marketplacePath]);
        const { value } = await readCurrentDiscovery(() => mcpAppPluginSources.read(key));
        Object.assign(sourceById.get(plugin.id)!, value);
      }));
      for (const result of results) {
        if (result.status === "rejected") logger.warn("Failed to discover plugin app ownership:", result.reason);
      }
    };
    // Names only prioritize metadata reads. Returned entries require exact ownership.
    const normalize = (value: string) => value.toLowerCase().replace(/[\s._-]+/g, "");
    const unowned = entries.filter((entry) => !entry.pluginId);
    const preferred = plugins.filter(({ plugin }) => unowned.some((entry) =>
      normalize(entry.name) === normalize(plugin.interface?.displayName ?? plugin.name)));
    await readSources(preferred);
    const matched = new Set(installedMcpAppEntrypoints(entries, sources).map((entry) => entry.id));
    if (unowned.some((entry) => !matched.has(entry.id))) {
      const readIds = new Set(preferred.map(({ plugin }) => plugin.id));
      await readSources(plugins.filter(({ plugin }) => !readIds.has(plugin.id)));
    }
    return installedMcpAppEntrypoints(entries, sources);
  }

  return {
    listModels,
    invalidateCatalogs: invalidatePluginCaches,
    listRealtimeVoices: voicePreferences.list,
    selectRealtimeVoice: voicePreferences.select,
    enableAccountVoicePreferences: voicePreferences.enableAccountPreferences,
    usesAccountVoicePreferences: voicePreferences.usesAccountPreferences,
    getAccountInfo,
    getRateLimits,
    enableRateLimitSummary(server: CodexAppServer) { summaryReaders.add(server); },
    enableCompactDiscovery(server: CodexAppServer) {
      compactFeatureReaders.add(server);
      originFreeConfigReaders.add(server);
    },
    async listMateMcpServers() {
      const config = await readConfig(await options.ensureServer(), os.homedir());
      return Object.keys(configuredMateMcpServers(config));
    },
    readMateMcpConfig(server: CodexAppServer, selection: readonly string[], cwd?: string, catalog?: CodexMatePluginCatalog) {
      return codexMateMcpConfig(dir => readConfig(server, dir), selection, cwd, catalog);
    },
    getCodexPermissions: async (cwd?: string) => readCodexPermissions(await options.ensureServer(cwd), cwd),
    listCodexHooks: async (cwd?: string) => listCodexHooks(await options.ensureServer(), cwd),
    setCodexHookEnabled: async (input: SetCodexHookEnabledInput, cwd?: string) =>
      setCodexHookEnabled(await options.ensureServer(), input, cwd),
    getCodexMemorySettings,
    setCodexMemorySetting,
    resetCodexMemories,
    consumeRateLimitResetCredit,
    listSkills,
    listPlugins,
    listInstalledPlugins,
    readPlugin,
    installPlugin,
    uninstallPlugin,
    setPluginEnabled,
    listConnectors,
    startConnectorOAuth,
    connectorOAuthCompleted,
    get hasPendingOAuth() { return oauthAttempts.size > 0; },
    enableMcpFilters: mcpInventory.enable,
    getMcpAppLaunchTarget(server: CodexAppServer, entrypointId: string) {
      return mcpInventory.supportsNamedReads(server) ? appLaunchTargets.get(entrypointId) : undefined;
    },
    readMcpInventory,
    readMcpAppCatalog,
    listMatePluginSources,
    listMcpAppEntrypoints,
    readHomeCardTargets,
    onServerClosed(): void {
      oauthAttempts.clear();
      discoveryScope.abort(new DOMException("The Codex discovery server was retired.", "AbortError"));
      discoveryScope = new AbortController();
      pluginFeature.invalidate();
      invalidatePluginCaches();
    },
    shutdown(): void {
      oauthAttempts.clear();
      discoveryScope.abort(new DOMException("Codex discovery was shut down.", "AbortError"));
      pluginFeature.dispose(); pluginCatalog.dispose(); rawCatalog.dispose(); installedPlugins.dispose();
      mcpAppPluginSources.dispose(); mcpInventory.dispose(); appLaunchTargets.clear();
      marketplacePathCache.clear();
      remotePluginRefCache.clear();
    },
  };
}

export type CodexCapabilities = ReturnType<
  typeof createCodexCapabilities
>;
