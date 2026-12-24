import { createHash } from "node:crypto";
import { fromMarkdown } from "mdast-util-from-markdown";
import type { Node } from "mdast";
import {
  CONVERSATION_SHARE_MAX_BYTES,
  CONVERSATION_SHARE_MAX_MESSAGES,
  CONVERSATION_SHARE_MAX_TITLE_LENGTH,
  CONVERSATION_SHARE_VERSION,
  type SharedConversation,
} from "@mains/contracts/conversation-share";
import { getLocalBackendId } from "../../db/backend-identity";
import { assistantTaskInput } from "../assistants";
import { runShareRepo } from "./run-share.repo";

export function shareSource(runId: string, hiddenProviderId?: string) {
  if (typeof runId !== "string" || runId.length === 0 || runId.length > 160) throw new Error("Choose a conversation.");
  const source = runShareRepo.source(runId);
  if (!source || source.providerId === hiddenProviderId) throw new Error("Conversation not found.");
  if (source.ownerId !== getLocalBackendId()) throw new Error("Open the conversation on its source computer to share it.");
  return source;
}

function label(node: Node): string {
  if ("value" in node && typeof node.value === "string") return node.value;
  if ("children" in node && Array.isArray(node.children)) return node.children.map(label).join("");
  return "";
}

function shareText(text: string): string {
  const edits: { start: number; end: number; replacement: string }[] = [];
  function visit(node: Node) {
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (start != null && end != null) {
      if (node.type === "definition" || node.type === "html") {
        edits.push({ start, end, replacement: "" });
        return;
      }
      if ((node.type === "image" || node.type === "imageReference") && "alt" in node) {
        edits.push({ start, end, replacement: typeof node.alt === "string" ? node.alt : "" });
        return;
      }
      if (node.type === "linkReference" || (node.type === "link" && "url" in node &&
          typeof node.url === "string" && !/^https?:\/\//i.test(node.url))) {
        const name = label(node);
        const replacement = ("url" in node && node.url === name) || /^(?:[a-zA-Z]:[\\/]|[\\/~.]|[a-z][\w+.-]*:)/i.test(name)
          ? "[link]" : name;
        edits.push({ start, end, replacement });
        return;
      }
    }
    if ("children" in node && Array.isArray(node.children)) node.children.forEach(visit);
  }
  visit(fromMarkdown(text));
  let result = text;
  for (const { start, end, replacement } of edits.reverse()) {
    result = result.slice(0, start) + replacement + result.slice(end);
  }
  return result.trim();
}

export function readShareSnapshot(runId: string, hiddenProviderId?: string) {
  const source = shareSource(runId, hiddenProviderId);
  if (source.localOnly) throw new Error("This project is set to Local only.");
  const savedTitle = source.title?.trim();
  const title = Array.from(savedTitle || source.goal?.split("\n").find((line) => line.trim())?.trim() || "Untitled chat")
    .slice(0, CONVERSATION_SHARE_MAX_TITLE_LENGTH).join("");
  const publicTitle = savedTitle ? title.replace(/\s+/gu, " ") : undefined;
  const rows = runShareRepo.messages(runId);
  if (rows.length > CONVERSATION_SHARE_MAX_MESSAGES || rows.some((row) => row.content === null)) {
    throw new Error("This conversation is too large to share as a single link.");
  }
  const messages: SharedConversation["messages"] = [];
  const messageIndices = new Map<number, number>();
  for (const row of rows) {
    // Older task deliveries acquire their internal-prompt marker on read.
    if (row.kind === "user-prompt" && assistantTaskInput(runId, row.content,
      row.clientMessageId ? { clientUserMessageId: row.clientMessageId } : undefined)) continue;
    const text = shareText(row.content ?? "");
    if (!text) continue;
    messageIndices.set(row.id, messages.length);
    messages.push({ role: row.kind === "user-prompt" ? "user" : "assistant", text });
  }
  if (!messages.length) throw new Error("There are no saved text messages to share yet.");
  const conversation: SharedConversation = { version: CONVERSATION_SHARE_VERSION, title, messages };
  const data = Buffer.from(JSON.stringify(conversation));
  if (data.byteLength > CONVERSATION_SHARE_MAX_BYTES) throw new Error("This conversation is too large to share as a single link.");
  return { conversation, data, messageIndices, publicTitle, revision: createHash("sha256").update(data).digest("hex") };
}
