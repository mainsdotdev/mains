// ─────────────────────────────────────────────────────────────
// Transcript row + session-bar planning
//
// Pure (React-free) layout logic for the run transcript, extracted from
// workspace-events.tsx so it is testable through its interface rather than
// only by rendering. Public layout functions:
//
//   • buildTurnRenderRows(groups) → flat voice conversation/tools and regular
//     text accordions (plan/media stay directly reachable).
//   • matchTurnsToGroups(groups, turns, …) → which group index each session
//     time bar attaches to.
//   • matchPromptTurns(groups, turns, …) → provider and change notice for
//     each user prompt.
//   • lastPromptSuggestionIndex(groups) → the latest follow-up that no user
//     message has consumed.
//
// Everything else here is an internal seam (used by the module + its tests).
// ─────────────────────────────────────────────────────────────

// Import from the pure source module, not the `tool-call-group.tsx` back-compat
// re-export — going through the component would pull the whole React/UI tree
// (and its browser-global-touching deps) into this React-free module.
import { isPlanToolCallGroup, type EventGroup } from "./group-events";
import { HTML_APP_ARTIFACT_SOURCE } from "@mains/contracts/html-apps";
import { isProviderId, type ProviderId } from "@mains/contracts/provider-ids";
import { isClaudeForkReply } from "@mains/contracts/runs";
import { documentDeliverableKey } from "./deliverable-identity";
import type { RunTurn } from "@/lib/redux/api";
import { voiceWorkTurnIdentity } from "./voice-transcript-view";

export interface SessionInfo {
  elapsed: number;
  responseContent: string;
  receivedAt?: Date;
  turn?: RunTurn;
  /** Verified native boundary for a completed Codex reply (including inherited history). */
  forkTurnId?: string;
  forkMessageArtifactId?: number;
}

function claudeReplyId(group: EventGroup, turnId?: number): number | undefined {
  if (group.type !== "response") return;
  for (let i = group.events.length - 1; i >= 0; i--) {
    const { id, metadata, content } = group.events[i];
    if (metadata?.kind !== "report" || !content.trim() || !isClaudeForkReply(metadata)) continue;
    if (turnId === undefined ? !metadata.forkHistory : metadata.turnId !== turnId) continue;
    const artifact = Number(/^artifact-(\d+)$/.exec(id)?.[1]);
    if (Number.isSafeInteger(artifact) && artifact > 0) return artifact;
  }
  return undefined;
}

export type TranscriptLayout = "turns" | "conversation";

/** Join `content` from every `response` group in [fromIdx, toIdx] (inclusive, clamped). */
function collectResponseContent(
  groups: EventGroup[],
  fromIdx: number,
  toIdx: number,
): string {
  const parts: string[] = [];
  const end = Math.min(toIdx, groups.length - 1);
  for (let j = fromIdx; j <= end; j++) {
    if (groups[j]?.type === "response") {
      for (const event of groups[j].events) {
        if (event.content) parts.push(event.content);
      }
    }
  }
  return parts.join("\n\n");
}

function lastResponseReceivedAt(groups: EventGroup[], fromIdx: number, toIdx: number): Date | undefined {
  for (let index = Math.min(toIdx, groups.length - 1); index >= fromIdx; index--) {
    if (groups[index]?.type === "response") return groups[index].endTime;
  }
  return undefined;
}

/**
 * Match backend turns to event group indices.
 * For each completed turn, find the last event group whose endTime falls
 * within that turn's time range, or the closest group before the next turn.
 * Then attach its footer to the last visible group in the rendered layout.
 */
