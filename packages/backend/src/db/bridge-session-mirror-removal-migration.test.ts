import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { createTestDb } from "../../test/setup-db";

const statements = (file: string) => readFileSync(join(__dirname, "migrations", file), "utf8").split("--> statement-breakpoint");

it("drops the Claude session mirror and its Bridge metadata without firing delete capture", () => {
  const { sqlite, cleanup } = createTestDb();
  try {
    sqlite.exec(`INSERT INTO accounts(id) VALUES('default');
      INSERT INTO app_settings(id,account_id,backend_id) VALUES('default','default','A');
      INSERT INTO providers(id,kind,display_name) VALUES('claude_code','agent_runtime','Claude');
      INSERT INTO runs(id,account_id,provider_id) VALUES('r','default','claude_code');`);
    // The table as 0037 created it, populated the way an earlier build left it.
    for (const statement of statements("0037_provider_session_mirror.sql").slice(0, 2)) sqlite.prepare(statement).run();
    sqlite.exec(`INSERT INTO provider_session_entries(id,run_id,session_id,seq,entry,byte_size,content_hash) VALUES('e','r','s',0,'{}',2,'h');
      CREATE TRIGGER bridge_provider_session_entries_delete BEFORE DELETE ON provider_session_entries
      BEGIN INSERT INTO bridge_parked(stream,seq,envelope,reason) VALUES('run:r',1,'{}','fired'); END;`);
    for (const [table, pk] of [["provider_session_entries", "e"], ["runs", "r"]]) {
      sqlite.prepare("INSERT INTO bridge_row_clock(table_name,pk,register,physical_ms,counter,origin,values_json) VALUES(?,?,'row',1,0,'A','{}')").run(table, pk);
      sqlite.prepare("INSERT INTO bridge_outbox(table_name,pk,register,op,generation,stream,changed_at) VALUES(?,?,'row','upsert',1,'run:r',1)").run(table, pk);
      sqlite.prepare("INSERT INTO bridge_tombstones(table_name,pk) VALUES(?,'deleted')").run(table);
    }

    sqlite.transaction(() => {
      for (const statement of statements("0055_remove_claude_session_mirror.sql")) sqlite.prepare(statement).run();
    })();

    expect(sqlite.prepare("SELECT name FROM sqlite_schema WHERE tbl_name='provider_session_entries'").all()).toEqual([]);
    expect(sqlite.prepare("SELECT reason FROM bridge_parked").all()).toEqual([]);
    for (const table of ["bridge_row_clock", "bridge_outbox", "bridge_tombstones"]) {
      expect(sqlite.prepare(`SELECT table_name FROM ${table}`).all()).toEqual([{ table_name: "runs" }]);
    }
    expect(sqlite.prepare("SELECT id FROM runs").all()).toEqual([{ id: "r" }]);
  } finally { cleanup(); }
});
