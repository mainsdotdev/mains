import { describe, expect, it } from "vitest";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import * as schema from "../../db/schema";
import { createAccount, createProvider } from "../../../test/factories";
import type { DatabaseInstance } from "../../db/types";
import { migrateDatabase } from "../../db/migrate";

// These fixtures run against schemas from before 0056. List the historical
// columns explicitly so additions to the current Drizzle schema stay out.
function insertLegacyRun(sqlite: Database.Database, run: {
    id: string;
    assistantId?: string;
    workspaceId?: string;
    mode?: "developer" | "work";
    status?: "queued" | "succeeded";
}): void {
    sqlite.prepare(`
        INSERT INTO runs (id, account_id, provider_id, owner_backend_id, assistant_id, workspace_id, mode, status)
        VALUES (@id, 'default', 'codex', 'local-backend', @assistantId, @workspaceId, @mode, @status)
    `).run({
        id: run.id,
        assistantId: run.assistantId ?? null,
        workspaceId: run.workspaceId ?? null,
        mode: run.mode ?? "developer",
        status: run.status ?? "queued",
    });
}

describe("assistant execution migration", () => {
    it("allows independent assistants while preserving existing memberships and dependent records", () => {
        const sqlite = new Database(":memory:");
        sqlite.pragma("foreign_keys = ON");
        const dir = resolve(__dirname, "../../db/migrations");
        const journal = JSON.parse(readFileSync(resolve(dir, "meta/_journal.json"), "utf8")) as { entries: { tag: string; when: number }[] };
        try {
            const migration = journal.entries.findIndex(entry => entry.tag === "0048_assistant_optional_teams");
            expect(migration).toBeGreaterThan(0);
            const previous = journal.entries.slice(0, migration);
            for (const { tag } of previous) {
                for (const sql of readFileSync(resolve(dir, `${tag}.sql`), "utf8").split("--> statement-breakpoint")) {
                    if (sql.trim()) sqlite.exec(sql);
                }
            }
            const db = drizzle(sqlite, { schema }) as DatabaseInstance;
            createAccount(db);
            createProvider(db, { id: "codex" });
            sqlite.exec(`
                INSERT INTO assistant_teams (id, account_id, name) VALUES ('team', 'default', 'Mains');
                INSERT INTO assistants (id, account_id, team_id, name, instructions, space_id, provider_id, mode, model, effort, settings, space_snapshot)
                    VALUES ('assistant', 'default', 'team', 'Release', 'Check builds', 'codex', 'codex', 'work', 'model', 'high', '{}', '{}');
                INSERT INTO assistant_welcomes (assistant_id, run_id) VALUES ('assistant', 'welcome-run');
                INSERT INTO assistant_memories (id, account_id, team_id, assistant_id, title, content, revision)
                    VALUES ('memory', 'default', 'team', 'assistant', 'Preference', 'Check signing', 4);
                INSERT INTO assistant_assignments (id, account_id, team_id, to_assistant_id, task_key, dedupe_key, title, prompt, status, result)
                    VALUES ('task', 'default', 'team', 'assistant', 'request', 'request', 'Release', 'Check', 'completed', 'Signed');
                INSERT INTO assistant_messages (id, assignment_id, kind, content, status)
                    VALUES ('message', 'task', 'request', 'Check', 'delivered');
                INSERT INTO pulses (id, account_id, owner_backend_id, mode, provider_id, model, title, prompt, frequency, hour, minute, timezone, assistant_id, last_assignment_id)
                    VALUES ('routine', 'default', 'local-backend', 'work', 'codex', 'model', 'Check', 'Check', 'daily', 9, 0, 'Europe/Istanbul', 'assistant', 'task');
                CREATE TABLE __drizzle_migrations (id INTEGER PRIMARY KEY, hash TEXT NOT NULL, created_at numeric);
            `);
            insertLegacyRun(sqlite, { id: "legacy-run", assistantId: "assistant", mode: "work" });
            sqlite.prepare("INSERT INTO __drizzle_migrations (hash, created_at) VALUES ('previous', ?)").run(previous.at(-1)!.when);

            migrateDatabase(db, sqlite, dir);

            expect(sqlite.prepare("SELECT team_id FROM assistants WHERE id = 'assistant'").get()).toEqual({ team_id: "team" });
            expect(sqlite.prepare("SELECT team_id, revision FROM assistant_memories WHERE id = 'memory'").get()).toEqual({ team_id: "team", revision: 4 });
            expect(sqlite.prepare("SELECT team_id, result FROM assistant_assignments WHERE id = 'task'").get()).toEqual({ team_id: "team", result: "Signed" });
            expect(sqlite.prepare("SELECT status FROM assistant_messages WHERE id = 'message'").get()).toEqual({ status: "delivered" });
            expect(sqlite.prepare("SELECT run_id FROM assistant_welcomes WHERE assistant_id = 'assistant'").get()).toEqual({ run_id: "welcome-run" });
            expect(sqlite.prepare("SELECT assistant_id, chat_section_id FROM runs WHERE id = 'legacy-run'").get())
                .toEqual({ assistant_id: "assistant", chat_section_id: null });
            expect(sqlite.prepare("SELECT assistant_id, last_assignment_id FROM pulses WHERE id = 'routine'").get()).toEqual({ assistant_id: "assistant", last_assignment_id: "task" });
            sqlite.exec(`
                UPDATE assistants SET team_id = NULL WHERE id = 'assistant';
                UPDATE assistant_memories SET team_id = NULL WHERE id = 'memory';
                INSERT INTO assistant_assignments (id, account_id, to_assistant_id, task_key, dedupe_key, title, prompt)
                    VALUES ('independent-task', 'default', 'assistant', 'new-request', 'new-request', 'Release', 'Check');
            `);
            expect(() => sqlite.exec("UPDATE assistant_memories SET assistant_id = NULL WHERE id = 'memory'")).toThrow("check_assistant_memory_owner");
            expect(sqlite.pragma("foreign_key_check")).toEqual([]);
            expect(sqlite.pragma("foreign_keys", { simple: true })).toBe(1);
        } finally { sqlite.close(); }
    });
    it("adds optional routine links without changing existing Pulse schedules or run history", () => {
        const sqlite = new Database(":memory:"); sqlite.pragma("foreign_keys = ON");
        const dir = resolve(__dirname, "../../db/migrations");
        const journal = JSON.parse(readFileSync(resolve(dir, "meta/_journal.json"), "utf8"));
        const apply = (tag: string) => readFileSync(resolve(dir, `${tag}.sql`), "utf8").split("--> statement-breakpoint").map(s => s.trim()).filter(Boolean).forEach(sql => sqlite.exec(sql));
        try {
            for (const entry of journal.entries) { if (entry.tag === "0047_assistant_routines") break; apply(entry.tag); }
            const db = drizzle(sqlite, { schema }) as DatabaseInstance;
            createAccount(db);
            createProvider(db, { id: "codex" });
            insertLegacyRun(sqlite, { id: "existing-pulse-run" });
            sqlite.prepare(`
                INSERT INTO pulses (
                    id, account_id, owner_backend_id, mode, provider_id, model, title, prompt,
                    frequency, hour, minute, timezone, last_run_id
                ) VALUES (
                    'existing-pulse', 'default', 'local-backend', 'work', 'codex', 'model',
                    'Daily digest', 'Summarize', 'daily', 9, 30, 'Europe/Istanbul', 'existing-pulse-run'
                )
            `).run();
            apply("0047_assistant_routines");
            expect(sqlite.prepare("SELECT title, hour, minute, timezone, last_run_id, assistant_id, last_assignment_id FROM pulses").get()).toEqual({ title: "Daily digest", hour: 9, minute: 30, timezone: "Europe/Istanbul", last_run_id: "existing-pulse-run", assistant_id: null, last_assignment_id: null });
            expect(sqlite.prepare("SELECT count(*) as n FROM runs WHERE id = 'existing-pulse-run'").get()).toEqual({ n: 1 });
            expect(sqlite.pragma("foreign_key_check")).toEqual([]);
        } finally { sqlite.close(); }
    });
    it("adds an unbound welcome default while preserving accepted answers and existing conversations", () => {
        const sqlite = new Database(":memory:"); sqlite.pragma("foreign_keys = ON");
        const dir = resolve(__dirname, "../../db/migrations");
        const journal = JSON.parse(readFileSync(resolve(dir, "meta/_journal.json"), "utf8"));
        const apply = (tag: string) => readFileSync(resolve(dir, `${tag}.sql`), "utf8").split("--> statement-breakpoint").map(s => s.trim()).filter(Boolean).forEach(sql => sqlite.exec(sql));
        try {
            for (const entry of journal.entries) { if (entry.tag === "0046_assistant_welcome_execution") break; apply(entry.tag); }
            const db = drizzle(sqlite, { schema }) as DatabaseInstance;
            createAccount(db);
            createProvider(db, { id: "codex" });
            sqlite.prepare("INSERT INTO assistant_teams (id, account_id, name) VALUES ('team', 'default', 'Mains')").run();
            sqlite.prepare("INSERT INTO assistants (id, account_id, team_id, name, instructions, space_id, provider_id, mode, model, effort, settings, space_snapshot) VALUES ('assistant', 'default', 'team', 'Release', 'Check builds', 'codex', 'codex', 'work', 'model', 'high', '{}', '{}')").run();
            insertLegacyRun(sqlite, { id: "welcome-run", assistantId: "assistant", mode: "work", status: "succeeded" });
            sqlite.prepare("INSERT INTO assistant_welcomes (assistant_id, run_id, state, question, answer) VALUES ('assistant', 'welcome-run', 'starting', '{}', 'Check the release')").run();
            apply("0046_assistant_welcome_execution");
            expect(sqlite.prepare("SELECT state, answer, execution, run_id FROM assistant_welcomes").get()).toEqual({ state: "starting", answer: "Check the release", execution: '{"mode":"work"}', run_id: "welcome-run" });
            expect(sqlite.prepare("SELECT count(*) as n FROM runs WHERE id = 'welcome-run'").get()).toEqual({ n: 1 });
            expect(sqlite.pragma("foreign_key_check")).toEqual([]);
        } finally { sqlite.close(); }
    });
    it("keeps accepted Code jobs on their original workspace while adding avatar defaults without deleting children", () => {
        const sqlite = new Database(":memory:"); sqlite.pragma("foreign_keys = ON");
        const dir = resolve(__dirname, "../../db/migrations");
        const journal = JSON.parse(readFileSync(resolve(dir, "meta/_journal.json"), "utf8"));
        const apply = (tag: string) => readFileSync(resolve(dir, `${tag}.sql`), "utf8").split("--> statement-breakpoint").map(s => s.trim()).filter(Boolean).forEach(sql => sqlite.exec(sql));
        try {
            for (const entry of journal.entries) { if (entry.tag === "0045_assistant_execution_avatar") break; apply(entry.tag); }
            const db = drizzle(sqlite, { schema }) as DatabaseInstance;
            createAccount(db);
            createProvider(db, { id: "codex" });
            const workspaceId = "legacy-workspace";
            sqlite.exec(`
                INSERT INTO projects (id, owner_backend_id, account_id, name, root_path)
                    VALUES ('legacy-project', 'local-backend', 'default', 'Project', '/tmp/legacy');
            `);
            sqlite.prepare(`
                INSERT INTO workspaces (id, owner_backend_id, account_id, project_id, name, root_path)
                    VALUES (?, 'local-backend', 'default', 'legacy-project', 'Workspace', '/tmp/legacy')
            `).run(workspaceId);
            sqlite.prepare("INSERT INTO assistant_teams (id, account_id, name) VALUES ('team', 'default', 'Mains')").run();
            sqlite.prepare("INSERT INTO assistants (id, account_id, team_id, name, instructions, space_id, provider_id, mode, model, effort, settings, space_snapshot, workspace_id) VALUES ('assistant', 'default', 'team', 'TestFlight', 'Check builds', 'codex', 'codex', 'developer', 'model', 'high', '{}', '{}', ?)").run(workspaceId);
            insertLegacyRun(sqlite, { id: "legacy-worker", assistantId: "assistant", workspaceId, mode: "developer" });
            for (const [id, worker] of [["queued", null], ["running", "legacy-worker"]]) sqlite.prepare("INSERT INTO assistant_assignments (id, account_id, team_id, to_assistant_id, task_key, dedupe_key, title, prompt, worker_run_id) VALUES (?, 'default', 'team', 'assistant', ?, ?, 'Check', 'Check build', ?)").run(id, id, id, worker);
            sqlite.prepare("INSERT INTO assistant_memories (id, account_id, team_id, title, content) VALUES ('memory', 'default', 'team', 'Release', 'Build 42')").run();
            apply("0045_assistant_execution_avatar");
            const jobs = sqlite.prepare("SELECT execution FROM assistant_assignments").all() as Array<{ execution: string }>;
            expect(jobs.map(row => JSON.parse(row.execution))).toEqual([{ mode: "developer", workspaceId }, { mode: "developer", workspaceId }]);
            expect(sqlite.prepare("SELECT count(*) as n FROM assistant_memories").get()).toEqual({ n: 1 });
            expect(sqlite.prepare("SELECT count(*) as n FROM runs WHERE id = 'legacy-worker'").get()).toEqual({ n: 1 });
            expect(JSON.parse((sqlite.prepare("SELECT avatar FROM assistants").get() as { avatar: string }).avatar)).toEqual({ shape: "circle", color: "blue" });
            expect(sqlite.pragma("foreign_key_check")).toEqual([]);
        } finally { sqlite.close(); }
    });
});
