import type { RunArtifactRow, ToolCallRow } from "@/db/schema";

import { parsePromptImages, type PromptImage } from "./prompt-images";
import { parsePromptDocuments, type PromptDocument } from "./prompt-documents";

import { promptFileFromPath, type PromptFile, type PromptSkill } from "./prompt-chips";
import { partitionSubagentCalls, type SessionSubagent } from "./subagents";
import { isDesktopOnlyOutput } from "./output-presentation";

export type { PromptImage } from "./prompt-images";

type FullContent = { runId: string; id: number; source: "artifact" };

/**
 * The phone's transcript layout — a port of the rules in the desktop's
 * `group-events.ts`: artifacts and tool calls interleaved by time, each
 * artifact classified by its `kind`, and a run of consecutive tool calls folded
 * into one block.
 *
 *  - "user-prompt"            → a prompt bubble
 *  - "thinking", subagent     → hidden (UI-only on desktop too)
 *  - "prompt_suggestion"      → not a row: the run screen offers the latest
 *                               ones as follow-up chips after the answer
 *  - "image"                  → an image; the pixels are fetched on demand
 *  - "document", "file"       → a file card, for selected outputs only
 *  - "visualization"          → a "See on desktop" card
 *  - kind "log" artifacts     → hidden unless they are errors
 *  - anything else            → an assistant message
 *
 * The fold is the phone's own call. The desktop can afford to list thirty tool
 * rows under a turn; here a stretch of them becomes a single "Worked for 24s"
 * line that opens, so scrolling a transcript means scrolling what was *said*.
 * Consecutive images fold the same way, into one gallery — as the desktop's
 * `groupEvents` merges them.
 */
export type TranscriptItem = (
  | {
      key: string;
      kind: "prompt";
      text: string;
      fullContent?: FullContent;
      at: number;
      /** Structured context the prompt carried — what its chips are drawn from. */
      skills: PromptSkill[];
      files: PromptFile[];
      /** Image attachments shown above the user's text bubble. */
      images: PromptImage[];
      documents?: PromptDocument[];
    }
  | { key: string; kind: "response"; text: string; at: number; streamId?: string; fullContent?: FullContent;
      forkTurnId?: string; forkableReply?: boolean }
  | { key: string; kind: "tools"; calls: ToolCallRow[]; at: number }
  | {
      key: string;
      kind: "subagents";
      runId: string;
      agents: SessionSubagent[];
      at: number;
    }
  | { key: string; kind: "images"; images: TranscriptImage[]; at: number }
  | { key: string; kind: "document"; runId: string; artifactId: number; name: string; byteSize?: number; desktopOnly?: boolean; at: number }
  | { key: string; kind: "note"; text: string; at: number; fullContent?: FullContent }
) & { turnId?: number };

/** One image an agent produced. The Mac holds the file; the phone asks for pixels by id. */
export interface TranscriptImage {
  artifactId: number;
  fileName: string;
  runId?: string;
}

/** Pre-fold shape: one entry per tool call or image, before consecutive ones merge. */
type FlatItem =
  | Exclude<TranscriptItem, { kind: "tools" } | { kind: "images" }>
  | { key: string; kind: "tool"; call: ToolCallRow; at: number; turnId?: number }
  | { key: string; kind: "image"; image: TranscriptImage; at: number; turnId?: number };

interface ArtifactMetadata {
  source?: unknown;
  forkHistory?: unknown;
  forkTurnId?: unknown;
  messagePhase?: unknown;
  streamId?: unknown;
  /** Set by the backend on a file its deliverable rules selected for this turn. */
  outputSelected?: unknown;
  title?: unknown;
  mimeType?: unknown;
  path?: unknown;
  byteSize?: unknown;
  turnId?: unknown;
  mobileContentDeferred?: unknown;
  level?: unknown;
  voice?: unknown;
  voiceStartedAt?: unknown;
  isFromSubagent?: unknown;
  parentToolUseId?: unknown;
  /** Present on a user prompt: the skills and files the composer attached. */
  skills?: unknown;
  files?: unknown;
  attachments?: unknown;
  /** Present on an image: the file's own name, for a caption. */
  fileName?: unknown;
}

