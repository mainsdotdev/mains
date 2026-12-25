import type { MainsToolContext } from "./mains-tools.core";
import { ReadChatSchema } from "./mains-tools.schemas";

export async function handleReadChat(input: unknown, ctx: MainsToolContext) {
  const args = ReadChatSchema.parse(input);
  if (!ctx.runId) throw new Error("Reading a chat requires an active conversation");
  const { runsService } = await import("../../runs");
  const page = await runsService.readMentionedChat(ctx.runId, args);
  return { content: [{ type: "text" as const, text: JSON.stringify(page) }] };
}
