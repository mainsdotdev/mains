import { formatModelDisplayName } from "@/lib/model-display";
import type { RunEvent } from "../types";
import {
  CLAUDE_SPAWN_TOOLS,
  CODEX_COLLAB_TOOLS,
} from "./subagent-identity";
import { eventsValueEqual } from "./run-event-mappers";

export interface EventGroup {
  id: string;
  type: "tool_calls" | "mcp_app" | "info" | "response" | "prompt_suggestion" | "context_compaction" | "browser_activity" | "worktree";
  events: RunEvent[];
  startTime: Date;
  endTime: Date;
  isRunning?: boolean;
  browserActivityTitle?: string;
  /** The Mate question already displays this reply. Retain its input boundary for turn matching. */
  representedByQuestion?: boolean;
}

/** Tool events rendered as PlanDisplay — same name rules as `groupEvents` standalone plan groups. */
export function toolEventPlanName(event: { type: string; content: string }): string | null {
  if (event.type !== "tool_call") return null;
  const colonIdx = event.content.indexOf(":");
  return (colonIdx !== -1 ? event.content.substring(0, colonIdx).trim() : event.content).toLowerCase();
}

function isPlanToolEvent(event: { type: string; content: string }): boolean {
  const n = toolEventPlanName(event);
  return n === "plan" || n === "exitplanmode" || n === "create plan";
}

/**
 * Spawn tool calls (Codex collab variants, Claude's Agent/Task) are persisted
 * — the subagent panel anchors on the spawn rows — but not rendered in the
 * transcript: the panel is the canonical subagent surface, and showing every
 * spawn in both places duplicated it. The names come from the shared tool
 * vocabulary in subagent-identity.
 */
function isSubagentSpawnEvent(event: { type: string; content: string }): boolean {
  const n = toolEventPlanName(event);
  return n !== null && (CODEX_COLLAB_TOOLS.has(n) || CLAUDE_SPAWN_TOOLS.has(n));
}

/**
 * A subagent's own tool call — it belongs to the session panel's flow view,
 * not the chat. `parentToolCallId` identifies one from row insert;
 * `isFromSubagent` covers rows whose linkage only landed with the completion
 * metadata.
 */
function isSubagentChildEvent(event: RunEvent): boolean {
  const m = event.metadata as Record<string, unknown> | undefined;
  return !!(m?.parentToolCallId || m?.isFromSubagent);
}

/**
 * An MCP App is an interactive user-facing deliverable, even though its wire
 * event is a tool call. Keep it out of execution-detail groups so it remains
 * visible and interactive when ordinary tool activity is collapsed or hidden.
 */
function isMcpAppEvent(event: RunEvent): boolean {
  return event.type === "tool_call" && !!event.metadata?.mcpApp;
}

function isImageViewToolEvent(event: RunEvent): boolean {
  return event.type === "tool_call" && event.metadata?.codexItemType === "imageView";
}

/** Older Codex runs persisted imageView as an internal log plus a generic image
 * artifact. Recover the tool call at display time so reopening those runs also
 * shows the inspection step rather than a full-size PDF page preview. */
function restoreLegacyImageViews(events: RunEvent[]): RunEvent[] {
  const legacyPrefix = "[codex:item:imageView] ";
  const restored = new Map<string, RunEvent>();
  const viewedPaths = new Set<string>();

  for (const event of events) {
    if (isImageViewToolEvent(event)) {
      const input = event.metadata?.input;
      const imagePath = input && typeof input === "object"
        ? (input as Record<string, unknown>).path
        : undefined;
      if (typeof imagePath === "string") viewedPaths.add(imagePath);
      continue;
    }
    if (event.type !== "log" || !event.content.startsWith(legacyPrefix)) continue;
    try {
      const item = JSON.parse(event.content.slice(legacyPrefix.length)) as Record<string, unknown>;
      if (item.type !== "imageView" || typeof item.path !== "string" || !item.path) continue;
      const input = { path: item.path };
      viewedPaths.add(item.path);
      restored.set(event.id, {
        id: `image-view-${event.id}`,
        type: "tool_call",
        content: `ImageView: ${JSON.stringify(input)}`,
        timestamp: event.timestamp,
        metadata: {
          ...event.metadata,
          status: "done",
          toolName: "ImageView",
          toolCallId: item.id,
          codexItemType: "imageView",
          input,
        },
      });
    } catch {
      // Keep an unparseable diagnostic log as-is.
    }
  }

  if (restored.size === 0 && viewedPaths.size === 0) return events;
  return events.flatMap((event) => {
    const recovered = restored.get(event.id);
    if (recovered) return [recovered];
    if (
      event.type === "artifact" &&
      event.metadata?.kind === "image" &&
      event.metadata?.outputSelected !== true &&
      event.metadata?.source !== "codex_image_generation" &&
      viewedPaths.has(event.metadata?.path as string)
    ) return [];
    return [event];
  });
}

