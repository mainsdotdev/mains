import type { CodexAppServer } from "./codex-app-server.client";
import type { ThreadMetadataEntry } from "./codex-app-server-protocol/generated/v2/ThreadMetadataEntry";
import type { CodexAppServerResult } from "./codex-app-server-protocol/rpc";

// Cursors are opaque and local to a particular history or turn metadata scan.
function nextCursor(cursor: string | null, seen: Set<string>): string | null {
  if (cursor === null) return null;
  if (typeof cursor !== "string" || !cursor) throw new Error("Codex history returned an invalid pagination cursor");
  if (seen.has(cursor)) throw new Error("Codex history returned a repeated pagination cursor");
  seen.add(cursor);
  return cursor;
}

function hasSteer(entries: ThreadMetadataEntry[], turnId: string, clientId: string): boolean {
  return entries.some((entry) => {
    const { record } = entry;
    return entry.turnId === turnId &&
      (record.type === "steer" || record.type === "steerInlineImage") &&
      record.contentIndex === 0 && record.clientId === clientId;
  });
}

async function findSteerOnLaterPages(
  server: CodexAppServer,
  threadId: string,
  turnId: string,
  clientId: string,
  firstCursor: string,
): Promise<boolean> {
  const seen = new Set<string>();
  let cursor = nextCursor(firstCursor, seen);
  while (cursor) {
    const page: CodexAppServerResult<"thread/metadata/list"> = await server.sendRequest("thread/metadata/list", {
      threadId, turnId, cursor,
    });
    if (page.unavailableTurnIds.includes(turnId)) return false;
    if (hasSteer(page.data, turnId, clientId)) return true;
    cursor = nextCursor(page.nextCursor, seen);
  }
  return false;
}

async function findInputTurn(
  server: CodexAppServer,
  threadId: string,
  clientId: string,
  itemsView: "summary" | "full",
): Promise<string | undefined> {
  const cursors = new Set<string>();
  let cursor: string | null = null;
  do {
    const page: CodexAppServerResult<"thread/turns/list"> = await server.sendRequest("thread/turns/list", {
      threadId, limit: 50, sortDirection: "desc", itemsView, ...(cursor ? { cursor } : {}),
    });
    if (!Array.isArray(page.data)) throw new Error("Codex returned invalid turn history");
    // Check all evidence already on this page before requesting more metadata.
    for (const turn of page.data) {
      if (typeof turn.id !== "string" || !turn.id || !Array.isArray(turn.items) || turn.itemsView !== itemsView) {
        throw new Error("Codex returned incomplete turn history");
      }
      if (itemsView === "summary" && turn.status !== "completed") continue;
      if (turn.items.some((item) => item.type === "userMessage" && item.clientId === clientId)) return turn.id;
      if (itemsView === "summary" && turn.metadata && hasSteer(turn.metadata.data, turn.id, clientId)) return turn.id;
    }
    if (itemsView === "summary") {
      // A live turn can already contain a steer that has no saved metadata yet.
      if (page.data.some((turn) => turn.status === "inProgress")) return undefined;
      for (const turn of page.data) {
        if (turn.status !== "completed" || !turn.metadata?.nextCursor) continue;
        if (await findSteerOnLaterPages(server, threadId, turn.id, clientId, turn.metadata.nextCursor)) return turn.id;
      }
    }
    cursor = nextCursor(page.nextCursor, cursors);
  } while (cursor);
  return undefined;
}

export async function getCodexInputStatus(
  server: CodexAppServer,
  threadId: string,
  clientId: string,
  supportsSteerMetadata: boolean,
): Promise<{ accepted: boolean; turnId?: string }> {
  if (supportsSteerMetadata) {
    try {
      const turnId = await findInputTurn(server, threadId, clientId, "summary");
      if (turnId) return { accepted: true, turnId };
    } catch {
      // Summary and metadata reads are optional. A fresh full scan can still prove delivery.
    }
  }
  // Only an exhausted full scan proves absence. Let errors keep the delivery uncertain.
  const turnId = await findInputTurn(server, threadId, clientId, "full");
  return turnId ? { accepted: true, turnId } : { accepted: false };
}
