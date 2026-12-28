import Database from "better-sqlite3";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { BRIDGE_MAX_CLOCK_SKEW_MS, type BridgeEnvelope, type BridgeUpsertBody } from "@mains/contracts/bridge-protocol";
import { createTestDb } from "../../../test/setup-db";
import { createBridgeEngine, type BridgeEngineOptions } from "./bridge.engine";
import { BRIDGE_SCHEMA_VERSION } from "./bridge.records";
import { bridgeRecordKeys } from "./bridge.crypto";
import { createBridgeTestHub, bridgeTestCodec, bridgeTestRecordKey, closeBridgeTestConnections, disposeBridgeTestHub } from "../../../test/bridge-hub";
import type { BridgeTransport } from "./bridge.transport";
import { registerEventSink } from "../../ipc-kit/event-bus";
import { beginBridgeEnrollment, bindBridgeAccount, includeBridgeLocalHistory, removeBridgeReplicas, resetBridgeBackfill, setBridgeProjectScope } from "./bridge.product";

const key = bridgeTestRecordKey;
const futureSchema = BRIDGE_SCHEMA_VERSION + 1;
const cleanups: (() => void)[] = [];
afterAll(disposeBridgeTestHub);
afterEach(() => { closeBridgeTestConnections(); for (const cleanup of cleanups.splice(0).reverse()) cleanup(); });
type Hub = Awaited<ReturnType<typeof createBridgeTestHub>>;
type Node = Awaited<ReturnType<typeof node>>;
async function node(hub: Hub, id: string, extra: Partial<BridgeEngineOptions> = {}) {
  const fixture = createTestDb(); cleanups.push(fixture.cleanup);
  const sqlite = fixture.sqlite;
  sqlite.exec(`INSERT INTO accounts(id) VALUES('default'); INSERT INTO app_settings(id,account_id,backend_id) VALUES('default','default','${id}');
    INSERT INTO providers(id,kind,display_name) VALUES('claude_code','agent_runtime','Claude');`);
  const transport = extra.transport ?? hub.connect(id);
  const engine = createBridgeEngine({ sqlite, backendId: id, recordKey: key, transport, experimentalAtlas: true, ...extra, codec: hub.codec(id, extra.codec) });
  await engine.bootstrap();
  return { sqlite, engine, id, hub, transport };
}
function row(n: Node, table: string, id: string | number) { return n.sqlite.prepare(`SELECT * FROM ${table} WHERE id=?`).get(id) as Record<string, any> | undefined; }
function rows(n: Node, table: string) { return n.sqlite.prepare(`SELECT * FROM ${table} ORDER BY id`).all() as Record<string, any>[]; }
function space(n: Node, id: string, name = id) { n.sqlite.prepare("INSERT INTO spaces(id,account_id,name,slug,provider_id) VALUES(?,'default',?,?,'claude_code')").run(id, name, name); }
function collection(n: Node, id: string, name = id) { n.sqlite.prepare("INSERT INTO collections(id,account_id,name) VALUES(?,'default',?)").run(id, name); }
function run(n: Node, id: string, workspaceId: string | null = null, spaceId: string | null = null) { n.sqlite.prepare("INSERT INTO runs(id,owner_backend_id,account_id,provider_id,title,workspace_id,space_id) VALUES(?,?,'default','claude_code',?,?,?)").run(id, n.id, id, workspaceId, spaceId); }
function item(n: Node, id: string, sourceRun: string | null = null, sourceKey: string | null = null, hash = "same-bytes") {
  n.sqlite.prepare("INSERT INTO atlas_items(id,account_id,kind,title,source_run_id,source_key,content_hash) VALUES(?,'default','file',?,?,?,?)").run(id, id, sourceRun, sourceKey, hash);
}
function source(n: Node, id: string, collectionId: string) { n.sqlite.prepare("INSERT INTO collection_sources(id,collection_id,kind,name,mime_type,byte_size,content_hash,storage_key) VALUES(?,?,'file',?,'text/plain',3,'same','files/x')").run(id, collectionId, id); }
async function drain(n: Node) {
  for (let i = 0; i < 50; i++) {
    const streams = [...new Set(n.engine.pending().map((entry) => entry.stream))].sort((a, b) => a === "account" ? -1 : b === "account" ? 1 : a.localeCompare(b));
    if (!streams.length) return;
    for (const stream of streams) await n.engine.push(stream);
  }
  throw new Error("Outbox did not drain");
}
async function pullAll(n: Node) {
  await n.engine.pull();
  for (const r of rows(n, "runs")) await n.engine.pull(`run:${r.id}`);
}
async function settle(a: Node, b: Node) { await drain(a); await pullAll(b); await drain(b); await pullAll(a); await drain(a); await pullAll(b); }
async function backfill(n: Node) {
  for (let i = 0; i < 100; i++) if ((await n.engine.backfill(100)).done) return;
  throw new Error("Backfill did not finish");
}
const bodyOf = (envelope: BridgeEnvelope) => bridgeTestCodec.open(envelope).body;
function project(n: Node, id: string) {
  n.sqlite.prepare("INSERT INTO projects(id,owner_backend_id,account_id,name,root_path) VALUES(?,?,'default',?,'/local')").run(id, n.id, id);
  n.sqlite.prepare("INSERT INTO workspaces(id,owner_backend_id,account_id,project_id,name,root_path) VALUES(?,?,'default',?,?,'/local')").run(`${id}-workspace`, n.id, id, id);
}
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>((r) => { resolve = r; }); return { promise, resolve }; }