export function matchTurnsToGroups(
  groups: EventGroup[],
  turns: RunTurn[],
  runStartedAt?: Date,
  isRunCompleted?: boolean,
  layout: TranscriptLayout = "turns",
): Map<number, SessionInfo> {
  const result = new Map<number, SessionInfo>();

  // Inherited messages precede this chat's own turns. Keep them readable
  // without attributing their text, duration or usage to the first new turn.
  if (groups[0]?.events[0]?.metadata?.forkHistory === true) {
    let offset = 0;
    let start = 0;
    while (groups[offset]?.events[0]?.metadata?.forkHistory === true) {
      const group = groups[offset];
      if (isTurnStartingPromptGroup(group)) start = offset;
      const next = groups[offset + 1];
      if (group.type === "response" && (!next || isTurnStartingPromptGroup(next) || !next.events[0]?.metadata?.forkHistory)) {
        const id = group.events[0]?.metadata?.forkTurnId;
        result.set(offset, { elapsed: 0, receivedAt: group.endTime,
          responseContent: collectResponseContent(groups, start, offset),
          forkMessageArtifactId: claudeReplyId(group),
          forkTurnId: typeof id === "string" && id.trim() ? id : undefined });
      }
      offset++;
    }
    const history = layout === "conversation" ? result : sessionBarsInRenderOrder(groups.slice(0, offset), result);
    if (offset < groups.length) {
      for (const [index, info] of matchTurnsToGroups(groups.slice(offset), turns, runStartedAt, isRunCompleted, layout)) {
        history.set(offset + index, info);
      }
    }
    return history;
  }

  if (turns.length === 0) {
    // Fallback: no turns from backend yet — compute from events like before
    const sessions = computeSessionTimesFromEvents(groups, runStartedAt, isRunCompleted);
    return layout === "conversation" ? sessions : sessionBarsInRenderOrder(groups, sessions);
  }

  // Provider turn ownership survives rounding of SQLite timestamps, failed
  // attempts before a reply, and partial pages that start mid-turn.
  const prompts = new Map<number, number>();
  const replies = new Map<number, number>();
  groups.forEach((group, index) => {
    const owner = group.events[0]?.metadata?.turnId;
    if (typeof owner === "number" && isTurnStartingPromptGroup(group)) prompts.set(owner, index);
    if (group.type !== "response") return;
    for (const { metadata } of group.events) {
      if (typeof metadata?.turnId === "number" && (metadata.source === "agent_message" || isClaudeForkReply(metadata)) &&
          metadata.messagePhase !== "commentary" && !metadata.streaming && !metadata.voice && !metadata.voiceWorkId) {
        replies.set(metadata.turnId, index);
      }
    }
  });

  // For each turn, find the group range and place the session bar
  let lastGroupIdx = 0;
  for (const turn of turns) {
    if (turn.status !== "completed") continue;
    const nativeId = turn.metadata?.providerTurnId;
    const forkTurnId = typeof nativeId === "string" && nativeId.trim() ? nativeId : undefined;
    const reply = replies.get(turn.id);
    const forkMessageArtifactId = reply === undefined ? undefined : claudeReplyId(groups[reply], turn.id);
    if (!forkTurnId && !forkMessageArtifactId && (!turn.elapsedMs || turn.elapsedMs <= 0)) continue;

    const workIndices = groups.flatMap((group, index) =>
      group.events.some((event) => event.metadata?.voiceWorkTurnId === turn.id) ? [index] : [],
    );
    if (voiceWorkTurnIdentity(turn) || workIndices.length) {
      const last = workIndices.at(-1);
      if (last !== undefined) {
        const workGroups = workIndices.map((index) => groups[index]);
        result.set(last, {
          elapsed: turn.elapsedMs ?? 0,
          responseContent: turn.responseContent || collectResponseContent(workGroups, 0, workGroups.length - 1),
          receivedAt: lastResponseReceivedAt(workGroups, 0, workGroups.length - 1),
          turn,
        });
        lastGroupIdx = Math.max(lastGroupIdx, last + 1);
      }
      continue;
    }

    if (reply !== undefined) lastGroupIdx = Math.max(lastGroupIdx, prompts.get(turn.id) ?? lastGroupIdx);

    // Find the best group index for this turn's end time
    const turnEndMs = turn.endedAt
      ? new Date(turn.endedAt).getTime()
      : null;

    let bestIdx = lastGroupIdx;
    if (turnEndMs) {
      // Timestamps from DB are in epoch seconds, but Date constructor handles both
      const endMs = turnEndMs < 1e12 ? turnEndMs * 1000 : turnEndMs;
      for (let i = lastGroupIdx; i < groups.length; i++) {
        // Adjacent turns can share the same SQLite timestamp. Never take
        // the next turn's answer as the target of this footer.
        const owner = groups[i].events[0]?.metadata?.turnId;
        if (typeof owner === "number" && owner !== turn.id && isTurnStartingPromptGroup(groups[i])) break;
        const groupEndMs = new Date(groups[i].endTime).getTime();
        if (groupEndMs <= endMs) {
          bestIdx = i;
        } else {
          break;
        }
      }
    } else {
      // No endedAt — find next user-prompt or use last group
      for (let i = lastGroupIdx + 1; i < groups.length; i++) {
        const isUserPrompt =
          groups[i].type === "info" &&
          groups[i].events[0]?.metadata?.kind === "user-prompt" &&
          groups[i].events[0]?.metadata?.delivery !== "steer";
        if (isUserPrompt) {
          bestIdx = i - 1;
          break;
        }
        bestIdx = i;
      }
    }

    // The response may have millisecond precision while endedAt only has seconds.
    if (reply !== undefined) bestIdx = Math.max(bestIdx, reply);

    // Skip if this group is a user-prompt itself
    const groupAtBest = groups[bestIdx];
    if (groupAtBest && isUserPromptGroup(groupAtBest)) {
      bestIdx--;
    }

    // An abandoned attempt — a continue that died before the provider emitted
    // anything — owns no groups: its end time falls before the next prompt, so
    // the step back above lands on the *previous* turn's last group. Placing it
    // there would overwrite that turn's bar with this turn's (tiny) elapsed
    // time. Nothing to attach it to, so it gets no bar and claims no groups.
    if (bestIdx < lastGroupIdx) continue;

    // Codex compacts only mid-turn, so its footer always follows a reply. A
    // turn that ends in a compaction (Claude's /compact) shows none either.
    if (endsInCompaction(groups, lastGroupIdx, bestIdx)) {
      lastGroupIdx = bestIdx + 1;
      continue;
    }

    // Voice conversation can continue between work turns. Copying a text
    // response must not collect that speech or another turn's hidden work.
    const normalGroups = groups.slice(lastGroupIdx, bestIdx + 1).filter((group) =>
      group.events.every((event) => event.metadata?.voice !== true && !event.metadata?.voiceWorkId),
    );
    result.set(bestIdx, {
      elapsed: turn.elapsedMs ?? 0,
      forkTurnId: reply !== undefined && reply >= lastGroupIdx ? forkTurnId : undefined,
      forkMessageArtifactId: reply !== undefined && reply >= lastGroupIdx ? forkMessageArtifactId : undefined,
      responseContent:
        turn.responseContent || collectResponseContent(normalGroups, 0, normalGroups.length - 1),
      receivedAt: lastResponseReceivedAt(normalGroups, 0, normalGroups.length - 1),
      turn,
    });

    lastGroupIdx = bestIdx + 1;
  }

  return layout === "conversation" ? result : sessionBarsInRenderOrder(groups, result);
}

