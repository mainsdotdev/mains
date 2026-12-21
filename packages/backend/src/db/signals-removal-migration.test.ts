import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import { installBridgeCapture } from "../modules/bridge/bridge.capture";
import { migrateDatabase } from "./migrate";
import * as schema from "./schema";

it.each([false, true])("removes signal and Sentry data while preserving history (split cleanup started: %s)", (cleanupStarted) => {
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
      INSERT INTO providers(id, kind, display_name) VALUES ('claude_code', 'agent_runtime', 'Claude');
      INSERT INTO runs(id, account_id, owner_backend_id, provider_id) VALUES ('run', 'default', 'A', 'claude_code');
      INSERT INTO connections(id, provider, type) VALUES ('s', 'sentry', 'api_key'), ('g', 'github', 'oauth');
      INSERT INTO connection_states(id, connection_id, is_connected) VALUES ('sentry', 's', 1), ('github', 'g', 1);
      INSERT INTO connection_tokens(connection_id, access_token_enc) VALUES ('s', X'01'), ('g', X'02');
      INSERT INTO connection_resources(id, connection_id, external_id, kind) VALUES
        ('s-project', 's', 'project', 'sentry_project'), ('g-repo', 'g', 'owner/repo', 'github_repo');
      INSERT INTO sync_cursors(fetcher_id, resource_id, synced_at) VALUES
        ('sentry:issues', 's-project', 10), ('github:issues', 'g-repo', 10);
      INSERT INTO issue_status_mappings(resource_id, state_id, status_id) VALUES
        ('s-project', 'open', 'todo'), ('g-repo', 'open', 'todo');
      INSERT INTO entities(id, account_id, title, kind, connection_id, resource_id) VALUES
        ('signal', 'default', 'Crash', 'signal', 's', 's-project'),
        ('signal-only', 'default', 'Old signal', 'signal', NULL, NULL),
        ('issue', 'default', 'Issue', 'issue', 'g', 'g-repo'),
        ('mixed-issue', 'default', 'Legacy issue', 'signal', 's', 's-project');
      INSERT INTO signals(entity_id, source) VALUES ('signal', 'sentry'), ('mixed-issue', 'sentry');
      INSERT INTO issues(entity_id, provider, state) VALUES ('issue', 'github', 'open'), ('mixed-issue', 'github', 'open');
      INSERT INTO run_context(run_id, kind, content, entity_id) VALUES ('run', 'note', 'Captured context', 'signal');
      INSERT INTO run_artifacts(run_id, kind, content, entity_id) VALUES ('run', 'report', 'Captured report', 'signal');
      INSERT INTO automations(id, account_id, name, kind, action, interval_minutes, next_run_at) VALUES
        ('s-sync', 'default', 'Sentry sync', 'sync', 'sync:sentry', 30, 300),
        ('g-sync', 'default', 'GitHub sync', 'sync', 'sync:github', 30, 300);
      INSERT INTO automation_runs(id, automation_id, status) VALUES ('old-run', 's-sync', 'success');
      INSERT INTO bridge_config(id, backend_id, enabled) VALUES (1, 'A', 1);
      CREATE TABLE __drizzle_migrations(id INTEGER PRIMARY KEY, hash TEXT NOT NULL, created_at NUMERIC);
    `);
    installBridgeCapture(sqlite);
    const { hash, folderMillis } = previous[previous.length - 1];
    sqlite.prepare("INSERT INTO __drizzle_migrations(hash, created_at) VALUES (?, ?)").run(hash, folderMillis);
    if (cleanupStarted) {
      // The original 0060–0063 could run before upgrading to the combined migration.
      sqlite.exec("DROP TABLE project_resources; DROP TABLE workspace_activity; DROP TABLE review_findings; DROP TABLE reviews; DROP TABLE tasks;");
      sqlite.prepare("INSERT INTO __drizzle_migrations(hash, created_at) VALUES (?, ?)").run("split-0063", 1797757636246);
    }

    migrateDatabase(drizzle(sqlite, { schema }), sqlite, migrationsFolder);

    expect(sqlite.prepare("SELECT name FROM sqlite_schema WHERE tbl_name = 'signals'").all()).toEqual([]);
    expect(sqlite.prepare("SELECT id, connection_id, resource_id FROM entities ORDER BY id").all()).toEqual([
      { id: "issue", connection_id: "g", resource_id: "g-repo" },
      { id: "mixed-issue", connection_id: null, resource_id: null },
    ]);
    expect(sqlite.prepare("SELECT count(*) FROM issues").pluck().get()).toBe(2);
    expect(sqlite.prepare("SELECT id FROM connections").pluck().all()).toEqual(["g"]);
    expect(sqlite.prepare("SELECT id FROM connection_states").pluck().all()).toEqual(["github"]);
    expect(sqlite.prepare("SELECT connection_id FROM connection_tokens").pluck().all()).toEqual(["g"]);
    expect(sqlite.prepare("SELECT id FROM connection_resources").pluck().all()).toEqual(["g-repo"]);
    expect(sqlite.prepare("SELECT fetcher_id FROM sync_cursors").pluck().all()).toEqual(["github:issues"]);
    expect(sqlite.prepare("SELECT resource_id FROM issue_status_mappings").pluck().all()).toEqual(["g-repo"]);
    expect(sqlite.prepare("SELECT content, entity_id FROM run_context").get()).toEqual({ content: "Captured context", entity_id: null });
    expect(sqlite.prepare("SELECT content, entity_id FROM run_artifacts").get()).toEqual({ content: "Captured report", entity_id: null });
    expect(sqlite.prepare("SELECT id, is_active, next_run_at FROM automations ORDER BY id").all()).toEqual([
      { id: "g-sync", is_active: 1, next_run_at: 300 },
      { id: "s-sync", is_active: 0, next_run_at: null },
    ]);
    expect(sqlite.prepare("SELECT automation_id FROM automation_runs").pluck().all()).toEqual(["s-sync"]);
    expect(sqlite.prepare("SELECT table_name FROM bridge_outbox").pluck().all()).toEqual(["automations"]);
    expect(sqlite.pragma("foreign_key_check")).toEqual([]);
  } finally {
    sqlite.close();
  }
});