describe("Bridge product retention and scope across independent databases", () => {
  function sideChat(n: Node, id = "side", parent = "main", workspace = "project-workspace") {
    n.sqlite.prepare(`INSERT INTO runs(id,owner_backend_id,account_id,provider_id,workspace_id,side_chat_parent_id)
      VALUES(?,?,'default','claude_code',?,?)`).run(id, n.id, workspace, parent);
    n.sqlite.prepare("INSERT INTO run_artifacts(run_id,kind,content) VALUES(?,'report','Side reply')").run(id);
  }

  it("keeps the main chat link and separate streams through updates, archiving and deletion", async () => {
    const hub = await createBridgeTestHub(), a = await node(hub, "A"), b = await node(hub, "B");
    await settle(a, b);
    project(a, "project");
    run(a, "main", "project-workspace");
    a.sqlite.exec("INSERT INTO run_artifacts(run_id,kind,content) VALUES('main','report','Main reply')");
    sideChat(a);
    await drain(a);
    await b.engine.pull();
    expect(row(b, "runs", "main")?.side_chat_parent_id).toBeNull();
    expect(row(b, "runs", "side")).toMatchObject({ owner_backend_id: "A", workspace_id: "project-workspace", side_chat_parent_id: "main" });
    await b.engine.pull("run:side");
    expect(rows(b, "run_artifacts")).toMatchObject([{ run_id: "side", content: "Side reply" }]);
    await b.engine.pull("run:main");
    expect(rows(b, "run_artifacts")).toContainEqual(expect.objectContaining({ run_id: "main", content: "Main reply" }));
    a.sqlite.exec("UPDATE runs SET is_archived=1; UPDATE runs SET title='Updated side chat' WHERE id='side'");
    await settle(a, b);
    expect(row(b, "runs", "side")).toMatchObject({ title: "Updated side chat", side_chat_parent_id: "main", is_archived: 1 });
    a.sqlite.exec("UPDATE runs SET is_archived=0");
    await settle(a, b);
    expect(row(b, "runs", "side")).toMatchObject({ side_chat_parent_id: "main", is_archived: 0 });
    a.sqlite.exec("DELETE FROM runs WHERE id='main'");
    await settle(a, b);
    expect(rows(b, "runs")).toEqual([]);
    expect(rows(b, "run_artifacts")).toEqual([]);
    expect(b.sqlite.pragma("foreign_key_check")).toEqual([]);
  });

  it("waits for the parent when a side chat reaches another backend first", async () => {
    const hub = await createBridgeTestHub(), a = await node(hub, "A"), b = await node(hub, "B");
    project(a, "project"); await settle(a, b);
    run(a, "main", "project-workspace"); sideChat(a);
    // A newer main chat edit puts its generation behind the child's in the outbox.
    a.sqlite.exec("UPDATE runs SET title='Later edit' WHERE id='main'");
    await a.engine.push("account", 1);
    await b.engine.pull();
    expect(rows(b, "runs")).toEqual([]);
    expect(b.sqlite.prepare("SELECT reason FROM bridge_parked").all()).toEqual([{ reason: "parent:runs" }]);
    await settle(a, b);
    expect(row(b, "runs", "side")?.side_chat_parent_id).toBe("main");
    expect(b.sqlite.prepare("SELECT reason FROM bridge_parked").all()).toEqual([]);
  });

  it("refuses nested, cross-workspace and reassigned side chats on the receiver", async () => {
    const hub = await createBridgeTestHub(), a = await node(hub, "A"), b = await node(hub, "B");
    project(a, "project");
    a.sqlite.exec(`INSERT INTO workspaces(id,owner_backend_id,account_id,project_id,name,root_path)
      VALUES('other-workspace','A','default','project','Other','/other')`);
    run(a, "main", "project-workspace"); run(a, "another", "project-workspace");
    sideChat(a); await settle(a, b);
    sideChat(a, "nested", "side");
    sideChat(a, "elsewhere", "main", "other-workspace");
    a.sqlite.exec("UPDATE runs SET side_chat_parent_id='another' WHERE id='side'");
    await a.engine.push("account"); await b.engine.pull();
    expect(row(b, "runs", "nested")).toBeUndefined();
    expect(row(b, "runs", "elsewhere")).toBeUndefined();
    expect(row(b, "runs", "side")?.side_chat_parent_id).toBe("main");
    expect(b.engine.unverified()).toBe(3);
    expect(b.sqlite.pragma("foreign_key_check")).toEqual([]);
  });

  it("syncs existing side chats and messages when enrolling with local history", async () => {
    const hub = await createBridgeTestHub(), a = await node(hub, "A"), b = await node(hub, "B");
    a.sqlite.exec("UPDATE bridge_config SET enabled=0, tracking_enabled=0 WHERE id=1");
    project(a, "project"); run(a, "main", "project-workspace"); sideChat(a);
    beginBridgeEnrollment(a.sqlite, "A", true);
    bindBridgeAccount(a.sqlite, "fingerprint", "http://hub", "account");
    a.sqlite.exec("UPDATE bridge_config SET enabled=1 WHERE id=1");
    await backfill(a); await settle(a, b);
    expect(row(b, "runs", "side")?.side_chat_parent_id).toBe("main");
    expect(rows(b, "run_artifacts")).toMatchObject([{ run_id: "side", content: "Side reply" }]);
  });

  it("keeps new side chats of an excluded main chat private until history is included", async () => {
    const hub = await createBridgeTestHub(), a = await node(hub, "A"), b = await node(hub, "B");
    project(a, "project");
    a.sqlite.exec("UPDATE bridge_config SET enabled=0, tracking_enabled=0 WHERE id=1");
    run(a, "main", "project-workspace");
    beginBridgeEnrollment(a.sqlite, "A", false);
    bindBridgeAccount(a.sqlite, "fingerprint", "http://hub", "account");
    a.sqlite.exec("UPDATE bridge_config SET enabled=1 WHERE id=1");
    sideChat(a);
    expect(a.engine.pending().some((entry) => entry.run_id === "side")).toBe(false);
    await backfill(a); await settle(a, b);
    expect(rows(b, "runs")).toEqual([]);
    expect(await hub.inspect("run:side")).toEqual([]);
    includeBridgeLocalHistory(a.sqlite);
    await backfill(a); await settle(a, b);
    expect(row(b, "runs", "side")?.side_chat_parent_id).toBe("main");
    expect(rows(b, "run_artifacts")).toMatchObject([{ run_id: "side", content: "Side reply" }]);
  });

  it("lets an older peer read main chats and replay side chats once upgraded", async () => {
    const hub = await createBridgeTestHub(), a = await node(hub, "A"), b = await node(hub, "B", { schemaVersion: 5 });
    project(a, "project"); run(a, "main", "project-workspace"); sideChat(a);
    await drain(a); await b.engine.pull();
    const records = (await hub.inspect("account")).map(({ envelope }) => bodyOf(envelope)).filter((body) => body.table === "runs") as BridgeUpsertBody[];
    expect(records.find((body) => body.pk === "main")?.values).not.toHaveProperty("side_chat_parent_id");
    expect(row(b, "runs", "main")).toBeDefined();
    expect(row(b, "runs", "side")).toBeUndefined();
    expect(b.sqlite.prepare("SELECT reason FROM bridge_parked").all()).toEqual([{ reason: "schema" }]);
    await b.engine.stop();
    b.engine = createBridgeEngine({ sqlite: b.sqlite, backendId: "B", recordKey: key, codec: hub.codec("B"), transport: hub.connect("B") });
    await b.engine.bootstrap();
    await b.engine.pull("run:side");
    expect(row(b, "runs", "side")?.side_chat_parent_id).toBe("main");
    expect(rows(b, "run_artifacts")).toMatchObject([{ run_id: "side", content: "Side reply" }]);
    expect(b.sqlite.prepare("SELECT * FROM bridge_parked").all()).toEqual([]);
  });

  it("syncs prior sessions with their run and keeps the active session readable on older peers", async () => {
    const hub = await createBridgeTestHub(), a = await node(hub, "A"), b = await node(hub, "B", { schemaVersion: 6 });
    for (const n of [a, b]) n.sqlite.exec("INSERT INTO providers(id,kind,display_name) VALUES('codex','agent_runtime','Codex')");
    run(a, "switched");
    a.sqlite.exec(`UPDATE runs SET session_id='active' WHERE id='switched';
      INSERT INTO run_session_history(run_id,provider_id,session_id,handed_off_at) VALUES
        ('switched','claude_code','old-claude',1000), ('switched','codex','old-codex',2000)`);
    await drain(a);
    await pullAll(b);
    expect(row(b, "runs", "switched")).toMatchObject({ provider_id: "claude_code", session_id: "active" });
    expect(rows(b, "run_session_history")).toEqual([]);
    expect(b.sqlite.prepare("SELECT reason FROM bridge_parked").pluck().all()).toEqual(["schema", "schema"]);
    await b.engine.stop();
    b.engine = createBridgeEngine({ sqlite: b.sqlite, backendId: "B", recordKey: key, codec: hub.codec("B"), transport: hub.connect("B") });
    await b.engine.bootstrap();
    await b.engine.pull("run:switched");
    expect(rows(b, "run_session_history")).toMatchObject([
      { run_id: "switched", provider_id: "claude_code", session_id: "old-claude", handed_off_at: 1000 },
      { run_id: "switched", provider_id: "codex", session_id: "old-codex", handed_off_at: 2000 },
    ]);
    expect(row(b, "runs", "switched")?.session_id).toBe("active");
    a.sqlite.exec("DELETE FROM runs WHERE id='switched'");
    await settle(a, b);
    expect(rows(b, "run_session_history")).toEqual([]);
  });

  it("syncs an old conversation to a fresh install without enabling its retired provider", async () => {
    const hub = await createBridgeTestHub(), a = await node(hub, "A"), b = await node(hub, "B");
    await settle(a, b);
    a.sqlite.exec(`
      INSERT INTO providers(id,kind,display_name) VALUES('copilot_cli','agent_runtime','GitHub Copilot');
      INSERT INTO runs(id,owner_backend_id,account_id,provider_id,title,status)
        VALUES('old-chat','A','default','copilot_cli','Old conversation','succeeded');
      INSERT INTO run_artifacts(run_id,kind,content) VALUES('old-chat','report','Saved reply');
    `);
    await settle(a, b);
    expect(row(b, "providers", "copilot_cli")).toMatchObject({ is_enabled: 0, config: null });
    expect(row(b, "runs", "old-chat")).toMatchObject({ provider_id: "copilot_cli", title: "Old conversation" });
    expect(rows(b, "run_artifacts")[0].content).toBe("Saved reply");
    expect(b.sqlite.pragma("foreign_key_check")).toEqual([]);
  });

  it("fences queued and future project writes, and publishes edits and deletes when enabled again", async () => {
    const hub = await createBridgeTestHub(), a = await node(hub, "A"), b = await node(hub, "B");
    await settle(a, b);
    project(a, "private"); run(a, "private-run", "private-workspace");
    setBridgeProjectScope(a.sqlite, "A", "private", true);
    a.sqlite.exec("UPDATE runs SET title='Private edit' WHERE id='private-run'; INSERT INTO run_artifacts(run_id,kind,content) VALUES('private-run','report','Private child')");
    a.sqlite.exec("INSERT INTO run_attachments(id,name,type,mime_type,storage_key,byte_size,content_hash) VALUES('private-att','x.png','image','image/png','attachments/x',3,'hash'); INSERT INTO run_attachment_refs(run_id,attachment_id,input_key,ordinal) VALUES('private-run','private-att','input',0)");
    await backfill(a);
    expect(a.engine.pending()).toEqual([]); await settle(a, b);
    expect(row(b, "projects", "private")).toBeUndefined(); expect(row(b, "runs", "private-run")).toBeUndefined();
    setBridgeProjectScope(a.sqlite, "A", "private", false); await backfill(a);
    await settle(a, b);
    expect(row(b, "runs", "private-run")?.title).toBe("Private edit"); expect(rows(b, "run_artifacts")[0].content).toBe("Private child");
    setBridgeProjectScope(a.sqlite, "A", "private", true);
    a.sqlite.exec("DELETE FROM run_artifacts WHERE run_id='private-run'; DELETE FROM runs WHERE id='private-run'");
    expect(a.engine.pending()).toEqual([]); await settle(a, b);
    expect(row(b, "runs", "private-run")).toBeDefined();
    setBridgeProjectScope(a.sqlite, "A", "private", false); await backfill(a);
    await settle(a, b); expect(row(b, "runs", "private-run")).toBeUndefined();
    expect(a.sqlite.pragma("foreign_key_check")).toEqual([]); expect(b.sqlite.pragma("foreign_key_check")).toEqual([]);
  });
  it("takes the history boundary at sign-in, keeps new rows public, and can add old history later", async () => {
    const hub = await createBridgeTestHub(), a = await node(hub, "A"), b = await node(hub, "B");
    a.sqlite.exec("UPDATE bridge_config SET enabled=0,tracking_enabled=0 WHERE id=1");
    run(a, "old"); item(a, "old-file");
    beginBridgeEnrollment(a.sqlite, "A", false);
    run(a, "created-during-approval"); item(a, "new-file");
    const approvalClock = a.sqlite.prepare("SELECT physical_ms,counter FROM bridge_row_clock WHERE table_name='runs' AND pk='created-during-approval'").get();
    bindBridgeAccount(a.sqlite, "fingerprint", "http://hub", "account"); a.sqlite.exec("UPDATE bridge_config SET enabled=1 WHERE id=1");
    await backfill(a); await settle(a, b);
    expect(a.sqlite.prepare("SELECT physical_ms,counter FROM bridge_row_clock WHERE table_name='runs' AND pk='created-during-approval'").get()).toEqual(approvalClock);
    expect(row(b, "runs", "old")).toBeUndefined(); expect(row(b, "atlas_items", "old-file")).toBeUndefined();
    expect(row(b, "runs", "created-during-approval")).toBeDefined(); expect(row(b, "atlas_items", "new-file")).toBeDefined();
    includeBridgeLocalHistory(a.sqlite); await backfill(a); await settle(a, b);
    expect(row(b, "runs", "old")).toBeDefined(); expect(row(b, "atlas_items", "old-file")).toBeDefined();
  });
  it("retains local data and dirty clocks through logout, without making an older offline edit win on re-entry", async () => {
    const hub = await createBridgeTestHub(), a = await node(hub, "A"), b = await node(hub, "B");
    bindBridgeAccount(a.sqlite, "same", "http://hub", "account");
    run(a, "own"); run(b, "foreign"); collection(a, "shared"); await settle(a, b);
    await settle(a, b); removeBridgeReplicas(a.sqlite, "A");
    expect(row(a, "runs", "own")).toBeDefined(); expect(row(a, "runs", "foreign")).toBeUndefined();
    expect(a.sqlite.prepare("SELECT 1 FROM bridge_row_clock WHERE origin='B' AND table_name='runs'").get()).toBeUndefined();
    a.sqlite.exec("UPDATE collections SET name='Older offline' WHERE id='shared'");
    const captured = a.sqlite.prepare("SELECT physical_ms,counter FROM bridge_row_clock WHERE table_name='collections' AND pk='shared'").get();
    await new Promise((resolve) => setTimeout(resolve, 3));
    b.sqlite.exec("UPDATE collections SET name='Newer remote' WHERE id='shared'"); await drain(b);
    expect(bindBridgeAccount(a.sqlite, "same", "http://hub", "account")).toBe(false);
    a.sqlite.exec("UPDATE bridge_config SET enabled=1 WHERE id=1");
    await backfill(a);
    expect(a.sqlite.prepare("SELECT physical_ms,counter FROM bridge_row_clock WHERE table_name='collections' AND pk='shared'").get()).toEqual(captured);
    await a.engine.bootstrap(); await settle(a, b);
    expect(row(a, "collections", "shared")?.name).toBe("Newer remote"); expect(row(b, "collections", "shared")?.name).toBe("Newer remote");
    expect(row(a, "runs", "foreign")).toBeDefined();
  });
  it("optional synced-object removal preserves unsent Pages, revisions and referenced files", async () => {
    const hub = await createBridgeTestHub(), a = await node(hub, "A"), b = await node(hub, "B");
    item(a, "kept-file"); item(a, "removed-file");
    a.sqlite.exec("INSERT INTO atlas_items(id,account_id,kind,title) VALUES('page','default','page','Page')"); await settle(a, b);
    a.sqlite.exec(`INSERT INTO atlas_page_revisions(id,item_id,version,title,blocks_json,markdown,actor) VALUES('offline-revision','page',1,'Offline','[]','Unsent text','user');
      INSERT INTO atlas_page_file_refs(revision_id,file_id) VALUES('offline-revision','kept-file'); UPDATE atlas_items SET current_revision_id='offline-revision' WHERE id='page'`);
    removeBridgeReplicas(a.sqlite, "A", true);
    expect(row(a, "atlas_items", "page")).toBeDefined(); expect(row(a, "atlas_items", "kept-file")).toBeDefined();
    expect(row(a, "atlas_items", "removed-file")).toBeUndefined(); expect(row(a, "atlas_page_revisions", "offline-revision")?.markdown).toBe("Unsent text");
    expect(a.sqlite.pragma("foreign_key_check")).toEqual([]);
  });
  it("publishes a logged-out delete after re-entry without reusing its identity", async () => {
    const hub = await createBridgeTestHub(), a = await node(hub, "A"), b = await node(hub, "B");
    collection(a, "gone"); await settle(a, b); removeBridgeReplicas(a.sqlite, "A");
    a.sqlite.exec("DELETE FROM collections WHERE id='gone'"); expect(a.engine.pending()).toEqual([]);
    expect(() => collection(a, "gone")).toThrow(/cannot be reused/);
    a.sqlite.exec("UPDATE bridge_config SET enabled=1 WHERE id=1"); resetBridgeBackfill(a.sqlite);
    await backfill(a); await settle(a, b);
    expect(row(b, "collections", "gone")).toBeUndefined();
  });
});