/** A final-answer segment can render after a chronologically later artifact or
 * commentary. Keep changes/copy/fork below the whole visible turn, outside its
 * collapsed details, while retaining the original turn ownership and timing. */
function sessionBarsInRenderOrder(
  groups: EventGroup[],
  sessions: Map<number, SessionInfo>,
): Map<number, SessionInfo> {
  if (sessions.size === 0) return sessions;
  const visibleOrder = buildTurnRenderRows(groups).flatMap((row) => row.kind === "flat" ? row.indices : [
    ...row.messageBreakoutIndices, ...row.planBreakoutIndices, ...row.lastSegment,
  ]);
  const rank = new Map(visibleOrder.map((index, order) => [index, order]));
  const result = new Map<number, SessionInfo>();
  let start = 0;
  for (const [end, info] of [...sessions].sort(([a], [b]) => a - b)) {
    let anchor = end;
    let lastRank = -1;
    for (let index = start; index <= end; index++) {
      const order = rank.get(index);
      if (order !== undefined && order > lastRank && !isUserPromptGroup(groups[index]) && groups[index].type !== "prompt_suggestion") {
        anchor = index;
        lastRank = order;
      }
    }
    result.set(anchor, info);
    start = end + 1;
  }
  return result;
}

/**
 * Fallback: compute session times from events (for runs that don't have turns yet).
 */
