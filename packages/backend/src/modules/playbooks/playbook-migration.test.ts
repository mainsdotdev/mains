import { readFileSync } from "node:fs";
import { join } from "node:path";
import Database from "better-sqlite3";
import { expect, it } from "vitest";

it("installs Playbooks in one migration while preserving existing settings", () => {
  const db = new Database(":memory:");
  const dir = join(__dirname, "../../db/migrations");
  const journal = JSON.parse(readFileSync(join(dir, "meta/_journal.json"), "utf8")) as { entries: { tag: string }[] };
  const migration = (tag: string) => readFileSync(join(dir, `${tag}.sql`), "utf8");
  try {
    for (const { tag } of journal.entries) {
      if (tag === "0059_playbooks") break;
      db.exec(migration(tag));
    }
    db.exec(`
      INSERT INTO accounts(id) VALUES ('default');
      INSERT INTO app_settings(account_id, commit_instructions) VALUES ('default', 'Keep me');
    `);
    db.transaction(() => db.exec(migration("0059_playbooks")))();

    expect(db.prepare("SELECT commit_instructions, playbook_condition FROM app_settings").get())
      .toEqual({ commit_instructions: "Keep me", playbook_condition: null });
    db.exec(`
      INSERT INTO playbooks(id, account_id, title, steps) VALUES ('book', 'default', 'Brief', '[]');
      INSERT INTO playbook_files(id, account_id, name, bytes) VALUES ('file', 'default', 'brief.txt', x'01');
      INSERT INTO playbook_runs(id, playbook_id, request_key, source, snapshot, status, started_at)
        VALUES ('run', 'book', 'request', 'manual', '{}', 'completed', 1);
      INSERT INTO playbook_attempts(id, run_id, step_id, status, input, evidence, trace, started_at)
        VALUES ('attempt', 'run', 'mate', 'completed', 'Brief', '[]', '{"path":["entry"]}', 1);
      INSERT INTO playbook_deliveries(run_id, step_id, destination, title)
        VALUES ('run', 'page', 'atlas', 'Brief'), ('run', 'notice', 'notification', 'Brief');
    `);
    expect(db.prepare("SELECT annotations, canvas_groups, canvas_locked_ids FROM playbooks").get())
      .toEqual({ annotations: "[]", canvas_groups: "[]", canvas_locked_ids: "[]" });
    expect(() => db.exec(`INSERT INTO playbook_deliveries(run_id, step_id, destination, title)
      VALUES ('run', 'page', 'atlas', 'Duplicate')`)).toThrow(/UNIQUE constraint/);
    expect(db.pragma("foreign_key_check")).toEqual([]);
  } finally {
    db.close();
  }
});
