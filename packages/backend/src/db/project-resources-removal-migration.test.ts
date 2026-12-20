import Database from "better-sqlite3";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import { migrateDatabase } from "./migrate";
import * as schema from "./schema";

it("drops saved project links while preserving projects and synced issues", () => {
  const sqlite = new Database(":memory:");
  try {
    sqlite.pragma("foreign_keys = ON");
    const migrationsFolder = path.join(__dirname, "migrations");
    const journal = JSON.parse(readFileSync(path.join(migrationsFolder, "meta/_journal.json"), "utf8")) as {
      entries: { tag: string }[];
    };
    const removalIndex = journal.entries.findIndex(({ tag }) => tag === "0060_remove_legacy_tables");
    expect(removalIndex).toBeGreaterThan(0);
    const previous = readMigrationFiles({ migrationsFolder }).slice(0, removalIndex);
    for (const { sql } of previous) {
      for (const statement of sql) sqlite.exec(statement);
    }

    sqlite.exec(`
      INSERT INTO accounts(id) VALUES ('default');
      INSERT INTO app_settings(id, account_id, backend_id) VALUES ('default', 'default', 'backend');
      INSERT INTO projects(id, account_id, name, root_path, owner_backend_id)
        VALUES ('project', 'default', 'Project', '/tmp/project', 'backend');
      INSERT INTO connections(id, provider, type) VALUES ('connection', 'github', 'oauth');
      INSERT INTO connection_resources(id, connection_id, external_id, kind)
        VALUES ('resource', 'connection', 'owner/repo', 'github_repo');
      INSERT INTO project_resources(id, project_id, resource_id) VALUES ('link', 'project', 'resource');
      INSERT INTO entities(id, account_id, kind, connection_id, resource_id)
        VALUES ('issue', 'default', 'issue', 'connection', 'resource');
      INSERT INTO issues(entity_id, provider, state) VALUES ('issue', 'github', 'open');
      CREATE TABLE __drizzle_migrations(id INTEGER PRIMARY KEY, hash TEXT NOT NULL, created_at NUMERIC);
    `);
    const { hash, folderMillis } = previous[previous.length - 1];
    sqlite.prepare("INSERT INTO __drizzle_migrations(hash, created_at) VALUES (?, ?)").run(hash, folderMillis);

    migrateDatabase(drizzle(sqlite, { schema }), sqlite, migrationsFolder);

    expect(sqlite.prepare("SELECT name FROM sqlite_schema WHERE tbl_name = 'project_resources'").all()).toEqual([]);
    expect(sqlite.prepare("SELECT id FROM projects").all()).toEqual([{ id: "project" }]);
    expect(sqlite.prepare(`
      SELECT issues.entity_id, connection_resources.id AS resource_id
      FROM issues
      JOIN entities ON entities.id = issues.entity_id
      JOIN connection_resources ON connection_resources.id = entities.resource_id
    `).all()).toEqual([{ entity_id: "issue", resource_id: "resource" }]);
    expect(sqlite.pragma("foreign_key_check")).toEqual([]);
  } finally {
    sqlite.close();
  }
});