// All integration scenarios below use separately migrated SQLite handles with FK checks ON.
describe("Bridge transfer between independent SQLite databases", () => {
  it("sets aside a record it cannot verify, keeps applying the stream, and re-checks it once per engine", async () => {
    const hub = await createBridgeTestHub(), a = await node(hub, "A"), b = await node(hub, "B");
    const spaceRecord = async (id: string) => (await hub.inspect("account")).find((record) => {
      try { const body = bodyOf(record.envelope); return body.table === "spaces" && body.pk === id; } catch { return false; }
    })!;
    space(a, "before"); await drain(a);
    // A signed writer can still author invalid AEAD content; receivers must reject it.
    const forged = structuredClone((await spaceRecord("before")).envelope);
    forged.header.rowKey = "x".repeat(22); forged.header.registerKey = "y".repeat(22);
    expect(await hub.connect("A").push("account", [hub.sign(forged)])).toMatchObject([{ seq: expect.any(Number) }]);
    space(a, "after"); await drain(a);
    await b.engine.pull();
    expect([row(b, "spaces", "before")?.name, row(b, "spaces", "after")?.name]).toEqual(["before", "after"]);
    expect(b.engine.unverified()).toBe(1);
    await b.engine.pull();
    expect(b.engine.unverified()).toBe(1);

    // An earlier version set aside a record this one accepts: the next engine applies it once.
    space(a, "later"); await drain(a);
    const later = await spaceRecord("later");
    b.sqlite.prepare("INSERT INTO bridge_parked(stream,seq,envelope,reason) VALUES('account',?,?,'unverified')").run(later.seq, JSON.stringify(later.envelope));
    b.sqlite.prepare("UPDATE bridge_cursors SET seq=? WHERE stream='account'").run(later.seq);
    b.sqlite.exec("UPDATE bridge_clock SET physical_ms=0,counter=0 WHERE id=1");
    await b.engine.stop();
    const restarted = createBridgeEngine({ sqlite: b.sqlite, backendId: "B", recordKey: key, codec: hub.codec("B"), transport: b.transport, experimentalAtlas: true });
    cleanups.push(() => void restarted.stop());
    await restarted.pull();
    expect(row(b, "spaces", "later")?.name).toBe("later");
    expect(restarted.unverified()).toBe(1);
    // Its clock was skipped while it could not be opened; applying it advances ours.
    expect(b.sqlite.prepare("SELECT physical_ms FROM bridge_clock WHERE id=1").get()).toEqual({ physical_ms: later.envelope.header.hlc.physicalMs });
  });
  it("keeps only the header of a large record it cannot verify, caps how many it keeps, and drops one the hub no longer serves", async () => {
    const hub = await createBridgeTestHub(), a = await node(hub, "A"), b = await node(hub, "B");
    collection(a, "c"); await drain(a);
    const genuine = (await hub.inspect("account")).find((record) => bodyOf(record.envelope).table === "collections")!.envelope;
    const forge = (counter: number, bytes: number) => {
      const forged = structuredClone(genuine);
      forged.header.rowKey = "x".repeat(22); forged.header.registerKey = "y".repeat(22); forged.header.hlc = { ...forged.header.hlc, counter };
      forged.body.payload = randomBytes(bytes).toString("base64url"); return hub.sign(forged);
    };
    const kept = () => b.sqlite.prepare("SELECT seq,length(envelope) AS chars FROM bridge_parked WHERE reason='unverified' AND stream='account' ORDER BY seq").all() as { seq: number; chars: number }[];
    await hub.connect("A").push("account", [forge(1, 64 * 1024)]); await b.engine.pull();
    const [large] = kept(); expect(kept()).toHaveLength(1); expect(large.chars).toBeLessThan(1024);
    // A replacement supersedes it, so compaction removes it and the next engine drops it.
    await hub.connect("A").push("account", [forge(2, 64)]); await hub.compact(); await b.engine.pull();
    expect(kept()).toHaveLength(2);
    await b.engine.stop();
    const restarted = createBridgeEngine({ sqlite: b.sqlite, backendId: "B", recordKey: key, codec: hub.codec("B"), transport: b.transport, experimentalAtlas: true });
    cleanups.push(() => void restarted.stop());
    await restarted.pull();
    expect(kept().map((entry) => entry.seq)).toEqual([large.seq + 1]);
    // At the cap a further one is skipped rather than stored.
    const fill = b.sqlite.prepare("INSERT INTO bridge_parked(stream,seq,envelope,reason) VALUES('run:filler',?,'{}','unverified')");
    b.sqlite.transaction(() => { for (let seq = 1; seq < 1000; seq++) fill.run(seq); })();
    await hub.connect("A").push("account", [forge(3, 64)]); await restarted.pull();
    expect(restarted.unverified()).toBe(1000); expect(kept().some((entry) => entry.seq === large.seq + 2)).toBe(false);
  });
  it("re-checks a set-aside record once the hub answers, even when the engine starts offline", async () => {
    let offline = false;
    const hub = await createBridgeTestHub(), a = await node(hub, "A"), raw = hub.connect("B");
    const transport: BridgeTransport = { ...raw, pull: (...args) => offline ? Promise.reject(new Error("Bridge connection closed")) : raw.pull(...args) };
    const b = await node(hub, "B", { transport });
    space(a, "damaged"); await drain(a);
    const record = (await hub.inspect("account")).find((entry) => { const body = bodyOf(entry.envelope); return body.table === "spaces" && body.pk === "damaged"; })!;
    // Its copy was damaged on the way, so it was set aside past the cursor.
    const damaged = structuredClone(record.envelope), payload = damaged.body.payload;
    damaged.body.payload = (payload[0] === "A" ? "B" : "A") + payload.slice(1);
    b.sqlite.prepare("INSERT INTO bridge_parked(stream,seq,envelope,reason) VALUES('account',?,?,'unverified')").run(record.seq, JSON.stringify(damaged));
    b.sqlite.prepare("UPDATE bridge_cursors SET seq=? WHERE stream='account'").run(record.seq);
    await b.engine.stop(); offline = true;
    const restarted = createBridgeEngine({ sqlite: b.sqlite, backendId: "B", recordKey: key, codec: hub.codec("B"), transport, experimentalAtlas: true });
    cleanups.push(() => void restarted.stop());
    await expect(restarted.pull()).rejects.toThrow(/connection/);
    offline = false; await restarted.pull();
    expect(row(b, "spaces", "damaged")?.name).toBe("damaged"); expect(restarted.unverified()).toBe(0);
  });
  it("sets aside a verified record this replica refuses, keeps applying the stream, and re-checks it once per engine", async () => {
    let refuse = true;
    // A replica-side constraint the sender did not have: the row it describes cannot be stored here.
    const open = (envelope: BridgeEnvelope) => {
      const opened = bridgeTestCodec.open(envelope);
      return refuse && "values" in opened.body && opened.body.pk === "refused" ? { ...opened, body: { ...opened.body, values: { ...opened.body.values, name: null } } } : opened;
    };
    const hub = await createBridgeTestHub(), a = await node(hub, "A"), b = await node(hub, "B", { codec: { ...bridgeTestCodec, open } });
    collection(a, "refused"); collection(a, "after"); await drain(a);
    await b.engine.pull();
    expect(row(b, "collections", "refused")).toBeUndefined(); expect(row(b, "collections", "after")?.name).toBe("after");
    expect(b.engine.unverified()).toBe(1); expect(b.sqlite.prepare("SELECT applying FROM bridge_state").get()).toEqual({ applying: 0 });
    refuse = false; await b.engine.stop();
    const restarted = createBridgeEngine({ sqlite: b.sqlite, backendId: "B", recordKey: key, codec: hub.codec("B", { ...bridgeTestCodec, open }), transport: b.transport, experimentalAtlas: true });
    cleanups.push(() => void restarted.stop());
    await restarted.pull();
    expect(row(b, "collections", "refused")?.name).toBe("refused"); expect(restarted.unverified()).toBe(0);
  });
  it("retains an unverifiable deletion refusal while publishing unrelated writes", async () => {
    const hub = await createBridgeTestHub(), a = await node(hub, "A"), b = await node(hub, "B");
    collection(a, "c"); await settle(a, b);
    const upsert = (await hub.inspect("account")).find((record) => {
      try { const body = bodyOf(record.envelope); return body.table === "collections" && body.pk === "c"; } catch { return false; }
    })!.envelope;
    // A signed writer can author invalid ciphertext; it cannot authorize local data loss.
    const { registerKey: _registerKey, blobs: _blobs, ...header } = upsert.header;
    const forged = { header: { ...header, op: "delete" }, body: upsert.body } as BridgeEnvelope;
    expect(await hub.connect("A").push("account", [hub.sign(forged)])).toMatchObject([{ seq: expect.any(Number) }]);
    await b.engine.pull(); expect(b.engine.unverified()).toBe(1);
    b.sqlite.exec("UPDATE collections SET name='edited' WHERE id='c'"); collection(b, "next");
    await expect(b.engine.push()).rejects.toThrow(/invalid deletion/);
    expect(row(b, "collections", "c")?.name).toBe("edited"); expect(b.engine.pending().map((entry) => entry.pk)).toEqual(["c"]);
    await a.engine.pull();
    expect(row(a, "collections", "next")).toBeTruthy(); expect(row(a, "collections", "c")?.name).toBe("c");
  });
  it("re-stamps edits made while this device's clock ran ahead, so they publish without carrying that clock to the hub", async () => {
    const hub = await createBridgeTestHub(), a = await node(hub, "A"), b = await node(hub, "B");
    space(a, "s"); collection(a, "gone"); await settle(a, b);
    // A day ahead: an upsert, a new row and a deletion are all stamped beyond the hub's bound.
    a.sqlite.prepare("UPDATE bridge_clock SET physical_ms=?,counter=0").run(Date.now() + 24 * 60 * 60 * 1000);
    a.sqlite.exec("UPDATE spaces SET name='ahead' WHERE id='s'"); collection(a, "new"); a.sqlite.exec("DELETE FROM collections WHERE id='gone'");
    // A later edit elsewhere is accepted first, and loses here to the clock that ran ahead.
    b.sqlite.exec("UPDATE spaces SET name='remote' WHERE id='s'"); await drain(b);
    await a.engine.pull(); expect(row(a, "spaces", "s")?.name).toBe("ahead");
    await a.engine.push(); expect(a.engine.pending()).toEqual([]);
    await b.engine.pull();
    expect(row(b, "spaces", "s")?.name).toBe("ahead"); expect(row(b, "collections", "new")).toBeTruthy(); expect(row(b, "collections", "gone")).toBeUndefined();
    const bound = Date.now() + BRIDGE_MAX_CLOCK_SKEW_MS, clock = (n: Node) => (n.sqlite.prepare("SELECT physical_ms FROM bridge_clock WHERE id=1").get() as { physical_ms: number }).physical_ms;
    for (const record of await hub.inspect("account")) expect(record.envelope.header.hlc.physicalMs).toBeLessThanOrEqual(bound);
    expect(clock(a)).toBeLessThanOrEqual(bound); expect(clock(b)).toBeLessThanOrEqual(bound);
  });
  it("preserves SQLite JSON1 text through trigger capture, encryption and independent database apply", async () => {
    const hub = await createBridgeTestHub(), a = await node(hub, "A"), b = await node(hub, "B");
    run(a, "json-run"); await settle(a, b);
    a.sqlite.exec(`UPDATE runs SET config_snapshot=json_set('{}','$.conversationSettings',json('{"model":"test","config":{"fastMode":true}}')) WHERE id='json-run';
      INSERT INTO run_artifacts(run_id,kind,content,metadata) VALUES('json-run','report','Reply',json_object('turnIndex',0));`);
    const clock = a.sqlite.prepare("SELECT values_json FROM bridge_row_clock WHERE table_name='runs' AND pk='json-run'").get() as { values_json: string };
    expect(typeof JSON.parse(clock.values_json).config_snapshot).toBe("string");
    await settle(a, b);
    expect(row(b, "runs", "json-run")?.config_snapshot).toBe(row(a, "runs", "json-run")?.config_snapshot);
    expect(typeof rows(b, "run_artifacts")[0].metadata).toBe("string");
    expect(JSON.parse(rows(b, "run_artifacts")[0].metadata)).toEqual({ turnIndex: 0 });
    expect(a.engine.pending()).toEqual([]);
  });

  it("retries an older locally captured JSON subtype image using its original clock and values", async () => {
    const hub = await createBridgeTestHub(), a = await node(hub, "A"), b = await node(hub, "B");
    run(a, "json-legacy");
    a.sqlite.exec(`UPDATE runs SET config_snapshot='{"conversationSettings":{"model":"captured"}}' WHERE id='json-legacy';
      UPDATE bridge_row_clock SET values_json=json_set(values_json,'$.config_snapshot',json('{"conversationSettings":{"model":"captured"}}')),portable=0 WHERE table_name='runs' AND pk='json-legacy';`);
    const before = a.sqlite.prepare("SELECT physical_ms,counter FROM bridge_row_clock WHERE table_name='runs' AND pk='json-legacy'").get();
    await settle(a, b);
    expect(row(b, "runs", "json-legacy")?.config_snapshot).toBe('{"conversationSettings":{"model":"captured"}}');
    expect(a.sqlite.prepare("SELECT physical_ms,counter FROM bridge_row_clock WHERE table_name='runs' AND pk='json-legacy'").get()).toEqual(before);
    expect(a.engine.pending()).toEqual([]);
  });

  it("captures coalesced registers transactionally and applies roots, parents, turns and attachments without echoes", async () => {
    const hub = await createBridgeTestHub(), a = await node(hub, "A"), b = await node(hub, "B");
    a.sqlite.exec("INSERT INTO projects(id,owner_backend_id,account_id,name,root_path) VALUES('p','A','default','Project','/repo'); INSERT INTO workspaces(id,owner_backend_id,account_id,project_id,name,root_path) VALUES('w','A','default','p','Workspace','/repo');");
    space(a, "s"); run(a, "r", "w", "s");
    a.sqlite.exec("INSERT INTO run_turns(run_id,turn_index,response_content) VALUES('r',0,'one'); UPDATE run_turns SET response_content='two' WHERE run_id='r'; INSERT INTO run_attachments(id,name,type,mime_type,storage_key,byte_size,content_hash) VALUES('att','x.png','image','image/png','attachments/x',3,'hash'); INSERT INTO run_attachment_refs(run_id,attachment_id,input_key,ordinal) VALUES('r','att','input',0);");
    expect(a.engine.pending().filter((entry) => entry.table_name === "run_turns")).toHaveLength(1);
    expect(a.engine.pending().some((entry) => entry.table_name === "run_attachments")).toBe(true);
    await settle(a, b);
    expect(row(b, "runs", "r")).toMatchObject({ owner_backend_id: "A", workspace_id: "w", space_id: "s" });
    expect(rows(b, "run_turns")).toMatchObject([{ response_content: "two" }]);
    expect(row(b, "run_attachments", "att")).toMatchObject({ name: "x.png" });
    expect(a.engine.pending()).toEqual([]); expect(b.engine.pending()).toEqual([]);
    expect(b.sqlite.pragma("foreign_key_check")).toEqual([]);
    const before = a.sqlite.prepare("SELECT generation FROM bridge_clock").get();
    expect(() => a.sqlite.transaction(() => { space(a, "rolled-back"); throw new Error("rollback"); })()).toThrow("rollback");
    expect(row(a, "spaces", "rolled-back")).toBeUndefined();
    expect(a.sqlite.prepare("SELECT generation FROM bridge_clock").get()).toEqual(before);
  });

  it("remaps colliding integers and their foreign keys", async () => {
    const hub = await createBridgeTestHub(), a = await node(hub, "A"), b = await node(hub, "B");
    run(a, "ar"); run(b, "br");
    for (const n of [a, b]) n.sqlite.prepare("INSERT INTO run_turns(run_id,turn_index,response_content) VALUES(?,0,?)").run(`${n.id.toLowerCase()}r`, n.id);
    a.sqlite.exec("INSERT INTO run_turn_changes(id,run_id,turn_id,diff_text,files_json) VALUES('patch','ar',1,'diff','[]');");
    await settle(a, b);
    const aTurnAtB = rows(b, "run_turns").find((r) => r.run_id === "ar")!;
    expect(aTurnAtB.id).not.toBe(1);
    expect(row(b, "run_turn_changes", "patch")?.turn_id).toBe(aTurnAtB.id);
    expect(b.sqlite.pragma("foreign_key_check")).toEqual([]);
  });

  it("keeps tool calls and workspace diffs on their source backend during capture and backfill", async () => {
    const hub = await createBridgeTestHub(), a = await node(hub, "A"), b = await node(hub, "B");
    project(a, "local-details"); run(a, "local-details-run", "local-details-workspace");
    a.sqlite.exec(`INSERT INTO tool_calls(account_id,run_id,tool_name,output) VALUES('default','local-details-run','Read',json_quote('output'));
      INSERT INTO workspace_diffs(id,workspace_id,run_id,diff_text) VALUES('local-diff','local-details-workspace','local-details-run','diff');
      UPDATE tool_calls SET output=json_quote('latest output') WHERE run_id='local-details-run';
      UPDATE workspace_diffs SET diff_text='latest diff' WHERE id='local-diff';
      INSERT INTO run_artifacts(run_id,kind,content) VALUES('local-details-run','report','Synced reply');`);
    await backfill(a);
    const localImages = a.sqlite.prepare("SELECT table_name FROM bridge_row_clock WHERE table_name IN ('tool_calls','workspace_diffs')");
    expect(localImages.all()).toEqual([]);
    expect(a.engine.pending().map((entry) => entry.table_name)).not.toContain("tool_calls");
    expect(a.engine.pending().map((entry) => entry.table_name)).not.toContain("workspace_diffs");
    await settle(a, b);
    expect(rows(a, "tool_calls")).toMatchObject([{ output: JSON.stringify("latest output") }]);
    expect(row(a, "workspace_diffs", "local-diff")).toMatchObject({ diff_text: "latest diff" });
    expect(rows(b, "tool_calls")).toEqual([]);
    expect(rows(b, "workspace_diffs")).toEqual([]);
    expect(rows(b, "run_artifacts")).toMatchObject([{ content: "Synced reply" }]);
    a.sqlite.exec("DELETE FROM tool_calls WHERE run_id='local-details-run'; DELETE FROM workspace_diffs WHERE id='local-diff';");
    expect(a.engine.pending()).toEqual([]);
    expect(localImages.all()).toEqual([]);
    expect(a.sqlite.prepare("SELECT table_name FROM bridge_tombstones WHERE table_name IN ('tool_calls','workspace_diffs')").all()).toEqual([]);
  });

  it("does not clear a new generation when an older push is ACKed", async () => {
    const hub = await createBridgeTestHub(), gate = deferred<void>(), entered = deferred<void>();
    const raw = hub.connect("A"); let delay = false;
    const transport: BridgeTransport = { ...raw, async push(stream, records) { const result = await raw.push(stream, records); if (delay) { entered.resolve(); await gate.promise; } return result; } };
    const a = await node(hub, "A", { transport }), b = await node(hub, "B");
    space(a, "s", "first"); delay = true;
    const pushing = a.engine.push(); await entered.promise;
    a.sqlite.exec("UPDATE spaces SET name='second' WHERE id='s'");
    const newer = a.engine.pending().find((entry) => entry.pk === "s")!.generation;
    gate.resolve(); await pushing;
    expect(a.engine.pending().find((entry) => entry.pk === "s")?.generation).toBe(newer);
    delay = false; await settle(a, b);
    expect(row(b, "spaces", "s")?.name).toBe("second");
  });

  it("rejects new engine work immediately while stop drains a pending ACK", async () => {
    const hub = await createBridgeTestHub(), gate = deferred<void>(), entered = deferred<void>(), raw = hub.connect("A");
    let hold = false;
    const transport: BridgeTransport = { ...raw, async push(stream, records) {
      const result = await raw.push(stream, records); if (hold) { entered.resolve(); await gate.promise; } return result;
    } };
    const a = await node(hub, "A", { transport }); await drain(a);
    collection(a, "pending"); hold = true;
    const pushing = a.engine.push(); await entered.promise;
    const stopping = a.engine.stop();
    let refusal: Error | undefined;
    const afterStop = a.engine.push().catch((error: Error) => { refusal = error; });
    try {
      for (let i = 0; i < 5; i++) await Promise.resolve();
      expect(refusal?.message).toMatch(/stopped/);
    } finally { gate.resolve(); await Promise.allSettled([pushing, stopping, afterStop]); }
    expect(a.engine.pending()).toEqual([]);
    expect(row(a, "collections", "pending")?.name).toBe("pending");
  });

  it.each(["publication", "sequence", "count"])("keeps the whole batch queued after a malformed %s ACK and retries the same publications", async (fault) => {
    const hub = await createBridgeTestHub(), raw = hub.connect("A");
    let malformed = false;
    const sent: string[] = [];
    const transport: BridgeTransport = { ...raw, async push(stream, records) {
      const results = await raw.push(stream, records);
      if (!malformed) return results;
      sent.push(JSON.stringify(records));
      if (fault === "count") return results.slice(0, -1);
      return results.map((result, index) => index === results.length - 1 && "seq" in result
        ? { ...result, ...(fault === "publication" ? { publicationId: "another-publication" } : { seq: 0 }) } : result);
    } };
    const a = await node(hub, "A", { transport }); await drain(a);
    collection(a, "one"); collection(a, "two"); malformed = true;
    await expect(a.engine.push()).rejects.toThrow(/ACK/);
    expect(a.engine.pending().map((entry) => entry.pk).sort()).toEqual(["one", "two"]);
    await expect(a.engine.push()).rejects.toThrow(/ACK/);
    expect(sent).toHaveLength(2); expect(sent[1]).toBe(sent[0]);
    malformed = false; await a.engine.push();
    expect(a.engine.pending()).toEqual([]);
  });

  it("uses capture-time clocks: an older edit pushed late loses, a newer remote edit drops the stale outbox", async () => {
    const hub = await createBridgeTestHub(), a = await node(hub, "A"), b = await node(hub, "B");
    space(a, "s"); await settle(a, b);
    a.sqlite.exec("UPDATE spaces SET name='older offline edit' WHERE id='s'");
    const aClock = a.sqlite.prepare("SELECT physical_ms,counter FROM bridge_row_clock WHERE table_name='spaces' AND pk='s'").get() as { physical_ms: number; counter: number };
    b.sqlite.prepare("UPDATE bridge_clock SET physical_ms=?,counter=?").run(aClock.physical_ms + 1, 0);
    b.sqlite.exec("UPDATE spaces SET name='newer edit' WHERE id='s'");
    await drain(b); await a.engine.pull();
    expect(row(a, "spaces", "s")?.name).toBe("newer edit"); expect(a.engine.pending().some((entry) => entry.pk === "s")).toBe(false);
    // Force an older wire image to be delivered after the newer one: LWW on the hub also keeps the winner.
    await settle(a, b); expect(row(b, "spaces", "s")?.name).toBe("newer edit");
  });

  it("keeps a newer pending local register when pulling an older remote register", async () => {
    const hub = await createBridgeTestHub(), a = await node(hub, "A"), b = await node(hub, "B");
    space(a, "s"); await settle(a, b);
    a.sqlite.exec("UPDATE spaces SET name='remote old' WHERE id='s'"); await drain(a);
    b.sqlite.exec("UPDATE bridge_clock SET physical_ms=physical_ms+1000; UPDATE spaces SET name='local new' WHERE id='s'");
    await b.engine.pull();
    expect(row(b, "spaces", "s")?.name).toBe("local new"); expect(b.engine.pending().some((entry) => entry.pk === "s")).toBe(true);
    await settle(b, a); expect(row(a, "spaces", "s")?.name).toBe("local new");
  });

  it("merges independent content and metadata registers without rolling back content", async () => {
    const hub = await createBridgeTestHub(), a = await node(hub, "A"), b = await node(hub, "B");
    item(a, "i"); await settle(a, b);
    a.sqlite.exec("UPDATE atlas_items SET title='New content' WHERE id='i'");
    b.sqlite.exec("UPDATE atlas_items SET is_favorite=1 WHERE id='i'");
    expect(a.engine.pending().filter((entry) => entry.pk === "i").map((entry) => entry.register)).toEqual(["content"]);
    expect(b.engine.pending().filter((entry) => entry.pk === "i").map((entry) => entry.register)).toEqual(["metadata"]);
    await settle(a, b);
    for (const n of [a, b]) expect(row(n, "atlas_items", "i")).toMatchObject({ title: "New content", is_favorite: 1 });
  });

  it("applies optional references as NULL, fills them later without capture and discards stale links", async () => {
    const staging = await createBridgeTestHub(), a = await node(staging, "A");
    run(a, "r"); item(a, "keep", "r"); item(a, "change", "r"); await drain(a);
    const hub = await createBridgeTestHub(), b = await node(hub, "B"); await drain(b);
    const envelopes = (await staging.inspect("account")).map((record) => record.envelope);
    const send = async (predicate: (body: any) => boolean) => hub.connect("A").push("account", envelopes.filter((envelope) => predicate(bodyOf(envelope))).map(hub.sign));
    await send((body) => body.table !== "runs"); await b.engine.pull();
    expect(row(b, "atlas_items", "keep")?.source_run_id).toBeNull();
    expect(b.sqlite.prepare("SELECT count(*) AS n FROM bridge_pending_links").get()).toEqual({ n: 2 });
    b.sqlite.exec("UPDATE atlas_items SET title='user changed' WHERE id='change'");
    await send((body) => body.table === "runs"); await b.engine.pull();
    expect(row(b, "atlas_items", "keep")?.source_run_id).toBe("r");
    expect(row(b, "atlas_items", "change")?.source_run_id).toBeNull();
    expect(b.engine.pending().filter((entry) => entry.pk === "keep")).toHaveLength(0);
    expect(b.engine.pending().filter((entry) => entry.pk === "change")).toHaveLength(1);
    expect(b.sqlite.prepare("SELECT count(*) AS n FROM bridge_pending_links").get()).toEqual({ n: 0 });
  });

  it("sends local and out-of-scope optional references as NULL with portable display refs", async () => {
    const hub = await createBridgeTestHub(), a = await node(hub, "A"), b = await node(hub, "B");
    a.sqlite.exec("INSERT INTO bridge_exclusions(table_name,pk) VALUES('runs','private'); INSERT INTO entities(id,account_id,kind,title,external_id) VALUES('entity','default','issue','Issue 123','123');");
    run(a, "private"); item(a, "i", "private"); run(a, "public");
    a.sqlite.exec("INSERT INTO run_context(run_id,kind,entity_id,content) VALUES('public','note','entity','Context')");
    await settle(a, b);
    expect(row(b, "runs", "private")).toBeUndefined(); expect(row(b, "atlas_items", "i")?.source_run_id).toBeNull();
    expect(rows(b, "run_context")[0].entity_id).toBeNull(); expect(rows(b, "entities")).toEqual([]);
    const itemBody = (await hub.inspect("account")).map((r) => bodyOf(r.envelope)).find((body) => body.table === "atlas_items" && "register" in body && body.register === "content") as BridgeUpsertBody;
    expect(itemBody.refs.source_run_id).toMatchObject({ runTitle: "private" });
    const contextBody = bodyOf((await hub.inspect("run:public"))[0].envelope) as BridgeUpsertBody;
    expect(contextBody.refs.entity_id).toMatchObject({ title: "Issue 123", externalId: "123" });
  });

  it("keeps deletes final after long offline edits and hub compaction, but allows explicit re-add with a fresh id", async () => {
    const hub = await createBridgeTestHub(), a = await node(hub, "A"), b = await node(hub, "B");
    collection(a, "old"); await settle(a, b);
    b.sqlite.exec("UPDATE collections SET name='offline' WHERE id='old'");
    a.sqlite.exec("DELETE FROM collections WHERE id='old'"); await drain(a); await hub.compact();
    await drain(b);
    expect(row(b, "collections", "old")).toBeUndefined(); expect(b.engine.pending()).toEqual([]);
    expect(() => collection(b, "old")).toThrow(/deleted/);
    collection(b, "new", "offline"); await settle(b, a);
    expect(row(a, "collections", "new")?.name).toBe("offline"); expect(row(a, "collections", "old")).toBeUndefined();
  });

  it("recovers before cascade on pull and deleted ACK, even if publication's ACK was lost", async () => {
    const hub = await createBridgeTestHub(), recover = vi.fn(({ sqlite, table, pk, captureAfterDelete }) => {
      if (table !== "collections") return;
      expect(sqlite.prepare("SELECT 1 FROM collection_sources WHERE collection_id=?").get(pk)).toBeTruthy();
      sqlite.prepare("INSERT INTO collections(id,account_id,name) VALUES(?,'default','Recovered')").run(`recovered-${pk}`);
      captureAfterDelete("collections", `recovered-${pk}`);
    });
    const raw = hub.connect("B"); let loseAck = false;
    const transport: BridgeTransport = { ...raw, async push(stream, records) { const result = await raw.push(stream, records); if (loseAck) throw new Error("lost ACK"); return result; } };
    const a = await node(hub, "A"), b = await node(hub, "B", { transport, recover });
    collection(b, "c"); source(b, "src", "c"); loseAck = true;
    await expect(b.engine.push()).rejects.toThrow("lost ACK");
    await a.engine.pull(); a.sqlite.exec("DELETE FROM collections WHERE id='c'"); await drain(a); await hub.compact();
    loseAck = false; await drain(b);
    expect(recover).toHaveBeenCalledTimes(1); expect(row(b, "collections", "c")).toBeUndefined();
    expect(row(b, "collections", "recovered-c")).toBeTruthy();
    await b.engine.fullPull(); expect(recover).toHaveBeenCalledTimes(1);
    collection(a, "pull-delete"); source(a, "pull-src", "pull-delete"); await settle(a, b);
    a.sqlite.exec("DELETE FROM collections WHERE id='pull-delete'"); await drain(a); await b.engine.pull();
    expect(recover).toHaveBeenCalledTimes(2); expect(row(b, "collections", "recovered-pull-delete")).toBeTruthy();
  });

  it("keeps local edits made during a full pull and serializes it after in-flight pushes", async () => {
    const hub = await createBridgeTestHub(), gate = deferred<void>(), entered = deferred<void>(), raw = hub.connect("B"); let delay = false;
    const transport: BridgeTransport = { ...raw, async pull(stream, after, limit) { const page = await raw.pull(stream, after, limit); if (delay) { entered.resolve(); await gate.promise; } return page; } };
    const a = await node(hub, "A"), b = await node(hub, "B", { transport });
    space(a, "s"); await settle(a, b);
    a.sqlite.exec("UPDATE spaces SET name='remote' WHERE id='s'"); await drain(a);
    delay = true; const pulling = b.engine.fullPull(); await entered.promise;
    b.sqlite.exec("UPDATE bridge_clock SET physical_ms=physical_ms+1000; UPDATE spaces SET name='during pull' WHERE id='s'");
    gate.resolve(); await pulling; delay = false;
    expect(row(b, "spaces", "s")?.name).toBe("during pull");
    await settle(b, a); expect(row(a, "spaces", "s")?.name).toBe("during pull");
  });

  it("publishes UI notifications only after commit and suppresses replica capture", async () => {
    const hub = await createBridgeTestHub(), a = await node(hub, "A"), changes = vi.fn();
    const b = await node(hub, "B", { onApplied: changes }); await settle(a, b); changes.mockClear();
    const sink = vi.fn((channel: string) => { if (channel === "space:changed") expect(row(b, "spaces", "s")).toBeTruthy(); });
    cleanups.push(registerEventSink({ kind: "bridge-test", send: sink }));
    space(a, "s"); run(a, "r"); await drain(a); await pullAll(b);
    expect(changes).toHaveBeenCalled(); expect(sink).toHaveBeenCalledWith("space:changed", {}, undefined);
    expect(b.engine.pending()).toEqual([]);
    // Even a direct accidental SQL write to a foreign-owned run cannot be sent as this backend's intent.
    b.sqlite.exec("UPDATE runs SET title='accidental' WHERE id='r'"); expect(b.engine.pending()).toEqual([]);
  });
});

