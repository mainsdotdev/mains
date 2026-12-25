import type { AssistantOverview } from "@mains/contracts/assistants";
import type { RunStatus } from "@mains/contracts/runs";

export type AssistantAvatarState = "idle" | "queued" | "thinking" | "replying" | "waiting" | "done" | "failed";

export function isAvatarWorking(state: AssistantAvatarState): boolean {
  return state === "queued" || state === "thinking" || state === "replying";
}

export const avatarDescription: Record<AssistantAvatarState, string | undefined> = {
  idle: undefined, queued: "Queued", thinking: "Thinking", replying: "Replying",
  waiting: "Waiting for your input", done: "Reply complete", failed: "Reply failed",
};

// A selected chat knows about streaming and questions. Other rows only have
// the overview, including tasks delegated to this Mate from other conversations.
export function overviewAvatarState(overview: AssistantOverview | undefined, id: string, live?: AssistantAvatarState): AssistantAvatarState {
  if (live && live !== "idle") return live;
  if (!overview) return "idle";
  const welcome = overview.welcomes?.find(w => w.assistantId === id);
  if (welcome?.state === "generating" || overview.assignments.some(t => t.toAssistantId === id && t.status === "running")) return "thinking";
  if (welcome?.state === "starting" || overview.assignments.some(t => t.toAssistantId === id && t.status === "queued")) return "queued";
  return overview.activeAssistantIds?.includes(id) ? "thinking" : "idle";
}

export function conversationAvatarState({ status, awaitingInput, streamingReply, observedRun }: {
  status: RunStatus;
  awaitingInput: boolean;
  streamingReply: boolean;
  observedRun: boolean;
}): AssistantAvatarState {
  if (awaitingInput) return "waiting";
  if (status === "queued") return "queued";
  if (status === "running") return streamingReply ? "replying" : "thinking";
  // Opening a finished conversation does not repeat its completion gesture.
  if (observedRun && status === "succeeded") return "done";
  if (observedRun && status === "failed") return "failed";
  return "idle";
}
