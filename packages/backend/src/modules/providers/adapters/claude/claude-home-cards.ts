import { createHash } from "node:crypto";
import type { HomeCardPlugin, HomeCardSource, HomeCardSourceOption, MobileHomeCard, MobileHomeCards } from "@mains/contracts/mobile-home-cards";
import type { HomeCardCompletionCheck } from "../../../../../shared/adapter.types";
import { githubAssignedIssuesQuery, githubReviewRequestsQuery, homeCardPayload, homeCardResultRows,
  projectHomeCards, readGitHubHomeCards, slackHomeCardSearch, type HomeCardToolResult } from "../../../backend/mobile-home-card-source";
import { mcpToolWireName, parseMcpUrl } from "./claude-plugin-mcp";

const jiraSiteTool = "getAccessibleAtlassianResources";
const githubReviewTool = "search_pull_requests";
const linearPageLimit = 3;
const connectors = [
  { plugin: "linear", name: "Linear", origin: "https://mcp.linear.app", tool: "list_issues" },
  { plugin: "github", name: "GitHub", origin: "https://api.githubcopilot.com", tool: "search_issues" },
  { plugin: "slack", name: "Slack", origin: "https://mcp.slack.com", tool: "slack_search_public_and_private" },
  { plugin: "jira", name: "Jira", origin: "https://mcp.atlassian.com", tool: "searchJiraIssuesUsingJql" },
  { plugin: "google-calendar", name: "Google Calendar", origin: "https://calendarmcp.googleapis.com", tool: "list_events" },
] as const satisfies ReadonlyArray<{ plugin: HomeCardPlugin; name: string; origin: string; tool: string }>;

type Connector = typeof connectors[number];

interface ToolStatus {
  name?: string;
  annotations?: { readOnly?: boolean; destructive?: boolean };
}

interface ServerStatus {
  name?: string;
  source?: string;
  scope?: string;
  status?: string;
  config?: { type?: string; id?: string; url?: string };
  tools?: ToolStatus[];
}

export interface ClaudeHomeCardTarget extends HomeCardSourceOption {
  plugin: Connector["plugin"];
  server: string;
  tool: string;
  lookupTool?: typeof jiraSiteTool;
  reviewTool?: typeof githubReviewTool;
}

export type ClaudeHomeCardCall = (
  target: ClaudeHomeCardTarget, tool: string, args: Record<string, unknown>,
) => Promise<HomeCardToolResult>;

function homeCardConnector(server: ServerStatus): { connector: Connector; url: URL } | undefined {
  if (server.scope === "project" || server.scope === "local") return;
  if (!["user", "plugin", "claudeai", "managed", "enterprise"].includes(server.source ?? "")) return;
  if (!["http", "sse", "claudeai-proxy"].includes(server.config?.type ?? "")) return;
  const url = typeof server.config?.url === "string" ? parseMcpUrl(server.config.url) : null;
  if (!url || url.username || url.password || url.hash) return;
  const connector = connectors.find(candidate => candidate.origin === url.origin);
  if (!connector) return;
  return { connector, url };
}

export function hasPendingClaudeHomeCardServer(statuses: readonly unknown[]): boolean {
  return (statuses as ServerStatus[]).some(server => server?.status === "pending" && homeCardConnector(server));
}