function computeSessionTimesFromEvents(
  groups: EventGroup[],
  runStartedAt?: Date,
  isRunCompleted?: boolean,
): Map<number, SessionInfo> {
  const result = new Map<number, SessionInfo>();
  let turnStartMs: number | null = runStartedAt
    ? new Date(runStartedAt).getTime()
    : null;
  let turnStartIdx = 0;

  for (let i = 0; i < groups.length; i++) {
    const group = groups[i];
    const isUserPrompt = isTurnStartingPromptGroup(group);
    const isStatus =
      group.type === "info" && group.events[0]?.type === "status";

    if (isUserPrompt && turnStartMs !== null && i > 0) {
      const prevGroup = groups[i - 1];
      const prevIsPromptOrStatus =
        prevGroup.type === "info" &&
        (prevGroup.events[0]?.metadata?.kind === "user-prompt" ||
          prevGroup.events[0]?.type === "status");
      if (!prevIsPromptOrStatus && !endsInCompaction(groups, turnStartIdx, i - 1)) {
        const elapsed =
          new Date(prevGroup.endTime).getTime() - turnStartMs;
        if (elapsed > 0) {
          result.set(i - 1, {
            elapsed,
            responseContent: collectResponseContent(groups, turnStartIdx, i - 1),
            receivedAt: lastResponseReceivedAt(groups, turnStartIdx, i - 1),
          });
        }
      }
    }

    if (isUserPrompt || isStatus) {
      turnStartMs = new Date(group.startTime).getTime();
      turnStartIdx = i;
    }
  }

  if (isRunCompleted && turnStartMs !== null && groups.length > 0) {
    const lastIdx = groups.length - 1;
    const lastGroup = groups[lastIdx];
    const lastIsPromptOrStatus =
      lastGroup.type === "info" &&
      (lastGroup.events[0]?.metadata?.kind === "user-prompt" ||
        lastGroup.events[0]?.type === "status");
    if (!lastIsPromptOrStatus && !endsInCompaction(groups, turnStartIdx, lastIdx)) {
      const elapsed = new Date(lastGroup.endTime).getTime() - turnStartMs;
      if (elapsed > 0) {
        result.set(lastIdx, {
          elapsed,
          responseContent: collectResponseContent(groups, turnStartIdx, lastIdx),
          receivedAt: lastResponseReceivedAt(groups, turnStartIdx, lastIdx),
        });
      }
    }
  }

  return result;
}

/** The transcript never renders SDK user messages, such as the
 * `<local-command-stdout>Compacted …` echo Claude sends after /compact. */
function isHiddenSdkUserGroup(g: EventGroup): boolean {
  const event = g.events[0];
  return g.type === "info" && event?.type === "log" && event.metadata?.level === "sdk-user";
}

/** Whether the last group the reader sees in [from, to] is a compaction boundary. */
function endsInCompaction(groups: EventGroup[], from: number, to: number): boolean {
  for (let index = Math.min(to, groups.length - 1); index >= from; index--) {
    if (!isHiddenSdkUserGroup(groups[index])) return groups[index].type === "context_compaction";
  }
  return false;
}

function isTurnStartingPromptGroup(g: EventGroup): boolean {
  return isUserPromptGroup(g) && g.events[0]?.metadata?.delivery !== "steer";
}

export function isUserPromptGroup(g: EventGroup): boolean {
  return g.type === "info" && g.events[0]?.metadata?.kind === "user-prompt";
}

export function hasLatestAssistantReply(groups: EventGroup[]): boolean {
  for (let index = groups.length - 1; index >= 0; index--) {
    const group = groups[index];
    if (isUserPromptGroup(group)) return false;
    if (group.type === "response") return true;
  }
  return false;
}

/** Later assistant content does not consume an offered follow-up; a user message does. */
export function lastPromptSuggestionIndex(groups: EventGroup[]): number {
  for (let index = groups.length - 1; index >= 0; index--) {
    if (isUserPromptGroup(groups[index])) return -1;
    if (groups[index].type === "prompt_suggestion") return index;
  }
  return -1;
}

export interface ModelChangeMarker {
  fromModel: string;
  toModel: string;
  handoff?: { fromProviderId: ProviderId; toProviderId: ProviderId };
}

/**
 * A handoff freezes the original provider on every previous turn. Only the
 * latest session uses the run's current provider. Model names alone cannot
 * identify a handoff because different providers can serve the same model.
 */
