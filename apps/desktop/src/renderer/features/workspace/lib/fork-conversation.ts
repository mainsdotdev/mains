import type { BackendDescriptor } from "@mains/contracts/backend";
import { CHANNELS } from "@mains/contracts/channels";
import { IDLE_FORK_CAPABILITY } from "@mains/contracts/runs";
import { appApi, getTransport } from "@/lib/transport";
import { waitForConversationSettings } from "./conversation-settings-writer";

/** The header and response footer share the same message-free command. */
export async function forkConversation(sourceRunId: string, accountId: string, lastTurnId?: string,
  assertCurrent?: () => void): Promise<string> {
  const transport = getTransport();
  if (transport.kind === "ws") {
    const reply = await transport.invoke(CHANNELS.backend.describe);
    const descriptor = reply.success ? reply.data as BackendDescriptor | undefined : undefined;
    if (!descriptor?.capabilities?.includes(IDLE_FORK_CAPABILITY)) {
      throw new Error("Update Mains on the connected computer to fork without sending a message.");
    }
  }
  await waitForConversationSettings(transport, sourceRunId);
  assertCurrent?.();
  if (transport !== getTransport()) throw new Error("The connected computer changed.");
  const result = await appApi.runs.fork({ sourceRunId, accountId, ...(lastTurnId !== undefined ? { lastTurnId } : {}) });
  if (!result.success) throw new Error(result.error || "Failed to fork chat");
  if (transport !== getTransport()) throw new Error("The connected computer changed.");
  return result.data.runId;
}
