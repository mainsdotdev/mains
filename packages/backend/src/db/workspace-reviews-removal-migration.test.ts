import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import { migrateDatabase } from "./migrate";
import * as schema from "./schema";

it("removes reviews, findings and their Bridge state while retaining both kinds of diff", () => {
  const sqlite = new Database(":memory:");
  try {
    sqlite.pragma("foreign_keys = ON");
    const migrationsFolder = path.join(__dirname, "migrations");
    const journal = JSON.parse(readFileSync(path.join(migrationsFolder, "meta/_journal.json"), "utf8")) as {
      entries: { tag: string }[];
    };
    const index = journal.entries.findIndex(({ tag }) => tag === "0060_remove_legacy_tables");
    expect(index).toBeGreaterThan(0);
    const previous = readMigrationFiles({ migrationsFolder }).slice(0, index);
    for (const { sql } of previous) {
      for (const statement of sql) sqlite.exec(statement);
    }
    sqlite.exec(`
      INSERT INTO accounts(id) VALUES ('default');
      INSERT INTO app_settings(id, account_id, backend_id) VALUES ('default', 'default', 'A');
      INSERT INTO projects(id, account_id, owner_backend_id, name, root_path)
        VALUES ('project', 'default', 'A', 'Project', '/tmp/project');
      INSERT INTO workspaces(id, account_id, owner_backend_id, project_id, name, root_path)
        VALUES ('workspace', 'default', 'A', 'project', 'Workspace', '/tmp/workspace');
      INSERT INTO providers(id, kind, display_name) VALUES ('claude_code', 'agent_runtime', 'Claude');
      INSERT INTO runs(id, account_id, provider_id, workspace_id)
        VALUES ('run', 'default', 'claude_code', 'workspace');
      INSERT INTO run_turns(id, run_id, turn_index) VALUES (1, 'run', 0);
      INSERT INTO run_turn_changes(id, run_id, turn_id, diff_text, files_json, undone_at)
        VALUES ('turn-change', 'run', 1, 'turn patch', '[]', 100);
      INSERT INTO workspace_diffs(id, workspace_id, diff_text)
        VALUES ('diff', 'workspace', 'workspace patch');
      INSERT INTO reviews(id, workspace_id, run_id, title)
        VALUES ('review', 'workspace', 'run', 'Review');
      INSERT INTO review_findings(id, review_id, severity, file, message, reason)
        VALUES ('finding', 'review', 'warning', 'example.ts', 'Check this', 'Reason');
      INSERT INTO bridge_config(id, backend_id, backfill_table, backfill_pk)
        VALUES (1, 'A', 'review_findings', 'finding');
      CREATE TRIGGER old_finding_delete BEFORE DELETE ON review_findings
        BEGIN INSERT INTO bridge_parked(stream, seq, envelope, reason) VALUES ('account', 1, '{}', 'delete fired'); END;
      CREATE TABLE __drizzle_migrations(id INTEGER PRIMARY KEY, hash TEXT NOT NULL, created_at NUMERIC);
    `);
    const { hash, folderMillis } = previous[previous.length - 1];
    sqlite.prepare("INSERT INTO __drizzle_migrations(hash, created_at) VALUES (?, ?)").run(hash, folderMillis);

    for (const [table, pk] of [["reviews", "review"], ["review_findings", "finding"], ["workspaces", "workspace"]]) {
      sqlite.prepare("INSERT INTO bridge_outbox(table_name, pk, register, op, generation, stream, changed_at) VALUES (?, ?, 'row', 'upsert', 1, 'account', 1)").run(table, pk);
      sqlite.prepare("INSERT INTO bridge_publications(table_name, pk, register, stream, image, envelope) VALUES (?, ?, 'row', 'account', '{}', '{}')").run(table, pk);
      sqlite.prepare("INSERT INTO bridge_row_clock(table_name, pk, register, physical_ms, counter, origin, values_json) VALUES (?, ?, 'row', 1, 0, 'A', '{}')").run(table, pk);
      sqlite.prepare("INSERT INTO bridge_tombstones(table_name, pk) VALUES (?, ?)").run(table, pk);
    }

    migrateDatabase(drizzle(sqlite, { schema }), sqlite, migrationsFolder);

    expect(sqlite.prepare("SELECT name FROM sqlite_schema WHERE tbl_name IN ('reviews', 'review_findings')").all()).toEqual([]);
    expect(sqlite.prepare("SELECT * FROM bridge_parked").all()).toEqual([]);
    for (const table of ["bridge_outbox", "bridge_publications", "bridge_row_clock", "bridge_tombstones"]) {
      expect(sqlite.prepare(`SELECT table_name FROM ${table}`).all()).toEqual([{ table_name: "workspaces" }]);
    }
    expect(sqlite.prepare("SELECT backfill_table, backfill_pk FROM bridge_config").get())
      .toEqual({ backfill_table: null, backfill_pk: null });
    expect(sqlite.prepare("SELECT workspace_id FROM runs WHERE id = 'run'").get()).toEqual({ workspace_id: "workspace" });
    expect(sqlite.prepare("SELECT diff_text FROM workspace_diffs").get()).toEqual({ diff_text: "workspace patch" });
    expect(sqlite.prepare("SELECT diff_text, undone_at FROM run_turn_changes").get())
      .toEqual({ diff_text: "turn patch", undone_at: 100 });
    expect(sqlite.pragma("foreign_key_check")).toEqual([]);
  } finally {
    sqlite.close();
  }
});
