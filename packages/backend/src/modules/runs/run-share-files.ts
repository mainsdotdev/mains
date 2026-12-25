import { createCipheriv, randomBytes } from "node:crypto";
import {
  CONVERSATION_SHARE_MAX_BYTES,
  CONVERSATION_SHARE_MAX_FILES,
  CONVERSATION_SHARE_MAX_MEDIA_BYTES,
  CONVERSATION_SHARE_MAX_MEDIA_FILE_BYTES,
  CONVERSATION_SHARE_NONCE_BYTES,
  conversationShareMediaBinding,
  isConversationShareMediaType,
  type ConversationShareFileFormat,
  type ConversationShareFileOption,
  type ConversationShareFileSelection,
  type SharedConversationFile,
} from "@mains/contracts/conversation-share";
import { outputFileType, type RunOutput, type RunOutputChunk } from "@mains/contracts/run-outputs";
import { describeRunOutput, readRunOutputChunk } from "./run-output-files";
import type { RunArtifactResponse } from "./runs.dto";

export type ReadShareOutputs = (runId: string) => Promise<RunArtifactResponse[]>;

export function shareFileSelections(value: ConversationShareFileSelection[] | undefined): ConversationShareFileSelection[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > CONVERSATION_SHARE_MAX_FILES ||
      value.some((file) => !file || !Number.isSafeInteger(file.artifactId) || file.artifactId === 0 ||
        typeof file.version !== "string" || !/^[0-9a-f]{64}$/.test(file.version)) ||
      new Set(value.map((file) => file.artifactId)).size !== value.length) {
    throw new Error("Choose files from the conversation's share preview.");
  }
  return value;
}

function shareFormat(output: ReturnType<typeof outputFileType>): ConversationShareFileFormat | null {
  if (output.previewType === "markdown" || output.previewType === "text") return output.previewType;
  if (!isConversationShareMediaType(output.mimeType)) return null;
  return output.mimeType === "application/pdf" ? "pdf" : "image";
}

export async function listShareFiles(runId: string, outputs: RunArtifactResponse[], includeMedia = false): Promise<ConversationShareFileOption[]> {
  const byPath = new Map<string, RunArtifactResponse>();
  for (const output of outputs) {
    if (!output.path) continue;
    const format = shareFormat(outputFileType(output.path));
    if (format && (includeMedia || format === "markdown" || format === "text")) byPath.set(output.path, output);
  }
  const files: ConversationShareFileOption[] = [];
  for (const artifact of byPath.values()) {
    const output = await describeRunOutput(runId, artifact, false).catch(() => null);
    if (!output) continue;
    const format = shareFormat(output);
    if (!format) continue;
    const { artifactId, version, name, byteSize } = output;
    if (format === "pdf" || format === "image") {
      if (!includeMedia || byteSize === 0 || byteSize > CONVERSATION_SHARE_MAX_MEDIA_FILE_BYTES) continue;
    } else if (byteSize > CONVERSATION_SHARE_MAX_BYTES) continue;
    files.push({ artifactId, version, name, byteSize, format });
    if (files.length === CONVERSATION_SHARE_MAX_FILES) break;
  }
  return files;
}

async function readFileBytes(output: RunOutput, sourcePath: string): Promise<Buffer> {
  const data = Buffer.alloc(output.byteSize);
  let offset: number | null = 0;
  while (offset !== null) {
    const part: RunOutputChunk = await readRunOutputChunk(output, sourcePath, {
      runId: output.runId, artifactId: output.artifactId, version: output.version, offset,
    }, false).catch(() => { throw new Error("A selected file changed or could not be read. Review sharing to try again."); });
    Buffer.from(part.base64, "base64").copy(data, offset);
    offset = part.nextOffset;
  }
  return data;
}

export async function readShareFiles(input: {
  runId: string;
  shareId: string;
  expiresAt: number;
  key: Buffer;
  outputs: RunArtifactResponse[];
  selected: ConversationShareFileSelection[];
  messageIndices: ReadonlyMap<number, number>;
  byteBudget: number;
}): Promise<{ files: SharedConversationFile[]; media?: Buffer }> {
  const artifacts = new Map(input.outputs.map((row) => [row.id, row]));
  const files: SharedConversationFile[] = [];
  const mediaChunks: Buffer[] = [];
  let inlineRemaining = input.byteBudget;
  let mediaBytes = 0;
  let mediaOffset = 0;
  for (const selection of input.selected) {
    const artifact = artifacts.get(selection.artifactId);
    if (!artifact?.path) throw new Error("A selected file is no longer available. Review sharing to try again.");
    const output = await describeRunOutput(input.runId, artifact, false).catch(() => null);
    if (!output || output.version !== selection.version) {
      throw new Error("A selected file changed. Review sharing to try again.");
    }
    const format = shareFormat(output);
    if (!format) throw new Error("This file type cannot be shared with the conversation.");
    const anchor = artifact.metadata?.outputAnchor as { id?: number } | undefined;
    const messageIndex = anchor?.id === undefined ? undefined : input.messageIndices.get(anchor.id);
    const identity = { name: output.name, ...(messageIndex === undefined ? {} : { messageIndex }) };
    if (format === "markdown" || format === "text") {
      if (output.byteSize > inlineRemaining) throw new Error("The conversation and selected text files are too large for one link.");
      const data = await readFileBytes(output, artifact.path);
      try {
        files.push({ ...identity, format, text: new TextDecoder("utf-8", { fatal: true }).decode(data) });
      } catch {
        throw new Error("A selected file could not be read as UTF-8 text.");
      }
      inlineRemaining -= output.byteSize;
      continue;
    }
    if (!isConversationShareMediaType(output.mimeType)) throw new Error("This file type cannot be shared with the conversation.");
    if (output.byteSize === 0 || output.byteSize > CONVERSATION_SHARE_MAX_MEDIA_FILE_BYTES) {
      throw new Error("Each PDF or image must be between 1 byte and 25 MiB.");
    }
    mediaBytes += output.byteSize;
    if (mediaBytes > CONVERSATION_SHARE_MAX_MEDIA_BYTES) throw new Error("The selected PDFs and images exceed 50 MiB.");
    const data = await readFileBytes(output, artifact.path);
    const nonce = randomBytes(CONVERSATION_SHARE_NONCE_BYTES);
    const cipher = createCipheriv("aes-256-gcm", input.key, nonce);
    cipher.setAAD(conversationShareMediaBinding(input.shareId, input.expiresAt, mediaOffset));
    const body = cipher.update(data);
    const final = cipher.final();
    const tag = cipher.getAuthTag();
    files.push({ ...identity, format, mimeType: output.mimeType, offset: mediaOffset, byteSize: output.byteSize });
    mediaChunks.push(nonce, body, final, tag);
    mediaOffset += nonce.length + body.length + final.length + tag.length;
  }
  return { files, ...(mediaChunks.length ? { media: Buffer.concat(mediaChunks, mediaOffset) } : {}) };
}