export function connectedClaudeHomeCardTargets(statuses: readonly unknown[]): ClaudeHomeCardTarget[] {
  const servers = statuses as ServerStatus[];
  const names = new Map<string, number>();
  for (const server of servers) {
    if (typeof server?.name !== "string" || !Array.isArray(server.tools)) continue;
    for (const tool of server.tools) {
      if (typeof tool?.name !== "string") continue;
      const name = mcpToolWireName(server.name, tool.name);
      names.set(name, (names.get(name) ?? 0) + 1);
    }
  }

  const targets: ClaudeHomeCardTarget[] = [];
  for (const server of servers) {
    if (server?.status !== "connected" || typeof server.name !== "string" || !server.name ||
        server.name.length > 512 || !Array.isArray(server.tools)) continue;
    const match = homeCardConnector(server);
    if (!match) continue;
    const { connector, url } = match;
    const serverName = server.name;
    const tools = server.tools;
    const callable = (name: string) => {
      const tool = tools.find(item => item?.name === name);
      // These exact tools belong to pinned official origins. Some don't advertise annotations.
      return tool && tool.annotations?.destructive !== true && tool.annotations?.readOnly !== false &&
        (connector.plugin !== "github" || tool.annotations?.readOnly === true) &&
        names.get(mcpToolWireName(serverName, name)) === 1;
    };
    const reviewTool = connector.plugin === "github" && callable(githubReviewTool) ? githubReviewTool : undefined;
    const tool = callable(connector.tool) ? connector.tool : reviewTool;
    if (!tool || (connector.plugin === "jira" && !callable(jiraSiteTool))) continue;
    const key = createHash("sha256").update(JSON.stringify([
      connector.plugin, server.source, server.name, url.origin, url.pathname, server.config?.id,
    ])).digest("hex").slice(0, 32);
    targets.push({
      id: `plugin-${key}`,
      plugin: connector.plugin,
      name: connector.name,
      server: server.name,
      tool,
      ...(reviewTool && { reviewTool }),
      ...(connector.plugin === "jira" && { lookupTool: jiraSiteTool }),
    });
  }
  return targets.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function connectorResult(result: HomeCardToolResult) {
  const payload = homeCardPayload(result);
  if (result.isError || record(payload).error) throw new Error("Home Card source unavailable");
  return payload;
}

async function readLinearHomeCards(
  target: ClaudeHomeCardTarget, call: ClaudeHomeCardCall, current: () => boolean,
  limit: number, mode: "refill" | undefined, isCompleted?: HomeCardCompletionCheck,
) {
  const pageSize = mode === "refill" ? 30 : 15;
  const cards = new Map<string, MobileHomeCard>();
  const cursors = new Set<string>();
  let cursor: string | undefined;
  let unfinished = 0;
  for (let page = 0; page < linearPageLimit; page++) {
    if (!current()) return;
    const result = await call(target, target.tool, {
      assignee: "me", limit: pageSize, includeArchived: false, orderBy: "updatedAt", ...(cursor && { cursor }),
    });
    if (!current()) return;
    const payload = record(homeCardPayload(result));
    const pageCards = projectHomeCards(target.id, { ...result, structuredContent: payload }, pageSize, "linear");
    if (result.isError || payload.error) {
      if (page > 0) throw new Error("Could not read more Linear issues");
      return { available: false, cards: [] };
    }

    // Keep observed Done items for Undo while reserving the quota for unfinished cards.
    for (const card of pageCards) {
      if (cards.has(card.id)) continue;
      const done = isCompleted?.(target.id, card.id);
      if (!done && unfinished >= limit) continue;
      cards.set(card.id, card);
      if (!done) unfinished++;
    }
    const next = payload.cursor;
    if (unfinished >= limit || payload.hasNextPage !== true || typeof next !== "string" || !next || cursors.has(next)) break;
    cursors.add(next);
    cursor = next;
  }
  return { available: true, cards: [...cards.values()] };
}

function jiraSites(payload: unknown) {
  const outer = record(payload);
  const data = record(outer.data);
  const entries = Array.isArray(payload) ? payload : outer.resources ?? outer.sites ?? data.resources ?? data.sites ?? outer.data;
  if (!Array.isArray(entries)) throw new Error("Invalid Jira site list");
  const sites = new Map<string, URL>();
  for (const entry of entries.slice(0, 50)) {
    const { cloudId, id, url, scopes } = record(entry);
    const siteId = cloudId ?? id;
    if (typeof siteId !== "string" || !siteId || siteId.length > 100 || typeof url !== "string" || url.length > 2048) continue;
    if (Array.isArray(scopes) && scopes.length && !scopes.some(scope => typeof scope === "string" && /jira/iu.test(scope))) continue;
    const site = parseMcpUrl(url);
    if (!site || site.protocol !== "https:" || site.username || site.password || site.port ||
        (!site.hostname.endsWith(".atlassian.net") && !site.hostname.endsWith(".jira.atlassian.cloud"))) continue;
    sites.set(siteId, site);
    if (sites.size === 3) break;
  }
  return sites;
}

function jiraRows(value: unknown, depth = 0): unknown[] | undefined {
  if (Array.isArray(value)) return value;
  if (depth === 4) return;
  const reply = record(value);
  if (reply.totalCount === 0 || reply.total === 0) return [];
  if (Array.isArray(reply.edges)) return reply.edges.slice(0, 24).map(edge => record(edge).node);
  for (const key of ["issues", "nodes", "items", "results", "data", "searchJiraIssuesUsingJql"]) {
    const rows = jiraRows(reply[key], depth + 1);
    if (rows) return rows;
  }
  return undefined;
}

async function readJiraHomeCards(
  target: ClaudeHomeCardTarget, call: ClaudeHomeCardCall, isCurrent: () => boolean, limit: number,
) {
  if (!target.lookupTool) throw new Error("Jira site lookup unavailable");
  const sites = jiraSites(connectorResult(await call(target, target.lookupTool, {})));
  if (!isCurrent()) return [];
  const pages = await Promise.allSettled([...sites].map(async ([cloudId, site]) => {
    const result = await call(target, target.tool, {
      cloudId,
      jql: "assignee = currentUser() AND statusCategory != Done ORDER BY duedate ASC, updated DESC",
      maxResults: limit,
      fields: ["summary", "status", "duedate"],
    });
    const rows = jiraRows(connectorResult(result));
    if (!rows) throw new Error("Invalid Jira work items");
    return rows.slice(0, limit).flatMap(item => {
      const issue = record(item);
      if (typeof issue.key !== "string" || !/^[A-Z][A-Z0-9_]{0,39}-\d{1,16}$/iu.test(issue.key)) return [];
      const fields = record(issue.fields);
      const status = record(fields.status ?? issue.status);
      if (record(status.statusCategory).key === "done" || record(status.category).key === "done") return [];
      const due = fields.duedate ?? issue.duedate;
      return [{
        id: `${cloudId}:${issue.key}`,
        title: fields.summary ?? issue.summary,
        description: status.name,
        due_on: typeof due === "string" && /^\d{4}-\d{2}-\d{2}$/u.test(due) ? due : undefined,
        url: new URL("/browse/" + issue.key, site).href,
      }];
    });
  }));
  // A temporary error for one site must not clear its cards from the saved feed.
  if (pages.some(page => page.status === "rejected")) throw new Error("Could not check Jira work items");
  return pages.flatMap(page => page.status === "fulfilled" ? page.value : [])
    .sort((a, b) => (a.due_on ?? "9999").localeCompare(b.due_on ?? "9999"));
}

const slackPermalink = /https:\/\/(?:[A-Za-z0-9-]+\.)*slack\.com\/archives\/[A-Za-z0-9]+\/p\d{10,24}(?:\?[^\s<>\])|]+)?(?=[\s>\])?,|]|$)/gu;

