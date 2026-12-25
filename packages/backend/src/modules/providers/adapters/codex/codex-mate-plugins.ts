import { readFile, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { ASSISTANT_INTEGRATIONS, isAssistantIntegrationId, type AssistantIntegrationId, type AssistantIntegrationOption } from "@mains/contracts/assistants";
import type { CodexAppServer } from "./codex-app-server.client";
import type { createCodexCapabilities } from "./codex-capabilities";
import type { CodexAppServerParams, CodexAppServerResult } from "./codex-app-server-protocol/rpc";
import { selectableMateMcpServer } from "../mate-mcp";
import type { MatePluginSkillSource, PluginInfo } from "../../../../../shared/adapter.types";

const GITHUB_PLUGIN_ID = "github@openai-curated-remote";
const GITHUB_APP_ID = "connector_76869538009648d5b282a4bb21c3d157";
const GITHUB_READS = ["fetch", "get_pr_diff", "fetch_pr_comments", "list_pull_request_reviews", "list_pull_request_review_threads"];
type ThreadConfig = NonNullable<CodexAppServerParams<"thread/start">["config"]>;
type AppTool = NonNullable<CodexAppServerResult<"app/read">["apps"][number]["toolSummaries"]>[number];
type Capabilities = Pick<ReturnType<typeof createCodexCapabilities>, "listMatePluginSources" | "readMcpInventory">;

const codexIntegrationId = (pluginId: string) => pluginId === GITHUB_PLUGIN_ID ? "github" : `codex:${pluginId}` as const;

function selectedCodexPluginIds(selected?: readonly AssistantIntegrationId[]) {
  return selected && new Set(selected.filter(id => id === "github" || id.startsWith("codex:")).map(id =>
    id === "github" ? GITHUB_PLUGIN_ID : id.slice("codex:".length)));
}

export async function readCodexMatePluginSkills(capabilities: Pick<Capabilities, "listMatePluginSources">,
  selected?: readonly AssistantIntegrationId[]): Promise<MatePluginSkillSource[]> {
  const sources = await capabilities.listMatePluginSources(selectedCodexPluginIds(selected));
  return sources.flatMap(({ plugin, skills }) => {
    const integrationId = codexIntegrationId(plugin.id);
    return isAssistantIntegrationId(integrationId) && skills.length ? [{ integrationId, skills }] : [];
  });
}

export interface CodexMatePluginCatalog {
  installedApps: string[];
  plugins: Array<{
    option: AssistantIntegrationOption;
    apps: Array<{ id: string; tools: string[] }>;
    servers: ThreadConfig;
  }>;
}

function asConfig(value: ThreadConfig[string]): ThreadConfig {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

async function readPluginServers(plugin: PluginInfo): Promise<ThreadConfig> {
  const separator = plugin.id.lastIndexOf("@");
  const cacheParts = [plugin.id.slice(separator + 1), plugin.id.slice(0, separator), plugin.localVersion ?? ""];
  const installed = separator > 0 && cacheParts.every(part => /^[\w-][\w.-]*$/.test(part))
    ? await realpath(path.join(process.env.CODEX_HOME || path.join(homedir(), ".codex"), "plugins", "cache", ...cacheParts)).catch(() => undefined)
    : undefined;
  const root = installed ?? (path.isAbsolute(plugin.source.path) ? await realpath(plugin.source.path).catch(() => undefined) : undefined);
  if (!root) return {};
  async function read(name: string): Promise<ThreadConfig> {
    try {
      const file = await realpath(path.resolve(root!, name));
      if (!file.startsWith(root! + path.sep)) return {};
      return asConfig(JSON.parse(await readFile(file, "utf8")));
    } catch { return {}; }
  }
  const manifest = await read(".codex-plugin/plugin.json");
  const portable = await read("mcp.json");
  const raw = asConfig(portable.mcpServers ?? portable.mcp_servers);
  const configured = manifest.mcpServers;
  const legacy = typeof configured === "string" ? await read(configured) : configured ? asConfig(configured) : await read(".mcp.json");
  const declarations = Object.keys(raw).length ? raw : asConfig(legacy.mcpServers ?? legacy.mcp_servers ?? legacy);
  // Match the plugin loader's root expansion before the config lands in a thread.
  const expand = (value: ThreadConfig[string]): ThreadConfig[string] => {
    if (typeof value === "string") return value.replace(/\$\{CODEX_PLUGIN_ROOT\}|\$CODEX_PLUGIN_ROOT\b/g, () => root);
    if (Array.isArray(value)) return value.map(entry => expand(entry) ?? null);
    if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, expand(entry)]));
    return value;
  };
  return Object.fromEntries(Object.entries(declarations).flatMap(([name, value]) => {
    const config = asConfig(expand(value));
    if (config.enabled === false || (typeof config.command !== "string" && typeof config.url !== "string")) return [];
    if (typeof config.cwd === "string" && !path.isAbsolute(config.cwd)) config.cwd = path.resolve(root, config.cwd);
    return [[name, config]];
  }));
}

