import { homedir } from "node:os";
import { isDeepStrictEqual } from "node:util";
import { selectableMateMcpServer, selectMateMcpServers } from "../mate-mcp";
import type { CodexAppServer } from "./codex-app-server.client";
import type { CodexAppServerParams, CodexAppServerResult } from "./codex-app-server-protocol/rpc";
import { codexMateApps, type CodexMatePluginCatalog } from "./codex-mate-plugins";

type ThreadConfig = NonNullable<CodexAppServerParams<"thread/start">["config"]>;

async function readProviderConfig(server: CodexAppServer, cwd: string) {
  const { config } = await server.sendRequest("config/read", { includeLayers: false, cwd });
  return config;
}

function enabledMcpConfig(value: ThreadConfig[string]): boolean {
  return !!value && typeof value === "object" && !Array.isArray(value) && value.enabled !== false;
}

export async function readCodexMateMcpServers(server: CodexAppServer): Promise<ThreadConfig> {
  const { mcp_servers } = await readProviderConfig(server, homedir());
  return Object.fromEntries(Object.entries(mcp_servers ?? {}).filter(([name, value]) => selectableMateMcpServer(name) && enabledMcpConfig(value)));
}

export async function codexMateMcpConfig(server: CodexAppServer, selection: readonly string[], cwd = homedir(), catalog?: CodexMatePluginCatalog) {
  const provider = await readProviderConfig(server, cwd);
  const effective = provider.mcp_servers ?? {};
  const selected = selection.length ? selectMateMcpServers(await readCodexMateMcpServers(server), selection) : {};
  for (const [name, config] of Object.entries(selected)) {
    if (!isDeepStrictEqual(effective[name], config)) {
      throw new Error(`The workspace overrides the MCP server “${name}”. Use the provider’s MCP configuration for this Mate.`);
    }
  }
  for (const plugin of catalog?.plugins ?? []) for (const [name, config] of Object.entries(plugin.servers)) {
    if (Object.prototype.hasOwnProperty.call(effective, name) || Object.prototype.hasOwnProperty.call(selected, name)) {
      throw new Error(`The plugin’s MCP server “${name}” shares a name with another configured server. Resolve the duplicate in Plugins or Mate Details → Tools.`);
    }
    selected[name] = config;
  }
  // Codex merges on-disk server tables into the thread config.
  const disabled = Object.fromEntries(Object.keys(effective).filter(name => !Object.prototype.hasOwnProperty.call(selected, name)).map(name => [name, { enabled: false }]));
  const apps = catalog && codexMateApps(catalog, provider.apps ?? {});
  return {
    mcp_servers: { ...disabled, ...selected },
    "features.plugins": false,
    "features.apps": !!apps,
    ...(apps && { apps }),
  };
}

export async function resumeCodexThreadWithMcpScope(server: CodexAppServer, params: CodexAppServerParams<"thread/resume">) {
  // Codex ignores config overrides when the caller is already subscribed to the thread.
  if (params.config?.mcp_servers) await server.sendRequest("thread/unsubscribe", { threadId: params.threadId }, 5_000);
  return server.sendRequest("thread/resume", params);
}

export async function assertCodexMateMcpScope(server: CodexAppServer, threadId: string, config: ThreadConfig) {
  const configured = config.mcp_servers;
  if (!configured || typeof configured !== "object" || Array.isArray(configured)) return;
  const allowed = new Set(Object.entries(configured).filter(([, value]) => enabledMcpConfig(value)).map(([name]) => name));
  const missing = new Set(allowed);
  if (config["features.apps"] === true) allowed.add("codex_apps");
  const seen = new Set<string>();
  let cursor: string | null = null;
  try {
    do {
      const page: CodexAppServerResult<"mcpServerStatus/list"> = await server.sendRequest("mcpServerStatus/list", {
        threadId, cursor, detail: "toolsAndAuthOnly",
      }, 10_000);
      for (const { name, runtimeStatus, tools } of page.data) {
        if (runtimeStatus === "disabled" && !Object.keys(tools).length) continue;
        if (!allowed.has(name)) throw new Error("Codex loaded an MCP server outside this Mate’s selection. Reopen the chat to reload its tools.");
        missing.delete(name);
      }
      cursor = page.nextCursor;
      if (cursor && seen.has(cursor)) throw new Error("Codex returned a repeated MCP inventory cursor.");
      if (cursor) seen.add(cursor);
    } while (cursor);
    if (missing.size) throw new Error("Codex did not load all MCP servers assigned to this Mate. Check Mate Details → Tools.");
  } catch (error) {
    await server.sendRequest("thread/unsubscribe", { threadId }).catch(() => {});
    throw error;
  }
}
