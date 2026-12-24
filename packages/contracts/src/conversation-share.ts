export const CONVERSATION_SHARE_CAPABILITY = "conversationSharing";
export const DEFAULT_CONVERSATION_SHARE_URL = "https://share.mains.dev";
export const CONVERSATION_SHARE_VERSION = 1;
export const CONVERSATION_SHARE_MAX_BYTES = 256 * 1024;
export const CONVERSATION_SHARE_MAX_MESSAGES = 500;
export const CONVERSATION_SHARE_MAX_FILES = 100;
export const CONVERSATION_SHARE_MAX_TITLE_LENGTH = 240;
export const CONVERSATION_SHARE_MAX_MEDIA_FILE_BYTES = 25 * 1024 * 1024;
export const CONVERSATION_SHARE_MAX_MEDIA_BYTES = 2 * CONVERSATION_SHARE_MAX_MEDIA_FILE_BYTES;
export const CONVERSATION_SHARE_NONCE_BYTES = 12;
export const CONVERSATION_SHARE_MEDIA_OVERHEAD = CONVERSATION_SHARE_NONCE_BYTES + 16;
export const CONVERSATION_SHARE_UPLOAD_TIMEOUT_MS = 120_000;
export const CONVERSATION_SHARE_CREATE_TIMEOUT_MS = 150_000;
export const CONVERSATION_SHARE_MAX_MEDIA_CIPHERTEXT_BYTES =
  CONVERSATION_SHARE_MAX_MEDIA_BYTES + CONVERSATION_SHARE_MAX_FILES * CONVERSATION_SHARE_MEDIA_OVERHEAD;
export const CONVERSATION_SHARE_LIFETIME_MS = 30 * 24 * 60 * 60 * 1000;
export const CONVERSATION_SHARE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export const CONVERSATION_SHARE_TOKEN = /^[A-Za-z0-9_-]{43}$/;

export const CONVERSATION_SHARE_PREVIEW_THEMES = ["aura", "midnight", "daybreak"] as const;
export type ConversationSharePreviewTheme = typeof CONVERSATION_SHARE_PREVIEW_THEMES[number];
export const DEFAULT_CONVERSATION_SHARE_PREVIEW_THEME: ConversationSharePreviewTheme = "aura";

export interface ConversationShareLinkPreview {
  theme: ConversationSharePreviewTheme;
  title?: string;
}

export function isConversationSharePreviewTheme(value: unknown): value is ConversationSharePreviewTheme {
  return CONVERSATION_SHARE_PREVIEW_THEMES.some((theme) => value === theme);
}

const MEDIA_TYPES = ["application/pdf", "image/png", "image/jpeg", "image/webp", "image/gif", "image/avif"] as const;
export type ConversationShareMediaType = typeof MEDIA_TYPES[number];
export type ConversationShareFileFormat = "markdown" | "text" | "pdf" | "image";

export function isConversationShareMediaType(type: unknown): type is ConversationShareMediaType {
  return typeof type === "string" && MEDIA_TYPES.some((allowed) => allowed === type);
}

export interface ConversationShareFileSelection { artifactId: number; version: string }

export interface ConversationShareFileOption extends ConversationShareFileSelection {
  name: string;
  format: ConversationShareFileFormat;
  byteSize: number;
}

interface SharedFileIdentity {
  name: string;
  /** Index of the visible reply that delivered this file, if it is in the snapshot. */
  messageIndex?: number;
}

export interface SharedConversationMediaFile extends SharedFileIdentity {
  format: "pdf" | "image";
  mimeType: ConversationShareMediaType;
  /** Offset of the nonce in the encrypted media object. */
  offset: number;
  byteSize: number;
}

export type SharedConversationFile =
  | (SharedFileIdentity & { format: "markdown" | "text"; text: string })
  | SharedConversationMediaFile;

export interface SharedConversation {
  version: typeof CONVERSATION_SHARE_VERSION;
  title: string;
  messages: { role: "user" | "assistant"; text: string }[];
  files?: SharedConversationFile[];
}

export interface EncryptedConversationShare {
  version: typeof CONVERSATION_SHARE_VERSION;
  nonce: string;
  ciphertext: string;
  expiresAt: number;
  media?: { byteSize: number; sha256: string };
  linkPreview?: ConversationShareLinkPreview;
}

export function conversationShareBinding(id: string, expiresAt: number): Uint8Array<ArrayBuffer> {
  return new TextEncoder().encode(`mains/conversation-share/v${CONVERSATION_SHARE_VERSION}/${id}/${expiresAt}`);
}

export function conversationShareMediaBinding(id: string, expiresAt: number, offset: number): Uint8Array<ArrayBuffer> {
  return new TextEncoder().encode(`mains/conversation-share-media/v${CONVERSATION_SHARE_VERSION}/${id}/${expiresAt}/${offset}`);
}

export type ConversationShare =
  | { state: "preview"; id: string; revision: string; conversation: SharedConversation; availableFiles?: ConversationShareFileOption[]; linkPreview?: ConversationShareLinkPreview }
  | { state: "pending"; id: string; revision: string; linkPreview?: ConversationShareLinkPreview }
  | { state: "active"; id: string; url: string; expiresAt: number; linkPreview?: ConversationShareLinkPreview }
  | { state: "revoking"; id: string };

export interface ConversationShareTarget { runId: string; id: string }
export interface CreateConversationSharePayload extends ConversationShareTarget {
  revision: string;
  files?: ConversationShareFileSelection[];
  previewTheme?: ConversationSharePreviewTheme;
}