export async function readCodexMatePlugins(server: CodexAppServer, capabilities: Capabilities,
  selected?: readonly AssistantIntegrationId[]): Promise<CodexMatePluginCatalog> {
  const pluginSources = capabilities.listMatePluginSources(selectedCodexPluginIds(selected));
  // GitHub uses only app/read. A single declared native server can be queried
  // directly. The independent post-start check still examines every server.
  const nativeInventory = selected ? pluginSources.then(sources => {
    const native = sources.filter(source => source.plugin.id !== GITHUB_PLUGIN_ID);
    if (!native.length) return [];
    const [source] = native;
    return native.length === 1 && source.inspected && source.mcpServers.length === 1
      ? capabilities.readMcpInventory({ serverName: source.mcpServers[0] })
      : capabilities.readMcpInventory();
  }) : capabilities.readMcpInventory();
  const [sources, apps, inventory] = await Promise.all([
    pluginSources,
    server.sendRequest("app/installed", { forceRefresh: !selected }, 5_000).then(reply => reply.apps).catch(() => []),
    nativeInventory.catch(() => []),
  ]);
  const byApp = new Map(apps.map(app => [app.id, app]));
  const appIds = new Set(sources.flatMap(source => source.connectorIds));
  if ((!selected || selected.includes("github")) && byApp.has(GITHUB_APP_ID)) appIds.add(GITHUB_APP_ID);
  const requested = [...appIds].filter(id => byApp.get(id)?.callable);
  const appTools = new Map<string, AppTool[]>();
  for (let index = 0; index < requested.length; index += 100) {
    const reply = await server.sendRequest("app/read", { appIds: requested.slice(index, index + 100), includeTools: true }, 5_000).catch(() => undefined);
    for (const app of reply?.apps ?? []) appTools.set(app.id, app.toolSummaries?.filter(tool => tool.isEnabled) ?? []);
  }
  const plugins: CodexMatePluginCatalog["plugins"] = await Promise.all(sources.map(async source => {
    const { plugin, inspected } = source;
    const id = codexIntegrationId(plugin.id);
    const connectorIds = id === "github" ? [GITHUB_APP_ID] : source.connectorIds;
    const hosted = connectorIds.flatMap(id => {
      if (!byApp.get(id)?.enabled || !byApp.get(id)?.callable) return [];
      const tools = (appTools.get(id) ?? []).filter(tool => plugin.id !== GITHUB_PLUGIN_ID || (tool.isReadOnly && GITHUB_READS.includes(tool.name)));
      return tools.length ? [{ id, tools: tools.map(tool => tool.name), readOnly: tools.every(tool => tool.isReadOnly) }] : [];
    });
    const native = id === "github" ? [] : inventory.filter(mcp => mcp.pluginId === plugin.id);
    const definitions = native.length ? await readPluginServers(plugin) : {};
    const servers: ThreadConfig = {};
    const toolNames = new Set(hosted.flatMap(app => app.tools));
    let readOnly = hosted.every(app => app.readOnly);
    for (const mcp of native) {
      if (!selectableMateMcpServer(mcp.name) || !Object.prototype.hasOwnProperty.call(definitions, mcp.name) ||
          ["disabled", "authenticationRequired", "failed"].includes(mcp.runtimeStatus ?? "")) continue;
      const config = asConfig(definitions[mcp.name]);
      const enabled = Array.isArray(config.enabled_tools) ? config.enabled_tools : undefined;
      const disabled = Array.isArray(config.disabled_tools) ? config.disabled_tools : [];
      const tools = Object.values(mcp.tools).flatMap(tool => tool && (!enabled || enabled.includes(tool.name)) && !disabled.includes(tool.name) ? [tool] : []);
      if (!tools.length) continue;
      servers[mcp.name] = definitions[mcp.name];
      for (const tool of tools) toolNames.add(tool.name);
      readOnly &&= tools.every(tool => asConfig(tool.annotations).readOnlyHint === true);
    }
    const hasTools = !!(connectorIds.length || native.length || source.mcpServers.length);
    const status: AssistantIntegrationOption["status"] = toolNames.size > 0 ? "connected"
      : connectorIds.some(id => byApp.get(id)?.enabled && !byApp.get(id)?.callable) || native.some(mcp => mcp.runtimeStatus === "authenticationRequired" || mcp.authStatus === "notLoggedIn") ? "signInRequired"
      : !hasTools && inspected ? "noTools" : "unavailable";
    const tools = id === "github" ? GITHUB_READS.filter(name => toolNames.has(name)) : [...toolNames].sort();
    const ui = plugin.interface;
    return { option: { id: id as AssistantIntegrationId, name: ui?.displayName ?? plugin.name,
      description: id === "github" ? ASSISTANT_INTEGRATIONS.github.description : ui?.shortDescription,
      iconUrl: ui?.composerIcon ?? ui?.logo, status, readOnly: toolNames.size > 0 && readOnly, tools }, apps: hosted, servers };
  }));
  if (appIds.has(GITHUB_APP_ID) && !plugins.some(entry => entry.option.id === "github")) {
    const app = byApp.get(GITHUB_APP_ID);
    const tools = GITHUB_READS.filter(name => appTools.get(GITHUB_APP_ID)?.some(tool => tool.name === name && tool.isReadOnly));
    plugins.push({ option: { id: "github", ...ASSISTANT_INTEGRATIONS.github,
      status: app?.enabled && tools.length ? "connected" : app?.enabled && !app.callable ? "signInRequired" : "unavailable", readOnly: true, tools },
      apps: app?.enabled && tools.length ? [{ id: GITHUB_APP_ID, tools }] : [], servers: {} });
  }
  return { installedApps: [...byApp.keys()], plugins: plugins.filter(entry => isAssistantIntegrationId(entry.option.id)) };
}

