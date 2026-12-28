import { randomUUID } from "node:crypto";
import type { McpAppEntrypoint, McpAppIcon } from "@mains/contracts/mcp-apps";
import type { McpAppCallToolResult, McpAppExtensionSession, PluginAppSummary, PluginInfo } from "../../../../../shared/adapter.types";
import type { CodexAppServer } from "./codex-app-server.client";
import type { CodexAppServerParams } from "./codex-app-server-protocol/rpc";
import type { McpServerStatus } from "./codex-app-server-protocol/generated/v2/McpServerStatus";
import type { McpResourceReadTarget } from "./codex-app-server-protocol/generated/v2/McpResourceReadTarget";
import { mcpConnectorId, type McpInventoryFilter } from "./codex-mcp-inventory";

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : {};
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

/** The same link can appear on many tools. Keep routing and profile IDs out of plugin detail. */
export function connectedAppAccounts(inventory: McpServerStatus[], connectorId: string) {
  const accounts = new Map<string, NonNullable<PluginAppSummary["connectedAccounts"]>[number]>();
  for (const server of inventory) {
    if (server.name !== "codex_apps") continue;
    for (const tool of Object.values(server.tools ?? {})) {
      const meta = record(tool?._meta);
      if (mcpConnectorId(meta) !== connectorId || !Array.isArray(meta.link_accounts)) continue;
      for (const entry of meta.link_accounts) {
        const account = record(entry);
        const id = text(account.link_id);
        if (!id || id.startsWith("synthetic_link::") || accounts.has(id)) continue;
        const label = text(account.link_name);
        const displayName = text(account.profile_email) ?? text(account.profile_name) ?? label;
        if (!displayName) continue;
        accounts.set(id, { displayName, ...(label && label !== displayName && { label }) });
      }
    }
  }
  return [...accounts.values()];
}

/** Synthetic links identify an unlinked app, not an authenticated account. */
export function codexMcpResourceTarget(app: {
  server: string;
  connectorId?: string;
  linkId?: string | null;
}): McpResourceReadTarget | undefined {
  const connectorId = text(app.connectorId);
  const linkId = app.linkId === null ? null : text(app.linkId);
  if (app.server !== "codex_apps" || !connectorId || linkId === undefined) return undefined;
  return { connectorId, linkId: linkId?.startsWith("synthetic_link::") ? null : linkId };
}

function icons(value: unknown): McpAppIcon[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const result = value.slice(0, 16).flatMap((value) => {
    const icon = record(value);
    const src = text(icon.src);
    if (!src) return [];
    return [{ src, mimeType: text(icon.mimeType),
      ...(icon.theme === "light" || icon.theme === "dark" ? { theme: icon.theme } : {}),
    } as McpAppIcon];
  });
  return result.length ? result : undefined;
}

export function discoverMcpAppEntrypoints(statuses: McpServerStatus[]): McpAppEntrypoint[] {
  return statuses.flatMap((server) => Object.values(server.tools).flatMap((tool) => {
    if (!tool) return [];
    const meta = record(tool._meta);
    const ui = record(meta.ui);
    const extension = record(meta["openai/ui"]);
    const uri = text(ui.resourceUri);
    const types = Array.isArray(extension.entrypoints)
      ? extension.entrypoints.map((entry) => record(entry).type)
          .filter((type): type is "global" | "thread" => type === "global" || type === "thread")
      : [];
    if (!uri?.startsWith("ui://") || !types.length) return [];
    const connectorId = mcpConnectorId(meta);
    if (connectorId === null) return [];
    const linkId = meta.link_id === null ? null : text(meta.link_id);
    const identity = [server.name, tool.name, connectorId ?? null, linkId ?? null];
    if (server.environmentId) identity.push(server.environmentId);
    return [{
      id: JSON.stringify(identity),
      name: text(tool.title) ?? text(record(tool.annotations).title) ?? text(meta.connector_name) ?? tool.name,
      server: server.name,
      ...(server.environmentId ? { environmentId: server.environmentId } : {}),
      tool: tool.name,
      resourceUri: uri,
      pluginId: server.pluginId ?? undefined,
      icons: icons(tool.icons) ?? icons(server.serverInfo?.icons),
      connectorId,
      ...(linkId !== undefined ? { linkId } : {}),
      entrypoints: [...new Set(types)],
      preferredModelDisplayMode: extension.preferredModelDisplayMode === "inline" ? "inline" : "fullscreen",
    }];
  }));
}

export interface McpAppPluginSource {
  plugin: PluginInfo;
  connectorIds: string[];
  mcpServers: string[];
}

/** Ownership comes from server.pluginId or plugin/read, never a display-name match. */
export function installedMcpAppEntrypoints(
  entries: McpAppEntrypoint[],
  sources: McpAppPluginSource[],
): McpAppEntrypoint[] {
  return entries.flatMap((entry) => {
    const owner = sources.find(({ plugin, connectorIds, mcpServers }) => {
      if (!plugin.installed || !plugin.enabled) return false;
      if (entry.pluginId) return entry.pluginId === plugin.id;
      // Native servers can supply connector metadata too. Only the shared
      // hosted server can establish plugin ownership through a connector ID.
      if (entry.server === "codex_apps" && entry.connectorId) return connectorIds.includes(entry.connectorId);
      return mcpServers.includes(entry.server);
    });
    if (!owner) return [];
    const ui = owner.plugin.interface;
    const pluginIcons: McpAppIcon[] = [
      ...(ui?.composerIcon ? [{ src: ui.composerIcon }] : []),
      ...(ui?.logo ? [{ src: ui.logo, ...(ui.logoDark ? { theme: "light" as const } : {}) }] : []),
      ...(ui?.logoDark ? [{ src: ui.logoDark, theme: "dark" as const }] : []),
    ];
    // Retain alternatives so the renderer can prefer SVG and recover from a
    // failed image without dropping an app's tool/server branding.
    const candidates = [...(entry.icons ?? []), ...pluginIcons];
    const availableIcons = candidates.filter((icon, index) => candidates.findIndex(
      (candidate) => candidate.src === icon.src && candidate.theme === icon.theme,
    ) === index);
    return [{ ...entry, pluginId: owner.plugin.id, icons: availableIcons.length ? availableIcons : undefined }];
  });
}