export function matchPromptTurns(
  groups: EventGroup[],
  turns: RunTurn[],
  currentProviderId?: string,
) {
  const promptProviders = new Map<number, ProviderId>();
  const modelChanges = new Map<number, ModelChangeMarker>();
  const orderedTurns = [...turns].sort((a, b) => a.turnIndex - b.turnIndex);
  const indexById = new Map(orderedTurns.map((turn, index) => [turn.id, index]));
  let turnIndex = -1;
  groups.forEach((group, groupIndex) => {
    const metadata = group.events[0]?.metadata;
    if (!isUserPromptGroup(group)) return;
    if (metadata?.forkHistory === true) {
      if (isProviderId(metadata.forkProviderId)) promptProviders.set(groupIndex, metadata.forkProviderId);
      return;
    }
    const startsTurn = isTurnStartingPromptGroup(group);
    // A page may start mid-turn. Only legacy prompts need positional matching.
    if (typeof metadata?.turnId === "number") {
      const index = indexById.get(metadata.turnId);
      if (index === undefined) return;
      turnIndex = index;
    } else if (startsTurn || turnIndex < 0) {
      turnIndex++;
    }
    const to = orderedTurns[turnIndex];
    if (!to) return;
    const toProviderId = to.metadata?.handoffProviderId ?? currentProviderId;
    if (isProviderId(toProviderId)) promptProviders.set(groupIndex, toProviderId);

    // A steer shares its turn's bubble color without starting another handoff.
    if (!startsTurn) return;
    const from = orderedTurns[turnIndex - 1];
    if (to.turnIndex !== 0 && (!from || from.turnIndex + 1 !== to.turnIndex)) return;
    const fromModel = from?.model?.trim() ?? "";
    const toModel = to.model?.trim() ?? "";
    const fromProviderId = to.turnIndex === 0 ? to.metadata?.forkPredecessorProviderId : from?.metadata?.handoffProviderId;
    if (isProviderId(fromProviderId) && isProviderId(toProviderId) && fromProviderId !== toProviderId) {
      modelChanges.set(groupIndex, { fromModel, toModel, handoff: { fromProviderId, toProviderId } });
    } else if (fromModel && toModel && fromModel.toLowerCase() !== toModel.toLowerCase()) {
      modelChanges.set(groupIndex, { fromModel, toModel });
    }
  });

  return { promptProviders, modelChanges };
}

/** Total tool_call events in grouped UI ranges (collapsed accordion preview). */
function countToolCallsInRanges(groups: EventGroup[], ranges: number[][]): number {
  let n = 0;
  for (const range of ranges) {
    for (const i of range) {
      const g = groups[i];
      if (g?.type !== "tool_calls") continue;
      for (const ev of g.events) {
        if (ev.type === "tool_call") n++;
      }
    }
  }
  return n;
}

function formatAccordionToolSummary(total: number): string {
  if (total <= 0) return "";
  return total === 1 ? "1 tool call" : `${total} tool calls`;
}

/**
 * Within one agent turn (content after a user message until the next user message),
 * split into a non-response prefix and response segments. Follow-ups belong
 * after the visible answer, independent of which response segment arrived last.
 */
function partitionAgentTurn(
  groups: EventGroup[],
  turnStart: number,
  turnEnd: number,
): { prefix: number[]; segments: number[][]; suggestions: number[] } {
  const prefix: number[] = [];
  const segments: number[][] = [];
  const suggestions: number[] = [];
  let segment = prefix;
  for (let index = turnStart; index <= turnEnd; index++) {
    if (groups[index].type === "prompt_suggestion") {
      suggestions.push(index);
      continue;
    }
    if (groups[index].type === "response") {
      segment = [];
      segments.push(segment);
    }
    segment.push(index);
  }
  return { prefix, segments, suggestions };
}

export type TurnRenderRow = (
  | { kind: "flat"; indices: number[] }
  | {
      kind: "accordion";
      previousSegments: number[][];
      /** Plan tool groups — pulled out of `previousSegments` so they stay outside the collapsed bucket. */
      planBreakoutIndices: number[];
      /**
       * Groups whose output is the turn's deliverable — generated media and
       * the documents a turn produced. Kept visible rather than folded into
       * the collapsed bucket.
       */
      messageBreakoutIndices: number[];
      lastSegment: number[];
      previousMessageCount: number;
      previousToolSummary: string;
    }
) & {
  /** Follow-up chips rendered after the row's answer, outside its accordion. */
  suggestionIndices?: number[];
};

/**
 * Material the turn worked *with* rather than produced, tagged at the source
 * (see `isWorkingCopy` and the `viewed` gate in codex-event-mapper): a scratch
 * copy under a hidden build directory, or an image that already existed when
 * the run started and was only opened.
 *
 * It still reaches the transcript, so nothing is lost — it stays inside the
 * turn's collapsed bucket instead of claiming a place beside what the turn
 * actually produced.
 */
