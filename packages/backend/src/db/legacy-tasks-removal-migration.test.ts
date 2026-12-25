import Database from "better-sqlite3";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import { installBridgeCapture } from "../modules/bridge/bridge.capture";

it("removes legacy tasks while preserving inbox data and local run history", () => {
  const sqlite = new Database(":memory:");
  try {
    sqlite.pragma("foreign_keys = ON");
    const migrationsFolder = path.join(__dirname, "migrations");
    const journal = JSON.parse(readFileSync(path.join(migrationsFolder, "meta/_journal.json"), "utf8")) as {
      entries: { tag: string }[];
    };
    const index = journal.entries.findIndex(({ tag }) => tag === "0060_remove_legacy_tables");
    expect(index).toBeGreaterThan(0);
    const migrations = readMigrationFiles({ migrationsFolder });
    const previous = migrations.slice(0, index);
    for (const { sql } of previous) {
      for (const statement of sql) sqlite.exec(statement);
    }

    sqlite.exec(`
      INSERT INTO accounts(id) VALUES ('default');
      INSERT INTO app_settings(id, account_id, backend_id) VALUES ('default', 'default', 'A');
      INSERT INTO providers(id, kind, display_name) VALUES ('claude_code', 'agent_runtime', 'Claude');
      INSERT INTO runs(id, account_id, owner_backend_id, provider_id) VALUES ('run', 'default', 'A', 'claude_code');
      INSERT INTO entities(id, account_id, kind, title, is_deleted) VALUES
        ('task', 'default', 'task', 'Old task', 0),
        ('deleted-task', 'default', 'task', 'Deleted task', 1),
        ('entity-only-task', 'default', 'task', 'Unpaired task', 0),
        ('issue', 'default', 'issue', 'Inbox item', 0),
        ('issue-with-old-kind', 'default', 'task', 'Other inbox item', 0),
        ('signal-with-old-kind', 'default', 'task', 'Signal', 0);
      INSERT INTO tasks(entity_id, status) VALUES ('task', 'doing'), ('deleted-task', 'done');
      INSERT INTO issues(entity_id, provider, state, status_id) VALUES
        ('issue', 'github', 'open', 'in_progress'),
        ('issue-with-old-kind', 'linear', 'Todo', 'todo');
      INSERT INTO signals(entity_id, source) VALUES ('signal-with-old-kind', 'manual');
      INSERT INTO run_context(id, run_id, kind, content, entity_id) VALUES
        (1, 'run', 'note', 'Task context', 'task'),
        (2, 'run', 'note', 'Issue context', 'issue');
      INSERT INTO run_artifacts(id, run_id, kind, content, entity_id) VALUES
        (1, 'run', 'report', 'Task report', 'deleted-task'),
        (2, 'run', 'report', 'Issue report', 'issue-with-old-kind');
      INSERT INTO bridge_config(id, backend_id, enabled) VALUES (1, 'A', 1);
    `);
    installBridgeCapture(sqlite);
    sqlite.pragma("foreign_keys = OFF");
    sqlite.transaction(() => {
      for (const statement of migrations[index].sql) sqlite.exec(statement);
    })();
    sqlite.pragma("foreign_keys = ON");

    expect(sqlite.prepare("SELECT name FROM sqlite_schema WHERE tbl_name = 'tasks'").all()).toEqual([]);
    expect(sqlite.prepare("SELECT id FROM entities ORDER BY id").pluck().all())
      .toEqual(["issue", "issue-with-old-kind"]);
    expect(sqlite.prepare("SELECT title, provider, status_id FROM issues JOIN entities ON entities.id = issues.entity_id ORDER BY entities.id").all())
      .toEqual([
        { title: "Inbox item", provider: "github", status_id: "in_progress" },
        { title: "Other inbox item", provider: "linear", status_id: "todo" },
      ]);
    expect(sqlite.prepare("SELECT content, entity_id FROM run_context ORDER BY id").all()).toEqual([
      { content: "Task context", entity_id: null },
      { content: "Issue context", entity_id: "issue" },
    ]);
    expect(sqlite.prepare("SELECT content, entity_id FROM run_artifacts ORDER BY id").all()).toEqual([
      { content: "Task report", entity_id: null },
      { content: "Issue report", entity_id: "issue-with-old-kind" },
    ]);
    expect(sqlite.prepare("SELECT applying FROM bridge_state").pluck().get()).toBe(0);
    expect(sqlite.prepare("SELECT * FROM bridge_row_clock").all()).toEqual([]);
    expect(sqlite.prepare("SELECT * FROM bridge_outbox").all()).toEqual([]);
    expect(sqlite.pragma("foreign_key_check")).toEqual([]);

    sqlite.exec("UPDATE run_artifacts SET content = 'Updated report' WHERE id = 2");
    expect(sqlite.prepare("SELECT table_name FROM bridge_outbox").pluck().all()).toEqual(["run_artifacts"]);
  } finally {
    sqlite.close();
  }
});
