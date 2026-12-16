import { readFileSync } from "node:fs";
import { join } from "node:path";
import Database from "better-sqlite3";
import { expect, it } from "vitest";
import { link, samePlaybookAutomation, type PlaybookDraft } from "@mains/contracts/playbooks";

it("upgrades published V1 graphs, pending approvals, attempts and receipts without changing publication", () => {
  const db = new Database(":memory:");
  const migration = (name: string) => readFileSync(join(__dirname, "../../db/migrations", name + ".sql"), "utf8");
  try {
    db.exec("CREATE TABLE accounts (id TEXT PRIMARY KEY); CREATE TABLE app_settings (id TEXT PRIMARY KEY); INSERT INTO accounts VALUES ('default')");
    db.exec(migration("0059_playbooks"));
    const steps = [
      { id: "a", x: 0, y: 0, kind: "entry", webhook: true, nextId: "b" },
      { id: "b", x: 1, y: 0, kind: "approval", question: "Send?", nextId: "c" },
      { id: "c", x: 2, y: 0, kind: "output", destination: "atlas", title: "Result", nextId: null },
    ];
    const snapshot = JSON.stringify({ title: "Old", steps, revision: 1 });
    db.prepare("INSERT INTO playbooks(id,account_id,title,steps,scheduled) VALUES('book','default','Old',?,?)")
      .run(JSON.stringify(steps), snapshot);
    for (const status of ["waiting", "completed"]) {
      db.prepare("INSERT INTO playbook_runs(id,playbook_id,request_key,source,snapshot,status,started_at) VALUES(?,'book',?,'webhook',?,?,1)")
        .run(status, status, snapshot, status);
    }
    db.exec("INSERT INTO playbook_attempts(id,run_id,step_id,status,input,evidence,started_at) VALUES('attempt','waiting','b','waiting','Original','[]',1)");
    db.exec("INSERT INTO playbook_deliveries(run_id,destination,title,page_id) VALUES('completed','atlas','Result','page')");
    db.transaction(() => db.exec(migration("0060_playbook_graph")))();
    db.exec(migration("0061_playbook_files"));
    db.exec(migration("0062_playbook_annotations"));
    db.exec(migration("0063_playbook_groups"));
    db.exec(migration("0064_playbook_canvas_locks"));
    expect(db.prepare("SELECT annotations,canvas_groups,canvas_locked_ids FROM playbooks").get())
      .toEqual({ annotations: "[]", canvas_groups: "[]", canvas_locked_ids: "[]" });
    const book = db.prepare("SELECT steps,scheduled FROM playbooks").get() as {steps:string; scheduled:string};
    const published: PlaybookDraft = JSON.parse(book.scheduled);
    expect(published.steps).toEqual(JSON.parse(book.steps));
    expect(published.steps.map(s => s.links)).toEqual([link("b"), link("c"), []]);
    expect(book.steps).not.toContain("nextId");
    expect(samePlaybookAutomation(published, { ...published, steps: published.steps.map(({links,...s}) => ({links,...s,y:900})) })).toBe(true);
    for (const run of db.prepare("SELECT snapshot FROM playbook_runs").all() as {snapshot:string}[]) {
      expect(JSON.parse(run.snapshot)).toMatchObject({sourceStepId: "a", steps: published.steps});
    }
    expect(db.prepare("SELECT input,status,trace FROM playbook_attempts").get()).toEqual({input:"Original",status:"waiting",trace:'{"path":["a"]}'});
    expect(db.prepare("SELECT run_id,step_id,page_id FROM playbook_deliveries").get()).toEqual({run_id:"completed",step_id:"c",page_id:"page"});
    expect(db.pragma("foreign_key_check")).toEqual([]);
  } finally { db.close(); }
});
