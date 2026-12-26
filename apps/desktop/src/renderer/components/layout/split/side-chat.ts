import { providerSupportsMode } from "@mains/contracts/modes";
import { isProviderId } from "@mains/contracts/provider-ids";
import { conversationSettingsFrom } from "@mains/contracts/run-settings";
import type { Run } from "@/features/workspace/types";
import type { OpenSplit } from "./context";

type Source = Pick<Run, "id" | "mode" | "workspaceId" | "spaceId" | "providerId" | "configSnapshot" |
  "model" | "sideChatParentId" | "isReplica" | "isArchived" | "assistantId">;

export function canStartSideChat(run: Source): run is Source & { workspaceId: string; spaceId: string } {
  return run.mode === "developer" && !!run.workspaceId && !!run.spaceId && !run.isArchived && !run.isReplica &&
    !run.sideChatParentId && !run.assistantId && isProviderId(run.providerId) && providerSupportsMode(run.providerId, "chat");
}

export function openSideChat(open: OpenSplit, parent: Source, selection?: string) {
  if (!canStartSideChat(parent)) return;
  const saved = conversationSettingsFrom(parent.configSnapshot);
  const model = saved?.model || parent.model;
  open({ kind: "chat", id: crypto.randomUUID(), title: "Side chat", sideChatParentId: parent.id,
    spaceId: parent.spaceId, workspaceId: parent.workspaceId }, {
    selection,
    settings: model ? { model, config: { ...saved?.config, goalMode: false, planMode: false } } : undefined,
  });
}
