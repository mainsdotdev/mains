import Database from "better-sqlite3";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";

it("removes activity history and its Bridge state while retaining diffs", () => {
  const sqlite = new Database(":memory:");
  try {
    sqlite.pragma("foreign_keys = ON");
    const migrationsFolder = path.join(__dirname, "migrations");
    const journal = JSON.parse(readFileSync(path.join(migrationsFolder, "meta/_journal.json"), "utf8")) as {
      entries: { tag: string }[];
    };
    const removalIndex = journal.entries.findIndex(({ tag }) => tag === "0060_remove_legacy_tables");
    expect(removalIndex).toBeGreaterThan(0);
    const migrations = readMigrationFiles({ migrationsFolder });
    const previous = migrations.slice(0, removalIndex);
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
      INSERT INTO run_turn_changes(id, run_id, turn_id, diff_text, files_json)
        VALUES ('turn-change', 'run', 1, 'turn patch', '[]');
      INSERT INTO workspace_diffs(id, workspace_id, diff_text)
        VALUES ('diff', 'workspace', 'workspace patch');
      INSERT INTO reviews(id, workspace_id, title) VALUES ('review', 'workspace', 'Review');
      INSERT INTO review_findings(id, review_id, severity, file, message, reason)
        VALUES ('finding', 'review', 'warning', 'example.ts', 'Check this', 'Reason');
      INSERT INTO workspace_activity(id, workspace_id, type, title, ref_id)
        VALUES ('activity', 'workspace', 'review', 'Review saved', 'review');
      INSERT INTO bridge_config(id, backend_id, backfill_table, backfill_pk)
        VALUES (1, 'A', 'workspace_activity', 'activity');
      CREATE TRIGGER old_activity_delete BEFORE DELETE ON workspace_activity
        BEGIN INSERT INTO bridge_parked(stream, seq, envelope, reason) VALUES ('account', 1, '{}', 'delete fired'); END;
    `);
    const bridgeRows = {
      bridge_outbox: "(table_name, pk, register, op, generation, stream, changed_at) VALUES (?, ?, 'row', 'upsert', 1, 'account', 1)",
      bridge_publications: "(table_name, pk, register, stream, image, envelope) VALUES (?, ?, 'row', 'account', '{}', '{}')",
      bridge_pending_links: "(table_name, pk, register, column_name, parent_table, parent_pk, owner, physical_ms, counter, origin) VALUES (?, ?, 'row', 'workspace_id', 'workspaces', 'workspace', 'A', 1, 0, 'A')",
      bridge_aliases: "(table_name, alias_pk, canonical_pk) VALUES (?, ?, 'canonical')",
      bridge_id_map: "(table_name, remote_id, owner_backend_id, local_id) VALUES (?, ?, 'A', 1)",
      bridge_tombstones: "(table_name, pk) VALUES (?, ?)",
      bridge_exclusions: "(table_name, pk) VALUES (?, ?)",
      bridge_row_clock: "(table_name, pk, register, physical_ms, counter, origin, values_json) VALUES (?, ?, 'row', 1, 0, 'A', '{}')",
    };
    for (const [table, insert] of Object.entries(bridgeRows)) {
      const statement = sqlite.prepare(`INSERT INTO ${table} ${insert}`);
      statement.run("workspace_activity", "activity");
      statement.run("workspaces", "workspace");
    }

    sqlite.transaction(() => {
      for (const statement of migrations[removalIndex].sql) sqlite.exec(statement);
    })();

    expect(sqlite.prepare("SELECT name FROM sqlite_schema WHERE tbl_name = 'workspace_activity'").all()).toEqual([]);
    expect(sqlite.prepare("SELECT * FROM bridge_parked").all()).toEqual([]);
    for (const table of Object.keys(bridgeRows)) {
      expect(sqlite.prepare(`SELECT table_name FROM ${table}`).all()).toEqual([{ table_name: "workspaces" }]);
    }
    expect(sqlite.prepare("SELECT backfill_table, backfill_pk FROM bridge_config").get())
      .toEqual({ backfill_table: null, backfill_pk: null });
    expect(sqlite.prepare("SELECT id FROM workspaces").get()).toEqual({ id: "workspace" });
    expect(sqlite.prepare("SELECT diff_text FROM workspace_diffs").get()).toEqual({ diff_text: "workspace patch" });
    expect(sqlite.prepare("SELECT diff_text FROM run_turn_changes").get()).toEqual({ diff_text: "turn patch" });
    expect(sqlite.pragma("foreign_key_check")).toEqual([]);
  } finally {
    sqlite.close();
  }
});
