import { CHAT_MENTION_SOURCE } from "@mains/contracts/chat-mentions";
import { providerSupportsMode } from "@mains/contracts/modes";
import { isProviderId } from "@mains/contracts/provider-ids";
import type { ConversationSettings } from "@mains/contracts/run-settings";
import { composeConfigSnapshot } from "../../../shared/mode-harness";
import { assertRecordAvailable, recordKey } from "../../runtime/record-lifecycle";
import type { RunResponse, StartRunContextItem, StartRunPayload } from "./runs.dto";
import { runsRepo } from "./runs.repo";

// Keep the Code workspace for display and cwd. Only the provider request uses
// the Chat harness, so no Space, main session or other draft changes mode.
export const sideChatTools = { mateApprovalMode: "never", mateMcpServers: [] } as const;

export function readOnlySettings(providerId: string, settings: ConversationSettings): ConversationSettings {
  return { ...settings, config: { ...settings.config, ...composeConfigSnapshot("chat", providerId) } };
}

export async function sideChatContext(payload: StartRunPayload, hiddenProviderId?: string): Promise<StartRunContextItem> {
  const id = payload.sideChatParentId;
  if (!id || typeof id !== "string" || !payload.workspaceId || payload.assistantId || payload.reservedRunId ||
      payload.collectionId || payload.atlasPageId || payload.atlasImage || payload.mode !== "developer") {
    throw new Error("Start a side chat from an existing Code conversation.");
  }
  if (!isProviderId(payload.providerId) || !providerSupportsMode(payload.providerId, "chat")) {
    throw new Error("Choose a provider with read-only chat support.");
  }
  // Read through the same bounded, account-scoped context as a chat mention.
  // Forking the provider session would require the running parent to be idle.
  const parent = await runsRepo.findRunById(id, hiddenProviderId);
  assertRecordAvailable(recordKey("run", id));
  if (!parent || parent.accountId !== payload.accountId || parent.workspaceId !== payload.workspaceId ||
      parent.mode !== "developer" || parent.isArchived || parent.isReplica || parent.assistantId ||
      parent.sideChatParentId || parent.providerId === hiddenProviderId) {
    throw new Error("Open the original chat in this workspace to start a side chat.");
  }
  return { kind: "note", metadata: { source: CHAT_MENTION_SOURCE, runId: id,
    title: parent.title?.trim() || "Main chat", providerId: parent.providerId } };
}

export function assertSideChatAvailable(run: RunResponse) {
  if (!run.sideChatParentId) return;
  assertRecordAvailable(recordKey("run", run.sideChatParentId));
  if (!run.workspaceId || run.mode !== "developer" || !isProviderId(run.providerId) || !providerSupportsMode(run.providerId, "chat")) {
    throw new Error("This side chat is unavailable.");
  }
}
