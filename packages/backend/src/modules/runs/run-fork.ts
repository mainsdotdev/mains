import type { RunTurnResponse } from "./runs.dto";
import type { ClaudeForkReply } from "../../../shared/adapter.types";
import { isProviderId, PROVIDER_IDS, type ProviderId } from "@mains/contracts/provider-ids";
import { isClaudeForkReply } from "@mains/contracts/runs";
import { readChatMentions, type ChatMention } from "@mains/contracts/chat-mentions";

type Message = {
  kind: string;
  content: string | null;
  contentHash: string | null;
  createdAt: Date;
  metadata: Record<string, unknown> | null;
};

export interface ForkHistory {
  messages: Message[];
  attachmentIds: Set<string>;
  turns: RunTurnResponse[];
  claudeReply?: ClaudeForkReply;
}

export function forkMessageProviderId(metadata: Message["metadata"]): ProviderId | undefined {
  if (metadata?.forkHistory !== true) return undefined;
  if (isProviderId(metadata.forkProviderId)) return metadata.forkProviderId;
  return metadata.source === "assistant.message" ? PROVIDER_IDS.claude : undefined;
}

/** The fork can read the same mentioned chats, because it keeps the messages that mention them. */
export function forkedChatMentions(messages: Pick<Message, "metadata">[]): ChatMention[] {
  const mentions = messages.flatMap(({ metadata }) => readChatMentions(metadata?.chatMentions));
  return [...new Map(mentions.map((mention) => [mention.runId, mention])).values()];
}

/** Legacy prompts have no provider stamp. Recover it from their own saved reply. */
export function restoreLegacyForkProviders(messages: Pick<Message, "kind" | "metadata">[]): void {
  let replyProvider: ProviderId | undefined;
  for (let index = messages.length - 1; index >= 0; index--) {
    const { kind, metadata } = messages[index];
    if (metadata?.forkHistory !== true) {
      replyProvider = undefined;
      continue;
    }
    const providerId = forkMessageProviderId(metadata) ?? (kind === "user-prompt" ? replyProvider : undefined);
    if (providerId) metadata.forkProviderId = providerId;
    if (kind === "report") replyProvider = providerId;
    if (kind === "user-prompt" && metadata.delivery !== "steer") replyProvider = undefined;
  }
}

/**
 * The provider owns the context. Keep an independent display snapshot of
 * just the conversation, with no execution, tool, usage or delivery records.
 * Artifact ids are insertion ordered. Timestamps alone cannot distinguish
 * adjacent turns completed in the same second.
 */
export function forkHistory(
  rows: (Message & { id?: number })[], turns: RunTurnResponse[], sourceProviderId: string,
  lastTurnId?: string, lastMessageArtifactId?: number,
): ForkHistory {
  const byId = new Map(turns.map((turn) => [turn.id, turn]));
  const byNativeId = new Map<string, RunTurnResponse>();
  for (const turn of turns) {
    const nativeId = turn.metadata?.providerTurnId;
    if (!turn.metadata?.handoffProviderId && turn.status === "completed" && typeof nativeId === "string") byNativeId.set(nativeId, turn);
  }
  let boundary = lastTurnId === undefined ? undefined : byNativeId.get(lastTurnId);
  let claudeReply: ClaudeForkReply | undefined;
  if (lastMessageArtifactId !== undefined) {
    const index = rows.findIndex(row => row.id === lastMessageArtifactId);
    const target = rows[index];
    const meta = target?.metadata;
    boundary = typeof meta?.turnId === "number" ? byId.get(meta.turnId) : undefined;
    if (boundary?.metadata?.handoffProviderId || target?.kind !== "report" || !target.content?.trim() || !meta || !isClaudeForkReply(meta) ||
        (meta.forkHistory !== true && boundary?.status !== "completed")) {
      throw new Error("The selected message is not a completed Claude reply in this conversation.");
    }
    claudeReply = {
      messageId: meta.providerMessageId, text: target.content,
      ...(typeof meta.providerMessageUuid === "string" && { uuid: meta.providerMessageUuid }),
    };
    rows = rows.slice(0, index + 1);
  }
  restoreLegacyForkProviders(rows);
  const messages: Message[] = [];
  const attachmentIds = new Set<string>();
  let matched = false;
  for (const row of rows) {
    const meta = row.metadata ?? {};
    const prompt = row.kind === "user-prompt";
    if (meta.isFromSubagent || meta.parentToolCallId || meta.parentToolUseId || meta.voice === true || meta.streaming === true ||
        !prompt && (row.kind !== "report" || !["agent_message", "assistant.message"].includes(String(meta.source)))) continue;
    const inherited = meta.forkHistory === true;
    // A prompt restored after a lost delivery acknowledgement can have only
    // its provider ID. Look it up in this conversation's completed turns.
    const turn = typeof meta.turnId === "number" ? byId.get(meta.turnId) :
      prompt && typeof meta.providerTurnId === "string" ? byNativeId.get(meta.providerTurnId) : undefined;
    const nativeId = inherited ? meta.forkTurnId : turn?.status === "completed" && !turn.metadata?.handoffProviderId ? turn.metadata?.providerTurnId : undefined;
    if (claudeReply && !inherited && (!boundary || turn && turn.turnIndex > boundary.turnIndex)) continue;
    if (lastTurnId !== undefined) {
      // Never include an unassigned or later message in a bounded fork.
      if (!inherited && (!turn || !boundary || turn.turnIndex > boundary.turnIndex)) continue;
      if (matched && nativeId !== lastTurnId) break;
      if (!prompt && nativeId === lastTurnId && meta.messagePhase !== "commentary") matched = true;
    }
    const metadata: Record<string, unknown> = { forkHistory: true, source: prompt ? "user" : meta.source };
    const providerId = inherited ? forkMessageProviderId(meta) : turn?.metadata?.handoffProviderId ?? sourceProviderId;
    if (isProviderId(providerId)) metadata.forkProviderId = providerId;
    if (typeof nativeId === "string" && nativeId) metadata.forkTurnId = nativeId;
    if (prompt) {
      if (meta.delivery === "steer") metadata.delivery = "steer";
      if (Array.isArray(meta.chatMentions)) metadata.chatMentions = meta.chatMentions;
      if (Array.isArray(meta.attachments)) {
        metadata.attachments = meta.attachments;
        for (const item of meta.attachments) {
          if (typeof item?.attachmentId === "string") attachmentIds.add(item.attachmentId);
        }
      }
    } else {
      if (meta.messagePhase) metadata.messagePhase = meta.messagePhase;
      // Claude rewrites message UUIDs on a fork. The model's message id
      // survives and can be resolved again against the new session.
      if (!turn?.metadata?.handoffProviderId && (inherited || turn?.status === "completed") && isClaudeForkReply(meta)) {
        metadata.providerMessageId = meta.providerMessageId;
      }
    }
    const { id: _sourceId, ...message } = row;
    messages.push({ ...message, metadata });
  }
  if (lastTurnId !== undefined && !matched) {
    throw new Error("The selected reply is not a completed turn of this conversation.");
  }
  const includedTurns = lastTurnId === undefined && !claudeReply ? turns :
    boundary ? turns.filter((turn) => turn.turnIndex <= boundary.turnIndex) : [];
  return { messages, attachmentIds, turns: includedTurns, ...(claudeReply && { claudeReply }) };
}
