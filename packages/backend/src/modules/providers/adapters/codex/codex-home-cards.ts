import { HOME_CARD_PER_SOURCE_LIMIT, HOME_CARD_SOURCES,
  type HomeCardPlugin, type HomeCardSource, type HomeCardSourceOption, type MobileHomeCard, type MobileHomeCards } from "@mains/contracts/mobile-home-cards";
import { createHash } from "node:crypto";
import { isIP } from "node:net";
import { homeCardSummary } from "../../../backend/mobile-home-card-copy";
import { decodePluginLogoData, resizePluginIcon } from "../../plugin-icon-thumbnail";
import type { CodexAppServer } from "./codex-app-server.client";
import type { McpAppPluginSource } from "./codex-mcp-apps";
import type { McpServerStatus } from "./codex-app-server-protocol/generated/v2/McpServerStatus";
import type { McpServerToolCallResponse } from "./codex-app-server-protocol/generated/v2/McpServerToolCallResponse";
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
const issueFields = ["id", "title", "status", "statusType", "url", "description", "dueDate", "completedAt", "canceledAt"];
const linearOrigin = "https://mcp.linear.app";
const candidatesPerSource = HOME_CARD_PER_SOURCE_LIMIT * 2;
type LegacySource = typeof HOME_CARD_SOURCES[number];
type Arguments = Record<string, JsonValue>;
export interface SourceTarget extends HomeCardSourceOption {
  plugin: HomeCardPlugin;
  logo?: string;
  server: string;
  tool: string;
  args: Arguments;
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

function readArguments(tool: Tool, source: LegacySource | undefined, now: Date): Arguments | undefined {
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
  let args: Arguments;
  switch (tool.name) {
    case "google_calendar.search_events":
      args = { time_min: start, time_max: end, max_results: candidatesPerSource }; break;
    case "microsoft_outlook_calendar.list_events":
      args = { start_datetime: start, end_datetime: end, top: candidatesPerSource }; break;
    case "asana.search_objects":
      args = { resource_type: "task", count: candidatesPerSource,
        opt_fields: "gid,name,notes,due_on,permalink_url,completed" }; break;
    case "github.search_issues":
      args = { query: "is:issue is:open assignee:@me", sort: "updated", order: "desc", topn: candidatesPerSource }; break;
    default: return undefined;
  }
  if (Array.isArray(schema.required) && schema.required.some(key => typeof key !== "string" || !Object.prototype.hasOwnProperty.call(args, key))) return;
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
    for (const tool of Object.values(server.tools)) {
      if (!tool) continue;
      const metadata = record(tool._meta);
      const connector = metadata.connector_id;
      if (isHosted && (typeof connector !== "string" || !callable.has(connector) || String(metadata.link_id).startsWith("synthetic_link::"))) continue;
      const legacy = legacySource(server, tool, connector);
      const plugin = legacy ?? (isHosted && Object.prototype.hasOwnProperty.call(hostedPluginTools, tool.name)
        ? hostedPluginTools[tool.name as keyof typeof hostedPluginTools] : undefined);
      if (!plugin) continue;
      const hint = record(tool.annotations).readOnlyHint;
      if (hint !== true && !(legacy === "linear" && !isHosted && hint !== false)) continue;
      const owner = owners.find(({ plugin, connectorIds, mcpServers }) => plugin.installed && plugin.enabled && (isHosted
        ? typeof connector === "string" && connectorIds.includes(connector)
        : server.pluginId ? server.pluginId === plugin.id : mcpServers.includes(server.name)));
      if (!owner) continue;
      const args = readArguments(tool, legacy, now);
      if (!args) continue;
      const id: HomeCardSource = legacy ?? `plugin-${createHash("sha256").update(owner.plugin.id).digest("hex").slice(0, 32)}`;
      if (!targets.has(id)) targets.set(id, { id, plugin, name: owner.plugin.interface?.displayName ?? owner.plugin.name,
        logo: owner.plugin.interface?.logo, server: server.name, tool: tool.name, args });
    }
  }
  return targets;
}

function readable(value: unknown, limit: number): string {
  if (typeof value !== "string") return "";
  const text = value.slice(0, limit * 4).replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069]+/gu, " ").replace(/\s+/gu, " ").trim();
  return Array.from(text).slice(0, limit).join("");
}

function sourceURL(value: unknown, source: HomeCardSource): string | undefined {
  if (typeof value !== "string" || value.length > 2048) return undefined;
  try {
    const url = new URL(value);
    const host = url.hostname.replace(/\.$/u, "");
    const valid = source === "linear" ? host === "linear.app" && url.pathname.includes("/issue/")
      : source === "gmail" ? host === "mail.google.com" && url.pathname.startsWith("/mail/")
      : host.includes(".") && !isIP(host) && !host.endsWith(".local") && !host.endsWith(".localhost");
    if (valid && url.protocol === "https:" && !url.port && !url.username && !url.password) return url.href;
  } catch { /* A malformed source reference cannot open a card. */ }
  return undefined;
}

