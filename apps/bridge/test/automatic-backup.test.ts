import { signFixture } from "./record-signing.mjs";
import { execFile } from "node:child_process";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { copyFile, mkdtemp, readFile, rm, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { DatabaseSync } from "node:sqlite";
import { build } from "esbuild";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { afterEach, expect, it, vi } from "vitest";
import { backupFile, loadOperationsTarget, sha256 } from "../scripts/operations-lib";
import { backupKeyPair, backupLease, backupPublicKey, backupRoot, captureAccount, checkFreshness, downloadSnapshot, listObjects, pruneSnapshots, publishSnapshot, r2Request,
  seal, storeSealed, unseal, type AutomaticManifest, type SnapshotIndex } from "../scripts/automatic-backup-lib";
import { createHubExport, openHubExport } from "../scripts/hub-export";
import { createHubBackup, type HubPage, type HubSnapshot } from "../src/hub-backup";
import { runBackup, restoreLocal } from "../scripts/automatic-backup";

const execute = promisify(execFile), cleanup: (() => Promise<unknown>)[] = [];
afterEach(async () => { for (const dispose of cleanup.splice(0).reverse()) await dispose(); });
async function directory() { const path = await mkdtemp(join(tmpdir(), "bridge-auto-backup-")); cleanup.push(() => rm(path, { recursive: true, force: true })); return path; }
async function runtime() {
  const fixture = await build({ stdin: { contents: `
    import {AccountHub as Base, BridgeOperations} from './src/index';
    import {createHubStore} from './src/store';
    export {BridgeOperations};
    export class AccountHub extends Base {
      seed(records){return createHubStore(this.ctx.storage).push('A','account',records)}
      compact(){return this.store.compact()}
      futureSchema(){this.ctx.storage.sql.exec("CREATE TABLE future_schema(id TEXT)");return true}
      futureKv(){this.ctx.storage.kv.put('future-state','not-part-of-sql-export');return true}
      track(key,bytes,uploadId){
        this.ctx.storage.sql.exec('INSERT INTO quota_chunks VALUES(?,?,?,?)',key,bytes,uploadId?0:1,uploadId?Date.now()+600000:0);
        if(uploadId)this.ctx.storage.sql.exec('INSERT INTO blob_uploads VALUES(?,?,?)',key,key.split("/")[1],uploadId);
        return true;
      }
      state(){const sql=this.ctx.storage.sql;return {changes:sql.exec('SELECT total_changes() AS n').one().n,
        rows:sql.exec('SELECT * FROM streams').toArray(),deleted:sql.exec('SELECT * FROM deleted').toArray(),
        usage:sql.exec('SELECT * FROM record_usage').toArray()}}
    }
    export default {async fetch(request,env){const v=await request.json();const s=env.ACCOUNT_HUB.get(env.ACCOUNT_HUB.idFromName(v.account));return Response.json(await s[v.method](...(v.args??[])))}}
    `, resolveDir: process.cwd(), sourcefile: "backup-fixture.ts" }, bundle: true, write: false, format: "esm", platform: "browser", external: ["cloudflare:workers", "node:*"] });
  const recovery = await build({ entryPoints: ["src/local-recovery.ts"], bundle: true, write: false, format: "esm", platform: "browser", external: ["cloudflare:workers", "node:*"] });
  const persistence = await directory();
  const mf = new Miniflare(convertV4MiniflareOptions({ host: "127.0.0.1", port: 0, resourcePersistencePath: persistence, workers: [
    { name: "hub", modules: true, script: fixture.outputFiles[0].text, compatibilityDate: "2026-07-30", compatibilityFlags: ["nodejs_compat"],
      d1Databases: { AUTH_DB: "auto-backup-auth" }, r2Buckets: { BLOBS: "source-live", BLOB_ARCHIVE: "source-archive", BACKUPS: "backups" }, durableObjects: { ACCOUNT_HUB: { className: "AccountHub", useSQLite: true } } },
    { name: "operator", modules: true, compatibilityDate: "2026-07-30", serviceBindings: { OPS: { name: "hub", entrypoint: "BridgeOperations" } },
      script: `export default {async fetch(request,env){const v=await request.json();try{return Response.json(await env.OPS[v.method](...v.args))}catch{return new Response('Rejected',{status:400})}}}` },
    { name: "recovery", modules: true, script: recovery.outputFiles[0].text, compatibilityDate: "2026-07-30", compatibilityFlags: ["nodejs_compat"], durableObjects: { RESTORE: { className: "RecoveryHub", useSQLite: true } } },
  ] }));
  cleanup.push(() => mf.dispose()); await mf.ready;
  const db = await mf.getD1Database("AUTH_DB", "hub");
  await db.prepare("CREATE TABLE bridge_accounts(account_id TEXT PRIMARY KEY)").run();
  await db.prepare("INSERT INTO bridge_accounts VALUES('fixture')").run();
  const call = async (worker: string, value: object) => {
    const response = await (await mf.getWorker(worker)).fetch("http://local.test", { method: "POST", body: JSON.stringify(value) });
    if (!response.ok) throw new Error("Local RPC rejected"); return response.json() as Promise<any>;
  };
  // Local workerd has neither bookmarks nor the export API. Keep its real SQLite
  // files per checkpoint, and serve them in the documented archive format.
  const objectId = (await mf.getDurableObjectNamespace("ACCOUNT_HUB", "hub")).idFromName("fixture").toString(), archives = new Map<string, string>();
  const checkpoint = async () => {
    await call("hub", { account: "fixture", method: "state" });
    const bookmark = `${String(archives.size + 1).padStart(8, "0")}-00000000-00000000-${"a".repeat(32)}`, dir = await directory();
    for (const suffix of ["", "-wal"]) await copyFile(join(persistence, "do/hub-AccountHub", `${objectId}.sqlite${suffix}`), join(dir, `main.sqlite${suffix}`));
    archives.set(bookmark, await archive(dir, bookmark));
    return { bookmark, files: dir, objectId, capturedAt: new Date().toISOString() };
  };
  const target = await loadOperationsTarget("staging"), requests: URL[] = [];
  const request = async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input)); requests.push(url);
    expect(init).toMatchObject({ headers: { Authorization: "Bearer fixture-token" }, redirect: "error" });
    if (!url.pathname.endsWith("/export")) return Response.json({ success: true, result: [{ id: "f".repeat(32), script: "another-worker", class: "AccountHub" }, { id: "e".repeat(32), script: target.worker, class: "AccountHub" }] });
    expect(url.pathname).toContain(`/namespaces/${"e".repeat(32)}/`); expect(url.searchParams.get("durable_object_id")).toBe(objectId);
    return new Response(await readFile(archives.get(url.searchParams.get("bookmark")!)!));
  };
  const ops = { ...Object.fromEntries(["snapshotBegin", "snapshotPage", "snapshotValid"].map((method) => [method, (...args: any[]) => call("operator", { method, args })])), checkpoint } as Record<string, (...args: any[]) => Promise<any>>;
  return { mf, call, ops, target, request, requests, exportHub: createHubExport(target, "fixture-token", request), bucket: await mf.getR2Bucket("BACKUPS", "hub") };
}
/** Cloudflare's export layout: stored members, with the bookmark last. */
async function archive(dir: string, bookmark: string, extra: Record<string, string> = {}) {
  const files = Object.entries({ "BOOKMARK.txt": `${bookmark}\n`, ...extra }), path = join(dir, "source.zip");
  for (const [name, text] of files) await writeFile(join(dir, name), text);
  await execute("zip", ["-q", "-0", "-j", path, ...["main.sqlite", "main.sqlite-wal", ...files.map(([name]) => name)].map((name) => join(dir, name))]);
  return path;
}
function record(i: number, op = "upsert") {
  return signFixture({ header: { v: 1, stream: "account", rowKey: sha256(`row-${i}`), ...(op === "upsert" ? { registerKey: sha256(`register-${i}`), blobs: [] } : {}), origin: "A", op,
    hlc: { physicalMs: op === "upsert" ? 1 : 2, counter: 0 }, owner: "A" }, body: { nonce: "opaque", payload: `encrypted-${i}` } }, "fixture");
}

