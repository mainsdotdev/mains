import { readFile } from "node:fs/promises";
import type { FileAttachment, WorkRunRequest } from "../../../../../shared/adapter.types";
import { appendPromptSections, attachmentPromptParts, formatContextSection } from "../adapter.shared";

export interface AcpImageBlock {
  type: "image";
  mimeType: string;
  data: string;
}

const GEMINI_IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/heic", "image/heif"]);
// Keep the inline JSON-RPC frame bounded. Larger and unsupported originals can
// still be read by the agent from the usual attachment references.
const INLINE_IMAGE_BYTE_BUDGET = 16 * 1024 * 1024;

export async function splitAcpImageAttachments(
  attachments: FileAttachment[] | undefined,
  acceptsImages: boolean,
  signal: AbortSignal,
): Promise<{ images: AcpImageBlock[]; files: FileAttachment[] }> {
  const images: AcpImageBlock[] = [];
  const files: FileAttachment[] = [];
  let remaining = INLINE_IMAGE_BYTE_BUDGET;
  for (const attachment of attachments ?? []) {
    const mimeType = attachment.mimeType.toLowerCase();
    if (!acceptsImages || attachment.type !== "image" || !GEMINI_IMAGE_TYPES.has(mimeType) || attachment.byteSize > remaining) {
      files.push(attachment);
      continue;
    }
    const bytes = await readFile(attachment.sourcePath, { signal });
    if (!bytes.length || bytes.length !== attachment.byteSize) throw new Error(`Image attachment "${attachment.name}" is missing or damaged.`);
    images.push({ type: "image", mimeType, data: bytes.toString("base64") });
    remaining -= bytes.length;
  }
  return { images, files };
}

export function buildAcpPrompt(
  base: string,
  extra: {
    extraInstructions?: string | null;
    cwd?: string;
    context?: WorkRunRequest["context"];
    contextIssues?: WorkRunRequest["contextIssues"];
    contextSignals?: WorkRunRequest["contextSignals"];
    contextFiles?: WorkRunRequest["contextFiles"];
    attachments?: WorkRunRequest["attachments"];
    runId: string;
  },
): string {
  const prefix = extra.extraInstructions
    ? `<mode_instructions>\n${extra.extraInstructions}\n</mode_instructions>\n\n`
    : "";
  const directory = extra.cwd ? `Working directory: ${extra.cwd}\n\n` : "";
  const context = extra.context && extra.context.length > 0
    ? `Context:\n${formatContextSection(extra.context)}\n\n---\n\n`
    : "";
  let prompt = `${prefix}${directory}${context}${base}`;
  prompt = appendPromptSections(prompt, {
    contextIssues: extra.contextIssues,
    contextSignals: extra.contextSignals,
    contextFiles: extra.contextFiles,
    runId: extra.runId,
  });
  if (extra.attachments && extra.attachments.length > 0) {
    const { savedPaths, inlineTexts } = attachmentPromptParts(extra.attachments);
    if (inlineTexts.length > 0) prompt = `${prompt}\n\n---\n\nAttached documents:\n${inlineTexts.join("\n\n")}`;
    if (savedPaths.length > 0) prompt = `${prompt}\n\n---\n\nAttached files:\n${savedPaths.map((file) => `- ${file}`).join("\n")}`;
  }
  return prompt;
}
