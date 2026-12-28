import path from "node:path";
import { lstat, realpath } from "node:fs/promises";
import type {
  ChatMessageSearchQuery,
  ChatMessageSearchPage,
  GlobalSearchQuery,
  GlobalSearchResult,
  ConversationSearchQuery,
  ConversationSearchPage,
  WorkspaceFileSearchHit,
  WorkspaceFileSearchQuery,
} from "@mains/contracts/search";
import { CHAT_SEARCH_QUERY_LIMIT } from "@mains/contracts/search";
import { isModeId } from "@mains/contracts/modes";
import { isStoredProviderId } from "@mains/contracts/provider-ids";
import { accountService } from "../account";
import { atlasService } from "../atlas";
import { fileExplorerService } from "../fileExplorer";
import { workspaceService } from "../workspace";
import {
  searchRepo,
  type DocumentSearchRow,
  type MessageSearchRow,
  type RunSearchRow,
} from "./search.repo";

const DEFAULT_LIMIT = 10;
const MAX_LIMIT = 25;
const MAX_QUERY_LENGTH = 200;
const MAX_WORKSPACE_FILE_MATCHES = 50;
const MAX_WORKSPACE_FILE_PATH_LENGTH = 4096;

async function workspaceFileSearchRoot(workspaceId: string, accountId: string): Promise<string> {
  const workspace = await workspaceService.get(workspaceId);
  if (!workspace || workspace.accountId !== accountId || workspace.isArchived || workspace.isReplica ||
      !path.isAbsolute(workspace.rootPath)) throw new Error("Choose an active local workspace");
  return realpath(workspace.rootPath).catch(() => { throw new Error("The workspace folder is unavailable"); });
}

async function workspaceFileHit(root: string, { fullPath, type }: { fullPath: string; type: WorkspaceFileSearchHit["type"] }): Promise<WorkspaceFileSearchHit | null> {
  const relative = path.relative(root, fullPath);
  if (!relative || relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) return null;
  const wirePath = relative.split(path.sep).join("/");
  if (wirePath.length > MAX_WORKSPACE_FILE_PATH_LENGTH || /^[A-Za-z]:|[\\\p{Cc}\u2063\u2064\uFFFC]/u.test(wirePath)) return null;
  try {
    // Git can list deleted files, symlinks and files below a replaced directory.
    const entry = await lstat(fullPath);
    const matchesType = type === "directory" ? entry.isDirectory() : entry.isFile();
    if (!matchesType || path.relative(fullPath, await realpath(fullPath)) !== "") return null;
    return { path: wirePath, type };
  } catch {
    return null;
  }
}

function epochMilliseconds(value: number): number {
  // SQLite timestamp columns are stored as epoch seconds. Be tolerant of a
  // future millisecond value so the wire shape never flips units.
  return value < 10_000_000_000 ? value * 1000 : value;
}

function firstMeaningfulLine(value: string | null, fallback: string): string {
  const line = value?.split("\n").find((part) => part.trim())?.trim();
  return line || fallback;
}

