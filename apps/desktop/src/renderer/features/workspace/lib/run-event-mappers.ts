import { HTML_APP_ARTIFACT_SOURCE } from "@mains/contracts/html-apps";
import { WORKTREE_LOG_SOURCE, type WorktreeSummary } from "@mains/contracts/workspace-intake";
import { PROVIDER_IDS } from "@mains/contracts/provider-ids";
import type { RunEvent } from "../types";
import { previewParams } from "./parse-tool-content";

/** Older Codex sessions could save a raw preview after its transformed answer. */
export function omitCompletedCodexPreviews(events: RunEvent[], runId: string): RunEvent[] {
  const isRecoveredPreview = (event: RunEvent) => event.type === "artifact" &&
    event.metadata?.kind === "report" && event.metadata.source === "agent_message_streaming" &&
    event.metadata.streaming === false && event.metadata.interrupted === false;
  if (!events.some(isRecoveredPreview)) return events;

  const completedStreams = new Set(events.flatMap((event) =>
    event.type === "artifact" && event.metadata?.kind === "report" &&
    event.metadata.source === "agent_message" && typeof event.metadata.itemId === "string"
      ? [`codex-msg-${runId}-${event.metadata.itemId}`] : [],
  ));
  return events.filter((event) => {
    if (!isRecoveredPreview(event)) return true;
    const streamId = event.metadata?.streamId;
    if (typeof streamId !== "string") return true;
    // RunSession appends its UUID and message sequence to the provider id.
    const nativeId = streamId.replace(/-[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}-\d+$/i, "");
    return !completedStreams.has(nativeId);
  });
}

function parseMetadata(metadata: unknown): Record<string, unknown> | undefined {
  if (!metadata) return undefined;
  if (typeof metadata === "string") {
    try {
      return JSON.parse(metadata);
    } catch {
      return undefined;
    }
  }
  return metadata as Record<string, unknown>;
}

function parseRawInput(input: unknown): Record<string, unknown> | undefined {
  if (!input) return undefined;
  try {
    return typeof input === "string"
      ? JSON.parse(input)
      : (input as Record<string, unknown>);
  } catch {
    return undefined;
  }
}

interface MappableArtifact {
  id: number;
  runId: string;
  kind: string;
  path?: string | null;
  content?: string | null;
  contentHash?: string | null;
  metadata?: unknown;
  createdAt?: Date | string | number;
}

/** Convert a RunArtifact to a displayable RunEvent. Always returns an event (fallback on parse error). */
export function mapArtifactToEvent(artifact: MappableArtifact): RunEvent {
  try {
    const metadata = parseMetadata(artifact.metadata);
    const worktree = artifact.kind === "log" && metadata?.source === WORKTREE_LOG_SOURCE
      ? metadata.worktree as WorktreeSummary | undefined : undefined;
    const voiceStreamId = metadata?.voice === true && typeof metadata.streamId === "string" ? metadata.streamId : undefined;
    const voiceStartedAt = metadata?.voice === true && typeof metadata.voiceStartedAt === "number" && Number.isFinite(metadata.voiceStartedAt)
      ? metadata.voiceStartedAt : undefined;
    return {
      id: voiceStreamId ? `stream-${voiceStreamId}` : `artifact-${artifact.id}`,
      ...(typeof worktree?.workspaceId === "string" && typeof worktree.baseBranch === "string"
        && typeof worktree.includeChanges === "boolean"
        && (worktree.branch == null || typeof worktree.branch === "string")
        && (worktree.head == null || typeof worktree.head === "string")
        && (worktree.durationMs == null || Number.isFinite(worktree.durationMs)) && { worktree }),
      ...(voiceStreamId ? { voiceArtifactId: artifact.id } : {}),
      type: artifact.kind === "log" ? "log" : "artifact",
      content: artifact.content ?? artifact.path ?? JSON.stringify(artifact),
      timestamp: voiceStartedAt !== undefined ? new Date(voiceStartedAt)
        : artifact.createdAt ? new Date(artifact.createdAt) : new Date(),
      metadata: {
        ...metadata,
        kind: metadata?.source === "voice-coordinator" && metadata?.voiceTask ? "voice-task" : artifact.kind,
        ...(artifact.kind === "image" && artifact.contentHash
          ? { imageContentHash: artifact.contentHash }
          : {}),
      },
    };
  } catch {
    return {
      id: `artifact-${artifact.id}`,
      type: artifact.kind === "log" ? "log" : "artifact",
      content: artifact.content ?? artifact.path ?? String(artifact),
      timestamp: new Date(),
      metadata: { kind: artifact.kind },
    };
  }
}

