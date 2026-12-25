import type Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb } from "../../../test/setup-db";
import type { DatabaseInstance } from "../../db/types";
import { ATLAS_COVER_SOURCE_PREFIX } from "@mains/contracts/atlas-covers";

let sqlite: Database.Database;
let db: DatabaseInstance;
let cleanup: (() => void) | undefined;

vi.mock("../../db/client", () => ({
  getSqlite: () => sqlite,
  getDb: () => db,
}));

import { buildFtsQuery, searchRepo } from "./search.repo";
import { searchService } from "./search.service";
import { runsRepo } from "../runs/runs.repo";

describe("searchRepo full-text chat search", () => {
  beforeEach(() => {
    const testDb = createTestDb();
    ({ db, sqlite } = testDb);
    cleanup = testDb.cleanup;

    sqlite.exec(`
      INSERT INTO accounts(id) VALUES ('account-1'), ('account-2');
      INSERT INTO providers(id, kind, display_name)
      VALUES ('codex', 'agent_runtime', 'Codex');
      INSERT INTO runs(id, account_id, provider_id, title, is_archived, owner_backend_id) VALUES
        ('run-1', 'account-1', 'codex', 'Gyroscope', 0, 'test-backend'),
        ('run-2', 'account-1', 'codex', 'Physics notes', 0, 'test-backend'),
        ('run-other-account', 'account-2', 'codex', 'Private physics', 0, 'test-backend'),
        ('run-archived', 'account-1', 'codex', 'Old physics', 1, 'test-backend');
      INSERT INTO run_artifacts(run_id, kind, content, metadata) VALUES
        ('run-1', 'user-prompt', 'How does gyroscopic precession work?', '{}'),
        ('run-1', 'report', 'Precession reverses when the spin reverses.', '{}'),
        ('run-2', 'report', 'Increase gravity to accelerate precession.', '{}'),
        ('run-other-account', 'report', 'Private precession detail.', '{}'),
        ('run-archived', 'report', 'Archived precession detail.', '{}'),
        ('run-2', 'log', 'Diagnostic precession noise.', '{}');
    `);
  });

  afterEach(() => {
    cleanup?.();
    cleanup = undefined;
  });

  it("returns the best matching message once per visible account-scoped run", () => {
    const rows = searchRepo.findMessages({
      accountId: "account-1",
      query: "precess",
      limit: 10,
    });

    expect(rows).toHaveLength(2);
    expect(new Set(rows.map((row) => row.id))).toEqual(
      new Set(["run-1", "run-2"]),
    );
    expect(rows.every((row) => row.matchSnippet.toLowerCase().includes("precess"))).toBe(
      true,
    );
  });

  it("quotes FTS operators and punctuation as literal prefix terms", () => {
    expect(buildFtsQuery(' C++ "gyro" OR precession? ')).toBe(
      '"C"* AND "gyro"* AND "OR"* AND "precession"*',
    );
    expect(buildFtsQuery("🛰️")).toBeNull();
  });

  it("pages matches within one conversation and uses the same message cursor as bounded history", () => {
    const insert = sqlite.prepare("INSERT INTO run_artifacts(run_id, kind, content, metadata, created_at) VALUES (?, ?, ?, ?, ?)");
    const first = Number(insert.run("run-1", "report", "Optik ölçüm", "{}", 11).lastInsertRowid);
    for (let turn = 0; turn < 140; turn++) {
      insert.run("run-1", "user-prompt", `Question ${turn}`, "{}", 20 + turn * 2);
      insert.run("run-1", "report", `Ölçüm ${turn}`, "{}", 21 + turn * 2);
    }
    const speech = '{"voice":true,"streamId":"speech","voiceStartedAt":12000}';
    insert.run("run-1", "report", "Önceki sesli ölçüm", speech, 399);
    const voice = Number(insert.run("run-1", "report", "Sesli ölçüm", speech, 400).lastInsertRowid);
    const otherVoice = Number(insert.run("run-1", "report", "Başka ölçüm", '{"voice":true,"streamId":"other","voiceStartedAt":13000}', 401).lastInsertRowid);
    insert.run("run-2", "report", "Ölçüm", "{}", 10);
    insert.run("run-1", "report", "Ölçüm", '{"inputSource":"voice"}', 10);
    insert.run("run-1", "report", "Ölçüm", '{"isFromSubagent":true}', 10);
    insert.run("run-1", "user-prompt", "Ölçüm", '{"assistantTaskInput":{"kind":"status"}}', 10);
    insert.run("run-1", "log", "Ölçüm", "{}", 10);

    const input = { accountId: "account-1", runId: "run-1", query: "olcu", offset: 0 };
    const matches = searchRepo.findChatMessages(input);
    expect(matches.total).toBe(143);
    expect(matches.items).toHaveLength(50);
    expect(matches.items.slice(0, 3)).toEqual([
      { id: first, timestamp: 11000, source: "artifact", occurrence: 0 },
      { id: voice, timestamp: 12000, source: "artifact", occurrence: 0 },
      { id: otherVoice, timestamp: 13000, source: "artifact", occurrence: 0 },
    ]);
    expect(searchRepo.findChatMessages({ ...input, offset: 100 }).items).toHaveLength(43);
    expect(searchRepo.findChatMessages({ ...input, accountId: "account-2" })).toEqual({ items: [], total: 0 });
    expect(searchRepo.findChatMessages({ ...input, hiddenProviderId: "codex" })).toEqual({ items: [], total: 0 });
    expect(runsRepo.findHistoryPage({ runId: input.runId, direction: "latest" }).artifacts.some(row => row.id === first)).toBe(false);
    const window = runsRepo.findHistoryPage({ runId: input.runId, direction: "newer", cursor: matches.items[0] });
    expect(window.hasNewer).toBe(true);
    expect(window.artifacts.map(row => row.id)).toEqual(expect.arrayContaining([first, voice]));
    expect(window.artifacts.length).toBeLessThan(100);
  });

  it("counts visible word occurrences and pages through repeated words in the same message", () => {
    const insert = sqlite.prepare("INSERT INTO run_artifacts(run_id, kind, content, metadata, created_at) VALUES ('run-1', 'report', ?, '{}', ?)");
    const id = Number(insert.run(`**Blow** ${"blow-up ".repeat(51)} [details](https://example.test/blow) \`blown\``, 1).lastInsertRowid);
    const lastId = Number(insert.run("A blow", 2).lastInsertRowid);
    const input = { accountId: "account-1", runId: "run-1", query: "BLOW", offset: 0 };
    const firstPage = searchRepo.findChatMessages(input);
    expect(firstPage.total).toBe(54);
    expect(firstPage.items).toHaveLength(50);
    expect(firstPage.items.at(-1)).toMatchObject({ id, occurrence: 49 });
    const secondPage = searchRepo.findChatMessages({ ...input, offset: 50 });
    expect(secondPage.total).toBe(54);
    expect(secondPage.items.map(hit => [hit.id, hit.occurrence])).toEqual([[id, 50], [id, 51], [id, 52], [lastId, 0]]);
  });

  it("finds account-owned Atlas items, active Mates and Playbooks without exposing their contents", async () => {
    sqlite.exec(`
      INSERT INTO atlas_items(id, account_id, kind, title, source_key, url, trashed_at) VALUES
        ('page', 'account-1', 'page', 'Launch', NULL, NULL, NULL),
        ('file', 'account-1', 'file', 'Launch brief.pdf', NULL, NULL, NULL),
        ('link', 'account-1', 'bookmark', 'Release notes', NULL, 'https://example.org/launch', NULL),
        ('embedded', 'account-1', 'image', 'Launch chart', 'page:embedded', NULL, NULL),
        ('trashed', 'account-1', 'page', 'Launch trash', NULL, NULL, 100),
        ('private-page', 'account-2', 'page', 'Launch private', NULL, NULL, NULL);
      INSERT INTO playbooks(id, account_id, title, steps) VALUES
        ('book', 'account-1', 'Launch checklist', '[]'), ('private-book', 'account-2', 'Launch checklist', '[]');
    `);
    sqlite.prepare("INSERT INTO atlas_items(id, account_id, kind, title, source_key) VALUES ('cover', 'account-1', 'image', 'Launch cover', ?)")
      .run(`${ATLAS_COVER_SOURCE_PREFIX}cover`);
    const insertMate = sqlite.prepare(`
      INSERT INTO assistants(id, account_id, name, description, instructions, space_id, provider_id, mode, model, effort, settings, space_snapshot, is_archived)
      VALUES (?, ?, ?, 'Plans a launch', 'Private instructions', 'space', 'codex', 'work', 'model', 'medium', '{}', '{}', ?)
    `);
    insertMate.run("mate", "account-1", "Planner", 0);
    insertMate.run("archive", "account-1", "Archived", 1);
    insertMate.run("private-mate", "account-2", "Planner", 0);

    const input = { accountId: "account-1", query: "launch" };
    const results = await searchService.query(input);
    expect(results.map(({ kind, id }) => [kind, id])).toEqual([
      ["atlas", "page"], ["atlas", "file"], ["atlas", "link"], ["mate", "mate"], ["playbook", "book"],
    ]);
    expect(results[0]).toMatchObject({ atlasKind: "page", title: "Launch" });
    expect(JSON.stringify(results)).not.toContain("Private instructions");
    expect((await searchService.query({ ...input, limitPerKind: 1 })).map(({ id }) => id)).toEqual(["page", "mate", "book"]);
  });

  it("searches old titles and visible messages with stable pagination beyond the recent 100 runs", () => {
    const insert = sqlite.prepare("INSERT INTO runs(id, account_id, provider_id, title, created_at, is_archived, owner_backend_id) VALUES (?, 'account-1', 'codex', ?, ?, 0, 'test-backend')");
    for (let index = 0; index < 130; index++) insert.run(`old-${String(index).padStart(3, "0")}`, `Historical telescope ${index}`, index + 1);
    const message = sqlite.prepare("INSERT INTO run_artifacts(run_id, kind, content, metadata) VALUES (?, 'report', 'A rare telescope measurement', '{}')");
    message.run("run-1"); message.run("run-1");
    let cursor: { rank: number; createdAt: number; runId: string } | undefined;
    const found: string[] = [];
    do {
      const page = searchRepo.findConversations({ accountId: "account-1", query: "telescope", limit: 17, cursor });
      found.push(...page.map(row => row.id));
      const last = page.at(-1);
      cursor = page.length === 17 && last ? { rank: last.rank, createdAt: last.createdAt, runId: last.id } : undefined;
    } while (cursor);
    expect(found).toHaveLength(131);
    expect(new Set(found).size).toBe(131);
    expect(found).toContain("old-000");
    expect(found.filter(id => id === "run-1")).toHaveLength(1);
  });

  it("keeps messages account scoped, excludes archives and logs, and returns a bounded matching cursor/snippet", () => {
    const insert = sqlite.prepare("INSERT INTO run_artifacts(run_id, kind, content, metadata) VALUES ('run-1', 'report', 'Hidden search marker', ?)");
    for (const metadata of [{ kind: "thinking" }, { source: "agent_thinking_streaming" }, { source: "assistant.reasoning_delta" }, { agentId: "child" }, { isFromSubagent: true }, { voice: true }, { parentToolCallId: 5 }]) insert.run(JSON.stringify(metadata));
    const rows = searchRepo.findConversations({ accountId: "account-1", query: "precess", limit: 26 });
    expect(new Set(rows.map(row => row.id))).toEqual(new Set(["run-1", "run-2"]));
    expect(rows.every(row => row.artifactId != null && row.messageTime != null && row.matchSnippet!.length <= 400)).toBe(true);
    expect(searchRepo.findConversations({ accountId: "account-1", query: "Diagnostic", limit: 26 })).toEqual([]);
    expect(searchRepo.findConversations({ accountId: "account-1", query: "Private", limit: 26 })).toEqual([]);
    expect(searchRepo.findConversations({ accountId: "account-1", query: "Hidden search marker", limit: 26 })).toEqual([]);
    expect(searchRepo.findConversations({ accountId: "account-1", query: '" OR )*', limit: 26 })).toEqual([]);
  });
});