export function codexMateApps(catalog: CodexMatePluginCatalog, configured: ThreadConfig): ThreadConfig | undefined {
  const assigned = new Map<string, Set<string>>();
  for (const { apps } of catalog.plugins) for (const { id, tools } of apps) {
    if (asConfig(configured[id]).enabled === false) continue;
    const names = assigned.get(id) ?? new Set<string>();
    for (const name of tools) names.add(name);
    assigned.set(id, names);
  }
  if (!assigned.size) return undefined;
  const defaults = Object.fromEntries([...new Set([...catalog.installedApps, ...Object.keys(configured)])].map(id => [id, { enabled: false }]));
  const allowed = Object.fromEntries([...assigned].map(([id, names]) => {
    const app = asConfig(configured[id]);
    // Full app grants inherit native tool policies and their runtime tool keys.
    if (id !== GITHUB_APP_ID) return [id, { ...app, enabled: true }];
    const existing = asConfig(app.tools);
    const tools = Object.fromEntries([...new Set([...Object.keys(existing), ...names])].map(name => [name, {
      ...asConfig(existing[name]),
      enabled: names.has(name) && (asConfig(existing[name]).enabled ?? app.default_tools_enabled !== false) === true,
    }]));
    return [id, { ...app, enabled: true, default_tools_enabled: false, tools }];
  }));
  return { ...defaults, ...allowed, _default: { ...asConfig(configured._default), enabled: false } };
}