function payload(result: McpServerToolCallResponse): unknown {
  if (result.structuredContent != null) return result.structuredContent;
  const text = record(result.content[0]).text;
  return typeof text === "string" && text.length <= 256_000 ? JSON.parse(text) : {};
}

export function projectHomeCards(source: HomeCardSource, result: McpServerToolCallResponse, limit = candidatesPerSource): MobileHomeCard[] {
  const value = payload(result);
  const data = record(value);
  if (result.isError || data.error) {
    if (["UNAUTHORIZED", "AUTHENTICATION_REQUIRED", "FORBIDDEN"].includes(String(data.error_code).toUpperCase())) return [];
    throw new Error("Home card source unavailable");
  }
  const rows = source === "linear" ? data.issues : source === "gmail" ? data.emails : projectedRows(value);
  if (!Array.isArray(rows)) throw new Error("Invalid home card response");
  const cards = new Map<string, MobileHomeCard>();
  for (const value of rows.slice(0, Math.max(15, limit * 2))) {
    const row = record(value);
    const linear = source === "linear";
    if (linear && (row.completedAt || row.canceledAt || ["completed", "canceled", "cancelled", "duplicate"].includes(String(row.statusType)))) continue;
    if (row.completed === true || row.isCancelled === true || row.status === "cancelled") continue;
    const title = readable(linear ? row.title : source === "gmail" ? row.subject : row.title ?? row.subject ?? row.summary ?? row.name, 180);
    const url = sourceURL(linear ? row.url : source === "gmail" ? row.display_url : row.html_url ?? row.htmlLink ?? row.html_link ??
      row.webLink ?? row.web_link ?? row.web_url ?? row.permalink_url ?? row.permalink ?? row.display_url ?? row.url, source);
    const rawId = source === "gmail" ? row.thread_id ?? row.id : row.id ?? row.gid;
    const id = readable(typeof rawId === "number" ? String(rawId) : rawId, 160) ||
      (source.startsWith("plugin-") && url ? createHash("sha256").update(url).digest("hex") : "");
    const dueDate = typeof row.dueDate === "string" && /^\d{4}-\d{2}-\d{2}$/u.test(row.dueDate) ? `Due ${row.dueDate}` : "";
    const summary = linear
      ? readable([homeCardSummary(row.description, title, 180), readable(row.status, 80), dueDate].filter(Boolean).join(" · "), 240)
      : source === "gmail" ? homeCardSummary(row.snippet, title, 240)
      : readable([homeCardSummary(row.snippet ?? row.bodyPreview ?? row.body_preview ?? row.description ?? row.notes ?? row.text ?? row.body, title, 175),
        readable(row.due_on ?? record(row.start).dateTime ?? record(row.start).date ?? row.start, 64)].filter(Boolean).join(" · "), 240);
    if (id && title && url && !cards.has(id)) {
      const contentVersion = createHash("sha256").update(JSON.stringify([title, summary, linear ? null : row.id ?? null])).digest("hex");
      cards.set(id, { id, title, summary, url, contentVersion });
    }
    if (cards.size === limit) break;
  }
  return [...cards.values()];
}

function projectedRows(value: unknown, depth = 0): unknown[] | undefined {
  if (Array.isArray(value)) return value;
  if (depth >= 3) return;
  const data = record(value);
  for (const key of ["items", "events", "tasks", "issues", "messages", "emails", "notifications", "pull_requests", "results", "value", "data"]) {
    const rows = projectedRows(data[key], depth + 1);
    if (rows) return rows;
  }
  return undefined;
}

export async function readCodexHomeCards(
  ensureServer: () => Promise<CodexAppServer>,
  loadTargets: () => Promise<Map<HomeCardSource, SourceTarget>>,
  current: () => boolean,
  sources: readonly HomeCardSource[] = HOME_CARD_SOURCES,
  mode?: "refill",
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
    await Promise.allSettled(targets.map(async ({ id: source, plugin, logo, server: name, tool, args }) => {
      const limit = mode === "refill" ? candidatesPerSource * 2 : candidatesPerSource;
      const limitKey = ["limit", "max_results", "top", "count", "topn"].find(key => typeof args[key] === "number");
      const query = mode === "refill" && limitKey ? { ...args, [limitKey]: Number(args[limitKey]) * 2 } : args;
      const [result, icon] = await Promise.all([
        server.sendRequest("mcpServer/tool/call", { threadId: thread.id, server: name, tool, arguments: query }, 12_000),
        // The installed catalog embeds local logos. A remote-only logo can wait for generated card artwork.
        resizePluginIcon(logo ? decodePluginLogoData(logo) : undefined),
      ]);
      const cards = projectHomeCards(source, result, limit);
      updates[source] = { updatedAt: new Date().toISOString(), cards, plugin, available: !result.isError && !record(payload(result)).error,
        ...(icon && { pluginIcon: { mime: icon.mime, data: icon.bytes.toString("base64"), width: icon.width, height: icon.height } }) };
    }));
    return updates;
  } finally {
    await server.sendRequest("thread/unsubscribe", { threadId: thread.id }, 3_000).catch(() => {});
  }
}
