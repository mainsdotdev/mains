import type { BackendDescriptor } from "@mains/contracts/backend";
import { CHANNELS } from "@mains/contracts/channels";
import { CLAUDE_MESSAGE_FORK_CAPABILITY, IDLE_FORK_CAPABILITY } from "@mains/contracts/runs";
import { appApi, getTransport } from "@/lib/transport";
import { waitForConversationSettings } from "./conversation-settings-writer";

/** A Codex turn id or a persisted Claude reply. The header omits both. */
export type ForkTarget = string | { lastMessageArtifactId: number };

export async function forkConversation(sourceRunId: string, accountId: string, target?: ForkTarget,
  assertCurrent?: () => void): Promise<string> {
  const transport = getTransport();
  if (transport.kind === "ws") {
    const reply = await transport.invoke(CHANNELS.backend.describe);
    const descriptor = reply.success ? reply.data as BackendDescriptor | undefined : undefined;
    if (!descriptor?.capabilities?.includes(IDLE_FORK_CAPABILITY)) {
      throw new Error("Update Mains on the connected computer to fork without sending a message.");
    }
    if (typeof target === "object" && !descriptor.capabilities.includes(CLAUDE_MESSAGE_FORK_CAPABILITY)) {
      throw new Error("Update Mains on the connected computer to fork from a Claude reply.");
    }
  }
  await waitForConversationSettings(transport, sourceRunId);
  assertCurrent?.();
  if (transport !== getTransport()) throw new Error("The connected computer changed.");
  const result = await appApi.runs.fork({ sourceRunId, accountId,
    ...(typeof target === "string" ? { lastTurnId: target } : target) });
  if (!result.success) throw new Error(result.error || "Failed to fork chat");
  if (transport !== getTransport()) throw new Error("The connected computer changed.");
  return result.data.runId;
}
