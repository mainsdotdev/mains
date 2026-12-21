import { readFileSync } from "node:fs";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { expect, it } from "vitest";
import { createRun } from "../../test/factories";
import { createTestDb } from "../../test/setup-db";
import { artifactHistoryTime, toolHistoryTime } from "./schema";

it("indexes existing history by displayed time and keeps late voice updates searchable", () => {
  const { db, sqlite, cleanup } = createTestDb();
  try {
    createRun(db, { id: "r" });
    sqlite.exec("DROP INDEX idx_run_artifacts_history; DROP INDEX idx_tool_calls_history;");
    const insert = sqlite.prepare("INSERT INTO run_artifacts (run_id, kind, created_at, metadata) VALUES ('r', 'report', 7, ?)");
    for (const metadata of [
      null, { voice: true, voiceStartedAt: 1001.9 }, { voice: true, voiceStartedAt: "1002" },
      { voice: true, voiceStartedAt: true }, { voice: false, voiceStartedAt: 1003 },
    ]) insert.run(metadata && JSON.stringify(metadata));
    sqlite.exec(readFileSync(join(__dirname, "migrations/0057_run_history.sql"), "utf8"));

    const times = () => db.all<{ time: number }>(sql`
      SELECT ${artifactHistoryTime} AS time FROM run_artifacts WHERE run_id = 'r' ORDER BY time, id
    `).map(row => row.time);
    expect(times()).toEqual([1001, 7000, 7000, 7000, 7000]);
    sqlite.prepare("UPDATE run_artifacts SET metadata = ? WHERE metadata IS NULL")
      .run(JSON.stringify({ voice: true, voiceStartedAt: 1000 }));
    expect(times()).toEqual([1000, 1001, 7000, 7000, 7000]);

    // A change in SQL syntax can silently disable SQLite's expression indexes.
    for (const [table, time] of [["run_artifacts", artifactHistoryTime], ["tool_calls", toolHistoryTime]] as const) {
      const plan = db.all<{ detail: string }>(sql`EXPLAIN QUERY PLAN
        SELECT id FROM ${sql.identifier(table)} WHERE run_id = 'r' AND ${time} >= 1000
        ORDER BY ${time} DESC, id DESC LIMIT 20`);
      expect(plan.some(row => row.detail.includes(`idx_${table}_history`))).toBe(true);
      expect(plan.some(row => row.detail.includes("TEMP B-TREE"))).toBe(false);
    }
    expect(sqlite.pragma("integrity_check", { simple: true })).toBe("ok");
  } finally {
    cleanup();
  }
});
