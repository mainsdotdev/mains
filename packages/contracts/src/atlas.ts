import { ATLAS_COVER_SOURCE_PREFIX } from "./atlas-covers";

/** Atlas also stores Page assets that are not listed until explicitly saved. */
export type AtlasKind = "page" | "file" | "image" | "bookmark";
export interface AtlasTag { id: string; name: string; count: number }
export interface AtlasItemTag { id: string; name: string; source: "user" | "ai" }
export interface AtlasAutoTagging { enabled: boolean; providerId: string; model: string }
export interface AtlasBookmarkMetadata {
  siteName?: string;
  imageUrl?: string;
  faviconUrl?: string;
  contentType?: string;
  customTitle?: boolean;
  customDescription?: boolean;
}
export interface AtlasBookmarkState {
  status: "pending" | "running" | "ready" | "failed";
  error?: string;
  analyzedBy?: string;
}
export interface AtlasSaveBookmark {
  accountId: string;
  id?: string;
  url: string;
  title?: string;
  description?: string;
  note?: string;
  collectionId?: string | null;
  /** Existing tag ids and/or names to create, replacing visible tags on edit. */
  tags?: string[];
}
export interface AtlasIdentity { accountId: string; id: string }
/** Portable Page reference, resolved inside the current Mains app and backend. */
export function atlasPageHref(id: string): string {
  return `/atlas/${encodeURIComponent(id)}`;
}

/** The presentation saved with a user message. The page ID also resolves the live content. */
export interface AtlasPageMention {
  pageId: string;
  title: string;
  icon?: string;
}

export function atlasPageMentionToken(pageId: string): string {
  return `@atlas-page-${pageId}`;
}

export function readAtlasPageMentions(value: unknown): AtlasPageMention[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    if (!entry || typeof entry !== "object") return [];
    const { pageId, title, icon } = entry as Partial<AtlasPageMention>;
    if (typeof pageId !== "string" || !/^[\w-]{1,100}$/.test(pageId)
      || typeof title !== "string" || !title.trim()) return [];
    return [{ pageId, title, ...(typeof icon === "string" && icon ? { icon } : {}) }];
  });
}