function slackMessageLink(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 2048) return;
  const url = parseMcpUrl(value);
  if (!url || url.username || url.password || url.port || url.protocol !== "https:" ||
      (url.hostname !== "slack.com" && !url.hostname.endsWith(".slack.com")) ||
      !/^\/archives\/[A-Za-z0-9]+\/p\d{10,24}$/u.test(url.pathname)) return;
  return url.href;
}

function slackMarkdownRows(result: HomeCardToolResult) {
  const parts = result.content.slice(0, 24).map(block => record(block).text)
    .filter((part): part is string => typeof part === "string" && part.length <= 65_000);
  const rows: Array<{ permalink: string; text: string }> = [];
  for (const part of parts) {
    for (const block of part.split(/\r?\n[ \t]*\r?\n|(?=^(?:#{2,6}|[-*]|\d+\.) +)/gmu).slice(0, 40)) {
      const urls = new Set(block.match(slackPermalink) ?? []);
      if (urls.size !== 1) continue;
      const permalink = slackMessageLink([...urls][0]);
      const text = block.replace(slackPermalink, "").replace(/\[([^\]\r\n]+)\]\(\)|<\|([^>\r\n]+)>/gu, "$1$2").trim();
      if (permalink && /[\p{L}\p{N}]/u.test(text)) rows.push({ permalink, text });
    }
  }
  if (rows.length || parts.some(part => /^\s*(?:no (?:matching )?(?:messages|results)|0 results)\b/iu.test(part))) return rows;
  throw new Error("Invalid Slack search result");
}

function normalizeSlack(result: HomeCardToolResult) {
  if (result.isError) return result;
  let payload: unknown;
  try { payload = homeCardPayload(result); } catch { /* Slack can return Markdown. */ }
  if (record(payload).error) return result;
  const rows = homeCardResultRows(payload) ?? slackMarkdownRows(result);
  return { content: [], structuredContent: { messages: rows.slice(0, 24).flatMap(item => {
    const row = record(item);
    const message = record(row.message);
    const permalink = slackMessageLink(row.permalink ?? row.permalink_url ?? row.url ?? message.permalink);
    if (!permalink) return [];
    return [{
      permalink,
      is_author_bot: row.is_author_bot ?? message.is_author_bot,
      bot_id: row.bot_id ?? message.bot_id,
      subtype: row.subtype ?? message.subtype,
      author_name: row.author_name ?? message.author_name,
      channel_name: row.channel_name ?? record(row.channel).name ?? message.channel_name,
      content: row.content ?? row.text ?? row.snippet ?? message.text ?? message.content,
    }];
  }) } };
}

function normalizeCalendar(result: HomeCardToolResult) {
  if (result.isError) return result;
  const payload = homeCardPayload(result);
  const calendar = record(payload);
  if (calendar.error) return result;
  // The official connector lists the primary calendar, with events ordered by start time.
  const rows = homeCardResultRows(payload) ??
    (typeof calendar.timeZone === "string" || typeof calendar.summary === "string" ? [] : undefined);
  if (!rows) throw new Error("Invalid Google Calendar events");
  return { content: [], structuredContent: { events: rows.slice(0, 24).flatMap(item => {
    const event = record(item);
    if (event.status === "cancelled" || event.status === "canceled") return [];
    if (Array.isArray(event.attendees) && event.attendees.some(attendee => {
      const self = record(attendee);
      return self.self === true && (self.responseStatus ?? self.response_status) === "declined";
    })) return [];
    const start = record(event.start);
    const begins = start.dateTime ?? start.date_time ?? start.date;
    const href = event.htmlLink ?? event.html_link;
    const url = typeof href === "string" && href.length <= 2048 ? parseMcpUrl(href) : null;
    if (!url || !["calendar.google.com", "www.google.com", "google.com"].includes(url.hostname) ||
        url.protocol !== "https:" || url.port || url.username || url.password || !url.pathname.startsWith("/calendar/") ||
        typeof begins !== "string") return [];
    return [{ id: event.id, title: event.summary ?? event.title, start: begins, htmlLink: url.href }];
  }) } };
}

export async function readClaudeHomeCards(
  targets: ClaudeHomeCardTarget[], call: ClaudeHomeCardCall, current: () => boolean,
  sources: readonly HomeCardSource[], mode?: "refill", isCompleted?: HomeCardCompletionCheck, now = new Date(),
): Promise<MobileHomeCards> {
  const updates: MobileHomeCards = {};
  if (!current()) return updates;
  const limit = mode === "refill" ? 12 : 6;
  const updatedAt = now.toISOString();
  const byID = new Map(targets.map(target => [target.id, target]));
  await Promise.allSettled(sources.map(async source => {
    const target = byID.get(source);
    if (!target) {
      updates[source] = { updatedAt, available: false, cards: [] };
      return;
    }
    const { plugin, tool } = target;
    let result: HomeCardToolResult;
    switch (plugin) {
      case "linear": {
        const snapshot = await readLinearHomeCards(target, call, current, limit, mode, isCompleted);
        if (snapshot && current()) updates[source] = { ...snapshot, updatedAt, plugin };
        return;
      }
      case "github": {
        const args = { sort: "updated", order: "desc", perPage: limit };
        const issues = tool === githubReviewTool ? undefined : call(target, tool, { ...args, query: githubAssignedIssuesQuery });
        const reviews = target.reviewTool ? call(target, target.reviewTool, { ...args, query: githubReviewRequestsQuery }) : undefined;
        const snapshot = await readGitHubHomeCards(source, limit, issues, reviews);
        if (current()) updates[source] = { ...snapshot, updatedAt, plugin };
        return;
      }
      case "slack": {
        result = normalizeSlack(await call(target, tool, {
          ...slackHomeCardSearch(now), content_types: ["messages"], sort: "timestamp", sort_dir: "desc", limit,
        }));
        break;
      }
      case "jira":
        result = { content: [], structuredContent: { issues: await readJiraHomeCards(target, call, current, limit) } };
        break;
      case "google-calendar":
        result = normalizeCalendar(await call(target, tool, { pageSize: limit, orderBy: "startTime" }));
        break;
    }
    if (!current()) return;
    const payload = homeCardPayload(result);
    const failed = result.isError || Boolean(record(payload).error);
    const cards = projectHomeCards(source, result, limit, plugin, now.getTime());
    updates[source] = { updatedAt, cards, plugin, available: !failed };
  }));
  return updates;
}
