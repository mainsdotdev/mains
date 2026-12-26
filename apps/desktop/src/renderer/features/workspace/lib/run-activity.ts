/// <reference lib="es2022.intl" />

import { isTerminalRunStatus } from "@mains/contracts/runs";
import { mcpProgressCallId, type TranscriptStream } from "@mains/contracts/transcript-stream";

type ActivityKind = "thinking" | "tool_progress" | "mcp_progress" | "sleep";
export interface RunActivityStream extends TranscriptStream {
  id: string;
  type: "artifact";
  kind: ActivityKind;
}

const EMPTY: readonly RunActivityStream[] = [];
const thoughtSentences = typeof Intl.Segmenter === "function" ? new Intl.Segmenter(undefined, { granularity: "sentence" }) : undefined;

/** Provider aliases are normalized before either surface reads live activity. */
export function runActivityKind(event: { kind: string; streamId?: string; metadata?: Record<string, unknown> }): ActivityKind | undefined {
  // Each MCP call owns its own status line, separate from the run's command preview.
  if (mcpProgressCallId(event)) return "mcp_progress";
  if (event.metadata?.voice || event.metadata?.isFromSubagent || event.metadata?.parentToolCallId) return undefined;
  if (event.kind === "thinking" || event.kind === "tool_progress" || event.kind === "sleep") return event.kind;
  const source = event.metadata?.source;
  if (source === "agent_thinking_streaming" || source === "agent_thought_streaming" ||
      /^(codex|claude|cursor)-think-/.test(event.streamId ?? "")) return "thinking";
  if (event.streamId?.startsWith("codex-cmd-")) return "tool_progress";
  return undefined;
}

/** Plain status text shared by the dock and transcript footer. */
export function plainActivityText(text: string): string {
  return text
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .replace(/\*(.+?)\*/g, "$1")
    .replace(/__(.+?)__/g, "$1")
    .replace(/_(.+?)_/g, "$1")
    .replace(/`(.+?)`/g, "$1")
    .replace(/^#+\s*/gm, "")
    .trim();
}

function latestAntigravityThought(content: string): string {
  const lineStart = Math.max(content.lastIndexOf("\n"), content.lastIndexOf("\r")) + 1;
  const line = plainActivityText(content.slice(lineStart));
  return thoughtSentences?.segment(line).containing(line.length - 1)?.segment.trim() ??
    line.split(/[.!?]+\s+(?=\S)|[。！？]+\s*(?=\S)/u).pop() ?? line;
}

/** Holds the current activity of each live run. */
export function createRunActivityStore() {
  let snapshot: ReadonlyMap<string, readonly RunActivityStream[]> = new Map();
  const listeners = new Set<() => void>();
  // Fence late chunks after completion; continuations re-open the run explicitly.
  const finished = new Set<string>();
  const notify = () => { for (const listener of listeners) listener(); };
  const clearRun = (runId: string) => {
    if (!snapshot.has(runId)) return;
    const next = new Map(snapshot);
    next.delete(runId);
    snapshot = next;
    notify();
  };
  return {
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    getSnapshot: () => snapshot,
    getRun: (runId: string | null) => runId ? snapshot.get(runId) ?? EMPTY : EMPTY,
    receive({ runId, ts, event }: { runId: string; ts: number; event: { kind: string; streamId?: string; content?: string; metadata?: Record<string, unknown> } }) {
      const kind = runActivityKind(event);
      if (!kind || !event.streamId || finished.has(runId)) return;
      const previous = snapshot.get(runId) ?? EMPTY;
      const matches = (stream: RunActivityStream) => stream.kind === kind &&
        (kind !== "mcp_progress" || stream.streamId === event.streamId);
      const existing = previous.find(matches);
      const content = event.content ?? "";
      const trimmed = content.trim();
      // An old stream's retirement must not erase its replacement.
      if (!trimmed && existing?.streamId !== event.streamId) return;
      const streams = previous.filter((stream) => !matches(stream));
      if (trimmed) streams.push({
        id: `stream-${event.streamId}`, type: "artifact", kind,
        // Antigravity sends cumulative snapshots of a thought.
        content: kind === "thinking" && event.streamId.startsWith("antigravity-") ? latestAntigravityThought(trimmed) : content,
        metadata: event.metadata, streamId: event.streamId,
        timestamp: existing?.streamId === event.streamId ? existing.timestamp : ts,
      });
      const next = new Map(snapshot);
      if (streams.length) next.set(runId, streams); else next.delete(runId);
      snapshot = next;
      notify();
    },
    finish(runId: string) {
      finished.add(runId);
      if (finished.size > 512) finished.delete(finished.values().next().value!);
      clearRun(runId);
    },
    statusChanged(runId: string, status: string) {
      if (isTerminalRunStatus(status)) this.finish(runId);
      else if (status === "running" || status === "queued") {
        finished.delete(runId);
        clearRun(runId);
      }
    },
    reset() { finished.clear(); snapshot = new Map(); notify(); },
  };
}

export const runActivityStore = createRunActivityStore();