function isSupportingArtifact(event: EventGroup["events"][number]): boolean {
  if (event.type !== "artifact") return false;
  return event.metadata?.working === true || event.metadata?.viewed === true;
}

function documentArtifactKey(event: EventGroup["events"][number]): string | null {
  if (event.type !== "artifact" || event.metadata?.kind !== "document") {
    return null;
  }
  if (event.metadata.outputSelected === true && typeof event.metadata.path === "string") return event.metadata.path;
  const candidate =
    (typeof event.metadata.fileName === "string" && event.metadata.fileName) ||
    (typeof event.metadata.path === "string" && event.metadata.path) ||
    event.content;
  return candidate ? documentDeliverableKey(candidate) : null;
}

function latestDocumentGroups(
  groups: EventGroup[],
  turnStart: number,
  turnEnd: number,
): Map<string, number> {
  const latest = new Map<string, number>();
  for (let groupIndex = turnStart; groupIndex <= turnEnd; groupIndex++) {
    for (const event of groups[groupIndex]?.events ?? []) {
      // A supporting artifact must not claim the key: it is never broken out,
      // so letting a late scratch render win would take the real card down
      // with it and leave the turn showing no document at all.
      if (isSupportingArtifact(event)) continue;
      const key = documentArtifactKey(event);
      if (key) latest.set(key, groupIndex);
    }
  }
  return latest;
}

function groupHasMediaArtifact(
  group: EventGroup,
  groupIndex: number,
  latestDocumentGroup: ReadonlyMap<string, number>,
): boolean {
  return group.events.some((event) => {
    if (event.type !== "artifact") return false;
    if (isSupportingArtifact(event)) return false;
    if (event.metadata?.kind === "document") {
      const key = documentArtifactKey(event);
      return !key || latestDocumentGroup.get(key) === groupIndex;
    }
    return (
      event.metadata?.kind === "image" ||
      event.metadata?.kind === "image_generation" ||
      event.metadata?.kind === "visualization" ||
      event.metadata?.source === HTML_APP_ARTIFACT_SOURCE
    );
  });
}

