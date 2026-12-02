import { HOME_CARD_SOURCES,
  type HomeCardPlugin, type HomeCardSource, type HomeCardSourceOption, type MobileHomeCards } from "@mains/contracts/mobile-home-cards";
import { createHash } from "node:crypto";
import { githubAssignedIssuesQuery, githubReviewRequestsQuery, homeCardPayload, projectHomeCards,
  readGitHubHomeCards, slackHomeCardSearch } from "../../../backend/mobile-home-card-source";
import { jiraHomeCardOrigin, jiraIssueTool, jiraSiteTool, readJiraHomeCards } from "../../../backend/mobile-home-card-jira";
import { decodePluginLogoData, resizePluginIcon } from "../../plugin-icon-thumbnail";
import type { CodexAppServer } from "./codex-app-server.client";
import type { McpAppPluginSource } from "./codex-mcp-apps";
import type { McpServerStatus } from "./codex-app-server-protocol/generated/v2/McpServerStatus";
import type { JsonValue } from "./codex-app-server-protocol/generated/serde_json/JsonValue";
import type { Tool } from "./codex-app-server-protocol/generated/Tool";

const hosted = {
  linear: { connector: "asdk_app_69a089a326dc8191b32a3f2553f5be2c", tool: "linear.list_issues" },
  gmail: { connector: "connector_2128aebfecb84f64a069897515042a44", tool: "gmail.search_emails" },
};
const hostedPluginTools = {
  "google_calendar.search_events": "google-calendar",
  "microsoft_outlook_calendar.list_events": "outlook-calendar",
  "asana.search_objects": "asana",
  "github.search_issues": "github",
} satisfies Record<string, HomeCardPlugin>;
const slackSearchActions = new Set(["search", "search_messages", "search_context", "slack_search_messages", "slack_search_context"]);
const resultLimitFields = ["limit", "max_results", "top", "count", "topn", "page_size", "size", "num_emails", "max_items"];
const issueFields = ["id", "title", "status", "statusType", "url", "description", "dueDate", "completedAt", "canceledAt"];
const linearOrigin = "https://mcp.linear.app";
const candidatesPerSource = 6;
const atlassianPluginNames = new Set(["atlassian", "jira", "app-6a83901dde988191b3f3cefdcc19acfa"]);

export function isAtlassianHomeCardPlugin(name: string): boolean {
  return atlassianPluginNames.has(name);
}