/** Registered app cards follow their tool activity on a timestamp tie. */
function eventTieRank(e: RunEvent): number {
  if (e.type === "artifact" && e.metadata?.source === HTML_APP_ARTIFACT_SOURCE) return 2;
  const anchor = e.metadata?.outputAnchor as { source?: string } | undefined;
  if (anchor) return anchor.source === "tool" ? 1 : 0;
  return e.type === "tool_call" ? 1 : 0;
}

/** Numeric source-row id embedded in an event id (`"tool-42"` → 42) for stable
 *  within-type ordering when timestamps tie (second-grained `createdAt`). */
function eventNumericId(e: RunEvent): number {
  const anchor = e.metadata?.outputAnchor as { id?: number } | undefined;
  if (typeof anchor?.id === "number") return anchor.id;
  const dash = e.id.lastIndexOf("-");
  const n = dash >= 0 ? Number(e.id.slice(dash + 1)) : NaN;
  return Number.isFinite(n) ? n : 0;
}

/** Compare JSON-like payloads without allocating two full serialized copies. */
export function stableEqual(a: unknown, b: unknown, depth = 0): boolean {
  if (Object.is(a, b)) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object" || depth > 100) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length &&
      a.every((value, index) => stableEqual(value, b[index], depth + 1));
  }
  if (a instanceof Date || b instanceof Date) return a instanceof Date && b instanceof Date && a.getTime() === b.getTime();
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length && keys.every((key) =>
    Object.prototype.hasOwnProperty.call(right, key) && stableEqual(left[key], right[key], depth + 1));
}

/**
 * Value-equality of two run events, used to decide whether a freshly-mapped
 * delta is actually different from the event already in the list. Tool-call
 * metadata (`input` / `output`) can be decoded into new objects on every fetch,
 * so comparing those by reference would mark every re-fetched-but-
 * unchanged row as "changed" — defeating memoization. Object values are
 * compared structurally instead.
 */
export function eventsValueEqual(a: RunEvent, b: RunEvent): boolean {
  if (a === b) return true;
  if (a.id !== b.id || a.type !== b.type || a.content !== b.content || a.voiceArtifactId !== b.voiceArtifactId) return false;
  const am = (a.metadata ?? {}) as Record<string, unknown>;
  const bm = (b.metadata ?? {}) as Record<string, unknown>;
  const ak = Object.keys(am);
  if (ak.length !== Object.keys(bm).length) return false;
  for (const k of ak) {
    const av = am[k];
    const bv = bm[k];
    if (av === bv) continue; // primitives (status, toolName, string output) and identical refs
    if (av && bv && typeof av === "object" && typeof bv === "object") {
      if (!stableEqual(av, bv)) return false;
    } else {
      return false;
    }
  }
  return true;
}

/**
 * Merge incremental artifact + tool-call deltas into the existing event list.
 *
 * - Keyed by stable event id (artifact/tool row ids, or native voice stream ids): a delta replaces an
 *   existing event (tool-call status/output update) or appends a new one.
 * - A delta that is value-identical to the event already present keeps the
 *   existing object reference, so the downstream group reconcile + memoized rows
 *   can skip re-rendering.
 * - Returns the SAME `existing` array reference when no event actually changed —
 *   not only when there are zero deltas, but also when the `>=` tool cursor
 *   re-fetched the boundary second and every row came back identical. That keeps
 *   an idle poll a true no-op (no React state change) for tool-bearing runs.
 * - Result is timestamp-sorted with a deterministic tie-break, matching the
 *   prior full-fetch ordering.
 */
export function mergeRunEvents(
  existing: RunEvent[],
  artifactDeltas: readonly MappableArtifact[],
  toolCallDeltas: readonly MappableToolCall[],
): RunEvent[] {
  return mergeMappedRunEvents(existing, [
    ...artifactDeltas.map(mapArtifactToEvent),
    ...toolCallDeltas.map(mapToolCallToEvent).filter((event): event is RunEvent => event !== null),
  ]);
}

/** Reconcile an already mapped page without building its payloads a second time. */
export function mergeMappedRunEvents(existing: RunEvent[], incoming: readonly RunEvent[]): RunEvent[] {
  if (!incoming.length) return existing;
  const byId = new Map<string, RunEvent>();
  for (const e of existing) byId.set(e.id, e);

  let changed = false;
  const upsert = (ev: RunEvent) => {
    const prev = byId.get(ev.id);
    if (prev && eventsValueEqual(prev, ev)) return; // unchanged → keep prev reference
    byId.set(ev.id, ev);
    changed = true;
  };
  for (const event of incoming) upsert(event);
  // Re-fetched rows were all value-identical (e.g. a `>=` overlap on an idle
  // poll): nothing to render, so hand back the original reference.
  if (!changed) return existing;

  const merged = Array.from(byId.values());
  merged.sort((a, b) => {
    const dt = a.timestamp.getTime() - b.timestamp.getTime();
    if (dt !== 0) return dt;
    const dr = eventTieRank(a) - eventTieRank(b);
    if (dr !== 0) return dr;
    const idOrder = eventNumericId(a) - eventNumericId(b);
    if (idOrder) return idOrder;
    const derivedOrder = Number(!!a.metadata?.outputAnchor) - Number(!!b.metadata?.outputAnchor);
    return derivedOrder || a.id.localeCompare(b.id);
  });
  return merged;
}