function compact(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

export function searchSnippet(content: string | null, query: string): string | null {
  if (!content) return null;
  const normalized = compact(content);
  if (!normalized) return null;
  const matchAt = normalized.toLocaleLowerCase().indexOf(query.toLocaleLowerCase());
  const start = Math.max(0, matchAt < 0 ? 0 : matchAt - 64);
  const end = Math.min(normalized.length, start + 170);
  return `${start > 0 ? "…" : ""}${normalized.slice(start, end)}${
    end < normalized.length ? "…" : ""
  }`;
}

function runContext(row: RunSearchRow): string | null {
  return row.workspaceName ?? row.collectionName ?? null;
}

function runNavigation(row: RunSearchRow) {
  return {
    workspaceId: row.workspaceId,
    runId: row.id,
    collectionId: row.collectionId,
    spaceId: row.spaceId,
    providerId: isStoredProviderId(row.providerId) ? row.providerId : null,
    mode: isModeId(row.mode) ? row.mode : null,
  };
}

function messageSnippet(row: MessageSearchRow): string {
  return `${row.speaker}: ${compact(row.matchSnippet)}`;
}

function mapRun(
  row: RunSearchRow,
  query: string,
  messageMatch?: MessageSearchRow,
): GlobalSearchResult {
  const title = row.title?.trim() || firstMeaningfulLine(row.goal, "Untitled chat");
  return {
    id: row.id,
    kind: "run",
    title,
    subtitle: runContext(row),
    snippet: messageMatch
      ? messageSnippet(messageMatch)
      : row.title?.trim()
        ? searchSnippet(row.goal, query)
        : null,
    updatedAt: epochMilliseconds(row.updatedAt),
    ...runNavigation(row),
    path: null,
  };
}

function mergeRunResults(
  runRows: RunSearchRow[],
  messageRows: MessageSearchRow[],
  query: string,
  limit: number,
): GlobalSearchResult[] {
  const messagesByRun = new Map(messageRows.map((row) => [row.id, row]));
  const seen = new Set<string>();
  const results: GlobalSearchResult[] = [];

  for (const row of runRows) {
    seen.add(row.id);
    results.push(mapRun(row, query, messagesByRun.get(row.id)));
  }
  for (const row of messageRows) {
    if (seen.has(row.id)) continue;
    seen.add(row.id);
    results.push(mapRun(row, query, row));
  }
  return results.slice(0, limit);
}

function mapDocument(
  row: DocumentSearchRow,
  query: string,
): GlobalSearchResult {
  const documentTitle = row.path
    ? path.basename(row.path)
    : `Document from ${row.title?.trim() || "untitled chat"}`;
  return {
    id: `document:${row.artifactId}`,
    kind: "document",
    title: documentTitle,
    subtitle: runContext(row) ?? row.title?.trim() ?? null,
    snippet: searchSnippet(row.content, query),
    updatedAt: epochMilliseconds(row.createdAt),
    ...runNavigation(row),
    path: row.path,
  };
}

export const searchService = {
  async chatMessages(input: ChatMessageSearchQuery, hiddenProviderId?: string): Promise<ChatMessageSearchPage> {
    if (!input || typeof input.runId !== "string" || !input.runId.trim() || input.runId.length > 200 ||
        typeof input.query !== "string") throw new Error("Choose a conversation and search query");
    const offset = input.offset ?? 0;
    if (!Number.isSafeInteger(offset) || offset < 0) throw new Error("Invalid search offset");
    const query = input.query.trim().slice(0, CHAT_SEARCH_QUERY_LIMIT);
    if (!query) return { items: [], total: 0 };
    const account = await accountService.getAccount();
    return searchRepo.findChatMessages({ accountId: account.id, runId: input.runId, query, offset, hiddenProviderId });
  },

  async workspaceFiles(input: WorkspaceFileSearchQuery): Promise<WorkspaceFileSearchHit[]> {
    if (!input || typeof input.workspaceId !== "string" || !input.workspaceId.trim() || input.workspaceId.length > 200 ||
        typeof input.query !== "string" || input.query.length > MAX_WORKSPACE_FILE_PATH_LENGTH) throw new Error("Choose a workspace and search query");
    const query = input.query.trim();
    if (!query) return [];

    const account = await accountService.getAccount();
    const root = await workspaceFileSearchRoot(input.workspaceId, account.id);
    const entries = await fileExplorerService.searchFiles({
      rootPath: root, query, max: MAX_WORKSPACE_FILE_MATCHES, includeDirectories: input.includeDirectories === true,
    });
    const hits = await Promise.all(entries.map(entry => workspaceFileHit(root, entry)));
    if (await workspaceFileSearchRoot(input.workspaceId, account.id) !== root) throw new Error("The workspace folder changed");
    return hits.filter(hit => hit !== null);
  },

  async conversations(input: ConversationSearchQuery, hiddenProviderId?: string): Promise<ConversationSearchPage> {
    if (!input || typeof input.query !== "string" || typeof input.accountId !== "string" || !input.accountId.trim() || input.accountId.length > 200) throw new Error("Choose an account and search query");
    const query = input.query.trim().normalize("NFKC").slice(0, MAX_QUERY_LENGTH);
    if (!query) return { items: [], nextCursor: null };
    const cursor = input.cursor;
    if (cursor && (!Number.isSafeInteger(cursor.rank) || cursor.rank < 0 || cursor.rank > 4 ||
      !Number.isSafeInteger(cursor.createdAt) || cursor.createdAt < 0 || typeof cursor.runId !== "string" || !cursor.runId || cursor.runId.length > 200)) throw new Error("Invalid search cursor");
    const limit = Math.max(1, Math.min(MAX_LIMIT, Number.isFinite(input.limit) ? Math.floor(input.limit!) : MAX_LIMIT));
    const rows = searchRepo.findConversations({ accountId: input.accountId.trim(), query, cursor, limit: limit + 1, hiddenProviderId });
    const page = rows.slice(0, limit), last = page.at(-1);
    return {
      items: page.map(row => ({ runId: row.id, title: row.title?.trim() || firstMeaningfulLine(row.goal, "Untitled chat"),
        providerId: row.providerId, mode: row.mode, context: row.context, updatedAt: row.updatedAt,
        snippet: row.matchSnippet ? compact(row.matchSnippet) : searchSnippet(row.goal, query),
        messageCursor: row.artifactId != null && row.messageTime != null ? { timestamp: row.messageTime, source: "artifact" as const, id: row.artifactId } : null })),
      nextCursor: rows.length > limit && last ? { rank: last.rank, createdAt: last.createdAt, runId: last.id } : null,
    };
  },
  async query(input: GlobalSearchQuery): Promise<GlobalSearchResult[]> {
    const query = input.query.trim().slice(0, MAX_QUERY_LENGTH);
    if (!query) return [];

    const accountId = input.accountId?.trim() || "default";
    const requestedLimit = Number.isFinite(input.limitPerKind)
      ? Math.floor(input.limitPerKind as number)
      : DEFAULT_LIMIT;
    const limit = Math.min(MAX_LIMIT, Math.max(1, requestedLimit));
    const options = { accountId, query, limit };

    return [
      ...searchRepo.findWorkspaces(options).map<GlobalSearchResult>((row) => ({
        id: row.id,
        kind: "workspace",
        title: row.name,
        subtitle: row.rootPath,
        snippet: null,
        updatedAt: epochMilliseconds(row.updatedAt),
        workspaceId: row.id,
        runId: null,
        collectionId: null,
        spaceId: null,
        providerId: null,
        mode: "developer",
        path: row.rootPath,
      })),
      ...mergeRunResults(searchRepo.findRuns(options), searchRepo.findMessages(options), query, limit),
      ...searchRepo.findDocuments(options).map((row) => mapDocument(row, query)),
      ...atlasService.searchLibrary(options).map(({ updatedAt, ...row }): GlobalSearchResult => ({
        ...row, kind: "atlas", snippet: null, updatedAt: updatedAt.getTime(),
      })),
      ...searchRepo.findMates(options).map(({ updatedAt, ...row }): GlobalSearchResult => ({
        ...row, kind: "mate", snippet: null, updatedAt: epochMilliseconds(updatedAt),
      })),
      ...searchRepo.findPlaybooks(options).map(({ updatedAt, ...row }): GlobalSearchResult => ({
        ...row, kind: "playbook", snippet: null, updatedAt: epochMilliseconds(updatedAt),
      })),
    ];
  },
};