function metadataOf(artifact: Pick<RunArtifactRow, "metadataJson">): ArtifactMetadata {
  if (!artifact.metadataJson) return {};
  try {
    const parsed: unknown = JSON.parse(artifact.metadataJson);
    return parsed && typeof parsed === "object" ? (parsed as ArtifactMetadata) : {};
  } catch {
    return {};
  }
}

function artifactItem(artifact: RunArtifactRow): FlatItem | null {
  const meta = metadataOf(artifact);
  const at = meta.voice === true && typeof meta.voiceStartedAt === "number" && Number.isFinite(meta.voiceStartedAt)
    ? Math.trunc(meta.voiceStartedAt) : artifact.createdAt.getTime();
  const key = `artifact-${artifact.id}`;
  const fullContent = meta.mobileContentDeferred && artifact.id > 0
    ? { runId: artifact.runId, id: artifact.id, source: "artifact" as const } : undefined;

  if (meta.isFromSubagent || typeof meta.parentToolUseId === "string") return null;

  // The `kind` *column* is the discriminator, not anything inside the metadata
  // blob. The desktop reads `metadata.kind` only because its event mapper
  // stamps `{ ...parseMetadata(row.metadata), kind: row.kind }` on the way out
  // — the column always wins there. The adapter writes the prompt as
  // `kind: "user-prompt"` with `metadata: { source: "user" }`, so keying off
  // the metadata here filed every prompt under "assistant message".
  switch (artifact.kind) {
    case "log": {
      const level = typeof meta.level === "string" ? meta.level : "";
      if (level !== "error" || !artifact.content) return null;
      return { key, kind: "note", text: artifact.content, at, ...(fullContent ? { fullContent } : {}) };
    }
    case "thinking":
    case "prompt_suggestion":
      return null;
    case "user-prompt": {
      const images = parsePromptImages(meta.attachments, artifact.runId);
      const documents = parsePromptDocuments(meta.attachments, artifact.runId);
      return artifact.content || images.length > 0 || documents.length > 0
        ? {
            key,
            kind: "prompt",
            text: artifact.content ?? "",
            ...(fullContent ? { fullContent } : {}),
            at,
            skills: promptSkills(meta),
            files: promptFiles(meta),
            images,
            documents,
          }
        : null;
    }
    case "image": {
      const fileName =
        typeof meta.fileName === "string" && meta.fileName
          ? meta.fileName
          : (artifact.path?.split("/").pop() ?? "image");
      return { key, kind: "image", image: { artifactId: artifact.id, fileName,
        ...(artifact.id < 0 ? { runId: artifact.runId } : {}) }, at };
    }
    case "visualization":
    case "document":
    case "file": {
      // The phone can download only selected outputs. A local conversation's
      // page carries no other files, but another computer's (a Bridge replica)
      // keeps its working copies and tool-written files: their cards would
      // only open onto "no longer available", so they stay out.
      if (artifact.kind !== "visualization" && meta.outputSelected !== true) return null;
      const reference = artifact.path ?? meta.path;
      if (typeof reference !== "string" && artifact.kind !== "visualization") return null;
      const name = artifact.kind === "visualization" && typeof meta.title === "string" && meta.title
        ? meta.title : typeof meta.fileName === "string" ? meta.fileName : typeof reference === "string" ? reference.split(/[\\/]/).pop() ?? "File" : "Interactive output";
      const desktopOnly = isDesktopOnlyOutput({ name: typeof reference === "string" ? reference : name, kind: artifact.kind,
        mimeType: typeof meta.mimeType === "string" ? meta.mimeType : undefined }) || isDesktopOnlyOutput({ name });
      return { key, kind: "document", runId: artifact.runId, artifactId: artifact.id,
        name, ...(desktopOnly ? { desktopOnly: true } : {}),
        ...(typeof meta.byteSize === "number" ? { byteSize: meta.byteSize } : {}), at };
    }
    default: {
      const text = artifact.content ?? artifact.path ?? "";
      const reply = artifact.kind === "report" && (meta.source === "agent_message" || meta.source === "assistant.message") &&
        meta.messagePhase !== "commentary" && !meta.voice;
      return text ? { key, kind: "response", text, at,
        ...(reply ? { forkableReply: true } : {}),
        ...(reply && meta.forkHistory && typeof meta.forkTurnId === "string" ? { forkTurnId: meta.forkTurnId } : {}),
        ...(typeof meta.streamId === "string" ? { streamId: meta.streamId } : {}), ...(fullContent ? { fullContent } : {}) } : null;
    }
  }
}