type LegacySource = typeof HOME_CARD_SOURCES[number];
type Arguments = Record<string, JsonValue>;
export interface SourceTarget extends HomeCardSourceOption {
  plugin: HomeCardPlugin;
  logo?: string;
  server: string;
  tool: string;
  args: Arguments;
  jira?: { lookupTool: string; cloudIdKey: string; maxResultsKey: string };
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function legacySource(server: McpServerStatus, tool: Tool, connector: unknown): LegacySource | undefined {
  if (server.httpOrigin === linearOrigin && tool.name === "list_issues") return "linear";
  if (server.name === "codex_apps") {
    return HOME_CARD_SOURCES.find(source => hosted[source].connector === connector && hosted[source].tool === tool.name);
  }
  return undefined;
}

function toolAction(name: string) { return name.split(".").at(-1) ?? name; }

function jiraAction(name: string): string {
  return toolAction(name).replaceAll("_", "").toLowerCase();
}

function acceptsArguments(tool: Tool, keys: string[]): boolean {
  const required = record(tool.inputSchema).required;
  return !Array.isArray(required) || required.every(key => typeof key === "string" && keys.includes(key));
}

function jiraReader(tools: Tool[], tool: Tool, connector?: string): SourceTarget["jira"] {
  if (jiraAction(tool.name) !== jiraIssueTool.toLowerCase()) return;
  const readOnly = (tool: Tool) => {
    const { readOnlyHint, destructiveHint } = record(tool.annotations);
    return destructiveHint !== true && (connector ? readOnlyHint === true : readOnlyHint !== false);
  };
  if (!readOnly(tool)) return;
  const lookup = tools.find(candidate => jiraAction(candidate.name) === jiraSiteTool.toLowerCase() &&
    (!connector || (record(candidate._meta).connector_id === connector && !String(record(candidate._meta).link_id).startsWith("synthetic_link::"))) &&
    readOnly(candidate) && acceptsArguments(candidate, []));
  if (!lookup) return;
  const props = record(record(tool.inputSchema).properties);
  const cloudIdKey = "cloud_id" in props ? "cloud_id" : "cloudId";
  const maxResultsKey = "max_results" in props ? "max_results" : "maxResults";
  if (!acceptsArguments(tool, [cloudIdKey, "jql", maxResultsKey, "fields"])) return;
  return { lookupTool: lookup.name, cloudIdKey, maxResultsKey };
}

function messageReadArguments(tool: Tool, plugin: HomeCardPlugin, props: Record<string, unknown>, now: Date): Arguments | undefined {
  const action = toolAction(tool.name);
  const limitKey = resultLimitFields.find(key => Object.prototype.hasOwnProperty.call(props, key));
  if (plugin === "slack" && slackSearchActions.has(action) && Object.prototype.hasOwnProperty.call(props, "query")) {
    const afterType = record(props.after).type;
    const sort = record(props.sort).enum;
    const direction = record(props.sort_dir).enum;
    return {
      ...slackHomeCardSearch(now, afterType === "integer" || afterType === "number"),
      ...(limitKey && { [limitKey]: candidatesPerSource }),
      ...(Array.isArray(sort) && sort.includes("timestamp") && Array.isArray(direction) && direction.includes("desc") &&
        { sort: "timestamp", sort_dir: "desc" }),
      ...(Object.prototype.hasOwnProperty.call(props, "content_types") && { content_types: ["messages"] }),
      ...(Object.prototype.hasOwnProperty.call(props, "include_context_messages") && { include_context_messages: false }),
      ...(Object.prototype.hasOwnProperty.call(props, "include_bots") && { include_bots: false }),
    };
  }
  if (plugin === "outlook-email" && ["list_messages", "get_recent_emails"].includes(action) && limitKey) {
    const folder = ["folder_id", "folder_name", "folder"].find(key => Object.prototype.hasOwnProperty.call(props, key));
    return { [limitKey]: candidatesPerSource * 2, ...(folder && { [folder]: "inbox" }) };
  }
  return undefined;
}

function readArguments(tool: Tool, plugin: HomeCardPlugin, source: LegacySource | undefined, now: Date): Arguments | undefined {
  const schema = record(tool.inputSchema);
  const props = record(schema.properties);
  if (source === "linear") {
    const fields = record(record(props.fields).items).enum;
    return { assignee: "me", limit: 15, includeArchived: false, orderBy: "updatedAt",
      ...(Array.isArray(fields) && { fields: issueFields.filter(field => fields.includes(field)) }) };
  }
  if (source === "gmail") return { query: "in:inbox newer_than:14d -category:promotions -category:social", max_results: candidatesPerSource };

  const start = now.toISOString();
  const end = new Date(now.getTime() + 72 * 60 * 60 * 1000).toISOString();
  let args: Arguments | undefined;
  switch (tool.name) {
    case "google_calendar.search_events":
      args = { time_min: start, time_max: end, max_results: candidatesPerSource }; break;
    case "microsoft_outlook_calendar.list_events":
      args = { start_datetime: start, end_datetime: end, top: candidatesPerSource }; break;
    case "asana.search_objects":
      args = { resource_type: "task", count: candidatesPerSource,
        opt_fields: "gid,name,notes,due_on,permalink_url,completed" }; break;
    case "github.search_issues":
      args = { query: githubAssignedIssuesQuery, sort: "updated", order: "desc", topn: candidatesPerSource }; break;
    default: args = messageReadArguments(tool, plugin, props, now);
  }
  if (!args) return undefined;
  if (!acceptsArguments(tool, Object.keys(args))) return;
  return args;
}

export function connectedHomeCardTargets(inventory: McpServerStatus[], owners: McpAppPluginSource[], callable: Set<string>, now = new Date()) {
  const targets = new Map<HomeCardSource, SourceTarget>();
  const servers = [...inventory].sort((left, right) => Number(right.httpOrigin === linearOrigin) - Number(left.httpOrigin === linearOrigin));
  for (const server of servers) {
    if (["disabled", "authenticationRequired", "failed", "cancelled"].includes(server.runtimeStatus ?? "")) continue;
    if (server.runtimeStatus !== "connected" && server.authStatus !== "bearerToken" && server.authStatus !== "oAuth") continue;
    const isHosted = server.name === "codex_apps";
    if (isHosted && server.httpOrigin !== "https://chatgpt.com") continue;
    const tools = Object.values(server.tools).filter((tool): tool is Tool => !!tool);
    for (const tool of tools) {
      const metadata = record(tool._meta);
      const connector = metadata.connector_id;
      if (isHosted && (typeof connector !== "string" || !callable.has(connector) || String(metadata.link_id).startsWith("synthetic_link::"))) continue;
      const owner = owners.find(({ plugin, connectorIds, mcpServers }) => plugin.installed && plugin.enabled && (isHosted
        ? typeof connector === "string" && connectorIds.includes(connector)
        : server.pluginId ? server.pluginId === plugin.id : mcpServers.includes(server.name)));
      const jira = (!isHosted && server.httpOrigin === jiraHomeCardOrigin ||
        isHosted && owner && isAtlassianHomeCardPlugin(owner.plugin.name))
        ? jiraReader(tools, tool, isHosted && typeof connector === "string" ? connector : undefined) : undefined;
      if (jira) {
        const identity = owner?.plugin.id ?? `jira:${server.name}`;
        const id: HomeCardSource = `plugin-${createHash("sha256").update(identity).digest("hex").slice(0, 32)}`;
        if (!targets.has(id)) targets.set(id, { id, plugin: "jira", name: "Jira", logo: owner?.plugin.interface?.logo,
          server: server.name, tool: tool.name, args: {}, jira });
        continue;
      }
      if (!owner) continue;
      const legacy = legacySource(server, tool, connector);
      const hint = record(tool.annotations).readOnlyHint;
      if (hint !== true && !(legacy === "linear" && !isHosted && hint !== false)) continue;
      const name = owner.plugin.name;
      const plugin = legacy ?? (isHosted && Object.prototype.hasOwnProperty.call(hostedPluginTools, tool.name)
        ? hostedPluginTools[tool.name as keyof typeof hostedPluginTools]
        : isHosted && (name === "slack" || name === "outlook-email") ? name : undefined);
      if (!plugin) continue;
      const args = readArguments(tool, plugin, legacy, now);
      if (!args) continue;
      const id: HomeCardSource = legacy ?? `plugin-${createHash("sha256").update(owner.plugin.id).digest("hex").slice(0, 32)}`;
      const previous = targets.get(id);
      const preferMailFolder = plugin === "outlook-email" && toolAction(tool.name) === "list_messages" &&
        previous && toolAction(previous.tool) === "get_recent_emails";
      if (!previous || preferMailFolder) targets.set(id, { id, plugin, name: owner.plugin.interface?.displayName ?? owner.plugin.name,
        logo: owner.plugin.interface?.logo, server: server.name, tool: tool.name, args });
    }
  }
  return targets;
}

export async function readCodexHomeCards(
  ensureServer: () => Promise<CodexAppServer>,
  loadTargets: () => Promise<Map<HomeCardSource, SourceTarget>>,
  current: () => boolean,
  sources: readonly HomeCardSource[] = HOME_CARD_SOURCES,
  mode?: "refill",
  now = new Date(),
): Promise<MobileHomeCards> {
  const available = await loadTargets();
  const updates: MobileHomeCards = {};
  const targets = sources.flatMap((source) => {
    const target = available.get(source);
    if (target) return [target];
    updates[source] = { updatedAt: new Date().toISOString(), cards: [], available: false };
    return [];
  });
  if (!current() || !targets.length) return updates;
  const server = await ensureServer();
  if (!current()) return updates;
  const { thread } = await server.sendRequest("thread/start", {
    ephemeral: true, sandbox: "read-only", approvalPolicy: "never",
  }, 10_000);
  try {
    if (!current()) return updates;
    await Promise.allSettled(targets.map(async ({ id: source, plugin, logo, server: name, tool, args, jira }) => {
      const limit = mode === "refill" ? candidatesPerSource * 2 : candidatesPerSource;
      const limitKey = resultLimitFields.find(key => typeof args[key] === "number");
      const freshArgs = plugin === "slack" ? { ...args, ...slackHomeCardSearch(now, typeof args.after === "number") } : args;
      // Outlook already reads one page with enough room to prioritize flagged items.
      const query = mode === "refill" && limitKey && plugin !== "outlook-email"
        ? { ...freshArgs, [limitKey]: Number(args[limitKey]) * 2 } : freshArgs;
      const read = (input: Arguments, toolName = tool) => server.sendRequest("mcpServer/tool/call", {
        threadId: thread.id, server: name, tool: toolName, arguments: input,
      }, 12_000);
      const result = jira ? readJiraHomeCards(() => read({}, jira.lookupTool),
        ({ cloudId, jql, maxResults, fields }) => read({ [jira.cloudIdKey]: cloudId, jql, [jira.maxResultsKey]: maxResults, fields }),
        current, limit) : undefined;
      const readSnapshot = plugin === "github"
        ? readGitHubHomeCards(source, limit, read(query), read({ ...query, query: githubReviewRequestsQuery }))
        : (result ?? read(query)).then(result => ({ cards: projectHomeCards(source, result, limit, plugin, now.getTime()),
          available: !result.isError && !record(homeCardPayload(result)).error }));
      const [snapshot, icon] = await Promise.all([
        readSnapshot,
        // The installed catalog embeds local logos. A remote-only logo can wait for generated card artwork.
        resizePluginIcon(logo ? decodePluginLogoData(logo) : undefined),
      ]);
      if (!current()) return;
      updates[source] = { updatedAt: new Date().toISOString(), ...snapshot, plugin,
        ...(icon && { pluginIcon: { mime: icon.mime, data: icon.bytes.toString("base64"), width: icon.width, height: icon.height } }) };
    }));
    return updates;
  } finally {
    await server.sendRequest("thread/unsubscribe", { threadId: thread.id }, 3_000).catch(() => {});
  }
}
