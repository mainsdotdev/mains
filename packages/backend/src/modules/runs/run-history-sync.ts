import { hash, randomUUID } from "node:crypto";
import { serialize } from "node:v8";
import type { ReadRunHistoryPayload, RunHistoryCursor } from "@mains/contracts/runs";
import { compareHistoryCursors } from "@mains/contracts/run-history";
import type { IpcInvokeContext } from "../../ipc-kit/handler-registry";
import { mobileHistoryLimits } from "./run-history";
import type { RunHistoryPage } from "./runs.dto";

// A single desktop prompt can have unbounded tool activity. Large pages can
// still be read normally without occupying the entire sync cache.
const MAX_PAGE_ROWS = 4096;
const MAX_CACHED_ROWS = 16_384;
const MAX_PAGES = 32;
const BLOCK_ROWS = 32;

interface Fingerprints {
  blocks: string[];
  rows: Map<number, string>;
}

interface Snapshot {
  scope: string;
  count: number;
  artifacts: Fingerprints;
  toolCalls: Fingerprints;
  turns: Fingerprints;
}

function sameCursor(a?: RunHistoryCursor | null, b?: RunHistoryCursor | null) {
  return a && b ? compareHistoryCursors(a, b) === 0 : !a && !b;
}

// Include all projected fields, even in-place changes within one clock tick.
// Binary serialization preserves dates, undefined and image bytes.
function digest(value: unknown) {
  return hash("sha256", serialize(value), "base64");
}

function projectRows<T extends { id: number }>(rows: T[], previous?: Fingerprints) {
  const next: Fingerprints = { rows: new Map(), blocks: [] };
  const changed: T[] = [];
  for (let i = 0; i < rows.length; i += BLOCK_ROWS) {
    // Most activity updates only touch the tail. Reuse the individual hashes
    // of identical blocks, but still compare by id after inserts and moves.
    const block = rows.slice(i, i + BLOCK_ROWS);
    const signature = digest(block);
    const unchanged = previous?.blocks[next.blocks.length] === signature;
    next.blocks.push(signature);
    for (const row of block) {
      if (!Number.isSafeInteger(row.id) || next.rows.has(row.id)) return null;
      const prior = previous?.rows.get(row.id);
      const value = unchanged && prior ? prior : digest(row);
      next.rows.set(row.id, value);
      if (previous && value !== prior) changed.push(row);
    }
  }
  return { next, changed };
}

/** Lives with the IPC registration. Only row digests are retained, never
 * content, credentials or a second copy of a conversation. */
export function createHistorySync() {
  const pages = new Map<string, Snapshot>();
  let cachedRows = 0;
  function remove(token: string, snapshot: Snapshot) {
    pages.delete(token);
    cachedRows -= snapshot.count;
  }

  return (ctx: IpcInvokeContext, request: ReadRunHistoryPayload, page: RunHistoryPage): RunHistoryPage => {
    if (request.historySync?.version !== 1 || request.range ||
        (request.profile === "mobile" && !request.conversationWindow)) return page;
    const count = page.artifacts.length + page.toolCalls.length + page.turns.length;
    if (!count || count > MAX_PAGE_ROWS) return page;

    // Every WebSocket gets a fresh client id. Never diff across clients,
    // display profiles, navigation or a shifted prompt window.
    const key = (cursor: RunHistoryCursor | null) => cursor && [cursor.timestamp, cursor.source, cursor.id];
    const scope = JSON.stringify([ctx.clientId, ctx.deviceId, ctx.hiddenProviderId, request.runId,
      request.profile, !!request.conversationWindow, !!request.deferToolOutput, key(page.start), key(page.end)]);
    const base = request.historySync.base;
    const candidate = typeof base === "string" && base.length === 36 ? pages.get(base) : undefined;
    const previous = candidate?.scope === scope && request.direction === "refresh" &&
      sameCursor(request.cursor, page.start) && sameCursor(request.end, page.end) ? candidate : undefined;
    const artifacts = projectRows(page.artifacts, previous?.artifacts);
    const toolCalls = projectRows(page.toolCalls, previous?.toolCalls);
    const turns = projectRows(page.turns, previous?.turns);
    if (!artifacts || !toolCalls || !turns) return page;

    const token = randomUUID();
    let response: RunHistoryPage = { ...page, historySync: { version: 1, token } };
    if (base && previous) {
      if (artifacts.changed.length + toolCalls.changed.length + turns.changed.length < count) {
        response = {
          ...page, artifacts: artifacts.changed, toolCalls: toolCalls.changed, turns: turns.changed,
          historySync: { version: 1, token, base, order: {
            artifacts: [...artifacts.next.rows.keys()], toolCalls: [...toolCalls.next.rows.keys()], turns: [...turns.next.rows.keys()],
          } },
        };
      }
      remove(base, previous);
    }

    // The service already checked the full page. Sync metadata must also fit.
    if (request.profile === "mobile" && Buffer.byteLength(JSON.stringify(response)) > mobileHistoryLimits(request).bytes) return page;
    pages.set(token, { scope, count, artifacts: artifacts.next, toolCalls: toolCalls.next, turns: turns.next });
    cachedRows += count;
    while (pages.size > MAX_PAGES || cachedRows > MAX_CACHED_ROWS) {
      const [oldest, snapshot] = pages.entries().next().value!;
      remove(oldest, snapshot);
    }
    return response;
  };
}