it("reads and writes the published X-Wing PEM encoding", () => {
  // draft-connolly-cfrg-xwing-kem-11, Appendix D: public test seed 00..1f.
  const vector = ["-----BEGIN PRIVATE KEY-----", "MDQCAQAwDQYLKwYBBAGD5i2ByHoEIAABAgMEBQYHCAkKCwwNDg8QERITFBUWFxgZ", "GhscHR4f", "-----END PRIVATE KEY-----"].join("\n");
  const spki = Buffer.from(backupPublicKey(vector).trim().split("\n").slice(1, -1).join(""), "base64");
  expect(sha256(spki)).toBe("11f463e56a32c42e69011a2c34e0487090b71b07be7356a91f5b9452ca3c0695");
  const pair = backupKeyPair();
  expect(backupPublicKey(pair.privateKey.replaceAll("\n", "\r\n"))).toBe(pair.publicKey);
});

it("binds both X-Wing components, the R2 path and the entire encrypted object", async () => {
  const pair = backupKeyPair(), bytes = randomBytes(8192), target = await loadOperationsTarget("staging");
  const key = backupRoot(target, pair.publicKey) + "/objects/" + sha256(bytes);
  expect(key).toMatch(/^v2\/staging\//);
  const encrypted = seal(bytes, pair.publicKey, key);
  expect(encrypted.subarray(0, 4).toString()).toBe("MBK2");
  expect(encrypted.includes(bytes)).toBe(false);
  expect(unseal(encrypted, pair.privateKey, key)).toEqual(bytes);
  expect(seal(bytes, pair.publicKey, key)).not.toEqual(encrypted);
  expect(() => unseal(encrypted, pair.privateKey, key.replace("/staging/", "/production/"))).toThrow(/authentication/);
  expect(() => unseal(encrypted, backupKeyPair().privateKey, key)).toThrow(/authentication/);
  for (const offset of [4, 4 + 1088, 4 + 1120, 4 + 1120 + 12, encrypted.length - 1]) {
    const damaged = Buffer.from(encrypted);
    damaged[offset] ^= 1;
    expect(() => unseal(damaged, pair.privateKey, key)).toThrow(/authentication/);
  }
  expect(() => unseal(encrypted.subarray(0, 25), pair.privateKey, key)).toThrow(/authentication/);
  const legacyEnvelope = Buffer.from(encrypted);
  legacyEnvelope.write("MBK1");
  expect(() => unseal(legacyEnvelope, pair.privateKey, key)).toThrow(/authentication/);
  const classical = generateKeyPairSync("x25519").publicKey.export({ type: "spki", format: "pem" }).toString();
  expect(() => backupRoot(target, classical)).toThrow(/X-Wing/);
  expect(() => seal(bytes, classical, key)).toThrow(/X-Wing/);
  expect(() => seal(bytes, pair.privateKey, key)).toThrow(/public key/);
});

it("invalidates an open capture when schema changes without changing any rows", async () => {
  const { call, ops } = await runtime();
  const snapshot = await ops.snapshotBegin("fixture");
  const before = await call("hub", { account: "fixture", method: "state" });
  await call("hub", { account: "fixture", method: "futureSchema" });
  expect((await call("hub", { account: "fixture", method: "state" })).changes).toBe(before.changes);
  expect(await ops.snapshotValid("fixture", snapshot.token)).toBe(false);
  expect(await ops.snapshotPage("fixture", snapshot.token, "log", 0)).toMatchObject({ changed: true, rows: [], done: false });
});

it("refuses to finish a SQL capture after unsupported KV state appears", async () => {
  const { call, ops } = await runtime();
  const snapshot = await ops.snapshotBegin("fixture");
  await call("hub", { account: "fixture", method: "futureKv" });
  expect(await ops.snapshotValid("fixture", snapshot.token)).toBe(false);
  expect(await ops.snapshotPage("fixture", snapshot.token, "log", 0)).toMatchObject({ changed: true, rows: [] });
  await expect(ops.snapshotBegin("fixture")).rejects.toThrow();
});

it("captures the bookmarked state while the hub keeps writing and compacting", async () => {
  const { call, ops, exportHub, requests } = await runtime(), source = new Map<string, string>();
  const rows = Array.from({ length: 90 }, (_, i) => record(i));
  await call("hub", { account: "fixture", method: "seed", args: [rows] });
  const newer = structuredClone(rows[0]); newer.header.hlc.physicalMs = 2; signFixture(newer, "fixture");
  await call("hub", { account: "fixture", method: "seed", args: [[newer]] });
  const capture = await captureAccount(ops, async (point, dir) => {
    // Everything after the bookmark belongs to the next backup.
    await call("hub", { account: "fixture", method: "compact" });
    await call("hub", { account: "fixture", method: "seed", args: [[record(500)]] });
    return exportHub(point, dir);
  }, "fixture", async (path, bytes) => {
    source.set(path, bytes);
    await call("hub", { account: "fixture", method: "seed", args: [[record(600 + source.size)]] });
  }, "hub/busy", join(await directory(), "export"));
  expect(requests.filter((url) => url.pathname.endsWith("/export"))).toHaveLength(1);
  const log = capture.pages.filter((page) => page.table === "log").flatMap((page) => JSON.parse(source.get(page.path)!).rows);
  expect(log).toHaveLength(91);
  expect(log.some((row: { values: unknown[] }) => row.values[2] === rows[0].header.rowKey && JSON.parse(String(row.values.at(-1))).header.hlc.physicalMs === 1)).toBe(true);
  expect(log.some((row: { values: unknown[] }) => row.values[2] === record(500).header.rowKey)).toBe(false);
  expect(JSON.parse(source.get(capture.snapshot)!)).toHaveProperty("sourceBookmark", requests.at(-1)!.searchParams.get("bookmark"));
});

it("exports real paginated hub state without writes; restores tombstones, sequences and quota counters in an empty local hub", async () => {
  const { call, ops, exportHub } = await runtime(), source = new Map<string, string>();
  await call("hub", { account: "fixture", method: "seed", args: [Array.from({ length: 90 }, (_, i) => record(i))] });
  await call("hub", { account: "fixture", method: "seed", args: [[record(4, "delete")]] });
  await call("hub", { account: "fixture", method: "track", args: [`${sha256("fixture")}/${"a".repeat(48)}/0`, 140, "pending-upload"] });
  const before = await call("hub", { account: "fixture", method: "state" });
  const capture = await captureAccount(ops, exportHub, "fixture", async (path, bytes) => { source.set(path, bytes); }, "hub/0", join(await directory(), "export"));
  expect(await call("hub", { account: "fixture", method: "state" })).toEqual(before);
  expect(capture.pages.filter((page) => page.table === "log").length).toBeGreaterThan(1);
  // Pages keep the bytes of captures read through the live Worker, so existing
  // backup objects are reused across the change of transport.
  const live: HubSnapshot = await ops.snapshotBegin("fixture"), pages: { table: string; body: string }[] = [];
  for (const table of live.tables) for (let after = 0; ;) {
    const page: HubPage = await ops.snapshotPage("fixture", live.token, table, after);
    pages.push({ table, body: JSON.stringify(page) });
    if (page.done) break;
    after = page.next;
  }
  expect(capture.pages.map((page) => ({ table: page.table, body: source.get(page.path) }))).toEqual(pages);
  expect(JSON.parse(source.get(capture.snapshot)!)).toMatchObject({ tables: live.tables, schema: live.schema });
  const snapshot = JSON.parse(source.get(capture.snapshot)!) as HubSnapshot;
  // Cloudflare reserves _cf_METADATA, so application SQL cannot create that
  // production-only table in local workerd. Exercise the same catalog query
  // against real SQLite with the real exported app schema and platform table.
  const catalog = new DatabaseSync(":memory:");
  try {
    for (const entry of snapshot.schema.filter((entry) => entry.type === "table")) catalog.exec(entry.sql);
    catalog.exec("CREATE TABLE _cf_METADATA(k TEXT PRIMARY KEY,v TEXT); INSERT INTO _cf_METADATA VALUES('internal','platform-only')");
    const exporter = createHubBackup({ kv: { list: () => new Map() }, sql: { exec: (query: string) => {
      const statement = catalog.prepare(query); return { toArray: () => statement.all(), one: () => statement.get() };
    } } });
    expect(exporter.begin().tables).toEqual(snapshot.tables);
    expect(exporter.begin().schema.some((entry) => entry.tbl_name === "_cf_METADATA")).toBe(false);
  } finally { catalog.close(); }
  expect(snapshot.schema.some((entry) => entry.tbl_name === "_cf_METADATA")).toBe(false);
  expect(capture.pages.filter((page) => page.table === "blob_uploads").flatMap((page) => JSON.parse(source.get(page.path)!).rows)).toHaveLength(1);
  const restore = (action: string, args: unknown[]) => call("recovery", { account: "fixture", action, args });
  await restore("initialize", [snapshot]);
  for (const page of capture.pages) await restore("page", [page.table, JSON.parse(source.get(page.path)!)]);
  const expectedRows = capture.pages.reduce((sum, page) => sum + JSON.parse(source.get(page.path)!).rows.length, 0);
  expect(await restore("finish", [snapshot])).toMatchObject({ tables: 27, rows: expectedRows });
  const pulled = await restore("pull", ["account", 0]);
  expect(pulled.records).toHaveLength(91); expect(pulled.next).toBe(91);
  expect(pulled.records.at(-1).envelope.header.op).toBe("delete");
  expect(await restore("push", ["A", "account", [record(4)]])).toMatchObject({ results: [{ deleted: { header: { op: "delete" } } }] });
  expect(await restore("push", ["B", "account", [{ ...record(1), header: { ...record(1).header, origin: "B" } }]])).toMatchObject({ results: [{ error: "notOwner" }] });
  await expect(restore("initialize", [snapshot])).rejects.toThrow();
  // Earlier backup schema fixtures have no cleanup queue/indexes or
  // triggers. Restore those bytes into a separate empty hub and let normal
  // initialization seed resumable legacy work without changing user data.
  const legacyTables = ["compaction_jobs", "blob_uploads", "write_budget", "blob_quota_refs", "blob_quota_state"];
  const legacy: HubSnapshot = { ...snapshot, tables: snapshot.tables.filter((table) => !legacyTables.includes(table)),
    schema: snapshot.schema.filter((entry) => !legacyTables.includes(entry.tbl_name) && !entry.sql.includes("compaction_jobs") &&
      !entry.sql.includes("blob_quota_") &&
      !["log_register_seq", "latest_retention"].includes(entry.name)) };
  const oldRestore = (action: string, args: unknown[]) => call("recovery", { account: "legacy", action, args });
  await oldRestore("initialize", [legacy]);
  for (const page of capture.pages.filter((page) => legacy.tables.includes(page.table))) await oldRestore("page", [page.table, JSON.parse(source.get(page.path)!)]);
  expect(await oldRestore("finish", [legacy])).toMatchObject({ tables: 22 });
  expect(await oldRestore("pull", ["account", 0])).toEqual(pulled);
  expect(await oldRestore("push", ["A", "account", [record(4)]])).toMatchObject({ results: [{ deleted: { header: { op: "delete" } } }] });
  const previousTables = ["blob_uploads", "write_budget", "blob_quota_refs", "blob_quota_state"];
  const previous: HubSnapshot = { ...snapshot, tables: snapshot.tables.filter((table) => !previousTables.includes(table)),
    schema: snapshot.schema.filter((entry) => !previousTables.includes(entry.tbl_name) && !entry.sql.includes("blob_quota_")) };
  const previousRestore = (action: string, args: unknown[]) => call("recovery", { account: "previous", action, args });
  await previousRestore("initialize", [previous]);
  for (const page of capture.pages.filter((page) => previous.tables.includes(page.table))) await previousRestore("page", [page.table, JSON.parse(source.get(page.path)!)]);
  expect(await previousRestore("finish", [previous])).toMatchObject({ tables: 23 });
  expect(await previousRestore("pull", ["account", 0])).toEqual(pulled);
  // A write between pages fences the original snapshot instead of creating a
  // mixture that never existed. Unknown table/cursor cannot inject SQL.
  const old = await ops.snapshotBegin("fixture");
  await call("hub", { account: "fixture", method: "seed", args: [[record(91)]] });
  expect(await ops.snapshotPage("fixture", old.token, "log", 0)).toMatchObject({ changed: true });
  expect(await ops.snapshotValid("fixture", old.token)).toBe(false);
  await expect(ops.snapshotPage("fixture", old.token, "log;DELETE FROM log", 0)).rejects.toThrow();
  await call("hub", { account: "fixture", method: "futureSchema" });
  await expect(ops.snapshotBegin("fixture")).rejects.toThrow();
});

it("never accepts a snapshot token from another object session", async () => {
  const { ops } = await runtime();
  // Even when both SQLite total_changes counters have the same value.
  const snapshot = await ops.snapshotBegin("fixture");
  expect(await ops.snapshotValid("fixture", snapshot.token.replace(/^[^:]+/, "00000000-0000-4000-8000-000000000000"))).toBe(false);
});

it("waits for an unarchived bookmark and rate limits, but stops at once when access is denied", async () => {
  const { ops, target, request } = await runtime(), point = await ops.checkpoint(), delays: number[] = [];
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const exporter = (...failures: (Response | Error)[]) => createHubExport(target, "fixture-token", async (input, init) => {
    const failure = String(input).includes("/export?") ? failures.shift() : undefined;
    if (failure instanceof Error) throw failure;
    return failure ?? request(input as string, init);
  }, async (milliseconds) => { delays.push(milliseconds); });
  try {
    const reset = Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNRESET" } });
    const database = await exporter(new Response("secret", { status: 409 }), new Response("secret", { status: 429, headers: { "Retry-After": "42" } }), reset)(point, join(await directory(), "export"));
    expect(database.prepare("SELECT count(*) AS n FROM streams").get()).toEqual({ n: 0 }); database.close();
    expect(delays).toEqual([5_000, 42_000, 20_000]);
    delays.length = 0;
    await expect(exporter(new Response("secret", { status: 403 }))(point, join(await directory(), "export"))).rejects.toThrow(/^Hub export failed \(HTTP 403, attempts=1\)\. Check the token's account and Workers Scripts Edit permission$/);
    expect(delays).toEqual([]);
    await expect(exporter(...Array.from({ length: 8 }, () => new Response(null, { status: 409 })))(point, join(await directory(), "export"))).rejects.toThrow(/HTTP 409, attempts=8/);
    expect(warn.mock.calls.flat().join()).not.toMatch(/secret|fixture-token/);
  } finally { warn.mockRestore(); }
});

it("refuses an incomplete, foreign, damaged or differently timed hub export", async () => {
  const { call, ops } = await runtime();
  await call("hub", { account: "fixture", method: "seed", args: [Array.from({ length: 90 }, (_, i) => record(i))] });
  const { bookmark, files } = await ops.checkpoint();
  const variant = async (change: (dir: string) => Promise<unknown>, extra?: Record<string, string>, at = bookmark) => {
    const dir = await directory();
    for (const name of ["main.sqlite", "main.sqlite-wal"]) await copyFile(join(files, name), join(dir, name));
    await change(dir);
    return openHubExport(await archive(dir, at, extra), bookmark, await directory());
  };
  (await variant(async () => {})).close();
  await expect(variant(async () => {}, { "INCOMPLETE.txt": "replay stopped" })).rejects.toThrow(/incomplete/);
  await expect(variant(async () => {}, { "other.txt": "?" })).rejects.toThrow(/Unexpected hub export contents/);
  await expect(variant(async () => {}, {}, bookmark.replace(/a$/, "b"))).rejects.toThrow(/requested bookmark/);
  // SQLite opens a database with a cut or corrupt WAL tail without complaint.
  const wal = await readFile(join(files, "main.sqlite-wal"));
  await expect(variant((dir) => truncate(join(dir, "main.sqlite-wal"), wal.length - 100))).rejects.toThrow(/write-ahead log/);
  const corrupt = Buffer.from(wal); corrupt[wal.length - 10] ^= 1;
  await expect(variant((dir) => writeFile(join(dir, "main.sqlite-wal"), corrupt))).rejects.toThrow(/write-ahead log/);
  const cut = await directory(), whole = await readFile(join(files, "source.zip"));
  await writeFile(join(cut, "export.zip"), whole.subarray(0, whole.length - 200));
  await expect(openHubExport(join(cut, "export.zip"), bookmark, cut)).rejects.toThrow(/damaged/);
});

it("refuses exported state outside the allowlisted SQL schema", async () => {
  for (const method of ["futureSchema", "futureKv"]) {
    const { call, ops, exportHub } = await runtime(), workspace = join(await directory(), "export");
    await call("hub", { account: "fixture", method });
    await expect(captureAccount(ops, exportHub, "fixture", async () => {}, "hub/0", workspace)).rejects.toThrow(/Unsupported backup schema/);
    await expect(readFile(join(workspace, "main.sqlite"))).rejects.toThrow(/ENOENT/);
  }
});

it("reuses unchanged encrypted files, publishes only verified snapshots, and locally restores D1/hubs/files from the encrypted R2 backup", async () => {
  const { call, ops, bucket, exportHub, target } = await runtime(), pair = backupKeyPair(), root = backupRoot(target, pair.publicKey);
  await call("hub", { account: "fixture", method: "seed", args: [[record(1), record(2), record(2, "delete")]] });
  const files: AutomaticManifest["files"] = [], refs: Awaited<ReturnType<typeof storeSealed>>["receipt"][] = [];
  const save = async (path: string, bytes: string | Uint8Array) => {
    const raw = typeof bytes === "string" ? Buffer.from(bytes) : bytes;
    const object = await storeSealed(bucket, root, `test:${sha256(raw)}`, pair.publicKey, async () => raw);
    files.push({ path, size: raw.length, sha256: sha256(raw), key: object.receipt.key }); refs.push(object.receipt);
  };
  let sql = "";
  for (const file of ["0001_auth.sql", "0002_bridge_identity.sql", "0003_bridge_quotas.sql", "0004_account_entitlements.sql", "0005_closed_beta.sql", "0006_backend_token_handover.sql"]) sql += await readFile(`migrations/${file}`, "utf8") + "\n";
  sql += "INSERT INTO user VALUES('fixture','Local user','fixture@example.test',1,NULL,1,1);\n";
  sql += "INSERT INTO bridge_backends(account_id,backend_id,public_key,signing_public_key,label,platform,status,token_hash,token_expires_at,created_at,next_token_hash,next_token_expires_at) VALUES('fixture','B','public','signing-public','Local','test','approved','current-fixture-hash',9999999999999,1,'pending-fixture-hash',9999999999999);\n";
  sql += "INSERT INTO bridge_beta_invites VALUES('fixture@example.test','fixture','active',1,2,2592000002,2);\n";
  await save("auth.sql", sql); await save("deployments.json", "[]"); await save("d1-time-travel.json", "{}");
  const captured = await captureAccount(ops, exportHub, "fixture", save, "hub/0", join(await directory(), "export"));
  const bytes = randomBytes(4096), object = await storeSealed(bucket, root, "attachment:unchanged-etag", pair.publicKey, async () => bytes);
  files.push({ path: "r2/BLOBS/0.bin", key: object.receipt.key, size: bytes.length, sha256: sha256(bytes), object: { bucket: "BLOBS", key: "opaque/file/0", etag: "test" } }); refs.push(object.receipt);
  let loads = 0;
  expect(await storeSealed(bucket, root, "attachment:unchanged-etag", pair.publicKey, async () => { loads++; return bytes; })).toEqual(object);
  expect(loads).toBe(0);
  const manifest: AutomaticManifest = { version: 2, target, startedAt: new Date().toISOString(), completedAt: new Date().toISOString(), files, accounts: [captured] };
  const index = await publishSnapshot(bucket, root, pair.publicKey, manifest, refs);
  expect(await checkFreshness(bucket, root)).toBe(manifest.completedAt);
  const output = await directory();
  const downloaded = await downloadSnapshot(bucket, index, target, pair.privateKey, async (path, data) => { await backupFile(output, path, data); });
  expect(downloaded).toEqual(manifest);
  await backupFile(output, "manifest.json", JSON.stringify(downloaded));
  await backupFile(output, "public-key.pem", backupKeyPair().publicKey);
  const local = join(await directory(), "restore");
  await expect(restoreLocal(target, output, local)).rejects.toThrow(/backup key mismatch/);
  await writeFile(join(output, "public-key.pem"), pair.publicKey);
  const result = await execute(process.execPath, ["--import", "tsx", "scripts/automatic-backup.ts", "restore-local", "--environment", "staging", "--backup", output, "--output", local],
    { env: { ...process.env, CLOUDFLARE_API_TOKEN: "invalid-local-only", WRANGLER_SEND_METRICS: "false" }, timeout: 30_000 });
  expect(result.stdout).toContain("Local recovery verified");
  expect(JSON.parse(await readFile(join(local, "restore-verification.json"), "utf8"))).toMatchObject({ environment: "local", users: 1, accounts: 1, restoredObjects: 1, remoteWrites: false });
  const restoredBeta = await execute(process.execPath, ["node_modules/wrangler/bin/wrangler.js", "d1", "execute", "AUTH_DB", "--local", "--config", join(local, "wrangler.jsonc"), "--persist-to", join(local, "state"), "--json", "--command", "SELECT status,activated_at,expires_at FROM bridge_beta_invites"],
    { env: { ...process.env, CLOUDFLARE_API_TOKEN: "invalid-local-only", WRANGLER_SEND_METRICS: "false" }, timeout: 30_000 });
  expect(JSON.parse(restoredBeta.stdout)[0].results).toEqual([{ status: "active", activated_at: 2, expires_at: 2592000002 }]);
  const restoredHandover = await execute(process.execPath, ["node_modules/wrangler/bin/wrangler.js", "d1", "execute", "AUTH_DB", "--local", "--config", join(local, "wrangler.jsonc"), "--persist-to", join(local, "state"), "--json", "--command", "SELECT token_hash,next_token_hash,next_token_expires_at FROM bridge_backends"],
    { env: { ...process.env, CLOUDFLARE_API_TOKEN: "invalid-local-only", WRANGLER_SEND_METRICS: "false" }, timeout: 30_000 });
  expect(JSON.parse(restoredHandover.stdout)[0].results).toEqual([{ token_hash: "current-fixture-hash", next_token_hash: "pending-fixture-hash", next_token_expires_at: 9999999999999 }]);
  await expect(downloadSnapshot(bucket, index, await loadOperationsTarget("production"), pair.privateKey, async () => {})).rejects.toThrow(/another environment/);
  const head = await bucket.head(object.receipt.key);
  await bucket.put(object.receipt.key, "corrupt", { customMetadata: head!.customMetadata });
  await expect(storeSealed(bucket, root, "attachment:unchanged-etag", pair.publicKey, async () => bytes)).rejects.toThrow(/integrity/);
  await expect(publishSnapshot(bucket, root, pair.publicKey, manifest, refs)).rejects.toThrow(/changed before/);
}, 45_000);

it("retains shared objects for newer backups, removes expired unreferenced data, and preserves the last success and other environment", async () => {
  const { bucket } = await runtime(), pair = backupKeyPair(), target = await loadOperationsTarget("staging"), root = backupRoot(target, pair.publicKey);
  const now = Date.now(), old = new Date(now - 40 * 86_400_000).toISOString(), fresh = new Date(now - 86_400_000).toISOString();
  const shared = await storeSealed(bucket, root, "shared", pair.publicKey, async () => randomBytes(2048));
  const obsolete = await storeSealed(bucket, root, "obsolete", pair.publicKey, async () => randomBytes(1024));
  const base: AutomaticManifest = { version: 2, target, startedAt: old, completedAt: old, files: [], accounts: [] };
  const oldKey = await publishSnapshot(bucket, root, pair.publicKey, base, [shared.receipt, obsolete.receipt]);
  const freshKey = await publishSnapshot(bucket, root, pair.publicKey, { ...base, startedAt: fresh, completedAt: fresh }, [shared.receipt]);
  const newerKey = await publishSnapshot(bucket, root, pair.publicKey, { ...base, completedAt: new Date(now).toISOString() }, [shared.receipt]);
  const newerIndex = await (await bucket.get(newerKey))!.text();
  const conflictingIndex = JSON.parse(newerIndex) as SnapshotIndex;
  conflictingIndex.objects[0].sha256 = sha256("conflicting checksum");
  await bucket.put(newerKey, JSON.stringify(conflictingIndex));
  await expect(pruneSnapshots(bucket, root, now + 3 * 86_400_000)).rejects.toThrow(/references disagree/);
  expect(await bucket.head(oldKey)).not.toBeNull();
  expect(await bucket.head(obsolete.receipt.key)).not.toBeNull();
  await bucket.put(newerKey, newerIndex);
  await bucket.put("v1/production/unrelated", "untouched");
  const measuredBucket = { list: vi.fn(bucket.list.bind(bucket)), get: bucket.get.bind(bucket),
    delete: vi.fn(bucket.delete.bind(bucket)), head: vi.fn(bucket.head.bind(bucket)) };
  // Age the pool only for the retention simulation; the freshest snapshot is
  // always retained even when the scheduler has stopped for over 35 days.
  expect((await pruneSnapshots(measuredBucket, root, now + 3 * 86_400_000)).deletedObjects).toBeGreaterThan(0);
  expect(measuredBucket.list.mock.calls.filter(([options]) => options?.prefix === `${root}/objects/`)).toHaveLength(1);
  expect(measuredBucket.head).not.toHaveBeenCalled();
  expect(measuredBucket.delete.mock.calls[0][0]).toEqual([oldKey]);
  expect(measuredBucket.delete.mock.calls[1][0]).toContain(obsolete.receipt.key);
  expect(await bucket.head(oldKey)).toBeNull(); expect(await bucket.head(freshKey)).not.toBeNull(); expect(await bucket.head(newerKey)).not.toBeNull();
  expect(await bucket.head(shared.receipt.key)).not.toBeNull(); expect(await bucket.head(obsolete.receipt.key)).toBeNull();
  expect(await bucket.head("v1/production/unrelated")).not.toBeNull();
  await pruneSnapshots(bucket, root, now + 100 * 86_400_000);
  expect(await bucket.head(freshKey)).toBeNull(); expect(await bucket.head(newerKey)).not.toBeNull(); expect(await bucket.head(shared.receipt.key)).not.toBeNull();
  await expect(checkFreshness(bucket, root, now + 3 * 86_400_000)).rejects.toThrow(/last completed .*72\.00h old \(limit 36h\)/);
  await bucket.put(`${root}/snapshots/bad.json`, "{}");
  await expect(pruneSnapshots(bucket, root)).rejects.toThrow(/retention stopped/);
  expect(await bucket.head(shared.receipt.key)).not.toBeNull();
});

it("repeats an interrupted retention delete instead of failing a published backup", async () => {
  const { bucket, target } = await runtime(), pair = backupKeyPair(), root = backupRoot(target, pair.publicKey), completedAt = new Date().toISOString();
  const key = await publishSnapshot(bucket, root, pair.publicKey, { version: 2, target, startedAt: completedAt, completedAt, files: [], accounts: [] }, []);
  const orphan = await storeSealed(bucket, root, "orphan", pair.publicKey, async () => randomBytes(128));
  let attempts = 0;
  const interrupted = { list: bucket.list.bind(bucket), get: bucket.get.bind(bucket), delete: async (keys: string[]) => {
    await bucket.delete(keys);
    // The first delete reaches R2, but its response is lost.
    if (++attempts === 1) throw Object.assign(new Error("socket closed"), { code: "UND_ERR_SOCKET" });
  } };
  expect(await pruneSnapshots(interrupted, root, Date.now() + 3 * 86_400_000)).toEqual({ retainedSnapshots: 1, deletedObjects: 1 });
  expect(attempts).toBe(2);
  expect(await bucket.head(orphan.receipt.key)).toBeNull(); expect(await bucket.head(key)).not.toBeNull();
});

it("serializes manual and scheduled jobs and never publishes success for an interrupted capture", async () => {
  const { bucket } = await runtime(), pair = backupKeyPair(), root = backupRoot(await loadOperationsTarget("staging"), pair.publicKey);
  await backupLease(bucket, root, async () => {
    await expect(backupLease(bucket, root, async () => {})).rejects.toThrow(/lease/);
    await storeSealed(bucket, root, "partial", pair.publicKey, async () => randomBytes(128));
  });
  await expect(backupLease(bucket, root, async () => { throw new Error("interrupted"); })).rejects.toThrow(/interrupted/);
  await backupLease(bucket, root, async () => {});
  expect(await listObjects(bucket, `${root}/snapshots/`)).toHaveLength(0);
  await expect(checkFreshness(bucket, root)).rejects.toThrow(/missing/);
});

it("retries transient R2 reads and reports a safe diagnostic for failed mutations", async () => {
  const providerError = new Error("response.statusCode = 500 with a sensitive diagnostic");
  const list = vi.fn()
    .mockRejectedValueOnce(providerError)
    .mockResolvedValueOnce({ objects: [], truncated: false });
  await expect(listObjects({ list }, "backup-prefix")).resolves.toEqual([]);
  expect(list).toHaveBeenCalledTimes(2);
  const put = vi.fn().mockRejectedValue(providerError);
  await expect(r2Request("BACKUPS PUT", put)).rejects.toThrow(/^BACKUPS PUT failed \(HTTP 500, attempts=1\)$/);
  expect(put).toHaveBeenCalledTimes(1);
});

it("runs two complete daily jobs locally, reads unchanged source objects once, and refuses a missing referenced file", async () => {
  const { mf, call, ops, bucket, exportHub, target } = await runtime(), pair = backupKeyPair(), root = backupRoot(target, pair.publicKey);
  const source = await mf.getR2Bucket("BLOBS", "hub"), archive = await mf.getR2Bucket("BLOB_ARCHIVE", "hub");
  const bytes = randomBytes(4096), original = await source.put("opaque/attachment/0", bytes);
  await call("hub", { account: "fixture", method: "track", args: ["opaque/attachment/0", bytes.length] });
  await call("hub", { account: "fixture", method: "seed", args: [[record(1)]] });
  let gets = 0;
  const singleTransfer = (object: any) => {
    if (!object) return object; let read = false;
    return new Proxy(object, { get(target, key) {
      if (key === "body") { if (read) throw new Error("Remote body was transferred twice"); read = true; }
      return Reflect.get(target, key);
    } });
  };
  const backupReads = new Map<string, number>();
  let failRetention = false, retentionStarted = false;
  const backupsProxy = {
    list: async (options?: Parameters<typeof bucket.list>[0]) => {
      if (failRetention && retentionStarted) throw Object.assign(new Error("sensitive provider details"), { status: 403 });
      return bucket.list(options);
    },
    head: vi.fn(bucket.head.bind(bucket)),
    put: (key: string, ...args: any[]) => {
      if (failRetention && key.startsWith(`${root}/snapshots/`)) retentionStarted = true;
      return (bucket.put as any)(key, ...args);
    },
    delete: (...args: any[]) => (bucket.delete as any)(...args),
    get: async (key: string) => { backupReads.set(key, (backupReads.get(key) ?? 0) + 1); return singleTransfer(await bucket.get(key)); } };
  const sourceProxy = { list: (...args: any[]) => (source.list as any)(...args), head: (...args: any[]) => (source.head as any)(...args),
    get: async (...args: any[]) => { gets++; return singleTransfer(await (source.get as any)(...args)); } };
  let sql = "";
  for (const file of ["0001_auth.sql", "0002_bridge_identity.sql", "0003_bridge_quotas.sql", "0004_account_entitlements.sql", "0005_closed_beta.sql", "0006_backend_token_handover.sql"]) sql += await readFile(`migrations/${file}`, "utf8") + "\n";
  sql += "INSERT INTO user VALUES('fixture','Local user','fixture@example.test',1,NULL,1,1);\n";
  sql += "INSERT INTO bridge_accounts VALUES('fixture','device-a','hash','pub','{}',1);\n";
  const dependencies = {
    destination: async () => "local-backups",
    hubExport: async () => exportHub,
    withRemoteBindings: async <T,>(_target: unknown, _bootstrap: boolean, handle: (env: Record<string, any>) => Promise<T>) => handle({ BLOBS: sourceProxy, BLOB_ARCHIVE: archive, BACKUPS: backupsProxy, OPS: ops }),
    runWrangler: async (args: string[]) => {
      if (args[0] === "d1" && args[1] === "export") await writeFile(args[args.indexOf("--output") + 1], sql, { mode: 0o600 });
      return "[]";
    },
  };
  const base = await directory(), before = await call("hub", { account: "fixture", method: "state" });
  await runBackup(target, pair.publicKey, join(base, "first"), dependencies);
  await runBackup(target, pair.publicKey, join(base, "second"), dependencies);
  expect(gets).toBe(1);
  const backedUpChunk = `${root}/objects/${sha256(`r2:BLOBS:opaque/attachment/0:${original!.etag}`)}`;
  expect(backupReads.get(backedUpChunk)).toBe(1);
  expect(backupsProxy.head).not.toHaveBeenCalledWith(backedUpChunk);
  expect(await call("hub", { account: "fixture", method: "state" })).toEqual(before);
  expect(await listObjects(bucket, `${root}/snapshots/`)).toHaveLength(2);
  const receipt = JSON.parse(await readFile(join(base, "second", "receipt.json"), "utf8")), restored = await directory();
  const manifest = await downloadSnapshot(bucket, receipt.index, target, pair.privateKey, async (path, data) => { await backupFile(restored, path, data); });
  expect(manifest.accounts).toHaveLength(1);
  expect(await readFile(join(restored, "r2/BLOBS/0.bin"))).toEqual(bytes);
  await source.delete("opaque/attachment/0");
  await expect(runBackup(target, pair.publicKey, join(base, "missing"), dependencies)).rejects.toThrow(/snapshot=unconfirmed.*missing ciphertext/);
  expect(await listObjects(bucket, `${root}/snapshots/`)).toHaveLength(2);
  // A chunk collected after the account's point can be recovered from the
  // deletion archive into its original live key, before that hub is restored.
  await archive.put("deleted/fixture/attachment", bytes, { customMetadata: { sourceKey: "opaque/attachment/0", sourceEtag: original!.etag } });
  await runBackup(target, pair.publicKey, join(base, "archived"), dependencies);
  const archived = JSON.parse(await readFile(join(base, "archived", "receipt.json"), "utf8")), download = await directory();
  const archivedManifest = await downloadSnapshot(bucket, archived.index, target, pair.privateKey, async (path, data) => { await backupFile(download, path, data); });
  await backupFile(download, "manifest.json", JSON.stringify(archivedManifest)); await backupFile(download, "public-key.pem", pair.publicKey);
  const drill = join(base, "archived-drill"); await restoreLocal(target, download, drill);
  expect(JSON.parse(await readFile(join(drill, "restore-verification.json"), "utf8"))).toMatchObject({ rehydratedObjects: 1, restoredObjects: 1, remoteWrites: false });
  failRetention = true;
  await expect(runBackup(target, pair.publicKey, join(base, "retention-error"), dependencies))
    .rejects.toThrow(/retention failed .*snapshot=published.*BACKUPS LIST failed \(HTTP 403, attempts=1\)/);
  expect(await listObjects(bucket, `${root}/snapshots/`)).toHaveLength(4);
}, 45_000);
