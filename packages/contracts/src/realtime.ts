import type { ConversationSettings } from "./run-settings";
import type { ModeId } from "./modes";

export interface RealtimeVoiceDetails {
  accent?: string;
  description?: string;
  previewUrl?: string;
}

/** Only public English recordings from the Codex voice CDN may reach the player. */
export function codexEnglishPreviewUrl(value: unknown): string | undefined {
  return typeof value === "string" && value.length <= 512 &&
    /^https:\/\/persistent\.oaistatic\.com\/voice\/previews\/[\w-]+\.en(?:-[A-Za-z]+)?(?:\.[\w-]+)?\.(?:m4a|mp3|wav)$/.test(value)
    ? value : undefined;
}

/** Voices advertised for the provider's native conversation protocol. */
export interface RealtimeVoiceCatalog {
  voices: string[];
  defaultVoice: string;
  accountPreference?: {
    selectedVoice: string;
    voiceNames: Record<string, string>;
    /** Indexed by the native id, which can differ from the display name. */
    voiceDetails?: Record<string, RealtimeVoiceDetails>;
  };
}

/** Native provider turn ids linking delegated work to the request that caused it. */
export interface ProviderTurnLineage {
  parentTurnId?: string;
  rootTurnId?: string;
}

export type VoiceOrbColor = "theme" | "blue" | "violet" | "rose" | "amber" | "mint";
export type VoiceOrbStyle = "cloud" | "sphere" | "aurora";

/** Durable navigation target stored in the coordinator's existing artifacts. */
export interface VoiceTaskLink {
  taskKey: string;
  id: string;
  title: string;
  spaceId: string | null;
  providerId: string;
  mode: ModeId;
  workspaceId: string | null;
  collectionId: string | null;
}

/** Prepare a conversation without sending a prompt or starting a work turn. */
export interface CreateRealtimeConversationPayload {
  accountId: string;
  worktreeAttemptId?: string;
  /** Uses the Mate's pinned Work profile instead of a caller-selected target. */
  assistantId?: string;
  spaceId?: string;
  mode?: ModeId;
  workspaceId?: string;
  collectionId?: string;
  conversationSettings?: ConversationSettings;
  additionalDirectories?: string[];
}

export interface CreateRealtimeConversationResponse {
  runId: string;
  assistantId?: string;
}

export const MATE_REALTIME_CONVERSATION_CAPABILITY = "mateRealtimeConversation";
export const REALTIME_CONVERSATION_MODE_CAPABILITY = "realtimeConversationMode";

export interface RunRealtimeStartPayload {
  runId: string;
  accountId: string;
  /** Identifies this attempt, so a late reply cannot stop a newer call. */
  connectionId: string;
  sdp: string;
  conversationSettings?: ConversationSettings;
}

export type RunRealtimeStopPayload = Pick<RunRealtimeStartPayload,
  "runId" | "accountId" | "connectionId"
>;

export type RunRealtimeUpdate =
  | { type: "started"; sessionId: string | null }
  | { type: "ending" }
  | { type: "sdp"; sdp: string }
  | { type: "transcript"; itemId: string; role: "user" | "assistant"; text: string; final: boolean; observedAtMs?: number; recovered?: true }
  | { type: "context"; eventId: string; content: string; announce: boolean }
  | { type: "error"; message: string }
  | { type: "closed"; reason: string | null }
;

export type RunRealtimeEvent = { runId: string; connectionId: string } & RunRealtimeUpdate;