export interface McpAppLaunchTarget {
  serverName: string;
  connectorId?: string;
  environmentId?: string;
}

interface Options {
  ensureServer: () => Promise<CodexAppServer>;
  getLaunchTarget?: (server: CodexAppServer, entrypointId: string) => McpAppLaunchTarget | undefined;
  readCatalog(server: CodexAppServer, filter?: McpInventoryFilter): Promise<{
    inventory: McpServerStatus[];
    entries: McpAppEntrypoint[];
  }>;
}

/** Idle ephemeral threads provide MCP connections; this module never starts a turn. */
export function createCodexMcpApps({ ensureServer, getLaunchTarget, readCatalog }: Options) {
  const sessions = new Map<string, {
    server: CodexAppServer;
    threadId: string;
    app: McpAppEntrypoint;
    tools: Map<string, string>;
  }>();

  async function close(sessionId: string): Promise<void> {
    const session = sessions.get(sessionId);
    if (!session) return;
    sessions.delete(sessionId);
    await session.server.sendRequest("thread/unsubscribe", { threadId: session.threadId });
  }

  function appTools(app: McpAppEntrypoint, inventory: McpServerStatus[]) {
    const registration = inventory.find(entry => entry.name === app.server &&
      (entry.environmentId ?? undefined) === app.environmentId);
    const tools = new Map<string, string>();
    const prefix = app.tool.includes(".") ? app.tool.slice(0, app.tool.indexOf(".") + 1) : "";
    for (const tool of Object.values(registration?.tools ?? {})) {
      if (!tool) continue;
      const meta = record(tool._meta);
      const visibility = record(meta.ui).visibility;
      if (Array.isArray(visibility) && !visibility.includes("app")) continue;
      if (mcpConnectorId(meta) !== app.connectorId) continue;
      if (!app.connectorId && prefix && !tool.name.startsWith(prefix)) continue;
      if ((meta.link_id === null ? null : text(meta.link_id)) !== app.linkId) continue;
      tools.set(tool.name, tool.name);
      if (prefix && tool.name.startsWith(prefix)) tools.set(tool.name.slice(prefix.length), tool.name);
    }
    return tools;
  }

  async function startAppThread(server: CodexAppServer) {
    const { thread } = await server.sendRequest("thread/start", {
      ephemeral: true, sandbox: "read-only", approvalPolicy: "on-request",
    });
    return thread.id;
  }

  return {
    get hasOpenSessions() { return sessions.size > 0; },
    async open(entrypointId: string): Promise<McpAppExtensionSession> {
      if (sessions.size >= 16) throw new Error("Close an app before opening another one");
      const server = await ensureServer();
      const hint = getLaunchTarget?.(server, entrypointId);
      // Only a previously verified rail entry can reuse the new app thread for
      // discovery. Unknown IDs and legacy servers keep preflight validation.
      let threadId = hint ? await startAppThread(server) : undefined;
      try {
        const filter = hint && threadId ? { ...hint, threadId } : undefined;
        const { entries, inventory } = await readCatalog(server, filter);
        const app = entries.find((entry) => entry.id === entrypointId);
        if (!app) throw new Error("This plugin app is no longer available");
        const tools = appTools(app, inventory);
        threadId ??= await startAppThread(server);
        const registration = { threadId, server: app.server,
          ...(app.environmentId ? { environmentId: app.environmentId } : {}) };
        const target = codexMcpResourceTarget(app);
        const resource = await server.sendRequest("mcpServer/resource/read", {
          ...registration,
          uri: app.resourceUri,
          ...(app.connectorId ? { connectorId: app.connectorId } : {}),
          ...(target ? { target } : {}),
        });
        const output = await server.sendRequest("mcpServer/tool/call", {
          ...registration, tool: app.tool, arguments: {},
        });
        if (output.isError) throw new Error(`Could not open ${app.name}; reconnect the plugin and try again`);
        const id = randomUUID();
        sessions.set(id, { server, threadId, app, tools });
        return { id, app, resource, output };
      } catch (error) {
        if (threadId) await server.sendRequest("thread/unsubscribe", { threadId }).catch(() => {});
        throw error;
      }
    },
    async callTool(sessionId: string, name: string, args?: Record<string, unknown>, meta?: Record<string, unknown>): Promise<McpAppCallToolResult> {
      const session = sessions.get(sessionId);
      if (!session) throw new Error("App session expired; reopen the app");
      const tool = session.tools.get(name);
      if (!tool) throw new Error("This tool is not available to this app");
      return session.server.sendRequest("mcpServer/tool/call", {
        threadId: session.threadId, server: session.app.server, tool,
        ...(session.app.environmentId ? { environmentId: session.app.environmentId } : {}),
        arguments: args as CodexAppServerParams<"mcpServer/tool/call">["arguments"],
        _meta: meta as CodexAppServerParams<"mcpServer/tool/call">["_meta"],
      }, 60_000);
    },
    close,
    clear(): void { sessions.clear(); },
  };
}
