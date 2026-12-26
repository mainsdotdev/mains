/** Another chat the user added to a message with `@`. Its text is read later, never stored here. */
export interface ChatMention {
  runId: string;
  title: string;
  providerId: string;
}

/** A chat offered in the `@` menu. */
export interface MentionableChat extends ChatMention {
  /** Project, worktree or collection name. */
  context: string | null;
  updatedAt: number;
}

export interface MentionableChatsQuery {
  accountId: string;
  /** Matches the title, or the first request of an untitled chat. */
  query?: string;
  /** The chat being written in. It is left out, and its project comes first. */
  runId?: string;
  /** Project of a chat that does not exist yet. */
  workspacePath?: string;
  collectionId?: string;
  limit?: number;
}

/** A literal excerpt attached to a prompt. This grants no access to the source chat. */
export interface ChatSelection {
  id: string;
  text: string;
}

export function readChatSelections(value: unknown): ChatSelection[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    if (!entry || typeof entry !== "object") return [];
    const { id, text } = entry;
    return typeof id === "string" && id && typeof text === "string" && text.trim() ? [{ id, text }] : [];
  });
}

export const CHAT_MENTION_SOURCE = "chat_mention";
export const MAX_CHAT_MENTIONS = 3;
export const CHAT_MENTION_LIMIT_ERROR = `Mention up to ${MAX_CHAT_MENTIONS} chats in one message.`;

const CHAT_ID = /^[\w-]{1,150}$/;

export function chatMentionToken(runId: string): string {
  return `@chat-${runId}`;
}

export function readChatMentions(value: unknown): ChatMention[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    if (!entry || typeof entry !== "object") return [];
    const { runId, title, providerId } = entry as Partial<ChatMention>;
    if (typeof runId !== "string" || !CHAT_ID.test(runId) || typeof title !== "string" || !title.trim()) return [];
    return [{ runId, title, providerId: typeof providerId === "string" ? providerId : "" }];
  });
}
