import type { ModeId } from "./modes";
import type { StoredProviderId } from "./provider-ids";
import type { RunHistoryCursor } from "./runs";
import type { AtlasKind } from "./atlas";

/** Paired-device search excludes document bodies, paths and provider settings. */
export interface ConversationSearchCursor { rank: number; createdAt: number; runId: string }
export interface ConversationSearchQuery {
  accountId: string;
  query: string;
  cursor?: ConversationSearchCursor;
  limit?: number;
}
export interface ConversationSearchHit {
  runId: string;
  title: string;
  providerId: string;
  mode: string;
  context: string | null;
  updatedAt: number;
  snippet: string | null;
  messageCursor: RunHistoryCursor | null;
}
export interface ConversationSearchPage { items: ConversationSearchHit[]; nextCursor: ConversationSearchCursor | null }

export const CHAT_SEARCH_PAGE_SIZE = 50;
export const CHAT_SEARCH_QUERY_LIMIT = 200;

export interface ChatMessageSearchQuery { runId: string; query: string; offset?: number }
export interface ChatMessageSearchHit extends RunHistoryCursor {
  /** Zero-based word match within this message. */
  occurrence: number;
}
export interface ChatMessageSearchPage { items: ChatMessageSearchHit[]; total: number }

export function chatSearchTerms(value: string): string[] {
  return value.normalize("NFKC").match(/[\p{L}\p{N}]+/gu)?.slice(0, 12).map(term => term.slice(0, 64)) ?? [];
}

export function chatSearchWordMatcher(query: string) {
  const fold = (value: string) => value.normalize("NFKD").toLowerCase().replace(/\p{M}/gu, "");
  const terms = chatSearchTerms(query).map(fold);
  return function* (text: string) {
    for (const word of text.matchAll(/[\p{L}\p{N}\p{M}]+/gu)) {
      const candidate = fold(word[0]);
      if (terms.some(term => candidate.startsWith(term))) yield { start: word.index, end: word.index + word[0].length };
    }
  };
}

export const WORKSPACE_FILE_SEARCH_CAPABILITY = "workspaceFileSearch";

export interface WorkspaceFileSearchQuery { workspaceId: string; query: string; includeDirectories?: boolean }

/** A file or folder's workspace-relative path, with `/` separators. */
export interface WorkspaceFileSearchHit { path: string; type: "file" | "directory" }

export interface GlobalSearchQuery {
  query: string;
  accountId?: string;
  /** Maximum rows returned for each result kind. Clamped by the backend. */
  limitPerKind?: number;
}

interface GlobalSearchSummary {
  id: string;
  title: string;
  subtitle: string | null;
  snippet: string | null;
  updatedAt: number;
}

/**
 * Workspace and conversation hits carry the context needed to restore their
 * provider and mode. Atlas, Mate, and Playbook hits open by identity.
 */
export interface GlobalSearchRunResult extends GlobalSearchSummary {
  kind: "workspace" | "run" | "document";
  workspaceId: string | null;
  runId: string | null;
  collectionId: string | null;
  spaceId: string | null;
  providerId: StoredProviderId | null;
  mode: ModeId | null;
  path: string | null;
}

export type GlobalSearchLibraryResult = GlobalSearchSummary & (
  | { kind: "atlas"; atlasKind: AtlasKind }
  | { kind: "mate" }
  | { kind: "playbook" }
);

export type GlobalSearchResult = GlobalSearchRunResult | GlobalSearchLibraryResult;
export type GlobalSearchResultKind = GlobalSearchResult["kind"];
