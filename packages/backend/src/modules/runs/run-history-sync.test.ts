import { beforeAll, describe, expect, it, vi } from "vitest";
import type { ReadRunHistoryPayload } from "@mains/contracts/runs";
import { encodeWireValue } from "@mains/contracts/ws-protocol";
import { createRunArtifact, createRunTurn, createToolCall } from "../../../test/factories";
import { createTestDb } from "../../../test/setup-db";
import type { DatabaseInstance } from "../../db/types";
import type { RunHistoryPage } from "./runs.dto";
import { mobileHistoryLimits } from "./run-history";
import { createHistorySync } from "./run-history-sync";
import { runsRepo } from "./runs.repo";

let db: DatabaseInstance;
vi.mock("../../db/client", () => ({ getDb: () => db }));

describe("history refresh projections", () => {
  const open = { runId: "r", direction: "latest", historySync: { version: 1 } } as const;
  const client = { clientId: "socket" };
  let page: RunHistoryPage;
  beforeAll(() => {
    const fixture = createTestDb();
    db = fixture.db;
    try {
      const runId = open.runId;
      createRunTurn(db, { runId });
      createRunArtifact(db, { runId, kind: "report", content: "a".repeat(4000) });
      createRunArtifact(db, { runId, kind: "report", content: "second" });
      createToolCall(db, { runId, status: "running" });
      page = runsRepo.findHistoryPage(open);
    } finally { fixture.cleanup(); }
  });
  const refresh = (base: string): ReadRunHistoryPayload => ({
    runId: open.runId, direction: "refresh", cursor: page.start!, end: page.end, historySync: { version: 1, base },
  });

  it("tracks replacements, removals and order independently of row timestamps", () => {
    const sync = createHistorySync();
    const initial = sync(client, open, page);
    const base = initial.historySync!.token;
    const [first, second] = page.artifacts;
    const tool = { ...page.toolCalls[0], status: "done" as const, output: { result: "ok" } };
    const turn = { ...page.turns[0], changes: {
      id: "patch", additions: 1, deletions: 0, files: [], truncated: false, undoneAt: new Date(100),
    } };
    const output = { ...second, id: -7, content: "selected output" };
    const edited = { ...second, content: "edited" };
    const next = { ...page, artifacts: [first, output, edited], toolCalls: [tool], turns: [turn], hasNewer: true };
    const delta = sync(client, refresh(base), next);
    expect(delta).toMatchObject({
      artifacts: [output, edited], toolCalls: [tool], turns: [turn], hasNewer: true,
      historySync: { base, order: { artifacts: [first.id, -7, second.id], toolCalls: [tool.id], turns: [turn.id] } },
    });
    expect(encodeWireValue(delta)).not.toContain(first.content);

    const removed = sync(client, refresh(delta.historySync!.token), {
      ...page, artifacts: [edited, first], toolCalls: [], turns: [],
    });
    expect(removed).toMatchObject({ artifacts: [], toolCalls: [], turns: [], hasNewer: false,
      historySync: { order: { artifacts: [second.id, first.id], toolCalls: [], turns: [] } } });
    expect(sync(client, refresh(base), page).historySync?.base).toBeUndefined();
  });

  it("only sends changed rows when an insertion moves other ids between blocks", () => {
    const sync = createHistorySync();
    const artifacts = Array.from({ length: 96 }, (_, index) => ({
      ...page.artifacts[0], id: index + 1, content: String(index),
    }));
    const initial = sync(client, open, { ...page, artifacts });
    const inserted = { ...artifacts[34], id: 105 };
    const corrected = { ...artifacts[90], content: "corrected" };
    const next = [...artifacts];
    next[90] = corrected;
    next.splice(34, 0, inserted);
    const delta = sync(client, refresh(initial.historySync!.token), { ...page, artifacts: next });
    expect(delta.artifacts).toEqual([inserted, corrected]);
    expect(delta.historySync?.order?.artifacts).toEqual(next.map(row => row.id));
  });

  it("never applies a token to a different client, run, profile or window", () => {
    const sync = createHistorySync();
    const base = sync(client, open, page).historySync!.token;
    const request = refresh(base);
    const moved = { ...page.start!, id: page.start!.id + 1 };
    for (const other of [{ clientId: "other" }, { ...client, deviceId: "phone" }, { ...client, hiddenProviderId: "codex" as const }]) {
      expect(sync(other, request, page).artifacts).toEqual(page.artifacts);
    }
    for (const change of [
      { direction: "older" }, { runId: "other" }, { deferToolOutput: true },
      { profile: "mobile", conversationWindow: true }, { cursor: moved }, { end: moved },
    ] as const) {
      expect(sync(client, { ...request, ...change }, page).historySync?.base).toBeUndefined();
    }
    expect(sync(client, request, { ...page, start: moved }).historySync?.base).toBeUndefined();
    const same = sync(client, request, page);
    expect(same).toMatchObject({ artifacts: [], toolCalls: [], turns: [], historySync: { base } });
    expect(encodeWireValue(same).length).toBeLessThan(encodeWireValue(page).length / 4);
  });

  it("omits sync metadata if it would exceed the device's page budget", () => {
    const sync = createHistorySync();
    const request = { ...open, profile: "mobile", conversationWindow: true } as const;
    const full = { ...page, artifacts: [{ ...page.artifacts[0], content: "" }] };
    const limit = mobileHistoryLimits(request).bytes;
    full.artifacts[0].content = "x".repeat(limit - Buffer.byteLength(JSON.stringify(full)));
    expect(sync(client, request, full)).toBe(full);
    full.artifacts[0].content = full.artifacts[0].content.slice(128);
    expect(sync(client, request, full).historySync?.token).toBeDefined();
  });

  it("uses full pages for old clients, activity details, ambiguous ids and evictions", () => {
    const sync = createHistorySync();
    expect(sync(client, { runId: open.runId }, page)).toBe(page);
    expect(sync(client, { ...open, profile: "mobile" }, page)).toBe(page);
    const duplicate = { ...page, artifacts: [...page.artifacts, page.artifacts[0]] };
    expect(sync(client, open, duplicate)).toBe(duplicate);
    const oversized = { ...page, artifacts: Array.from({ length: 4097 }, (_, id) => ({ ...page.artifacts[0], id })) };
    expect(sync(client, open, oversized)).toBe(oversized);
    const base = sync(client, open, page).historySync!.token;
    for (let i = 0; i < 40; i++) sync(client, open, page);
    expect(sync(client, refresh(base), page)).toMatchObject({ ...page, historySync: { token: expect.any(String) } });
    expect(sync(client, refresh("missing"), page).historySync?.base).toBeUndefined();
  });
});