/** Every group index appears once; final answers and follow-ups use presentation order. */
function buildRegularTurnRenderRows(groups: EventGroup[]): TurnRenderRow[] {
  const rows: TurnRenderRow[] = [];
  let idx = 0;
  while (idx < groups.length) {
    if (isUserPromptGroup(groups[idx])) {
      rows.push({ kind: "flat", indices: [idx] });
      idx++;
      continue;
    }
    const turnStart = idx;
    while (idx < groups.length && !isUserPromptGroup(groups[idx])) idx++;
    const turnEnd = idx - 1;
    if (turnStart > turnEnd) continue;

    const { prefix, segments, suggestions } = partitionAgentTurn(groups, turnStart, turnEnd);
    const appendRow = (row: TurnRenderRow) => rows.push(suggestions.length > 0
      ? { ...row, suggestionIndices: suggestions } : row);
    const latestDocumentGroup = latestDocumentGroups(
      groups,
      turnStart,
      turnEnd,
    );
    if (segments.length === 0) {
      if (prefix.length > 0) appendRow({ kind: "flat", indices: prefix });
      else rows.push({ kind: "flat", indices: suggestions });
      continue;
    }

    // Native final-answer evidence takes precedence over transport order. A
    // final reply can span multiple text blocks, followed by later commentary.
    const finalSegments = segments.filter((segment) => groups[segment[0]].events.some((event) =>
      event.type === "artifact" && event.metadata?.kind === "report" && event.metadata?.messagePhase === "final_answer",
    ));
    if (segments.length === 1 && finalSegments.length === 0) {
      appendRow({
        kind: "flat",
        indices: [...prefix, ...segments[0]!],
      });
      continue;
    }

    // Accordion only merges groups that start with `response`; tool blocks before the first
    // reply were emitted as separate "prefix" rows. Fold them into the first collapsed chunk.
    const visibleSegments = finalSegments.length > 0 ? finalSegments : [segments[segments.length - 1]!];
    const visibleSet = new Set(visibleSegments);
    const lastSegment = visibleSegments.flat();
    const prevRanges = segments.filter((segment) => !visibleSet.has(segment));
    if (prefix.length > 0) {
      if (prevRanges.length > 0) prevRanges[0] = [...prefix, ...prevRanges[0]!];
      else prevRanges.push(prefix);
    }

    // Plans and MCP Apps must stay out of the collapsed region so their
    // interactions remain reachable. Generated media/documents stay outside
    // for the same reason: these are turn deliverables, not execution detail.
    const planBreakout: number[] = [];
    const messageBreakout: number[] = [];
    for (const range of prevRanges) {
      for (const gIdx of range) {
        const g = groups[gIdx]!;
        if (isPlanToolCallGroup(g)) {
          planBreakout.push(gIdx);
        } else if (
          g.type === "mcp_app" ||
          groupHasMediaArtifact(g, gIdx, latestDocumentGroup)
        ) {
          messageBreakout.push(gIdx);
        }
      }
    }
    planBreakout.sort((a, b) => a - b);
    messageBreakout.sort((a, b) => a - b);
    const breakoutSet = new Set([...planBreakout, ...messageBreakout]);
    const filteredPrevRanges = prevRanges
      .map((range) => range.filter((gIdx) => !breakoutSet.has(gIdx)))
      .filter((range) => range.length > 0);

    if (filteredPrevRanges.length === 0) {
      appendRow({
        kind: "flat",
        indices: [
          ...messageBreakout,
          ...planBreakout,
          ...lastSegment,
        ],
      });
      continue;
    }

    const toolTotal = countToolCallsInRanges(groups, filteredPrevRanges);
    let visibleMessageCount = 0;
    for (const range of filteredPrevRanges) {
      for (const gIdx of range) {
        if (groups[gIdx]?.type === "response") visibleMessageCount++;
      }
    }
    appendRow({
      kind: "accordion",
      previousSegments: filteredPrevRanges,
      planBreakoutIndices: planBreakout,
      messageBreakoutIndices: messageBreakout,
      lastSegment,
      previousMessageCount: visibleMessageCount,
      previousToolSummary: formatAccordionToolSummary(toolTotal),
    });
  }
  return rows;
}

/** Async questions, compaction boundaries, speech and native voice tools stay in chronological chat flow. Typed turns
 * keep the existing layout; voice work never adds a separate work disclosure. */
export function buildTurnRenderRows(groups: EventGroup[], layout: TranscriptLayout = "turns"): TurnRenderRow[] {
  if (layout === "conversation") return groups.flatMap((group, index) => group.representedByQuestion ? [] : [{ kind: "flat", indices: [index] }]);
  const rows: TurnRenderRow[] = [];
  const flushRegular = (from: number, to: number) => {
    if (from >= to) return;
    for (const row of buildRegularTurnRenderRows(groups.slice(from, to))) {
      const offset = (indices: number[]) => indices.map((index) => index + from);
      const suggestionTail = row.suggestionIndices ? { suggestionIndices: offset(row.suggestionIndices) } : {};
      rows.push(row.kind === "flat" ? { ...row, ...suggestionTail, indices: offset(row.indices) } : {
        ...row,
        ...suggestionTail,
        previousSegments: row.previousSegments.map(offset),
        lastSegment: offset(row.lastSegment),
        planBreakoutIndices: offset(row.planBreakoutIndices),
        messageBreakoutIndices: offset(row.messageBreakoutIndices),
      });
    }
  };
  let regularStart = 0;
  for (let index = 0; index < groups.length; index++) {
    const group = groups[index];
    const metadata = group.events[0]?.metadata;
    const workId = typeof metadata?.voiceWorkId === "string" ? metadata.voiceWorkId : null;
    const speech = group.events.some((event) => event.metadata?.voice === true || event.metadata?.kind === "voice-task");
    const asyncQuestions = group.events.some((event) => event.metadata?.source === "codex_async_questions" || event.metadata?.source === "assistant_welcome" || event.metadata?.source === "assistant_assignment" || (event.metadata?.assistantTaskInput as { kind?: string } | undefined)?.kind === "request");
    if (group.type !== "context_compaction" && group.type !== "worktree" && !workId && !speech && !asyncQuestions) continue;
    flushRegular(regularStart, index);
    regularStart = index + 1;
    rows.push({ kind: "flat", indices: [index] });
  }
  flushRegular(regularStart, groups.length);
  return rows;
}
