import type { ModeId } from "./modes";
import type { StoredProviderId } from "./provider-ids";
import type { RunHistoryCursor } from "./runs";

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

export const WORKSPACE_FILE_SEARCH_CAPABILITY = "workspaceFileSearch";

export interface WorkspaceFileSearchQuery { workspaceId: string; query: string; includeDirectories?: boolean }

/** A file or folder's workspace-relative path, with `/` separators. */
export interface WorkspaceFileSearchHit { path: string; type: "file" | "directory" }

/** The durable Mains records exposed by the global command menu. */
export type GlobalSearchResultKind = "workspace" | "run" | "document";

export interface GlobalSearchQuery {
  query: string;
  accountId?: string;
  /** Maximum rows returned for each result kind. Clamped by the backend. */
  limitPerKind?: number;
}

/**
 * A deliberately small navigation read model. Search results carry enough
 * context to restore the run's provider/mode before opening it, without
 * leaking whole database rows across the transport.
 */
export interface GlobalSearchResult {
  id: string;
  kind: GlobalSearchResultKind;
  title: string;
  subtitle: string | null;
  snippet: string | null;
  updatedAt: number;
  workspaceId: string | null;
  runId: string | null;
  collectionId: string | null;
  spaceId: string | null;
  providerId: StoredProviderId | null;
  mode: ModeId | null;
  path: string | null;
}