describe("Bridge parking, deterministic merges and durable recovery", () => {
  it("retains a set-aside publication when its recovery response cannot advance", async () => {
    const hub = await createBridgeTestHub(), a = await node(hub, "A"), b = await node(hub, "B");
    await settle(a, b); collection(a, "recoverable"); await drain(a);
    const record = (await hub.inspect("account")).find((entry) => bodyOf(entry.envelope).table === "collections")!;
    const damaged = structuredClone(record.envelope); damaged.body.payload = "damaged";
    b.sqlite.prepare("INSERT INTO bridge_parked(stream,seq,envelope,reason) VALUES('account',?,?,'unverified')").run(record.seq, JSON.stringify(damaged));
    b.sqlite.prepare("UPDATE bridge_cursors SET seq=? WHERE stream='account'").run(record.seq);
    await b.engine.stop();
    const raw = hub.connect("B"), pull = vi.fn(raw.pull).mockImplementationOnce(async (_stream, after) => ({ records: [], next: after, hasMore: true }));
    b.engine = createBridgeEngine({ sqlite: b.sqlite, backendId: "B", recordKey: key, codec: hub.codec("B"), transport: { ...raw, pull } });
    await expect(b.engine.pull()).rejects.toThrow("Invalid Bridge pull page");
    expect(b.engine.unverified()).toBe(1); expect(row(b, "collections", "recoverable")).toBeUndefined();
    await b.engine.pull();
    expect(row(b, "collections", "recoverable")?.name).toBe("recoverable"); expect(b.engine.unverified()).toBe(0);
  });

  it("recovers every now-supported set-aside record instead of stranding records beyond the first hundred", async () => {
    const hub = await createBridgeTestHub(), a = await node(hub, "A"), b = await node(hub, "B");
    await settle(a, b);
    for (let i = 0; i < 101; i++) collection(a, `supported-${i}`);
    await drain(a);
    const records = (await hub.inspect("account")).filter((record) => bodyOf(record.envelope).table === "collections");
    // A previous client version could not open these publications, but retained them durably.
    for (const record of records) b.sqlite.prepare("INSERT INTO bridge_parked(stream,seq,envelope,reason) VALUES('account',?,?,'unverified')").run(record.seq, JSON.stringify(record.envelope));
    b.sqlite.prepare("UPDATE bridge_cursors SET seq=? WHERE stream='account'").run(records.at(-1)!.seq);
    await b.engine.stop();
    b.engine = createBridgeEngine({ sqlite: b.sqlite, backendId: "B", recordKey: key, codec: hub.codec("B"), transport: hub.connect("B") });
    await b.engine.pull(); await b.engine.pull();
    expect(rows(b, "collections")).toHaveLength(101);
    expect(b.engine.unverified()).toBe(0); expect(b.engine.pending()).toEqual([]);
  });

  it("stops between set-aside recovery requests and recovers the remaining records after restart", async () => {
    const hub = await createBridgeTestHub(), a = await node(hub, "A"), b = await node(hub, "B");
    await settle(a, b); space(a, "recover-one"); space(a, "recover-two"); await drain(a);
    const records = (await hub.inspect("account")).filter((record) => bodyOf(record.envelope).table === "spaces");
    for (const record of records) {
      const damaged = structuredClone(record.envelope); damaged.body.payload = "damaged";
      b.sqlite.prepare("INSERT INTO bridge_parked(stream,seq,envelope,reason) VALUES('account',?,?,'unverified')").run(record.seq, JSON.stringify(damaged));
    }
    b.sqlite.prepare("UPDATE bridge_cursors SET seq=? WHERE stream='account'").run(records.at(-1)!.seq);
    await b.engine.stop();
    const gate = deferred<void>(), entered = deferred<void>(), raw = hub.connect("B");
    const pull = vi.fn(raw.pull).mockImplementationOnce(async (...args) => { const page = await raw.pull(...args); entered.resolve(); await gate.promise; return page; });
    const make = () => createBridgeEngine({ sqlite: b.sqlite, backendId: "B", recordKey: key, codec: hub.codec("B"), transport: { ...raw, pull } });
    b.engine = make(); const pulling = b.engine.pull(); await entered.promise;
    const stopping = b.engine.stop(); gate.resolve(); await Promise.allSettled([pulling, stopping]);
    expect(pull).toHaveBeenCalledOnce();
    b.engine = make(); await b.engine.pull();
    expect([row(b, "spaces", "recover-one")?.name, row(b, "spaces", "recover-two")?.name]).toEqual(["recover-one", "recover-two"]);
    expect(b.engine.unverified()).toBe(0); expect(b.engine.pending()).toEqual([]);
  });

  it("keeps enrollment staging pending when stop interrupts its local scan", async () => {
    const hub = await createBridgeTestHub(), fixture = createTestDb(); cleanups.push(fixture.cleanup);
    const sqlite = fixture.sqlite, raw = hub.connect("B"), pull = vi.fn(raw.pull);
    sqlite.exec("INSERT INTO accounts(id) VALUES('default'); INSERT INTO app_settings(id,account_id,backend_id) VALUES('default','default','B'); INSERT INTO collections(id,account_id,name) VALUES('local','default','Existing draft')");
    const make = () => createBridgeEngine({ sqlite, backendId: "B", recordKey: key, codec: hub.codec("B"), transport: { ...raw, pull }, stageLocalBeforePull: true });
    const first = make(); sqlite.exec("UPDATE bridge_config SET enrollment_staging=1 WHERE id=1");
    const starting = first.bootstrap(); await new Promise<void>((resolve) => setImmediate(resolve));
    const captured = first.pending();
    const stopping = first.stop(); await Promise.allSettled([starting, stopping]);
    expect(first.pending()).toEqual(captured);
    expect(sqlite.prepare("SELECT enrollment_staging FROM bridge_config WHERE id=1").get()).toEqual({ enrollment_staging: 1 });
    expect(pull).not.toHaveBeenCalled();
    const resumed = make(); await resumed.bootstrap();
    expect(resumed.pending().some((entry) => entry.table_name === "collections" && entry.pk === "local")).toBe(true);
    expect(sqlite.prepare("SELECT enrollment_staging FROM bridge_config WHERE id=1").get()).toEqual({ enrollment_staging: 0 });
    await resumed.stop();
  });

  it("stops bootstrap between durable backfill batches and resumes without recapturing earlier generations", async () => {
    const hub = await createBridgeTestHub(), fixture = createTestDb(); cleanups.push(fixture.cleanup);
    const sqlite = fixture.sqlite, ready = deferred<void>(), raw = hub.connect("B");
    sqlite.exec("INSERT INTO accounts(id) VALUES('default'); INSERT INTO app_settings(id,account_id,backend_id) VALUES('default','default','B')");
    for (let i = 0; i < 201; i++) sqlite.prepare("INSERT INTO collections(id,account_id,name) VALUES(?,'default',?)").run(`local-${i}`, `Draft ${i}`);
    const transport: BridgeTransport = { ...raw, async pull(...args) { const page = await raw.pull(...args); ready.resolve(); return page; } };
    const make = () => createBridgeEngine({ sqlite, backendId: "B", recordKey: key, codec: hub.codec("B"), transport });
    const first = make(), bootstrapping = first.bootstrap();
    await ready.promise; await new Promise<void>((resolve) => setImmediate(resolve));
    const captured = first.pending();
    expect(captured.length).toBeGreaterThan(0); expect(captured.length).toBeLessThan(202);
    const stopping = first.stop(); await Promise.allSettled([bootstrapping, stopping]);
    expect(first.pending()).toEqual(captured);
    const resumed = make(); await resumed.bootstrap();
    expect(resumed.pending()).toHaveLength(202);
    for (const entry of captured) expect(resumed.pending().find((next) => next.table_name === entry.table_name && next.pk === entry.pk)).toEqual(entry);
    while (resumed.pending().length) await resumed.push();
    const a = await node(hub, "A"); expect(rows(a, "collections")).toHaveLength(201);
    await resumed.stop();
  });

  it("reports a parked tombstone as deletion exactly once when Atlas is enabled again", async () => {
    const hub = await createBridgeTestHub(), a = await node(hub, "A"), b = await node(hub, "B");
    item(a, "deleted-later"); await settle(a, b); await b.engine.stop();
    b.engine = createBridgeEngine({ sqlite: b.sqlite, backendId: "B", recordKey: key, codec: hub.codec("B"), transport: hub.connect("B"), experimentalAtlas: false });
    a.sqlite.exec("DELETE FROM atlas_items WHERE id='deleted-later'"); await drain(a); await b.engine.pull();
    expect(row(b, "atlas_items", "deleted-later")).toBeTruthy(); await b.engine.stop();
    const applied = vi.fn();
    b.engine = createBridgeEngine({ sqlite: b.sqlite, backendId: "B", recordKey: key, codec: hub.codec("B"), transport: hub.connect("B"), onApplied: applied });
    await b.engine.retryParked(); await b.engine.retryParked();
    expect(row(b, "atlas_items", "deleted-later")).toBeUndefined();
    expect(applied.mock.calls.flatMap(([changes]) => changes)).toEqual([{ table: "atlas_items", pk: "deleted-later", op: "delete" }]);
    expect(b.engine.pending()).toEqual([]);
  });

  it("commits the admitted pull page on stop without requesting the next page", async () => {
    const hub = await createBridgeTestHub(), a = await node(hub, "A"), b = await node(hub, "B");
    await settle(a, b); collection(a, "first"); collection(a, "second"); await drain(a);
    const gate = deferred<void>(), entered = deferred<void>(), rawPull = b.transport.pull.bind(b.transport);
    const pull = vi.spyOn(b.transport, "pull").mockImplementationOnce(async (...args) => {
      const page = await rawPull(...args); entered.resolve(); await gate.promise; return page;
    });
    const pulling = b.engine.pull("account", 1); await entered.promise;
    const stopping = b.engine.stop(); gate.resolve();
    const [result] = await Promise.allSettled([pulling, stopping]);
    expect(pull).toHaveBeenCalledOnce();
    expect(rows(b, "collections").map((entry) => entry.id)).toEqual(["first"]);
    expect(result).toMatchObject({ status: "rejected", reason: expect.objectContaining({ message: expect.stringContaining("stopped") }) });
    pull.mockRestore();
    b.engine = createBridgeEngine({ sqlite: b.sqlite, backendId: "B", recordKey: key, codec: hub.codec("B"), transport: hub.connect("B") });
    await b.engine.pull("account", 1);
    expect(rows(b, "collections").map((entry) => entry.id)).toEqual(["first", "second"]);
  });

  it("resumes interrupted bootstrap at its committed cursor before backfilling local rows", async () => {
    const hub = await createBridgeTestHub(), a = await node(hub, "A");
    space(a, "claude", "Remote configuration"); collection(a, "remote"); await drain(a);
    const fixture = createTestDb(); cleanups.push(fixture.cleanup); const sqlite = fixture.sqlite;
    sqlite.exec("INSERT INTO accounts(id) VALUES('default'); INSERT INTO app_settings(id,account_id,backend_id) VALUES('default','default','B'); INSERT INTO spaces(id,account_id,name,slug) VALUES('claude','default','Installation default','claude'); INSERT INTO collections(id,account_id,name) VALUES('local','default','Local draft')");
    const raw = hub.connect("B"), offsets: number[] = []; let interrupted = true;
    const transport: BridgeTransport = { ...raw, async pull(stream, after, limit) {
      offsets.push(after);
      if (interrupted && offsets.length === 2) throw new Error("Injected bootstrap disconnect");
      return raw.pull(stream, after, limit);
    } };
    const make = () => createBridgeEngine({ sqlite, backendId: "B", recordKey: key, codec: hub.codec("B"), transport });
    const first = make();
    await expect(first.bootstrap(1)).rejects.toThrow("Injected bootstrap disconnect");
    expect(first.pending()).toEqual([]);
    const checkpoint = (sqlite.prepare("SELECT seq FROM bridge_cursors WHERE stream='account'").get() as { seq: number }).seq;
    expect(checkpoint).toBeGreaterThan(0); await first.stop();
    interrupted = false; offsets.length = 0;
    const resumed = make();
    await resumed.bootstrap(1);
    expect(offsets[0]).toBe(checkpoint);
    expect(sqlite.prepare("SELECT name FROM spaces WHERE id='claude'").get()).toEqual({ name: "Remote configuration" });
    expect(sqlite.prepare("SELECT name FROM collections WHERE id='remote'").get()).toEqual({ name: "remote" });
    expect(resumed.pending().map((entry) => [entry.table_name, entry.pk])).toEqual([["collections", "local"]]);
    await resumed.stop();
  });

  it("does not decrypt parked records again on unchanged empty pulls, but explicit retry and restart still check them", async () => {
    const hub = await createBridgeTestHub(), a = await node(hub, "A", { schemaVersion: futureSchema });
    const open = vi.fn((envelope: BridgeEnvelope) => bridgeTestCodec.open(envelope));
    const b = await node(hub, "B", { codec: { ...bridgeTestCodec, open } });
    space(a, "future"); await drain(a); await b.engine.pull();
    expect(b.sqlite.prepare("SELECT reason FROM bridge_parked WHERE reason='schema'").get()).toBeTruthy();
    open.mockClear();
    for (let i = 0; i < 20; i++) await b.engine.pull();
    expect(open.mock.calls.length).toBe(0);
    const gap = vi.spyOn(b.transport, "pull").mockImplementationOnce(async (_stream, after) => ({ records: [], next: after + 10, hasMore: false }));
    await b.engine.pull(); gap.mockRestore(); await b.engine.pull();
    expect(open.mock.calls.length).toBe(0);
    await b.engine.retryParked(); expect(open).toHaveBeenCalled(); open.mockClear();
    await b.engine.stop();
    b.engine = createBridgeEngine({ sqlite: b.sqlite, backendId: "B", recordKey: key, codec: hub.codec("B", { ...bridgeTestCodec, open }), transport: hub.connect("B"), schemaVersion: futureSchema });
    await b.engine.pull();
    expect(row(b, "spaces", "future")).toBeTruthy(); expect(open).toHaveBeenCalled();
  });

  it("retries parked dependencies after a local parent arrives even if the remote pull is empty", async () => {
    const staging = await createBridgeTestHub(), a = await node(staging, "A"); space(a, "s"); run(a, "r", null, "s"); await drain(a);
    const hub = await createBridgeTestHub(), b = await node(hub, "B"); await drain(b);
    b.sqlite.exec("DELETE FROM providers");
    await hub.connect("A").push("account", (await staging.inspect("account")).map((record) => hub.sign(record.envelope)));
    await b.engine.pull(); expect(row(b, "runs", "r")).toBeUndefined();
    b.sqlite.exec("INSERT INTO providers(id,kind,display_name) VALUES('claude_code','agent_runtime','Claude')");
    await b.engine.pull(); expect(row(b, "runs", "r")).toBeTruthy();
    expect(b.sqlite.prepare("SELECT count(*) n FROM bridge_parked").get()).toEqual({ n: 0 });
  });

  it.each([true, false])("parks a new secondary register across batches until its primary arrives (secondary first: %s)", async (secondaryFirst) => {
    const staging = await createBridgeTestHub(), a = await node(staging, "A"); item(a, "i"); a.sqlite.exec("UPDATE atlas_items SET is_favorite=1 WHERE id='i'"); await drain(a);
    const hub = await createBridgeTestHub(), b = await node(hub, "B"); await drain(b);
    const records = (await staging.inspect("account")).map((record) => record.envelope).filter((envelope) => { const body = bodyOf(envelope) as BridgeUpsertBody; return body.table === "atlas_items" && body.register !== "bookmark"; });
    records.sort((left) => (bodyOf(left) as BridgeUpsertBody).register === "metadata" ? (secondaryFirst ? -1 : 1) : (secondaryFirst ? 1 : -1));
    await hub.connect("A").push("account", [hub.sign(records[0])]); await b.engine.pull();
    if (secondaryFirst) expect(b.sqlite.prepare("SELECT reason FROM bridge_parked").get()).toEqual({ reason: "primary" });
    await hub.connect("A").push("account", [hub.sign(records[1])]); await b.engine.pull();
    expect(row(b, "atlas_items", "i")).toMatchObject({ title: "i", is_favorite: 1 });
    expect(b.sqlite.prepare("SELECT count(*) AS n FROM bridge_parked").get()).toEqual({ n: 0 }); expect(b.engine.pending()).toEqual([]);
  });

  it("parks missing required and seeded parents across batches and engine restarts", async () => {
    const staging = await createBridgeTestHub(), a = await node(staging, "A");
    a.sqlite.exec("INSERT INTO projects(id,owner_backend_id,account_id,name,root_path) VALUES('p','A','default','P','/repo'); INSERT INTO workspaces(id,owner_backend_id,account_id,project_id,name,root_path) VALUES('w','A','default','p','W','/repo');");
    space(a, "s"); run(a, "r", "w", "s"); a.sqlite.exec("INSERT INTO run_turns(run_id,turn_index) VALUES('r',0)"); await drain(a);
    const hub = await createBridgeTestHub(), b = await node(hub, "B"); await drain(b); b.sqlite.exec("DELETE FROM providers");
    const envelopes = (await staging.inspect("account")).map((record) => record.envelope);
    await hub.connect("A").push("account", envelopes.filter((e) => bodyOf(e).table === "runs").map(hub.sign));
    await hub.connect("A").push("run:r", (await staging.inspect("run:r")).map((r) => hub.sign(r.envelope)));
    await b.engine.pull(); await b.engine.pull("run:r"); expect(row(b, "runs", "r")).toBeUndefined();
    await b.engine.stop();
    b.engine = createBridgeEngine({ sqlite: b.sqlite, backendId: "B", recordKey: key, codec: hub.codec("B"), transport: hub.connect("B"), experimentalAtlas: true });
    await hub.connect("A").push("account", envelopes.filter((e) => bodyOf(e).table !== "runs").map(hub.sign)); await b.engine.pull();
    expect(row(b, "workspaces", "w")).toBeTruthy(); expect(row(b, "runs", "r")).toBeUndefined();
    b.sqlite.exec("INSERT INTO providers(id,kind,display_name) VALUES('claude_code','agent_runtime','Claude')"); await b.engine.retryParked();
    expect(row(b, "runs", "r")).toMatchObject({ workspace_id: "w", space_id: "s" }); expect(rows(b, "run_turns")).toHaveLength(1);
    expect(b.sqlite.prepare("SELECT * FROM bridge_parked").all()).toEqual([]); expect(b.engine.pending()).toEqual([]);
  });

  it("retains records from a newer schema until the receiving backend upgrades", async () => {
    const hub = await createBridgeTestHub(), a = await node(hub, "A", { schemaVersion: futureSchema }), b = await node(hub, "B");
    space(a, "new-schema"); await drain(a); await b.engine.pull();
    expect(row(b, "spaces", "new-schema")).toBeUndefined(); expect(b.sqlite.prepare("SELECT reason FROM bridge_parked WHERE reason='schema'").get()).toBeTruthy();
    await b.engine.stop(); b.engine = createBridgeEngine({ sqlite: b.sqlite, backendId: "B", recordKey: key, codec: hub.codec("B"), transport: hub.connect("B"), schemaVersion: futureSchema, experimentalAtlas: true });
    await b.engine.retryParked(); expect(row(b, "spaces", "new-schema")).toBeTruthy(); expect(b.sqlite.prepare("SELECT * FROM bridge_parked").all()).toEqual([]);
  });

  it("drops records of a retired table instead of parking them, unless they come from a newer schema", async () => {
    const hub = await createBridgeTestHub(), a = await node(hub, "A"), b = await node(hub, "B");
    run(a, "r"); a.sqlite.exec("INSERT INTO run_turns(run_id,turn_index) VALUES('r',0)"); await drain(a); await pullAll(b);
    const logged = (await hub.inspect("run:r")).map((record) => record.envelope).find((envelope) => bodyOf(envelope).table === "run_turns")!;
    const retired = (pk: string, schemaVersion: number) => {
      const keys = bridgeRecordKeys(key, "provider_session_entries", pk, "row");
      return hub.sign(bridgeTestCodec.seal({ ...logged.header, rowKey: keys.rowKey, registerKey: keys.registerKey!, hlc: { physicalMs: Date.now(), counter: 0 } } as BridgeEnvelope["header"],
        { ...(bodyOf(logged) as BridgeUpsertBody), table: "provider_session_entries", pk, register: "row", schemaVersion, values: { id: pk, run_id: "r" } }));
    };
    await hub.connect("A").push("run:r", [retired("current", BRIDGE_SCHEMA_VERSION)]); await b.engine.pull("run:r");
    expect(b.sqlite.prepare("SELECT count(*) AS n FROM bridge_parked").get()).toEqual({ n: 0 });
    expect(b.sqlite.prepare("SELECT count(*) AS n FROM bridge_row_clock WHERE table_name='provider_session_entries'").get()).toEqual({ n: 0 });
    await hub.connect("A").push("run:r", [retired("reintroduced", futureSchema)]); await b.engine.pull("run:r");
    expect(b.sqlite.prepare("SELECT reason FROM bridge_parked").all()).toEqual([{ reason: "schema" }]);
  });

  it.each(["workspace_activity", "reviews", "review_findings"])("discards incoming and parked %s while syncing the workspace", async (table) => {
    const hub = await createBridgeTestHub(), a = await node(hub, "A"), b = await node(hub, "B");
    project(a, "shared");
    await drain(a);
    const workspace = (await hub.inspect("account")).map((record) => record.envelope)
      .find((envelope) => bodyOf(envelope).table === "workspaces");
    if (!workspace || workspace.header.op !== "upsert") throw new Error("Missing workspace publication");
    const header = workspace.header;
    const retiredRow = (pk: string) => {
      const keys = bridgeRecordKeys(key, table, pk, "row");
      const values: BridgeUpsertBody["values"] = table === "workspace_activity"
        ? { id: pk, workspace_id: "shared-workspace", type: "commit", title: "Old commit", summary: null, metadata: null, ref_id: null, created_at: 1 }
        : table === "reviews"
          ? { id: pk, workspace_id: "shared-workspace", title: "Old review", summary: null, status: "open", run_id: null, metadata: null, created_at: 1, updated_at: 1 }
          : { id: pk, review_id: "old-review", severity: "info", file: "example.ts", line_start: null, line_end: null, message: "Old finding", reason: "Reason", suggestion: null, validated: 0, is_approved: 0, metadata: null, created_at: 1 };
      return hub.sign(bridgeTestCodec.seal(
        { ...header, rowKey: keys.rowKey, registerKey: keys.registerKey! },
        { table, pk, register: "row", schemaVersion: 3, values, refs: {}, blobRefs: [] },
      ));
    };
    b.sqlite.prepare("INSERT INTO bridge_parked(stream, seq, envelope, reason) VALUES ('account', 10000, ?, 'dependency')")
      .run(JSON.stringify(retiredRow("already-parked")));
    await hub.connect("A").push("account", [retiredRow("incoming")]);
    await b.engine.pull();

    expect(row(b, "workspaces", "shared-workspace")).toMatchObject({ name: "shared" });
    expect(b.sqlite.prepare("SELECT * FROM bridge_parked").all()).toEqual([]);
    expect(b.sqlite.prepare("SELECT pk FROM bridge_row_clock WHERE table_name = ?").all(table)).toEqual([]);
  });

  it("resolves equal HLCs by origin regardless of push order", async () => {
    const hub = await createBridgeTestHub(), a = await node(hub, "A"), b = await node(hub, "B"); space(a, "s"); await settle(a, b);
    const future = Date.now() + 100_000;
    for (const n of [a, b]) { n.sqlite.prepare("UPDATE bridge_clock SET physical_ms=?,counter=0").run(future); n.sqlite.prepare("UPDATE spaces SET name=? WHERE id='s'").run(n.id); }
    await drain(b); await drain(a); await pullAll(a); await pullAll(b);
    expect(row(a, "spaces", "s")?.name).toBe("B"); expect(row(b, "spaces", "s")?.name).toBe("B");
    await hub.compact(); expect((await hub.inspect("account")).filter((r) => bodyOf(r.envelope).table === "spaces")).toHaveLength(1);
  });

  const orders = [[0,1,2], [0,2,1], [1,0,2], [1,2,0], [2,0,1], [2,1,0]];
  it.each(orders)("allows all three same-named Spaces in arrival order %s %s %s", async (...order) => {
    const hub = await createBridgeTestHub(), target = await node(hub, "T"); await drain(target);
    for (const index of order) {
      const n = await node(await createBridgeTestHub(), `N${index}`); space(n, `s${index}`, "Same name"); await drain(n);
      const record = (await n.hub.inspect("account")).find((entry) => bodyOf(entry.envelope).table === "spaces")!;
      await hub.connect(n.id).push("account", [hub.sign(record.envelope)]); await target.engine.pull();
    }
    expect(rows(target, "spaces").map((s) => [s.id, s.name, s.slug])).toEqual([0,1,2].map((i) => [`s${i}`, "Same name", "Same name"]));
  });

  it.each(orders)("merges equal content into the same survivor in arrival order %s %s %s", async (...order) => {
    const hub = await createBridgeTestHub(), target = await node(hub, "T"); collection(target, "c"); await drain(target);
    const records: BridgeEnvelope[] = [], clock = Date.now() + 60_000;
    for (let index = 0; index < 3; index++) {
      const n = await node(await createBridgeTestHub(), `N${index}`); collection(n, "c");
      n.sqlite.prepare("UPDATE bridge_clock SET physical_ms=?,counter=0").run(clock + index);
      source(n, ["c-src", "b-src", "a-src"][index], "c"); await drain(n);
      records.push((await n.hub.inspect("account")).find((entry) => bodyOf(entry.envelope).table === "collection_sources")!.envelope);
    }
    for (const index of order) { await hub.connect(`N${index}`).push("account", [hub.sign(records[index])]); await target.engine.pull(); }
    expect(rows(target, "collection_sources").map((s) => [s.id, s.name])).toEqual([["a-src", "a-src"]]);
    expect(target.sqlite.prepare("SELECT alias_pk,canonical_pk FROM bridge_aliases ORDER BY alias_pk").all()).toEqual([{ alias_pk: "b-src", canonical_pk: "a-src" }, { alias_pk: "c-src", canonical_pk: "a-src" }]);
    expect(target.engine.pending()).toEqual([]);
  });

  it("retargets a losing row's pending favourite, then deletes every transitive alias before a fresh third backend pulls", async () => {
    const hub = await createBridgeTestHub(), a = await node(hub, "A"), b = await node(hub, "B");
    item(a, "b-id", null, "run-output"); item(b, "c-id", null, "run-output"); await drain(a); await drain(b);
    const staging = await createBridgeTestHub(), other = await node(staging, "O"); item(other, "a-id", null, "run-output"); await drain(other);
    b.sqlite.exec("UPDATE bridge_clock SET physical_ms=physical_ms+1000");
    b.sqlite.exec("UPDATE atlas_items SET is_favorite=1 WHERE id='c-id'"); await b.engine.pull();
    expect(rows(b, "atlas_items").map((r) => r.id)).toEqual(["b-id"]);
    expect(b.engine.pending().filter((entry) => entry.table_name === "atlas_items")).toMatchObject([{ pk: "b-id", register: "metadata" }]);
    await settle(b, a); expect(row(a, "atlas_items", "b-id")?.is_favorite).toBe(1);
    await hub.connect("O").push("account", (await staging.inspect("account")).filter((r) => bodyOf(r.envelope).table === "atlas_items").map((r) => hub.sign(r.envelope)));
    await b.engine.pull(); expect(rows(b, "atlas_items").map((r) => r.id)).toEqual(["a-id"]);
    expect(row(b, "atlas_items", "a-id")?.is_favorite).toBe(1);
    b.sqlite.exec("DELETE FROM atlas_items WHERE id='a-id'");
    expect(b.engine.pending().filter((entry) => entry.op === "delete").map((entry) => entry.pk).sort()).toEqual(["a-id", "b-id", "c-id"]);
    await drain(b); await hub.compact(); const c = await node(hub, "C");
    expect(rows(c, "atlas_items")).toEqual([]); expect(c.sqlite.prepare("SELECT pk FROM bridge_tombstones WHERE table_name='atlas_items' ORDER BY pk").all()).toEqual([{ pk: "a-id" }, { pk: "b-id" }, { pk: "c-id" }]);
    item(c, "fresh", null, "run-output"); await settle(c, b); expect(row(b, "atlas_items", "fresh")).toBeTruthy();
  });

  it.each([true, false])("keeps changed outputs as separate files with deterministic source-key ownership (reverse: %s)", async (reverse) => {
    const staging = await createBridgeTestHub(), a = await node(staging, "A"), b = await node(staging, "B");
    item(a, "a", null, "output", "bytes-one"); item(b, "b", null, "output", "bytes-two"); await drain(a); await drain(b);
    const hub = await createBridgeTestHub(), target = await node(hub, "T");
    const records = (await staging.inspect("account")).filter((r) => bodyOf(r.envelope).table === "atlas_items"); if (reverse) records.reverse();
    for (const record of records) { await hub.connect(record.envelope.header.origin).push("account", [hub.sign(record.envelope)]); await target.engine.pull(); }
    expect(rows(target, "atlas_items").map((r) => [r.id, r.source_key, r.content_hash])).toEqual([["a", "output", "bytes-one"], ["b", null, "bytes-two"]]);
  });

  it("closes a deleted run's stream, preserves its whole root tombstone, and blocks a second writer", async () => {
    const hub = await createBridgeTestHub(), a = await node(hub, "A"), b = await node(hub, "B");
    run(a, "r"); a.sqlite.exec("INSERT INTO run_turns(run_id,turn_index) VALUES('r',0)"); await settle(a, b);
    const turn = (await hub.inspect("run:r"))[0].envelope;
    const forged = structuredClone(turn); forged.header.origin = "B"; forged.header.owner = "B";
    expect(await hub.connect("B").push("run:r", [hub.sign(forged)])).toEqual([{ error: "notOwner" }]);
    a.sqlite.exec("DELETE FROM runs WHERE id='r'"); await drain(a);
    const tombstone = (await hub.inspect("account")).find((r) => r.envelope.header.op === "delete")!;
    await hub.compact(); expect((await hub.inspect("run:r"))).toEqual([]); expect((await hub.inspect("account"))).toContainEqual(tombstone);
    await b.engine.pull(); expect(row(b, "runs", "r")).toBeUndefined(); expect(rows(b, "run_turns")).toEqual([]);
    expect(await hub.connect("A").push("run:r", [turn])).toMatchObject([{ deleted: tombstone.envelope }]);
    const c = await node(hub, "C"); expect(row(c, "runs", "r")).toBeUndefined();
  });

  it("keeps an owned register out of another backend's reach, so the owner's value survives compaction", async () => {
    const hub = await createBridgeTestHub(), a = await node(hub, "A"), b = await node(hub, "B");
    project(a, "p"); await settle(a, b);
    const owned = (await hub.inspect("account")).find((r) => bodyOf(r.envelope).table === "projects")!.envelope;
    // The project's register key under a row key B could own, far ahead of A's clock.
    const forged = structuredClone(owned); forged.header.origin = "B"; forged.header.owner = "B"; forged.header.rowKey = "x".repeat(22);
    forged.header.hlc = { physicalMs: Number.MAX_SAFE_INTEGER, counter: 0 };
    expect(await hub.connect("B").push("account", [hub.sign(forged)])).toEqual([{ error: "notOwner" }]);
    await hub.compact(); const c = await node(hub, "C"); await pullAll(c);
    expect(row(c, "projects", "p")).toMatchObject({ owner_backend_id: "A" }); expect(c.engine.unverified()).toBe(0);
  });

  it("protects fixed identities and supports explicitly disabling Atlas capture", async () => {
    const hub = await createBridgeTestHub(), a = await node(hub, "A", { experimentalAtlas: false }); space(a, "claude");
    expect(() => a.sqlite.exec("DELETE FROM spaces WHERE id='claude'")).toThrow(/archived/);
    expect(() => a.sqlite.exec("DELETE FROM accounts WHERE id='default'")).toThrow(/archived/);
    item(a, "not-yet-enabled"); expect(a.engine.pending().some((entry) => entry.table_name === "atlas_items")).toBe(false);
    await drain(a); await a.engine.stop();
    a.engine = createBridgeEngine({ sqlite: a.sqlite, backendId: "A", recordKey: key, codec: hub.codec("A"), transport: hub.connect("A"), experimentalAtlas: true });
    item(a, "pending-atlas"); await a.engine.stop();
    a.engine = createBridgeEngine({ sqlite: a.sqlite, backendId: "A", recordKey: key, codec: hub.codec("A"), transport: hub.connect("A"), experimentalAtlas: false });
    expect(await a.engine.push()).toBe(0);
    expect(a.engine.pending().filter((entry) => entry.pk === "pending-atlas")).toHaveLength(3);
    expect((await hub.inspect("account")).some((record) => bodyOf(record.envelope).table === "atlas_items")).toBe(false);
  });

  it("resumes a durable backfill and captures writes from a second SQLite connection while the engine is stopped", async () => {
    const hub = await createBridgeTestHub(), a = await node(hub, "A"); space(a, "s"); await drain(a);
    const dir = mkdtempSync(join(tmpdir(), "mains-bridge-b2-")); cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const path = join(dir, "db.sqlite"); await a.sqlite.backup(path); await a.engine.stop();
    const db = new Database(path); cleanups.push(() => db.close()); db.pragma("foreign_keys=ON");
    db.exec("UPDATE spaces SET name='while stopped' WHERE id='s'");
    // No connection-specific UDF registration was needed to execute the capture triggers.
    const firstGeneration = (db.prepare("SELECT generation FROM bridge_outbox WHERE pk='s'").get() as { generation: number }).generation;
    db.exec("UPDATE bridge_config SET backfill_done=0,backfill_table='spaces',backfill_pk=NULL");
    const engine = createBridgeEngine({ sqlite: db, backendId: "A", recordKey: key, codec: hub.codec("A"), transport: hub.connect("A"), experimentalAtlas: true });
    expect((await engine.backfill(1)).done).toBe(false);
    await engine.stop();
    const restarted = createBridgeEngine({ sqlite: db, backendId: "A", recordKey: key, codec: hub.codec("A"), transport: hub.connect("A"), experimentalAtlas: true });
    while (!(await restarted.backfill(2)).done) { /* Resume after the durable cursor. */ }
    expect(restarted.pending().find((entry) => entry.pk === "s")?.generation).toBe(firstGeneration);
    await restarted.push(); const b = await node(hub, "B"); expect(row(b, "spaces", "s")?.name).toBe("while stopped");
    const writer = new Database(path); cleanups.push(() => writer.close()); writer.pragma("foreign_keys=ON"); writer.exec("UPDATE spaces SET name='other connection' WHERE id='s'");
    expect(restarted.pending().find((entry) => entry.pk === "s")!.generation).toBeGreaterThan(firstGeneration);
    await restarted.push(); await b.engine.pull(); expect(row(b, "spaces", "s")?.name).toBe("other connection");
  });
});

