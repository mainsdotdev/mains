import { createHash } from "node:crypto";
import { isIP } from "node:net";
import type { HomeCardPlugin, HomeCardSource, MobileHomeCard } from "@mains/contracts/mobile-home-cards";
import { homeCardSummary } from "./mobile-home-card-copy";

export interface HomeCardToolResult {
  content: readonly unknown[];
  structuredContent?: unknown;
  isError?: boolean;
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

const outlookMessageHosts = new Set(["outlook.office.com", "outlook.office365.com", "outlook.live.com", "outlook.cloud.microsoft"]);
const dayMs = 86_400_000;
export const gmailHomeCardWindowMs = 2 * dayMs;

export const githubAssignedIssuesQuery = "is:issue is:open assignee:@me";
export const githubReviewRequestsQuery = "is:pr is:open user-review-requested:@me";

export function slackHomeCardSearch(now: Date, supportsTimestamp = false): { query: string } | { query: string; after: number } {
  const since = now.getTime() - dayMs;
  if (supportsTimestamp) return { query: "to:me", after: Math.floor(since / 1000) };
  // Date-only search uses Slack's calendar day. Use a broad date, then check the message timestamp.
  return { query: `to:me after:${new Date(since - dayMs).toISOString().slice(0, 10)}` };
}

export function isRecentSlackHomeCard(url: string, now: number): boolean {
  const time = /\/archives\/[^/]+\/p(\d{10,11})(\d{6})$/u.exec(url.split(/[?#]/u, 1)[0]);
  if (!time) return false;
  const sentAt = Number(time[1]) * 1000 + Number(time[2]) / 1000;
  return sentAt >= now - dayMs && sentAt <= now;
}

function readable(value: unknown, limit: number): string {
  if (typeof value !== "string") return "";
  const text = value.slice(0, limit * 4).replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069]+/gu, " ").replace(/\s+/gu, " ").trim();
  return Array.from(text).slice(0, limit).join("");
}

function sourceURL(value: unknown, source: HomeCardSource, plugin?: HomeCardPlugin): string | undefined {
  if (typeof value !== "string" || value.length > 2048) return undefined;
  try {
    const url = new URL(value);
    const host = url.hostname.replace(/\.$/u, "");
    const valid = source === "linear" || plugin === "linear" ? host === "linear.app" && url.pathname.includes("/issue/")
      : source === "gmail" || plugin === "gmail" ? host === "mail.google.com" && url.pathname.startsWith("/mail/")
      : plugin === "slack" ? host === "slack.com" || host.endsWith(".slack.com")
        : plugin === "outlook-email" ? outlookMessageHosts.has(host)
          : host.includes(".") && !isIP(host) && !host.endsWith(".local") && !host.endsWith(".localhost");
    if (valid && url.protocol === "https:" && !url.port && !url.username && !url.password) return url.href;
  } catch { /* A malformed source reference cannot open a card. */ }
  return undefined;
}

export function homeCardPayload(result: HomeCardToolResult): unknown {
  if (result.structuredContent != null) return result.structuredContent;
  const text = record(result.content[0]).text;
  return typeof text === "string" && text.length <= 256_000
    ? JSON.parse(text.trim().replace(/^\x60\x60\x60(?:json)?\s*|\s*\x60\x60\x60$/giu, ""))
    : {};
}

function isFlaggedMail(row: Record<string, unknown>): boolean {
  const flag = record(row.flag);
  return (row.isFlagged ?? row.is_flagged) === true || (flag.flagStatus ?? flag.flag_status ?? row.flag_status) === "flagged";
}

export function projectHomeCards(source: HomeCardSource, result: HomeCardToolResult, limit = 6,
  plugin?: HomeCardPlugin, now = Date.now()): MobileHomeCard[] {
  const value = homeCardPayload(result);
  const data = record(value);
  if (result.isError || data.error) {
    if (["UNAUTHORIZED", "AUTHENTICATION_REQUIRED", "FORBIDDEN", "INVALID_AUTH", "NOT_AUTHED", "TOKEN_REVOKED", "ACCOUNT_INACTIVE"].includes(
      String(data.error_code ?? record(data.error).code ?? data.error).toUpperCase())) return [];
    throw new Error("Home card source unavailable");
  }
  const linear = source === "linear" || plugin === "linear";
  const gmail = source === "gmail" || plugin === "gmail";
  const rows = linear ? data.issues : gmail ? data.emails : homeCardResultRows(value);
  if (!Array.isArray(rows)) throw new Error("Invalid home card response");
  const outlook = plugin === "outlook-email";
  const slack = plugin === "slack";
  const candidates = rows.slice(0, Math.max(15, limit * 2)).map(record);
  if (outlook) candidates.sort((a, b) => Number(isFlaggedMail(b)) - Number(isFlaggedMail(a)));
  const cards = new Map<string, MobileHomeCard>();
  for (const row of candidates) {
    if (linear && (row.completedAt || row.canceledAt || ["completed", "canceled", "cancelled", "duplicate"].includes(String(row.statusType)))) continue;
    if (row.completed === true || row.isCancelled === true || row.status === "cancelled") continue;
    if (outlook && (row.isDraft === true || row.is_draft === true || (!isFlaggedMail(row) && (row.isRead ?? row.is_read) !== false))) continue;
    if (slack && (row.is_author_bot === true || row.bot_id || row.subtype === "bot_message")) continue;
    const receivedAt = gmail && source !== "gmail" && typeof row.receivedAt === "number" ? row.receivedAt : undefined;
    if (gmail && source !== "gmail" && (receivedAt == null || !Number.isFinite(receivedAt) || receivedAt < now - gmailHomeCardWindowMs || receivedAt > now)) continue;
    const title = readable(linear ? row.title : gmail || outlook ? row.subject
      : row.title ?? row.subject ?? row.summary ?? row.name ?? (slack ? row.author_name ?? row.channel_name ?? "Slack message" : undefined), 180);
    const url = sourceURL(linear ? row.url : gmail ? row.display_url : row.html_url ?? row.htmlLink ?? row.html_link ??
      row.webLink ?? row.web_link ?? row.web_url ?? row.permalink_url ?? row.permalink ?? row.display_url ?? row.url, source, plugin);
    if (slack && (!url || !isRecentSlackHomeCard(url, now))) continue;
    const rawId = gmail ? row.thread_id ?? row.id : row.id ?? row.gid ?? (outlook ? row.message_id : undefined);
    const stableURL = slack && url ? url.split(/[?#]/u, 1)[0] : url;
    const id = readable(typeof rawId === "number" ? String(rawId) : rawId, 160) ||
      (source.startsWith("plugin-") && stableURL ? createHash("sha256").update(stableURL).digest("hex") : "");
    const dueDate = typeof row.dueDate === "string" && /^\d{4}-\d{2}-\d{2}$/u.test(row.dueDate) ? `Due ${row.dueDate}` : "";
    const summary = linear
      ? readable([homeCardSummary(row.description, title, 180), readable(row.status, 80), dueDate].filter(Boolean).join(" · "), 240)
      : gmail ? homeCardSummary(row.snippet, title, 240)
      : slack ? homeCardSummary(row.content ?? row.text ?? row.snippet, title, 240)
      : outlook ? [homeCardSummary(row.bodyPreview ?? row.body_preview ?? row.snippet, title, 190),
        isFlaggedMail(row) ? "Flagged for follow-up" : "Unread"].filter(Boolean).join(" · ")
      : readable([homeCardSummary(row.snippet ?? row.bodyPreview ?? row.body_preview ?? row.description ?? row.notes ?? row.text ?? row.body, title, 175),
        readable(row.due_on ?? record(row.start).dateTime ?? record(row.start).date ?? row.start, 64)].filter(Boolean).join(" · "), 240);
    if (id && title && url && (!slack || summary) && !cards.has(id)) {
      const contentVersion = createHash("sha256").update(JSON.stringify([title, summary, linear ? null : row.id ?? null])).digest("hex");
      cards.set(id, { id, title, summary, url, contentVersion, ...(receivedAt != null && { receivedAt }) });
    }
    if (cards.size === limit) break;
  }
  return [...cards.values()];
}

export async function readGitHubHomeCards(source: HomeCardSource, limit: number,
  issues: Promise<HomeCardToolResult> | undefined, reviews: Promise<HomeCardToolResult> | undefined) {
  const searches = [{ request: issues, review: false }, { request: reviews, review: true }];
  const results = await Promise.allSettled(searches.flatMap(({ request, review }) => request ? [request.then(result => {
    const cards = projectHomeCards(source, result, limit, "github");
    const available = !result.isError && !record(homeCardPayload(result)).error;
    if (!review) return { cards, available };
    return { available, cards: cards.flatMap(card => {
      if (!/\/pull\/\d+\/?$/u.test(new URL(card.url).pathname)) return [];
      const summary = readable(["Review requested", card.summary].filter(Boolean).join(" · "), 240);
      const contentVersion = createHash("sha256").update(JSON.stringify([card.contentVersion, summary])).digest("hex");
      return [{ ...card, summary, contentVersion }];
    }) };
  })] : []));
  const snapshots = results.flatMap(result => result.status === "fulfilled" ? [result.value] : []);
  if (!snapshots.length) throw new Error("Could not read GitHub Home Cards");
  return { available: snapshots.some(snapshot => snapshot.available), cards: snapshots.flatMap(snapshot => snapshot.cards) };
}

export function homeCardResultRows(value: unknown, depth = 0): unknown[] | undefined {
  if (Array.isArray(value)) return value;
  if (depth >= 3) return;
  const data = record(value);
  for (const key of ["items", "events", "tasks", "issues", "messages", "matches", "emails", "notifications", "pull_requests", "results", "value", "data"]) {
    const rows = homeCardResultRows(data[key], depth + 1);
    if (rows) return rows;
  }
  return undefined;
}