/** `metadata.skills` — the composer's own records, passed through unchanged. */
function promptSkills(meta: ArtifactMetadata): PromptSkill[] {
  if (!Array.isArray(meta.skills)) return [];
  return meta.skills.filter(
    (s): s is PromptSkill =>
      Boolean(s) && typeof s === "object" && typeof (s as PromptSkill).name === "string",
  );
}

/** `metadata.files` — `{ path }` records; the chip needs the basename too. */
function promptFiles(meta: ArtifactMetadata): PromptFile[] {
  if (!Array.isArray(meta.files)) return [];
  const out: PromptFile[] = [];
  for (const entry of meta.files) {
    if (!entry || typeof entry !== "object") continue;
    const path = (entry as { path?: unknown }).path;
    if (typeof path === "string" && path) out.push(promptFileFromPath(path));
  }
  return out;
}

export function buildTranscript(
  artifacts: RunArtifactRow[],
  calls: ToolCallRow[],
): TranscriptItem[] {
  const flat: FlatItem[] = [];
  for (const artifact of artifacts) {
    const item = artifactItem(artifact);
    const turnId = metadataOf(artifact).turnId;
    if (item) flat.push({ ...item, ...(typeof turnId === "number" ? { turnId } : {}) });
  }
  const subagentPartition = partitionSubagentCalls(calls);
  for (const call of subagentPartition.visibleCalls) {
    const turnId = metadataOf(call).turnId;
    flat.push({ key: `tool-${call.id}`, kind: "tool", call, at: call.createdAt.getTime(), ...(typeof turnId === "number" ? { turnId } : {}) });
  }
  if (
    subagentPartition.agents.length > 0 &&
    subagentPartition.firstAt !== null &&
    subagentPartition.firstId !== null
  ) {
    const first = calls.find((call) => call.id === subagentPartition.firstId);
    if (first) {
      flat.push({
        key: `subagents-${first.id}`,
        kind: "subagents",
        runId: first.runId,
        agents: subagentPartition.agents,
        at: subagentPartition.firstAt,
        ...(typeof metadataOf(first).turnId === "number" ? { turnId: metadataOf(first).turnId as number } : {}),
      });
    }
  }

  // Same tie-break as the desktop: on equal timestamps artifacts come before
  // tool calls, then by source-row id.
  flat.sort((a, b) => {
    if (a.at !== b.at) return a.at - b.at;
    const rank = (i: FlatItem) => (i.kind === "tool" ? 1 : 0);
    if (rank(a) !== rank(b)) return rank(a) - rank(b);
    return numericId(a.key) - numericId(b.key);
  });

  return foldRuns(flat);
}

/**
 * Consecutive tool calls become one block and consecutive images one gallery,
 * each keyed by the first of its kind in it.
 */
function foldRuns(flat: FlatItem[]): TranscriptItem[] {
  const items: TranscriptItem[] = [];
  let tools: Extract<TranscriptItem, { kind: "tools" }> | null = null;
  let images: Extract<TranscriptItem, { kind: "images" }> | null = null;

  for (const item of flat) {
    if (item.kind === "tool") {
      images = null;
      if (tools && tools.turnId === item.turnId) {
        tools.calls.push(item.call);
      } else {
        tools = { key: `tools-${item.call.id}`, kind: "tools", calls: [item.call], at: item.at, ...(item.turnId !== undefined ? { turnId: item.turnId } : {}) };
        items.push(tools);
      }
      continue;
    }
    if (item.kind === "image") {
      tools = null;
      if (images && images.turnId === item.turnId) {
        images.images.push(item.image);
      } else {
        images = { key: `images-${item.image.artifactId}`, kind: "images", images: [item.image], at: item.at, ...(item.turnId !== undefined ? { turnId: item.turnId } : {}) };
        items.push(images);
      }
      continue;
    }
    tools = null;
    images = null;
    items.push(item);
  }

  return items;
}

function numericId(key: string): number {
  const dash = key.lastIndexOf("-");
  const n = dash >= 0 ? Number(key.slice(dash + 1)) : NaN;
  return Number.isFinite(n) ? n : 0;
}