describe("Bridge verification and interrupted transfers", () => {
  it.each(["different row", "upsert", "stripped body", "changed routing key"])("refuses a bogus deleted ACK (%s) without losing the local row, and takes the genuine tombstone from the log", async (variant) => {
    const hub = await createBridgeTestHub(), raw = hub.connect("B"); let forged: BridgeEnvelope | undefined;
    const transport: BridgeTransport = { ...raw, async push(stream, records) { return forged ? records.map((envelope) => ({ deleted: forged!, publicationId: envelope.auth?.publicationId ?? "" })) : raw.push(stream, records); } };
    const a = await node(hub, "A"), b = await node(hub, "B", { transport }); collection(a, "c"); collection(a, "other"); await settle(a, b);
    const oldUpsert = (await hub.inspect("account")).find((r) => bodyOf(r.envelope).pk === "c")!.envelope;
    a.sqlite.exec("DELETE FROM collections WHERE id='c'; DELETE FROM collections WHERE id='other'"); await drain(a);
    const tombstone = (await hub.inspect("account")).find((r) => r.envelope.header.op === "delete" && bodyOf(r.envelope).pk === "c")!.envelope;
    forged = structuredClone(tombstone);
    if (variant === "different row") forged = (await hub.inspect("account")).find((r) => r.envelope.header.op === "delete" && bodyOf(r.envelope).pk === "other")!.envelope;
    if (variant === "upsert") forged = oldUpsert;
    if (variant === "stripped body") forged.body.payload = "{}";
    if (variant === "changed routing key") forged.header.rowKey = "tampered";
    b.sqlite.exec("UPDATE collections SET name='offline draft' WHERE id='c'");
    await expect(b.engine.push()).rejects.toThrow(/invalid deletion/);
    expect(row(b, "collections", "c")?.name).toBe("offline draft"); expect(b.engine.pending().some((entry) => entry.pk === "c")).toBe(true);
    expect(b.sqlite.prepare("SELECT applying FROM bridge_state").get()).toEqual({ applying: 0 });
    forged = undefined; await b.engine.pull(); expect(row(b, "collections", "c")).toBeUndefined();
  });

  it("never applies a remote deletion its codec rejects, and re-checks it on the next engine", async () => {
    const hub = await createBridgeTestHub(), a = await node(hub, "A"); let rejectDelete = false;
    const open = vi.fn((envelope: BridgeEnvelope) => { if (rejectDelete && envelope.header.op === "delete") throw new Error("authentication failed"); return bridgeTestCodec.open(envelope); });
    const b = await node(hub, "B", { codec: { ...bridgeTestCodec, open } }); collection(a, "c"); await settle(a, b);
    a.sqlite.exec("DELETE FROM collections WHERE id='c'"); await drain(a);
    rejectDelete = true;
    await b.engine.pull(); expect(row(b, "collections", "c")).toBeTruthy(); expect(b.engine.unverified()).toBe(1);
    rejectDelete = false; await b.engine.stop();
    const restarted = createBridgeEngine({ sqlite: b.sqlite, backendId: "B", recordKey: key, codec: hub.codec("B", { ...bridgeTestCodec, open }), transport: b.transport, experimentalAtlas: true });
    cleanups.push(() => void restarted.stop());
    await restarted.pull(); expect(row(b, "collections", "c")).toBeUndefined(); expect(restarted.unverified()).toBe(0);
    expect(open.mock.calls.filter(([e]) => e.header.op === "delete").length).toBeGreaterThan(1);
  });

  it("rolls back the whole incoming batch if recovery fails and retries it at the old cursor", async () => {
    const hub = await createBridgeTestHub(), a = await node(hub, "A"); let fail = true;
    const b = await node(hub, "B", { recover: () => { if (fail) throw new Error("recovery failed"); } });
    collection(a, "c"); source(a, "src", "c"); await settle(a, b);
    const cursor = b.sqlite.prepare("SELECT * FROM bridge_cursors").all(); a.sqlite.exec("DELETE FROM collections WHERE id='c'"); await drain(a);
    await expect(b.engine.pull()).rejects.toThrow("recovery failed"); expect(row(b, "collections", "c")).toBeTruthy(); expect(row(b, "collection_sources", "src")).toBeTruthy();
    expect(b.sqlite.prepare("SELECT * FROM bridge_cursors").all()).toEqual(cursor); expect(b.sqlite.prepare("SELECT applying FROM bridge_state").get()).toEqual({ applying: 0 });
    fail = false; await b.engine.pull(); expect(row(b, "collections", "c")).toBeUndefined();
  });

  it("drains a push in flight before starting a full pull", async () => {
    const hub = await createBridgeTestHub(), raw = hub.connect("A"), gate = deferred<void>(), entered = deferred<void>(); let delay = false; const calls: string[] = [];
    const transport: BridgeTransport = { async push(stream, records) { calls.push("push"); const result = await raw.push(stream, records); if (delay) { entered.resolve(); await gate.promise; } calls.push("ack"); return result; },
      async pull(stream, after, limit) { calls.push("pull"); return raw.pull(stream, after, limit); } };
    const a = await node(hub, "A", { transport }); await drain(a); calls.length = 0; delay = true; space(a, "s");
    const pushing = a.engine.push(); await entered.promise; const pulling = a.engine.fullPull();
    await Promise.resolve(); expect(calls).toEqual(["push"]); gate.resolve(); await pushing; await pulling; expect(calls).toEqual(["push", "ack", "pull"]);
    expect(a.engine.pending()).toEqual([]);
  });

  it("gives a reused attachment to each lazy run stream, including after the original run is deleted", async () => {
    const hub = await createBridgeTestHub(), a = await node(hub, "A"), b = await node(hub, "B");
    await drain(b);
    run(a, "original"); a.sqlite.exec("INSERT INTO run_attachments(id,name,type,mime_type,storage_key,byte_size,content_hash) VALUES('att','x.png','image','image/png','attachments/x',3,'hash'); INSERT INTO run_attachment_refs(run_id,attachment_id,input_key,ordinal) VALUES('original','att','input',0)"); await drain(a);
    run(a, "fork"); a.sqlite.exec("INSERT INTO run_attachment_refs(run_id,attachment_id,input_key,ordinal) VALUES('fork','att','input',0)"); await drain(a);
    a.sqlite.exec("DELETE FROM runs WHERE id='original'"); await drain(a); await hub.compact();
    await b.engine.pull(); await b.engine.pull("run:fork"); expect(row(b, "run_attachments", "att")).toBeTruthy();
    expect(b.sqlite.prepare("SELECT run_id,attachment_id FROM run_attachment_refs").all()).toEqual([{ run_id: "fork", attachment_id: "att" }]);
    expect(b.sqlite.prepare("SELECT * FROM bridge_parked").all()).toEqual([]); expect(b.engine.pending()).toEqual([]);
  });

  it("uses remote fixed-id configuration before backfilling an existing backend, while preserving its new local rows", async () => {
    const hub = await createBridgeTestHub(), a = await node(hub, "A"); space(a, "claude", "Custom Claude"); collection(a, "remote"); await drain(a);
    const fixture = createTestDb(); cleanups.push(fixture.cleanup); const sqlite = fixture.sqlite;
    sqlite.exec("INSERT INTO accounts(id) VALUES('default'); INSERT INTO app_settings(id,account_id,backend_id) VALUES('default','default','B'); INSERT INTO spaces(id,account_id,name,slug) VALUES('claude','default','Installation default','claude'); INSERT INTO collections(id,account_id,name) VALUES('local','default','Local collection')");
    const engine = createBridgeEngine({ sqlite, backendId: "B", recordKey: key, codec: hub.codec("B"), transport: hub.connect("B") }); await engine.bootstrap(1);
    expect(sqlite.prepare("SELECT name FROM spaces WHERE id='claude'").get()).toEqual({ name: "Custom Claude" });
    expect(engine.pending().map((entry) => [entry.table_name, entry.pk])).toEqual([["collections", "local"]]);
    await engine.push(); await a.engine.pull(); expect(row(a, "collections", "local")?.name).toBe("Local collection");
  });
});

