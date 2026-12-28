import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import { migrateDatabase } from "./migrate";
import * as schema from "./schema";

it("preserves existing project setup scripts and defaults them to parallel execution", () => {
  const sqlite = new Database(":memory:");
  try {
    sqlite.pragma("foreign_keys = ON");
    const migrationsFolder = path.join(__dirname, "migrations");
    const journal = JSON.parse(readFileSync(path.join(migrationsFolder, "meta/_journal.json"), "utf8")) as {
      entries: { tag: string }[];
    };
    const index = journal.entries.findIndex(({ tag }) => tag === "0064_project_wait_for_setup");
    expect(index).toBeGreaterThan(0);
    const previous = readMigrationFiles({ migrationsFolder }).slice(0, index);
    for (const { sql } of previous) for (const statement of sql) sqlite.exec(statement);
    sqlite.exec(`
      INSERT INTO accounts(id) VALUES ('default');
      INSERT INTO projects(id, account_id, owner_backend_id, name, root_path, setup_script)
        VALUES ('project', 'default', 'A', 'Project', '/tmp/project', 'npm ci');
      CREATE TABLE __drizzle_migrations(id INTEGER PRIMARY KEY, hash TEXT NOT NULL, created_at NUMERIC);
    `);
    const { hash, folderMillis } = previous[previous.length - 1];
    sqlite.prepare("INSERT INTO __drizzle_migrations(hash, created_at) VALUES (?, ?)").run(hash, folderMillis);
    const db = drizzle(sqlite, { schema });
    migrateDatabase(db, sqlite, migrationsFolder);
    expect(db.select().from(schema.projects).get()).toMatchObject({ id: "project", setupScript: "npm ci", waitForSetup: false });
    expect(sqlite.pragma("foreign_key_check")).toEqual([]);
  } finally {
    sqlite.close();
  }
});