/**
 * Structural superset of the two tool-call row representations this app has —
 * the transcript wire rows (`../types` ToolCall) and the redux tools-API rows.
 * Accepting the union shape here is what lets every consumer pass its own
 * rows without casting between the models.
 */
export interface MappableToolCall {
  id: number;
  runId?: string | null;
  providerId?: string | null;
  toolName: string;
  status: string;
  toolCallId?: string | null;
  parentToolCallId?: string | null;
  input?: unknown;
  output?: unknown;
  metadata?: Record<string, unknown> | string | null;
  createdAt?: unknown;
}

function antigravityToolDisplay(kind: unknown, input: Record<string, unknown> | undefined) {
  if (!input) return;
  if (kind === "execute" && typeof input.CommandLine === "string" && input.CommandLine.trim()) {
    return { toolName: "Bash", input: { ...input, command: input.CommandLine } };
  }
  // These tools use `Path`. Keep the display alias as `path` so separate
  // replacements in the same file aren't collapsed into a single snapshot diff.
  if (typeof input.Path !== "string" || !input.Path.trim()) return;
  const path = input.Path;
  if (kind === "read") return { toolName: "Read", input: { ...input, path } };
  if (kind !== "edit") return;
  if (typeof input.Content === "string") {
    return { toolName: "Write", input: { ...input, path, content: input.Content } };
  }

  const edits: unknown[] = Array.isArray(input.Edits) ? input.Edits : [input];
  if (!edits.length) return;
  const replacements = [];
  for (const edit of edits) {
    const { Target, Replacement } = (edit ?? {}) as Record<string, unknown>;
    if (typeof Target !== "string" || typeof Replacement !== "string") return;
    replacements.push({ before: Target, after: Replacement });
  }
  return { toolName: "Edit", input: { ...input, path, replacements } };
}

/** Convert a ToolCall to a displayable RunEvent. Returns null on parse error. */
export function mapToolCallToEvent(tc: MappableToolCall): RunEvent | null {
  try {
    const persistedMetadata = parseMetadata(tc.metadata);
    const rawInput = parseRawInput(tc.input);
    const display = tc.providerId === PROVIDER_IDS.antigravity ? antigravityToolDisplay(persistedMetadata?.kind, rawInput) : undefined;
    const toolName = display?.toolName ?? tc.toolName;
    const input = display?.input ?? rawInput;
    // Raw input/output have a single home. The content field is only a bounded
    // header preview, never a second serialized copy of the tool payload.
    const summary = previewParams(input);
    const content = `${toolName}: ${summary}`;

    return {
      id: `tool-${tc.id}`,
      type: "tool_call",
      content,
      timestamp: tc.createdAt ? new Date(tc.createdAt as string | number | Date) : new Date(),
      metadata: {
        ...persistedMetadata,
        runId: tc.runId ?? undefined,
        providerId: tc.providerId ?? undefined,
        status: tc.status,
        toolName,
        // Set from the row's column (present from insert), unlike the
        // persisted metadata's parentToolUseId which only lands on completion.
        // The transcript grouping keys on it to keep subagent children out.
        parentToolCallId: tc.parentToolCallId ?? undefined,
        input: input ?? (typeof tc.input === "string" ? tc.input : undefined),
        output: tc.output,
      },
    };
  } catch (err) {
    console.error("Error parsing tool call:", tc, err);
    // Degraded fallback instead of dropping the row. The incremental tool cursor
    // has already advanced past this row's `updatedAt`, so returning null would
    // make it permanently invisible (a `>=` fetch never re-selects it). Render
    // what we can trust; a later in-place update re-fetches and replaces this
    // with the full event. Only plain property reads here, so it cannot throw.
    return {
      id: `tool-${tc.id}`,
      type: "tool_call",
      content: `${tc.toolName ?? "tool"}`,
      timestamp: tc.createdAt ? new Date(tc.createdAt as string | number | Date) : new Date(),
      metadata: {
        ...parseMetadata(tc.metadata),
        runId: tc.runId ?? undefined,
        providerId: tc.providerId ?? undefined,
        status: tc.status,
        toolName: tc.toolName,
        parentToolCallId: tc.parentToolCallId ?? undefined,
      },
    };
  }
}