describe("Bridge scope and projection repair", () => {
  it("keeps a Local only project's runs and their required children out of transfer, without blocking an optional Atlas source", async () => {
    const hub = await createBridgeTestHub(), a = await node(hub, "A"), b = await node(hub, "B");
    a.sqlite.exec("INSERT INTO projects(id,owner_backend_id,account_id,name,root_path) VALUES('p','A','default','Private','/private'); INSERT INTO workspaces(id,owner_backend_id,account_id,project_id,name,root_path) VALUES('w','A','default','p','Private','/private'); INSERT INTO bridge_exclusions(table_name,pk) VALUES('projects','p')");
    run(a, "private", "w"); a.sqlite.exec("INSERT INTO run_turns(run_id,turn_index) VALUES('private',0)"); item(a, "i", "private");
    await settle(a, b);
    expect(row(b, "projects", "p")).toBeUndefined(); expect(row(b, "workspaces", "w")).toBeUndefined(); expect(row(b, "runs", "private")).toBeUndefined(); expect(rows(b, "run_turns")).toEqual([]);
    expect(row(b, "atlas_items", "i")?.source_run_id).toBeNull(); expect(b.sqlite.prepare("SELECT * FROM bridge_pending_links").all()).toEqual([]);
  });

  it("repairs a missing physical projection from a full pull even when its register clock already exists", async () => {
    const hub = await createBridgeTestHub(), a = await node(hub, "A"), b = await node(hub, "B"); space(a, "s"); await settle(a, b);
    b.sqlite.exec("UPDATE bridge_state SET applying=1; DELETE FROM spaces WHERE id='s'; UPDATE bridge_state SET applying=0");
    expect(b.sqlite.prepare("SELECT * FROM bridge_row_clock WHERE table_name='spaces' AND pk='s'").get()).toBeTruthy();
    await b.engine.fullPull( "account", 1); expect(row(b, "spaces", "s")).toBeTruthy(); expect(b.engine.pending()).toEqual([]);
  });

  it("parks Atlas deletes too until Atlas replication is explicitly enabled", async () => {
    const hub = await createBridgeTestHub(), a = await node(hub, "A"), b = await node(hub, "B", { experimentalAtlas: false }); item(a, "i");
    item(b, "i"); await drain(a); a.sqlite.exec("DELETE FROM atlas_items WHERE id='i'"); await drain(a); await hub.compact();
    await b.engine.pull(); expect(row(b, "atlas_items", "i")).toBeTruthy(); expect(b.sqlite.prepare("SELECT reason FROM bridge_parked").get()).toEqual({ reason: "disabled" });
    await b.engine.stop(); b.engine = createBridgeEngine({ sqlite: b.sqlite, backendId: "B", recordKey: key, codec: hub.codec("B"), transport: hub.connect("B"), experimentalAtlas: true });
    await b.engine.retryParked(); expect(row(b, "atlas_items", "i")).toBeUndefined();
  });
});

