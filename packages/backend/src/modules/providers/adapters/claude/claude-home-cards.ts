import { createHash } from "node:crypto";
import type { HomeCardPlugin, HomeCardSource, HomeCardSourceOption, MobileHomeCard, MobileHomeCards } from "@mains/contracts/mobile-home-cards";
import type { HomeCardCompletionCheck } from "../../../../../shared/adapter.types";
import { githubAssignedIssuesQuery, githubReviewRequestsQuery, homeCardPayload, homeCardResultRows,
  projectHomeCards, readGitHubHomeCards, slackHomeCardSearch, type HomeCardToolResult } from "../../../backend/mobile-home-card-source";
import { jiraHomeCardOrigin, jiraIssueTool, jiraSiteTool, readJiraHomeCards } from "../../../backend/mobile-home-card-jira";
import { mcpToolWireName, parseMcpUrl } from "./claude-plugin-mcp";

const githubReviewTool = "search_pull_requests";
const gmailMessageTool = "get_message";
const homeCardPageLimit = 3;
const connectors = [
  { plugin: "linear", name: "Linear", origin: "https://mcp.linear.app", tool: "list_issues" },
  { plugin: "github", name: "GitHub", origin: "https://api.githubcopilot.com", tool: "search_issues" },
  { plugin: "slack", name: "Slack", origin: "https://mcp.slack.com", tool: "slack_search_public_and_private" },
  { plugin: "jira", name: "Jira", origin: jiraHomeCardOrigin, tool: jiraIssueTool },
  { plugin: "gmail", name: "Gmail", origin: "https://gmailmcp.googleapis.com", tool: "search_threads" },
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
  messageTool?: typeof gmailMessageTool;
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
    const messageTool = connector.plugin === "gmail" && callable(gmailMessageTool) ? gmailMessageTool : undefined;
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
      ...(messageTool && { messageTool }),
      ...(connector.plugin === "jira" && { lookupTool: jiraSiteTool }),
    });
  }
  return targets.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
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
  for (let page = 0; page < homeCardPageLimit; page++) {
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

async function readGmailHomeCards(
  target: ClaudeHomeCardTarget, call: ClaudeHomeCardCall, current: () => boolean,
  limit: number, now: Date, isCompleted?: HomeCardCompletionCheck,
) {
  const cards = new Map<string, MobileHomeCard>();
  const cursors = new Set<string>();
  let pageToken: string | undefined;
  let unfinished = 0;
  let detailBudget = limit * 2;
  const messageTool = target.messageTool;
  for (let page = 0; page < homeCardPageLimit; page++) {
    if (!current()) return;
    const result = await call(target, target.tool, {
      query: "in:inbox newer_than:2d -category:promotions -category:social",
      view: "THREAD_VIEW_SUMMARY", pageSize: limit * 2, ...(pageToken && { pageToken }),
    });
    if (!current()) return;
    const value = homeCardPayload(result);
    const payload = record(value);
    if (result.isError || payload.error) {
      if (page > 0) throw new Error("Could not read more Gmail threads");
      projectHomeCards(target.id, { ...result, structuredContent: value }, limit, "gmail", now.getTime());
      return { available: false, cards: [] };
    }
    if (!value || typeof value !== "object" || Array.isArray(value) ||
        (payload.threads !== undefined && !Array.isArray(payload.threads))) throw new Error("Invalid Gmail search response");
    const threads = Array.isArray(payload.threads) ? payload.threads : [];
    const emails = [];
    for (let offset = 0; offset < Math.min(threads.length, limit * 2); offset += 4) {
      if (!current()) return;
      const batch = await Promise.all(threads.slice(offset, Math.min(offset + 4, limit * 2)).map(async entry => {
        const thread = record(entry);
        if (typeof thread.id !== "string" || !thread.id || !Array.isArray(thread.messages)) return;
        let message = record(thread.messages.at(-1));
        const messageId = message.id;
        // Some Gmail search responses omit the date, labels, snippet and link.
        if (messageTool && detailBudget > 0 && typeof messageId === "string" && /^[A-Za-z0-9_-]{1,160}$/u.test(messageId) &&
            (!Number.isFinite(gmailMessageTime(message)) || (!thread.viewUrl && !message.viewUrl))) {
          detailBudget--;
          const detail = await call(target, messageTool, { messageId, messageFormat: "MINIMAL" });
          const payload = record(homeCardPayload(detail));
          if (detail.isError || payload.error) throw new Error("Could not read Gmail message metadata");
          const preview = record(payload.message ?? payload);
          if (preview.id !== messageId || (preview.threadId != null && preview.threadId !== thread.id)) return;
          message = { ...message, ...preview };
        }
        const labels = message.labelIds;
        if (Array.isArray(labels) && (!labels.includes("INBOX") ||
            ["SENT", "DRAFT", "TRASH", "CATEGORY_PROMOTIONS", "CATEGORY_SOCIAL"].some(label => labels.includes(label)))) return;
        return { thread_id: thread.id, id: messageId, subject: message.subject, snippet: message.snippet,
          display_url: thread.viewUrl ?? message.viewUrl, receivedAt: gmailMessageTime(message) };
      }));
      emails.push(...batch.filter(email => !!email));
    }
    const candidates = projectHomeCards(target.id, { content: [], structuredContent: { emails } }, limit * 2, "gmail", now.getTime());
    for (const card of candidates) {
      if (cards.has(card.id)) continue;
      const done = isCompleted?.(target.id, card.id);
      if (!done && unfinished >= limit) continue;
      cards.set(card.id, card);
      if (!done) unfinished++;
    }
    const next = payload.nextPageToken;
    if (unfinished >= limit || typeof next !== "string" || !next || next.length > 2048 || cursors.has(next)) break;
    cursors.add(next);
    pageToken = next;
  }
  return { available: true, cards: [...cards.values()] };
}

function gmailMessageTime(message: Record<string, unknown>): number {
  const date = message.internalDate;
  return typeof date === "string" && /^\d{11,15}$/u.test(date) ? Number(date)
    : typeof message.date === "string" ? Date.parse(message.date) : NaN;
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
      case "gmail": {
        const snapshot = await readGmailHomeCards(target, call, current, limit, now, isCompleted);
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
      case "jira": {
        const lookup = target.lookupTool;
        if (!lookup) throw new Error("Jira site lookup unavailable");
        result = await readJiraHomeCards(() => call(target, lookup, {}), args => call(target, tool, { ...args }), current, limit);
        break;
      }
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
