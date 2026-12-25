import type { ReadRunHistoryPayload } from "@mains/contracts/runs";
import type { RunTurn } from "@/lib/redux/api";
import type { RunEvent } from "../types";
import { mapArtifactToEvent, mapToolCallToEvent, mergeMappedRunEvents, mergeRunEvents, stableEqual } from "./run-event-mappers";

type Page = Extract<Awaited<ReturnType<typeof window.api.runs.getHistory>>, { success: true }>["data"];

/** Keep one mapped window per retained run. Two voice rows can share a display
 * id, so a delta must address the original numeric ids before display merging. */
export interface MappedHistoryPage {
  token?: string;
  end: Page["end"];
  artifacts?: ReadonlyMap<number, RunEvent>;
  toolCalls?: ReadonlyMap<number, RunEvent | null>;
  turnsById?: ReadonlyMap<number, RunTurn>;
  events: RunEvent[];
  turns: RunTurn[];
}

/** The start comes directly from the last response. Pausing or resuming can
 * change the upper bound independently of that confirmed page. */
export function historySyncBase(request: ReadRunHistoryPayload, previous?: MappedHistoryPage) {
  return request.direction === "refresh" && previous?.token && stableEqual(request.end, previous.end)
    ? previous.token : undefined;
}

function mapTurn(turn: Page["turns"][number]): RunTurn {
  return {
    ...turn,
    startedAt: turn.startedAt == null ? null : new Date(turn.startedAt).getTime(),
    endedAt: turn.endedAt == null ? null : new Date(turn.endedAt).getTime(),
    createdAt: new Date(turn.createdAt).getTime(),
    changes: turn.changes ? { ...turn.changes,
      undoneAt: turn.changes.undoneAt == null ? null : new Date(turn.changes.undoneAt).getTime() } : null,
  };
}

function matchesOrder(rows: ReadonlyMap<number, unknown>, order: number[]) {
  if (rows.size !== order.length) return false;
  let i = 0;
  for (const id of rows.keys()) if (order[i++] !== id) return false;
  return true;
}

/** Reconstruct in server order without retaining raw payloads. A replacement
 * missing from the order or an id absent from both inputs invalidates the page. */
function mapRows<Row extends { id: number; runId: string | null }, Value>(
  rows: Row[], previous: ReadonlyMap<number, Value> | undefined,
  order: number[] | undefined, map: (row: Row) => Value, runId: string,
): ReadonlyMap<number, Value> | null {
  if (previous && order && !rows.length && matchesOrder(previous, order)) return previous;
  const replacements = new Map<number, Value>();
  for (const row of rows) {
    if (!row || !Number.isSafeInteger(row.id) || replacements.has(row.id) ||
        (row.runId != null && row.runId !== runId)) return null;
    const value = map(row);
    const old = previous?.get(row.id);
    replacements.set(row.id, old !== undefined && stableEqual(old, value) ? old : value);
  }
  if (!order) return replacements;
  const result = new Map<number, Value>();
  for (const id of order) {
    if (!Number.isSafeInteger(id) || result.has(id)) return null;
    const value = replacements.has(id) ? replacements.get(id) : previous?.get(id);
    if (value === undefined) return null;
    result.set(id, value);
    replacements.delete(id);
  }
  return replacements.size ? null : result;
}

function shareArray<T>(previous: T[] | undefined, next: T[]): T[] {
  return previous && previous.length === next.length && next.every((row, i) => row === previous[i])
    ? previous : next;
}

function shareLegacyRows<T extends { id: number | string }>(previous: T[] | undefined, next: T[]): T[] {
  if (!previous) return next;
  const byId = new Map(previous.map((row) => [row.id, row]));
  return shareArray(previous, next.map((row) => {
    const old = byId.get(row.id);
    return old && stableEqual(old, row) ? old : row;
  }));
}

/** Null asks the caller for a full read. No part of a failed merge is published. */
export function mapHistoryPage(
  page: Page, runId: string, previous?: MappedHistoryPage, base?: string,
): MappedHistoryPage | null {
  if (!Array.isArray(page?.artifacts) || !Array.isArray(page.toolCalls) || !Array.isArray(page.turns)) return null;
  const sync = page.historySync;
  if (sync === undefined) {
    // Older servers and projections with repeated source ids send full pages.
    // Merge by display identity as usual without retaining a delta index.
    return {
      end: page.end,
      events: shareLegacyRows(previous?.events, mergeRunEvents([], page.artifacts, page.toolCalls)),
      turns: shareLegacyRows(previous?.turns, page.turns.map(mapTurn)),
    };
  }
  if (sync?.version !== 1 || typeof sync.token !== "string" || !sync.token) return null;
  const order = sync.order;
  if (sync.base !== undefined || order !== undefined) {
    if (!base || sync.base !== base || previous?.token !== base ||
        !Array.isArray(order?.artifacts) || !Array.isArray(order.toolCalls) || !Array.isArray(order.turns)) return null;
  }
  const artifacts = mapRows(page.artifacts, previous?.artifacts, order?.artifacts, mapArtifactToEvent, runId);
  const toolCalls = mapRows(page.toolCalls, previous?.toolCalls, order?.toolCalls, mapToolCallToEvent, runId);
  const turnsById = mapRows(page.turns, previous?.turnsById, order?.turns, mapTurn, runId);
  if (!artifacts || !toolCalls || !turnsById) return null;
  const events = artifacts === previous?.artifacts && toolCalls === previous.toolCalls
    ? previous.events : shareArray(previous?.events, mergeMappedRunEvents([], [
      ...artifacts.values(),
      ...Array.from(toolCalls.values()).filter((event): event is RunEvent => event !== null),
    ]));
  const turns = turnsById === previous?.turnsById
    ? previous.turns : shareArray(previous?.turns, [...turnsById.values()]);
  return { token: sync.token, end: page.end, artifacts, toolCalls, turnsById, events, turns };
}
