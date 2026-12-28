import { DEFAULT_RUN_HANDOFF_MESSAGE } from "@mains/contracts/run-handoff";
import { atlasPageMentionToken, readAtlasPageMentions } from "@mains/contracts/atlas";
import { chatMentionToken, readChatMentions } from "@mains/contracts/chat-mentions";
import { fileBasename } from "@/lib/file-path";
import type { FileNodeType } from "../types/file-explorer";
import type { RunEvent } from "../types";
import type { ContextItem, ContextSkill } from "./composer-context";
import { skillMentionToken } from "./composer-mention";

/** A message the user typed in this chat, ready to go back into the composer. */
export interface SentPrompt {
  /** Stays the same when the stored prompt replaces its optimistic copy. */
  id: string;
  text: string;
  /** Context behind the mention chips in the text. Attachments are not kept. */
  mentions: ContextItem[];
}

export type RecallDirection = "older" | "newer";

/** Prompts that were spoken, sent by Mains or another agent, or arrived shortened. */
const NOT_TYPED = [
  "voice", "voiceDelegation", "isFromSubagent", "parentToolCallId", "assistantTaskInput",
  "asyncQuestionReply", "isReview", "streaming", "mobileContentDeferred",
] as const;

function isTyped(event: RunEvent): boolean {
  const metadata = event.metadata;
  return event.type === "artifact" && metadata?.kind === "user-prompt" &&
    (metadata.source === undefined || metadata.source === "user") &&
    !NOT_TYPED.some((flag) => metadata[flag]);
}

function list<T>(value: unknown): T[] {
  return Array.isArray(value) ? value : [];
}

function sentMentions(text: string, metadata: Record<string, unknown>): ContextItem[] {
  const candidates: Array<{ token: string; item: ContextItem }> = [
    ...list<{ path: string; type?: FileNodeType }>(metadata.files).map(({ path, type = "file" }) => ({
      token: `@${path}`, item: { kind: "file" as const, name: fileBasename(path), fullPath: path, type },
    })),
    ...list<ContextSkill>(metadata.skills).map((skill) => ({
      token: skillMentionToken(skill), item: { ...skill, kind: "skill" as const },
    })),
    ...list<{ id: string; name: string; token: string }>(metadata.assistantMentions).map(({ id, name, token }) => ({
      token, item: { kind: "assistant" as const, id, assistantId: id, name, token },
    })),
    ...readAtlasPageMentions(metadata.atlasPageMentions).map((page) => ({
      token: atlasPageMentionToken(page.pageId), item: { kind: "atlas-page" as const, ...page },
    })),
    ...readChatMentions(metadata.chatMentions).map((chat) => ({
      token: chatMentionToken(chat.runId), item: { kind: "chat" as const, ...chat },
    })),
  ];
  return candidates.filter(({ token }) => text.includes(token)).map(({ item }) => item);
}

/** The chat's typed prompts, oldest first. A prompt repeated back to back counts once. */
export function collectSentPrompts(events: readonly RunEvent[]): SentPrompt[] {
  const prompts: SentPrompt[] = [];
  for (const event of events) {
    if (!isTyped(event)) continue;
    const sent = event.content?.trim();
    if (!sent || sent === DEFAULT_RUN_HANDOFF_MESSAGE) continue;
    const metadata = event.metadata ?? {};
    // Without the space, a prompt ending in a mention or command reopens its menu.
    const text = /(?:^|\s)[/@$]\S*$/.test(sent) ? `${sent} ` : sent;
    if (prompts.at(-1)?.text === text) prompts.pop();
    prompts.push({
      id: typeof metadata.clientPromptId === "string" ? metadata.clientPromptId : event.id,
      text,
      mentions: sentMentions(text, metadata),
    });
  }
  return prompts;
}

export function sameSentPrompts(a: readonly SentPrompt[], b: readonly SentPrompt[]): boolean {
  return a.length === b.length && a.every((prompt, i) => prompt.id === b[i].id && prompt.text === b[i].text);
}

/**
 * The prompt one step away from `currentId`, where null is the empty composer
 * after the newest prompt. Undefined means there is nothing in that direction.
 */
export function stepSentPrompt(
  prompts: readonly SentPrompt[], currentId: string | null, direction: RecallDirection,
): SentPrompt | null | undefined {
  const index = currentId === null ? prompts.length : prompts.findIndex((prompt) => prompt.id === currentId);
  if (index < 0) return undefined;
  if (direction === "older") return prompts[index - 1];
  return currentId === null ? undefined : prompts[index + 1] ?? null;
}
