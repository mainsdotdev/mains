import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { createTestDb } from "../../test/setup-db";

it("removes retired Bridge triggers and metadata while preserving the source rows", () => {
  const { sqlite, cleanup } = createTestDb();
  try {
    sqlite.exec(`INSERT INTO accounts(id) VALUES('default');
      INSERT INTO app_settings(id,account_id,backend_id) VALUES('default','default','A');
      INSERT INTO providers(id,kind,display_name) VALUES('codex','agent_runtime','Codex');
      INSERT INTO projects(id,account_id,name,root_path) VALUES('p','default','Repo','/repo');
      INSERT INTO workspaces(id,account_id,project_id,name,root_path) VALUES('w','default','p','Repo','/repo');
      INSERT INTO runs(id,account_id,provider_id,workspace_id) VALUES('r','default','codex','w');
      INSERT INTO tool_calls(id,account_id,run_id,tool_name) VALUES(1,'default','r','Read');
      INSERT INTO workspace_diffs(id,workspace_id,run_id,diff_text) VALUES('d','w','r','local diff');`);
    const triggers = { identity: "BEFORE UPDATE", fence: "BEFORE INSERT", row_insert: "AFTER INSERT", row_update: "AFTER UPDATE", delete: "BEFORE DELETE" };
    for (const table of ["tool_calls", "workspace_diffs", "runs"]) {
      for (const [suffix, event] of Object.entries(triggers)) {
        sqlite.exec(`CREATE TRIGGER bridge_${table}_${suffix} ${event} ON ${table} BEGIN SELECT 1; END;`);
      }
      sqlite.prepare("INSERT INTO bridge_row_clock(table_name,pk,register,physical_ms,counter,origin,values_json) VALUES(?,'pk','row',1,0,'A','{}')").run(table);
      sqlite.prepare("INSERT INTO bridge_outbox(table_name,pk,register,op,generation,stream,changed_at) VALUES(?,'pk','row','upsert',1,'account',1)").run(table);
      sqlite.prepare("INSERT INTO bridge_tombstones(table_name,pk) VALUES(?,'deleted')").run(table);
    }
    const migration = readFileSync(join(__dirname, "migrations/0054_bridge_local_tool_calls_and_workspace_diffs.sql"), "utf8");
    sqlite.transaction(() => {
      for (const statement of migration.split("--> statement-breakpoint")) sqlite.prepare(statement).run();
    })();

    expect(sqlite.prepare("SELECT name FROM sqlite_schema WHERE type='trigger' AND tbl_name IN ('tool_calls','workspace_diffs')").all()).toEqual([]);
    expect(sqlite.prepare("SELECT name FROM sqlite_schema WHERE name='bridge_runs_row_insert'").get()).toBeDefined();
    for (const table of ["bridge_row_clock", "bridge_outbox", "bridge_tombstones"]) {
      expect(sqlite.prepare(`SELECT table_name FROM ${table}`).all()).toEqual([{ table_name: "runs" }]);
    }
    expect(sqlite.prepare("SELECT tool_name FROM tool_calls WHERE id=1").get()).toEqual({ tool_name: "Read" });
    expect(sqlite.prepare("SELECT diff_text FROM workspace_diffs WHERE id='d'").get()).toEqual({ diff_text: "local diff" });
  } finally { cleanup(); }
});
