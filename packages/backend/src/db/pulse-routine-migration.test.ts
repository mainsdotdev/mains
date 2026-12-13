import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { migrateDatabase } from "./migrate";
import * as schema from "./schema";

it("adds schedule and test receipt fields without changing existing routines or webhook deliveries", () => {
  const db = new Database(":memory:");
  const dir = join(__dirname, "migrations");
  const journal = JSON.parse(readFileSync(join(dir, "meta/_journal.json"), "utf8")) as { entries: { tag: string; when: number }[] };
  const apply = (tag: string) => {
    for (const sql of readFileSync(join(dir, `${tag}.sql`), "utf8").split("--> statement-breakpoint")) {
      if (sql.trim()) db.exec(sql);
    }
  };
  try {
    db.pragma("foreign_keys=ON");
    const prior = journal.entries.find(entry => entry.tag === "0057_run_history")!;
    for (const entry of journal.entries) if (entry.when <= prior.when) apply(entry.tag);
    db.exec(`
      INSERT INTO accounts(id) VALUES ('default');
      INSERT INTO providers(id,kind,display_name) VALUES ('claude_code','agent_runtime','Claude');
      INSERT INTO assistants(id,account_id,name,instructions,space_id,provider_id,mode,model,effort,settings,space_snapshot)
        VALUES ('mate','default','Reviewer','Review changes','space','claude_code','work','model','high','{}','{}');
      INSERT INTO pulses(id,owner_backend_id,account_id,assistant_id,provider_id,model,title,prompt,frequency,day_of_week,hour,minute,
                         timezone,schedule_enabled,last_run_at,next_run_at,last_assignment_id) VALUES
        ('calendar','owner','default','mate','claude_code','model','Weekly','Summarize','weekly',3,11,45,'Europe/Istanbul',1,100,604900,'task'),
        ('hook','owner','default','mate','claude_code','model','On demand','Review','daily',NULL,9,0,'UTC',0,200,NULL,NULL),
        ('manual','owner','default','mate','claude_code','model','Manual','Review','daily',NULL,9,0,'UTC',0,NULL,NULL,NULL);
      INSERT INTO pulse_webhooks(pulse_id,id,relay_url,public_key,credentials,registered,accept_after)
        VALUES ('hook','endpoint','https://relay.example','pk',x'ff00',1,150);
      INSERT INTO pulse_webhook_identity(relay_url,token) VALUES ('https://relay.example',x'01ae');
      INSERT INTO pulse_webhook_receipts(id,hook_id,received_at,status,run_id) VALUES ('event','endpoint',200,'started','run');
      CREATE TABLE __drizzle_migrations (id INTEGER PRIMARY KEY, hash TEXT NOT NULL, created_at numeric);
    `);
    db.prepare("INSERT INTO __drizzle_migrations(hash,created_at) VALUES ('previous',?)").run(prior.when);
    const existing = () => ["pulses", "pulse_webhooks", "pulse_webhook_identity", "pulse_webhook_receipts"]
      .map(table => db.prepare<[], Record<string, unknown>>(`SELECT * FROM ${table} ORDER BY 1`).all());
    const [pulses, hooks, identity, receipts] = existing();

    migrateDatabase(drizzle(db, { schema }), db, dir);
    expect(existing()).toEqual([
      pulses.map(row => ({ ...row, schedule: null })),
      hooks, identity,
      receipts.map(row => ({ ...row, is_test: 0 })),
    ]);
    expect(db.pragma("foreign_key_check")).toEqual([]);
  } finally {
    db.close();
  }
});