describe("Bridge delayed publication and integer repair", () => {
  it("keeps the newer register on the hub when an offline older edit is pushed later", async () => {
    const hub = await createBridgeTestHub(), a = await node(hub, "A"), b = await node(hub, "B"); space(a, "s"); await settle(a, b);
    a.sqlite.exec("UPDATE spaces SET name='older pending' WHERE id='s'");
    b.sqlite.exec("UPDATE bridge_clock SET physical_ms=physical_ms+1000; UPDATE spaces SET name='newer published' WHERE id='s'");
    await drain(b); await drain(a); await hub.compact(); await a.engine.pull(); await b.engine.pull();
    expect(row(a, "spaces", "s")?.name).toBe("newer published"); expect(row(b, "spaces", "s")?.name).toBe("newer published");
    const wire = (await hub.inspect("account")).find((record) => bodyOf(record.envelope).table === "spaces")!;
    expect((bodyOf(wire.envelope) as BridgeUpsertBody).values.name).toBe("newer published");
  });

  it("repairs integer projections and their FK mappings after corruption without changing their wire identity", async () => {
    const hub = await createBridgeTestHub(), a = await node(hub, "A"), b = await node(hub, "B"); run(a, "r");
    a.sqlite.exec("INSERT INTO run_turns(run_id,turn_index,response_content) VALUES('r',0,'answer'); INSERT INTO run_turn_changes(id,run_id,turn_id,diff_text,files_json) VALUES('patch','r',1,'diff','[]')"); await settle(a, b);
    for (const n of [a, b]) {
      const old = rows(n, "run_turns")[0];
      n.sqlite.exec("UPDATE bridge_state SET applying=1; DELETE FROM run_turns; UPDATE bridge_state SET applying=0");
      await n.engine.fullPull("run:r");
      const repaired = rows(n, "run_turns")[0]; expect(repaired.response_content).toBe("answer"); expect(repaired.id).not.toBe(old.id);
      expect(row(n, "run_turn_changes", "patch")?.turn_id).toBe(repaired.id); expect(n.sqlite.pragma("foreign_key_check")).toEqual([]);
    }
    a.sqlite.exec("UPDATE run_turns SET response_content='edited after repair' WHERE run_id='r'");
    expect(a.engine.pending().map((entry) => entry.pk)).toEqual(["r:1"]);
    await drain(a); await b.engine.pull("run:r"); expect(rows(b, "run_turns")[0].response_content).toBe("edited after repair"); expect(rows(b, "run_turns")).toHaveLength(1);
  });
});

