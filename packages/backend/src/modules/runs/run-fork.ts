import type { RunTurnResponse } from "./runs.dto";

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
}

/**
 * The provider owns the context. Keep an independent display snapshot of
 * just the conversation, with no execution, tool, usage or delivery records.
 * Artifact ids are insertion ordered. Timestamps alone cannot distinguish
 * adjacent turns completed in the same second.
 */
export function forkHistory(
  rows: Message[], turns: RunTurnResponse[], lastTurnId?: string,
): ForkHistory {
  const byId = new Map(turns.map((turn) => [turn.id, turn]));
  const byNativeId = new Map<string, RunTurnResponse>();
  for (const turn of turns) {
    const nativeId = turn.metadata?.providerTurnId;
    if (turn.status === "completed" && typeof nativeId === "string") byNativeId.set(nativeId, turn);
  }
  const boundary = lastTurnId === undefined ? undefined : byNativeId.get(lastTurnId);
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
    const nativeId = inherited ? meta.forkTurnId : turn?.status === "completed" ? turn.metadata?.providerTurnId : undefined;
    if (lastTurnId !== undefined) {
      // Never include an unassigned or later message in a bounded fork.
      if (!inherited && (!turn || !boundary || turn.turnIndex > boundary.turnIndex)) continue;
      if (matched && nativeId !== lastTurnId) break;
      if (!prompt && nativeId === lastTurnId && meta.messagePhase !== "commentary") matched = true;
    }
    const metadata: Record<string, unknown> = { forkHistory: true, source: prompt ? "user" : meta.source };
    if (typeof nativeId === "string" && nativeId) metadata.forkTurnId = nativeId;
    if (prompt) {
      if (meta.delivery === "steer") metadata.delivery = "steer";
      if (Array.isArray(meta.attachments)) {
        metadata.attachments = meta.attachments;
        for (const item of meta.attachments) {
          if (typeof item?.attachmentId === "string") attachmentIds.add(item.attachmentId);
        }
      }
    } else if (meta.messagePhase) metadata.messagePhase = meta.messagePhase;
    messages.push({ ...row, metadata });
  }
  if (lastTurnId !== undefined && !matched) {
    throw new Error("The selected reply is not a completed turn of this conversation.");
  }
  return { messages, attachmentIds, turns: lastTurnId === undefined ? turns :
    boundary ? turns.filter((turn) => turn.turnIndex <= boundary.turnIndex) : [] };
}