export function isPlanToolCallGroup(group: EventGroup): boolean {
  if (group.type !== "tool_calls") return false;
  return group.events.some((ev) => isPlanToolEvent(ev));
}

const BROWSER_COMPLETE_PREFIX = '::browser-complete{title="';

function readBrowserActivityTitle(content: string): string | undefined {
  const title = /^::browser-complete\{title="((?:[^"\\\r\n]|\\["\\])+)"\}$/.exec(content)?.[1];
  return title?.replace(/\\(["\\])/g, "$1").trim() || undefined;
}

function hasComputerUse(events: RunEvent[]): boolean {
  return events.some((event) => toolEventPlanName(event)?.startsWith("mcp__cua_repl__"));
}

/** Codex can echo a review as a guardianWarning before or after completion.
 * The warning has no review ID. Match its exact turn-scoped status ID instead,
 * leaving standalone warnings and each native review row intact. */
function mirroredReviewWarningIds(events: RunEvent[]): Set<string> {
  const ids = new Set<string>();
  for (const { type, metadata } of events) {
    if (type !== "log" || metadata?.source !== "codex_runtime_status" || metadata.isFromSubagent) continue;
    const { statusId, phase, status, providerTurnId, riskLevel, userAuthorization, rationale } = metadata;
    if (typeof statusId !== "string" || !statusId.startsWith("review:") || phase !== "complete") continue;
    if (status !== "approved" && status !== "denied") continue;
    if (typeof providerTurnId !== "string" || typeof riskLevel !== "string" ||
        typeof userAuthorization !== "string" || typeof rationale !== "string") continue;
    const message = `Automatic approval review ${status} (risk: ${riskLevel}, authorization: ${userAuthorization}): ${rationale}`;
    ids.add(`${providerTurnId}:warning:guardianWarning:${message}`);
  }
  return ids;
}

/** Claude's first notice has no structured retry ID, only the original model's
 * display name. Use the structured fallback for the final wording. */
function claudeRetryNotice(event: RunEvent) {
  const meta = event.metadata;
  if (meta?.source === "informational" && meta.level === "info") {
    const model = /^(.+?)['’]s safeguards stopped the response above · continuing once with that noted$/.exec(event.content)?.[1];
    if (model) return { model, event };
  }
  if (meta?.source !== "model_refusal_fallback") return;
  const model = typeof meta.originalModel === "string" ? formatModelDisplayName(meta.originalModel, "claude") : "Claude";
  const next = typeof meta.fallbackModel === "string" ? formatModelDisplayName(meta.fallbackModel, "claude") : "another model";
  return { model, event: { ...event, metadata: { ...meta, level: "info" },
    content: `${model}'s safeguards stopped the response. Continuing with ${next}.` } };
}

export function groupEvents(events: RunEvent[], providerId?: string): EventGroup[] {
  const groups: EventGroup[] = [];
  let worktreeLog: RunEvent | undefined;
  const compactionGroups = new Map<string, EventGroup>();
  const runtimeStatusGroups = new Map<string, EventGroup>();
  let mirroredWarnings: Set<string> | undefined;
  let pendingClaudeRetry: { model: string; group: EventGroup } | undefined;
  let currentToolGroup: RunEvent[] = [];
  let lastBrowserToolGroup: EventGroup | undefined;

  const flushToolGroup = () => {
    if (currentToolGroup.length > 0) {
      const group: EventGroup = {
        id: `tools-${currentToolGroup[0].id}`,
        type: "tool_calls",
        events: [...currentToolGroup],
        startTime: currentToolGroup[0].timestamp,
        endTime: currentToolGroup[currentToolGroup.length - 1].timestamp,
      };
      groups.push(group);
      if (providerId === "codex" && hasComputerUse(group.events)) lastBrowserToolGroup = group;
      currentToolGroup = [];
    }
  };

  for (const event of restoreLegacyImageViews(events)) {
    if (event.type === "status" || event.metadata?.kind === "user-prompt") pendingClaudeRetry = undefined;
    if (event.worktree) {
      if (event.type === "log") {
        worktreeLog = event;
        continue;
      }
      // The saved log may arrive before the provider echoes the prompt.
      worktreeLog ??= { id: event.id, type: "log", timestamp: event.timestamp, content: "", worktree: event.worktree };
    }
    if (event.type === "tool_call") {
      // Task cards represent successful coordinator operations. Keep failures
      // reachable, while normal connected tools retain their usual transcript.
      if (typeof event.metadata?.toolName === "string" && event.metadata.toolName.startsWith("mcp__mains_voice__") &&
          event.metadata.status !== "error") continue;
      // Subagent machinery lives in the session panel, not the chat: spawn
      // calls (Codex collab variants and Claude's Agent/Task) and the
      // sub-agents' own tool calls are dropped here without flushing, so the
      // surrounding accordion doesn't split around them.
      if (isSubagentSpawnEvent(event) || isSubagentChildEvent(event)) {
        continue;
      }
      // Adjacent tools from different work turns must not share an accordion.
      if (
        currentToolGroup.length > 0 &&
        currentToolGroup[0].metadata?.voiceWorkId !== event.metadata?.voiceWorkId
      ) flushToolGroup();
      // Plan/ExitPlanMode tool calls render standalone, never inside a group
      if (isPlanToolEvent(event)) {
        flushToolGroup();
        groups.push({
          id: `plan-${event.id}`,
          type: "tool_calls",
          events: [event],
          startTime: event.timestamp,
          endTime: event.timestamp,
        });
      } else if (isMcpAppEvent(event)) {
        flushToolGroup();
        groups.push({
          id: `mcp-app-${event.id}`,
          type: "mcp_app",
          events: [event],
          startTime: event.timestamp,
          endTime: event.timestamp,
        });
      } else {
        currentToolGroup.push(event);
      }
    } else if (event.type === "artifact") {
      // The common backend output set still includes this file for Atlas and
      // the shelf; Markdown already renders its image in the transcript.
      if (event.metadata?.inlineInReport === true) continue;
      // A subagent's messages belong to its detail tab, not the parent chat.
      // Skipped before the flush so they don't split a tool accordion either.
      if (event.metadata?.isFromSubagent) {
        continue;
      }
      // Live status belongs to the activity line, not a chat bubble or a
      // boundary between otherwise adjacent tool calls.
      if (event.metadata?.kind === "thinking" || event.metadata?.kind === "tool_progress") {
        continue;
      }
      if (providerId === "codex" && event.metadata?.kind === "report") {
        const { source, messagePhase } = event.metadata;
        const content = event.content.trimEnd();
        // Wait for the standalone commentary item before changing the tool heading.
        if (source === "agent_message_streaming" && !/[\r\n]/.test(content) && (
          content.startsWith(BROWSER_COMPLETE_PREFIX) ||
          (content.startsWith(":") && BROWSER_COMPLETE_PREFIX.startsWith(content) &&
            (lastBrowserToolGroup || hasComputerUse(currentToolGroup)))
        )) continue;

        const title = source === "agent_message" && messagePhase === "commentary"
          ? readBrowserActivityTitle(content) : undefined;
        if (title) {
          flushToolGroup();
          if (lastBrowserToolGroup) {
            lastBrowserToolGroup.browserActivityTitle = title;
            lastBrowserToolGroup = undefined;
          } else {
            groups.push({
              id: `browser-activity-${event.id}`,
              type: "browser_activity",
              events: [event],
              startTime: event.timestamp,
              endTime: event.timestamp,
              browserActivityTitle: title,
            });
          }
          continue;
        }
      }
      flushToolGroup();
      const isUserPrompt = event.metadata?.kind === "user-prompt";
      if (isUserPrompt) lastBrowserToolGroup = undefined;
      const isPromptSuggestion = event.metadata?.kind === "prompt_suggestion";
      const isImage = event.metadata?.kind === "image";

      if (isImage) {
        // Merge consecutive image artifacts into one group so multiple
        // generated images share a selectable gallery.
        const lastGroup = groups[groups.length - 1];
        const lastIsImageGroup =
          lastGroup?.type === "response" &&
          lastGroup.events[0]?.type === "artifact" &&
          lastGroup.events[0]?.metadata?.kind === "image" &&
          lastGroup.events[0]?.metadata?.voiceWorkId === event.metadata?.voiceWorkId;
        if (lastIsImageGroup) {
          lastGroup.events.push(event);
          lastGroup.endTime = event.timestamp;
        } else {
          groups.push({
            id: `response-${event.id}`,
            type: "response",
            events: [event],
            startTime: event.timestamp,
            endTime: event.timestamp,
          });
        }
      } else if (isPromptSuggestion) {
        // Merge consecutive suggestions into one group
        const lastGroup = groups[groups.length - 1];
        if (lastGroup?.type === "prompt_suggestion") {
          lastGroup.events.push(event);
          lastGroup.endTime = event.timestamp;
        } else {
          groups.push({
            id: `suggestion-${event.id}`,
            type: "prompt_suggestion",
            events: [event],
            startTime: event.timestamp,
            endTime: event.timestamp,
          });
        }
      } else {
        // A persisted report replaces its live event. Keep the display group
        // mounted so that handoff does not discard the text reveal's buffer.
        const streamId = event.metadata?.kind === "report" ? event.metadata.streamId : undefined;
        const displayId = typeof streamId === "string" && streamId.length > 0
          ? `stream-${streamId}` : event.id;
        groups.push({
          id: `${isUserPrompt ? "user" : "response"}-${displayId}`,
          type: isUserPrompt ? "info" : "response",
          events: [event],
          startTime: event.timestamp,
          endTime: event.timestamp,
        });
      }
    } else if (event.type === "log") {
      if (event.metadata?.isFromSubagent) continue;
      if (event.metadata?.source === "codex_runtime_status" && typeof event.metadata.statusId === "string") {
        const { statusId, level, phase } = event.metadata;
        // Persisted log artifacts use "log" as their kind, but retain the hook status ID.
        if (statusId.startsWith("hook:") && level !== "warn" && level !== "error") continue;
        if (statusId.includes(":warning:guardianWarning:")) {
          mirroredWarnings ??= mirroredReviewWarningIds(events);
          if (mirroredWarnings.has(statusId)) continue;
        }
        flushToolGroup();
        const running = phase === "start";
        const existing = runtimeStatusGroups.get(statusId);
        if (existing) {
          if (!running || existing.isRunning || event.metadata.kind === "buffering" || event.metadata.kind === "verification") {
            existing.events = [event];
            existing.endTime = event.timestamp;
            existing.isRunning = running;
          }
          continue;
        }
        const group: EventGroup = { id: `codex-status-${statusId}`, type: "info", events: [event],
          startTime: event.timestamp, endTime: event.timestamp, isRunning: running };
        runtimeStatusGroups.set(statusId, group);
        groups.push(group);
        continue;
      }
      if (event.metadata?.source === "context_compaction") {
        flushToolGroup();
        const itemId = typeof event.metadata.itemId === "string" ? event.metadata.itemId : event.id;
        const running = event.metadata.phase === "start";
        const existing = compactionGroups.get(itemId);
        if (existing) {
          // Keep the start row's identity and position when completion arrives.
          if (!running) {
            existing.events = [event];
            existing.endTime = event.timestamp;
            existing.isRunning = false;
          }
          continue;
        }
        const group: EventGroup = {
          id: `compaction-${itemId}`,
          type: "context_compaction",
          events: [event],
          startTime: event.timestamp,
          endTime: event.timestamp,
          isRunning: running,
        };
        compactionGroups.set(itemId, group);
        groups.push(group);
        continue;
      }

      // Skip start/resume level logs (internal system messages)
      const level = event.metadata?.level as string | undefined;
      if (event.metadata?.source === "model_refusal_no_fallback") pendingClaudeRetry = undefined;
      if (level === "start" || level === "resume") {
        pendingClaudeRetry = undefined;
        continue;
      }

      // SDK user messages - show as special info group
      if (level === "sdk-user") {
        flushToolGroup();
        groups.push({
          id: `sdk-user-${event.id}`,
          type: "info",
          events: [event],
          startTime: event.timestamp,
          endTime: event.timestamp,
        });
        continue;
      }

      // Check if this is a system/info log we want to show.
      //
      // `warn` and `error` are shown on their level alone. The shape heuristic
      // below treats a leading "[" as internal chrome, which is also how every
      // provider tags the things a user most needs to hear — a rate limit, a
      // denied tool call, a model refusal — so judging those by prefix hid
      // exactly the wrong set.
      const content = event.content;
      const isImportant =
        level === "warn" ||
        level === "error" ||
        event.metadata?.source === "codex_auth_recovery" ||
        event.metadata?.source === "codex_model_rerouted" ||
        content.includes("Session initialized") ||
        content.includes("Starting") ||
        content.includes("Resuming") ||
        (!content.startsWith("[") && content.length < 200);

      if (isImportant) {
        const retry = claudeRetryNotice(event);
        // An SDK echo or tool may separate the two logs. Keep the first row's
        // position and consume only one matching pair in this turn.
        if (retry && pendingClaudeRetry?.model === retry.model) {
          const previous = pendingClaudeRetry.group;
          if (previous.events[0].metadata?.source !== event.metadata?.source) {
            if (event.metadata?.source === "model_refusal_fallback") previous.events = [retry.event];
            previous.endTime = event.timestamp;
            pendingClaudeRetry = undefined;
            continue;
          }
        }
        flushToolGroup();
        const group: EventGroup = {
          id: `info-${event.id}`,
          type: "info",
          events: [retry?.event ?? event],
          startTime: event.timestamp,
          endTime: event.timestamp,
        };
        if (retry) pendingClaudeRetry = { model: retry.model, group };
        groups.push(group);
      }
      // Skip non-important logs (they're internal)
    } else if (event.type === "status") {
      // Status events are important
      flushToolGroup();
      groups.push({
        id: `status-${event.id}`,
        type: "info",
        events: [event],
        startTime: event.timestamp,
        endTime: event.timestamp,
      });
    }
  }

  // Flush any remaining tool calls (and mark as running if at the end)
  if (currentToolGroup.length > 0) {
    groups.push({
      id: `tools-${currentToolGroup[0].id}`,
      type: "tool_calls",
      events: [...currentToolGroup],
      startTime: currentToolGroup[0].timestamp,
      endTime: currentToolGroup[currentToolGroup.length - 1].timestamp,
      isRunning: true, // Last group might still be running
    });
  }

  if (worktreeLog?.worktree) {
    const firstPrompt = groups.findIndex((group) => group.events[0]?.metadata?.kind === "user-prompt");
    groups.splice(firstPrompt + 1, 0, {
      id: `worktree-${worktreeLog.worktree.workspaceId}`, type: "worktree",
      events: [worktreeLog], startTime: worktreeLog.timestamp, endTime: worktreeLog.timestamp,
    });
  }
  return groups;
}

function eventGroupsEqual(a: EventGroup, b: EventGroup): boolean {
  if (a === b) return true;
  if (
    a.id !== b.id ||
    a.type !== b.type ||
    a.isRunning !== b.isRunning ||
    a.browserActivityTitle !== b.browserActivityTitle ||
    a.events.length !== b.events.length ||
    a.endTime.getTime() !== b.endTime.getTime()
  ) {
    return false;
  }
  for (let i = 0; i < a.events.length; i++) {
    // `eventsValueEqual` compares rebuilt object metadata by value, so a tool
    // event re-mapped from an unchanged row still reads equal (and the group is
    // reused) instead of forcing a spurious re-render.
    if (!eventsValueEqual(a.events[i], b.events[i])) return false;
  }
  return true;
}

/**
 * Structural sharing for grouped events. `groupEvents` rebuilds every group
 * object on each call, so a single streamed token would otherwise hand every
 * row a brand-new `group` prop and defeat `React.memo`. This reuses the prior
 * call's group objects (matched by stable `id`) wherever the content is
 * unchanged, so only the groups that actually changed get a fresh reference —
 * and the whole array reference is preserved when nothing changed at all.
 */
export function reconcileEventGroups(
  prev: EventGroup[] | null,
  next: EventGroup[],
): EventGroup[] {
  if (!prev || prev.length === 0) return next;
  const prevById = new Map<string, EventGroup>();
  for (const g of prev) prevById.set(g.id, g);

  let changed = prev.length !== next.length;
  const out: EventGroup[] = new Array(next.length);
  for (let i = 0; i < next.length; i++) {
    const g = next[i];
    const p = prevById.get(g.id);
    if (p && eventGroupsEqual(p, g)) {
      out[i] = p; // reuse the stable reference
      if (p !== prev[i]) changed = true; // same content but order shifted
    } else {
      out[i] = g;
      changed = true;
    }
  }
  return changed ? out : prev;
}