/** Page presentation is independent of its content revisions. */
export interface AtlasMetadata {
  /** An embedded Page asset was explicitly added to the library. Internal save state. */
  savedToLibrary?: boolean;
  /** Same emoji:/icon: format used by projects and spaces. */
  icon?: string;
  /** A permanently stored Atlas image, shared without copying its bytes. */
  coverFileId?: string;
  bookmark?: AtlasBookmarkMetadata;
}
export interface AtlasMetadataPatch {
  icon?: string | null;
  coverFileId?: string | null;
}
export interface AtlasItem {
  id: string;
  accountId: string;
  kind: AtlasKind;
  title: string;
  metadata: AtlasMetadata | null;
  collectionId: string | null;
  sourceRunId: string | null;
  sourceKey: string | null;
  path: string | null;
  fileName: string | null;
  mimeType: string | null;
  byteSize: number | null;
  isFavorite: boolean;
  trashedAt: string | null;
  version: number;
  currentRevisionId?: string | null;
  createdAt: string;
  updatedAt: string;
  url?: string | null;
  description?: string | null;
  note?: string | null;
  tags?: AtlasItemTag[];
  bookmarkState?: AtlasBookmarkState;
  bookmarkImagePath?: string | null;
}
export interface AtlasListOptions {
  accountId: string;
  kind?: AtlasKind;
  ids?: string[];
  trashed?: boolean;
  collectionId?: string;
  isFavorite?: boolean;
  /** Starts a bounded list; omitting limit with an offset uses 50 records. */
  offset?: number;
  limit?: number;
  /** Include a bounded Markdown excerpt of each Page's current revision. */
  includePagePreview?: boolean;
  /** Include automatically listed files removed from the library in a Trash read. */
  includeRemovedSources?: boolean;
}
export interface AtlasListItem extends AtlasItem {
  /** Exact byte identity for file presentation; absent when unavailable. */
  contentHash?: string;
  /** Display-only excerpt; never used to edit or restore a Page. */
  preview?: string;
  sourceOnly?: boolean;
}
export interface AtlasGeneratedFile {
  sourceKey: string;
  /** Exact byte identity for deduplication across conversations. */
  contentHash?: string;
  /** Omitted by older backends for generated outputs. Uploads are not creations. */
  origin?: "generated" | "attachment";
  runId: string;
  runTitle: string;
  collectionId: string | null;
  kind: "file" | "image";
  /** On another device's conversation, that device's path: display-only, never opened here. */
  path: string;
  fileName: string;
  mimeType: string;
  byteSize: number;
  /** A file of another device's conversation. It opens through the synced attachment or
   * selected output it names, downloaded on demand; it is saved to Atlas from that device. */
  replica?: { backendId: string; attachmentId?: string; artifactId?: number };
  modifiedAt: string;
}
export interface AtlasGeneratedOptions {
  accountId: string;
  collectionId?: string;
  offset?: number;
  /** Paginate by conversations, with bounded output discovery per conversation. */
  limit?: number;
}
export interface AtlasGeneratedPage { items: AtlasGeneratedFile[]; nextOffset: number | null }
export const ATLAS_LIBRARY_PAGE_SIZE = 50;
export type AtlasLibraryScope = "all" | "generated" | "uploads" | "saved" | "favorites";
export interface AtlasLibraryOptions {
  accountId: string;
  type?: "all" | AtlasKind;
  scope?: AtlasLibraryScope;
  collectionId?: string;
  query?: string;
  tagId?: string;
  page?: number;
  includePagePreview?: boolean;
}
export interface AtlasLibraryEntry {
  key: string;
  kind: AtlasKind;
  title: string;
  date: string;
  collectionId: string | null;
  path: string | null;
  contentHash?: string;
  saved?: AtlasListItem;
  generated?: AtlasGeneratedFile;
}
export interface AtlasLibraryPage {
  items: AtlasLibraryEntry[];
  page: number;
  hasNext: boolean;
  /** Only permanent images referenced by the current page's bounded previews. */
  previewImages: Record<string, string>;
}
export interface AtlasPageRevision {
  id: string;
  itemId: string;
  parentRevisionId?: string | null;
  mergedRevisionId?: string | null;
  /** Backend identity is stable; label is a cached, display-only device name. */
  backendId?: string | null;
  backendLabel?: string | null;
  version: number;
  schemaVersion: number;
  title: string;
  blocks: unknown[];
  markdown: string;
  /** A restore is its own author so history keeps the state it replaced. */
  actor: "user" | "agent" | "restore";
  sourceRunId: string | null;
  createdAt: string;
}
export type AtlasRevisionSummary = Omit<AtlasPageRevision, "blocks" | "markdown">;
export interface AtlasPage { item: AtlasItem; revision: AtlasPageRevision; conflicts?: AtlasRevisionSummary[] }
export interface AtlasRestorePage extends AtlasIdentity {
  revisionId: string;
  expectedVersion: number;
}
export interface AtlasResolveConflict extends AtlasRestorePage { choice: "current" | "other" }
export interface AtlasCreatePage {
  accountId: string;
  title: string;
  collectionId?: string | null;
  blocks?: unknown[];
  markdown?: string;
}
export interface AtlasSavePage extends AtlasIdentity {
  expectedVersion: number;
  title: string;
  blocks?: unknown[];
  markdown?: string;
}
export type AtlasSaveFile = { accountId: string } & (
  { runId: string; path: string; itemId?: never }
  /** Promote an existing Page asset without copying bytes or changing its identity. */
  | { itemId: string; runId?: never; path?: never }
);

/** Storage inventory includes Page embeds/covers; the library shows explicit saves. */
export function isAtlasLibraryItem(item: Pick<AtlasItem, "sourceKey" | "metadata">): boolean {
  return !item.sourceKey?.startsWith(ATLAS_COVER_SOURCE_PREFIX)
    && (!item.sourceKey?.startsWith("page:") || item.metadata?.savedToLibrary === true);
}
export interface AtlasUploadFile {
  accountId: string;
  pageId: string;
  fileName: string;
  /** Base64 file contents, used for a Page's embedded local files. */
  data: string;
}
/** Use a bundled cover from `@mains/contracts/atlas-covers` as the Page's cover. */
export interface AtlasSetCoverPreset extends AtlasIdentity {
  preset: string;
}
export interface AtlasUpdateItem extends AtlasIdentity {
  title?: string;
  collectionId?: string | null;
  isFavorite?: boolean;
  trashed?: boolean;
  /** Merge only supplied keys; null removes a key (or all metadata). */
  metadata?: AtlasMetadataPatch | null;
}
