import type { PROVIDER_IDS } from "./provider-ids";

export const MOBILE_HOME_CARDS_CAPABILITY = "mobileHomeCards";
export const MOBILE_HOME_CARD_SETTINGS_CAPABILITY = "mobileHomeCardSettings";
export const MANAGED_HOME_CARD_FEED_CAPABILITY = "managedHomeCardFeed";
export const MANAGED_HOME_CARD_SETTINGS_CAPABILITY = "managedHomeCardSettings";
/** Home Card settings accept a final provider argument. Paired devices also get the Claude feed (null for an absent revision). */
export const MANAGED_CLAUDE_HOME_CARDS_CAPABILITY = "managedClaudeHomeCards";
export type HomeCardProviderId = typeof PROVIDER_IDS.codex | typeof PROVIDER_IDS.claude;
export const HOME_CARD_SOURCES = ["linear", "gmail"] as const;
export type HomeCardSource = typeof HOME_CARD_SOURCES[number] | `plugin-${string}`;
export const HOME_CARD_MAX_SELECTED_SOURCES = 5;
export const HOME_CARD_DISPLAY_LIMIT = 3;
export const HOME_CARD_REFRESH_HOURS = [6, 12, 18, 22] as const;
/** Plugin names used during Codex source discovery. */
export const HOME_CARD_SUPPORTED_PLUGINS = [
  "linear", "gmail", "google-calendar", "outlook-calendar", "asana", "github", "slack", "outlook-email", "jira",
] as const;
export type HomeCardPlugin = typeof HOME_CARD_SUPPORTED_PLUGINS[number];
export const HOME_CARD_IMAGE_MAX_BYTES = 128 * 1024;
export const HOME_CARD_IMAGE_MAX_SIDE = 256;

export function homeCardPerSourceLimit(sourceCount: number): number {
  if (sourceCount <= 2) return 6;
  if (sourceCount === 3) return 4;
  return 3;
}

export function isHomeCardSource(value: unknown): value is HomeCardSource {
  return value === "linear" || value === "gmail" ||
    (typeof value === "string" && /^plugin-[a-f0-9]{32}$/u.test(value));
}

export function isHomeCardGenerationModel(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 128) return false;
  // Claude's catalogue can suffix a model ID with its 1M context variant.
  const baseModel = value.replace(/\[1m\]$/u, "");
  return baseModel !== "automatic" && baseModel !== "previews" && /^[\w.:/-]+$/u.test(baseModel);
}

export interface MobileHomeCardRequest {
  enabled: boolean;
  sources: HomeCardSource[];
  /** A model ID is required when preparation is enabled. */
  model?: string;
  language?: string;
}

export interface HomeCardFeedSettings extends MobileHomeCardRequest {
  /** Effective IANA time zone detected by the host. */
  timeZone: string;
  /** Opaque settings revision for detecting concurrent edits across devices. */
  revision?: string;
}

export interface HomeCardSourceOption {
  id: HomeCardSource;
  name: string;
}

export interface HomeCardCompletion {
  source: HomeCardSource;
  id: string;
  contentVersion: string;
  done: boolean;
}

/** Omits the snapshot when a client already has this revision. */
export interface HomeCardFeed {
  revision: string;
  enabled?: boolean;
  snapshot?: MobileHomeCards;
  pluginSources?: MobileHomeCards;
  /** Maximum visible cards from one source. */
  sourceLimit?: number;
}

export interface HomeCardPresentation {
  title: string;
  summary: string;
  action: string;
  /** Zero-based priority across all selected sources. */
  priority: number;
  artworkSubject?: string;
  image?: HomeCardImage;
  sourceLabel?: string;
}

export interface HomeCardImage {
  mime: "image/png" | "image/jpeg";
  data: string;
  width: number;
  height: number;
}

export interface MobileHomeCard {
  id: string;
  title: string;
  summary: string;
  url: string;
  contentVersion?: string;
  /** Timestamp in Unix milliseconds for sources with short-lived candidates. */
  receivedAt?: number;
  presentation?: HomeCardPresentation;
}

export interface HomeCardSourceSnapshot {
  updatedAt: string;
  cards: MobileHomeCard[];
  available?: boolean;
  plugin?: HomeCardPlugin;
  /** Small thumbnail from the installed plugin catalog. */
  pluginIcon?: HomeCardImage;
}

/** An absent source has no confirmed update. A confirmed empty source clears its cached cards. */
export type MobileHomeCards = Partial<Record<HomeCardSource, HomeCardSourceSnapshot>>;
