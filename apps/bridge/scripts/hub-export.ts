import { execFile } from "node:child_process";
import { createWriteStream } from "node:fs";
import { mkdir, readFile, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { setTimeout as wait } from "node:timers/promises";
import { promisify } from "node:util";
import { backupErrorDetails } from "./automatic-backup-lib";
import { OperationsError, type OperationsTarget } from "./operations-lib";

const execute = promisify(execFile);
// A bookmark is exportable once Cloudflare has archived it (HTTP 409 until
// then). The account-wide limits are 2 concurrent exports and 10 starts/minute.
const retryDelays = [5_000, 10_000, 20_000, 40_000, 60_000, 60_000, 60_000];
const members = ["main.sqlite", "main.sqlite-wal", "BOOKMARK.txt", "INCOMPLETE.txt"];

/** One committed state of one hub, named by its native bookmark. */
export interface HubPoint { objectId: string; bookmark: string; capturedAt: string }
/** Opens a private local copy of the hub exactly at the point. The caller closes it. */
export type HubExport = (point: HubPoint, dir: string) => Promise<DatabaseSync>;

/** Cloudflare's point-in-time export of a SQLite Durable Object. It is rebuilt
 * from archived history: the hub is neither woken nor paused, and writes after
 * the bookmark cannot reach the copy. */
export function createHubExport(target: OperationsTarget, token: string, request: typeof fetch = fetch,
  sleep: (milliseconds: number) => Promise<unknown> = wait): HubExport {
  const root = `https://api.cloudflare.com/client/v4/accounts/${target.accountId}/workers/durable_objects/namespaces`;
  let namespace: string | undefined;

  async function call<T>(operation: string, url: string, timeout: number, read: (response: Response) => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      let retryAfter = 0;
      try {
        const response = await request(url, { headers: { Authorization: `Bearer ${token}` }, redirect: "error", signal: AbortSignal.timeout(timeout) });
        if (!response.ok) {
          // Keep provider bodies out of logs.
          await response.body?.cancel();
          retryAfter = Math.min(Number(response.headers.get("retry-after")) || 0, 120) * 1000;
          throw Object.assign(new Error("Cloudflare API request failed"), { status: response.status });
        }
        return await read(response);
      } catch (error) {
        if (error instanceof OperationsError) throw error;
        const status = (error as { status?: number }).status, { reason, retryable } = backupErrorDetails(error), delay = retryDelays[attempt];
        if (!(retryable || status === 409) || delay === undefined) {
          throw new OperationsError(`${operation} failed (${reason}, attempts=${attempt + 1})${status === 401 || status === 403 ? ". Check the token's account and Workers Scripts Edit permission" : ""}`);
        }
        const milliseconds = Math.max(delay, retryAfter);
        console.warn(`${operation} is not ready (${reason}). Retrying in ${milliseconds / 1000}s.`);
        await sleep(milliseconds);
      }
    }
  }

  async function namespaceId() {
    const listing = await call<any>("Hub namespace lookup", `${root}?per_page=1000`, 30_000, (response) => response.json());
    const matches = Array.isArray(listing?.result) ? listing.result.filter((entry: any) => entry?.script === target.worker && entry?.class === "AccountHub") : [];
    if (matches.length !== 1 || !/^[0-9a-f]{32}$/.test(matches[0].id)) throw new OperationsError(`Could not find ${target.worker}'s AccountHub namespace`);
    return matches[0].id as string;
  }

  return async ({ objectId, bookmark }, dir) => {
    namespace ??= await namespaceId();
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const archive = join(dir, "export.zip");
    const query = new URLSearchParams({ durable_object_id: objectId, bookmark });
    // Large hubs stream to the private runner disk. A retry starts a new file.
    await call("Hub export", `${root}/${namespace}/export?${query}`, 15 * 60_000, async (response) => {
      if (!response.body) throw new OperationsError("Hub export returned no data");
      await pipeline(Readable.fromWeb(response.body as any), createWriteStream(archive, { mode: 0o600 }));
    });
    return openHubExport(archive, bookmark, dir);
  };
}

/** Accept only a complete archive of the requested state. Every doubt fails the
 * job: SQLite itself would silently ignore a damaged tail of the WAL. */
export async function openHubExport(archive: string, bookmark: string, dir: string): Promise<DatabaseSync> {
  try {
    const names = (await execute("unzip", ["-Z1", archive])).stdout.split("\n").filter(Boolean);
    if (names.includes("INCOMPLETE.txt")) throw new OperationsError("Cloudflare marked the hub export incomplete");
    if (new Set(names).size !== names.length || names.some((name) => !members.includes(name)) || !names.includes("main.sqlite") || !names.includes("BOOKMARK.txt")) {
      throw new OperationsError("Unexpected hub export contents");
    }
    // Extraction also verifies every member's CRC.
    await execute("unzip", ["-q", archive, "-d", dir]);
    await rm(archive);
    if ((await readFile(join(dir, "BOOKMARK.txt"), "utf8")).trim() !== bookmark) throw new OperationsError("Hub export is not at the requested bookmark");
    const walBytes = names.includes("main.sqlite-wal") ? (await stat(join(dir, "main.sqlite-wal"))).size : 0;
    const database = new DatabaseSync(join(dir, "main.sqlite"));
    try {
      if (walBytes) {
        const pageSize = Number(database.prepare("PRAGMA page_size").get()?.page_size), frames = (walBytes - 32) / (pageSize + 24);
        const applied = database.prepare("PRAGMA wal_checkpoint(PASSIVE)").get();
        if (applied?.busy !== 0 || applied.log !== frames || applied.checkpointed !== frames) throw new OperationsError("Hub export has an unreadable write-ahead log");
      }
      if (database.prepare("PRAGMA integrity_check").get()?.integrity_check !== "ok") throw new OperationsError("Hub export failed its integrity check");
      return database;
    } catch (error) { database.close(); throw error; }
  } catch (error) {
    if (error instanceof OperationsError) throw error;
    if ((error as { syscall?: unknown }).syscall === "spawn unzip") throw new OperationsError("Hub export needs the unzip command");
    throw new OperationsError("Hub export is damaged");
  }
}