describe("Bridge references into natural-key aliases", () => {
  it.each([true, false])("rewrites and deduplicates composite references, including their pending edits and later delete (loser published: %s)", async (publishLoser) => {
    const hub = await createBridgeTestHub(), a = await node(hub, "A"), b = await node(hub, "B");
    a.sqlite.exec("INSERT INTO atlas_items(id,account_id,kind,title) VALUES('page','default','page','Page'); INSERT INTO atlas_page_revisions(id,item_id,version,title,blocks_json,markdown,actor) VALUES('rev','page',1,'Page','[]','','user')"); await settle(a, b);
    item(a, "a-file", null, "output"); item(b, "b-file", null, "output");
    a.sqlite.exec("INSERT INTO atlas_page_file_refs(revision_id,file_id) VALUES('rev','a-file')");
    b.sqlite.exec("INSERT INTO atlas_page_file_refs(revision_id,file_id) VALUES('rev','b-file')");
    await drain(a); if (publishLoser) await drain(b);
    await b.engine.pull(); await settle(b, a);
    for (const n of [a, b]) {
      expect(n.sqlite.prepare("SELECT * FROM atlas_page_file_refs").all()).toEqual([{ revision_id: "rev", file_id: "a-file" }]);
      expect(n.sqlite.prepare("SELECT * FROM bridge_parked").all()).toEqual([]); expect(n.sqlite.pragma("foreign_key_check")).toEqual([]);
      await n.engine.fullPull();
    }
    const deleting = publishLoser ? a : b;
    deleting.sqlite.exec("DELETE FROM atlas_page_file_refs WHERE revision_id='rev' AND file_id='a-file'");
    expect(deleting.engine.pending().filter((entry) => entry.op === "delete").map((entry) => entry.pk).sort()).toEqual(['["rev","a-file"]', '["rev","b-file"]']);
    await drain(deleting); await hub.compact(); const c = await node(hub, "C");
    expect(c.sqlite.prepare("SELECT * FROM atlas_page_file_refs").all()).toEqual([]); expect(c.sqlite.prepare("SELECT * FROM bridge_parked").all()).toEqual([]);
  });
});
