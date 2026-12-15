import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CHANNELS } from "@mains/contracts/channels";
import { sealPulseWebhook } from "@mains/contracts/pulse-webhook-crypto";
import { PULSE_WEBHOOK_TTL_MS, type PulseWebhookDelivery } from "@mains/contracts/pulse-webhooks";
import { type PlaybookAction, type PlaybookDraft, type PlaybookChange, type PlaybookIdentity, playbookPath } from "@mains/contracts/playbooks";
import { createAccount, createProvider, createRun, createSpace, createWorkspace } from "../../../test/factories";
import { createTestDb } from "../../../test/setup-db";
import { installTestBackendRuntime } from "../../../test/backend-runtime";
import { getLocalBackendId } from "../../db/backend-identity";
import { registerEventSink } from "../../ipc-kit/event-bus";
import { assistantsService, assistantWork } from "../assistants";
import { providersService } from "../providers";
import { atlasService } from "../atlas";
import { pulseWebhookService } from "../pulse/pulse-webhooks";
import { playbooksService as books } from "./playbooks.service";

let fixture: ReturnType<typeof createTestDb>;
vi.mock("../../db/client", () => ({ getDb: () => fixture.db, getSqlite: () => fixture.sqlite }));
let restore: () => void;
let off: () => void;
const notices: PlaybookChange[] = [];
const prompt: PlaybookAction = { kind: "prompt", text: "Report contents" };
const review: PlaybookAction = { kind: "approval", question: "Publish this report?" };
const notify: PlaybookAction = { kind: "output", destination: "notification", title: "Weekly update" };
const page: PlaybookAction = { ...notify, destination: "atlas" };
const schedule: PlaybookAction = { kind: "entry", timing: { timezone: "Europe/Istanbul", frequency: "daily", hour: 8, minute: 15, dayOfWeek: null } };
function draft(...actions: PlaybookAction[]): PlaybookDraft {
  return { title: "Weekly update", steps: actions.map((action, i) => ({
    id: String(i), nextId: i === actions.length - 1 ? null : String(i + 1), x: 100 - i * 20, y: 0, ...action,
  })) };
}
const key = ({ id, revision }: PlaybookIdentity) => ({ id, revision });
const start = (book: PlaybookIdentity, requestId: string = randomUUID()) => books.runNow({ ...key(book), requestId }).id;
const run = (id: string) => books.getRun(id)!;
const current = (id: string) => run(id).attempts.at(-1)!;
const assignedText = (id: string) => assistantsService.assignment("default", current(id).assignmentId!)!.prompt;
const decision = (runId: string) => ({ runId, attemptId: current(runId).id });
const rows = (table: string) => fixture.sqlite.prepare(`select * from ${table}`).all();

async function mate(name = "Analyst"): Promise<Extract<PlaybookAction, {kind: "mate"}>> {
  const assistant = await assistantsService.create({ accountId: "default", name, instructions: "Research", spaceId: "codex",
    model: "test-model", effort: "high" });
  return { kind: "mate", assistantId: assistant.id, instructions: "Summarize this", workspaceId: null };
}

async function report(id: string, result: string, status: "completed" | "blocked" | "failed" = "completed") {
  const step = current(id);
  const task = assistantsService.assignment("default", step.assignmentId!)!;
  createRun(fixture.db, { id: task.workerRunId!, providerId: "codex", assistantId: task.toAssistantId,
    spaceId: "codex", mode: "work", status: "succeeded" });
  await assistantWork.report(task.workerRunId!, { assignmentId: task.id, status, result, evidence: ["Source #1"] });
}

async function finishTask(id: string, result: string) {
  await report(id, result);
  await books.tick();
}

beforeEach(() => {
  fixture = createTestDb();
  restore = installTestBackendRuntime();
  createAccount(fixture.db);
  createProvider(fixture.db, { id: "codex", isEnabled: true });
  createSpace(fixture.db, { id: "codex", providerId: "codex", mode: "work" });
  vi.spyOn(providersService, "getModels").mockResolvedValue([{ id: "test-model", displayName: "Test model", supportedEffortLevels: ["high"] }]);
  notices.length = 0;
  off = registerEventSink({ kind: "test", send(channel, payload) {
    if (channel === CHANNELS.playbooks.changed && (payload as PlaybookChange).notice) notices.push(payload as PlaybookChange);
  } });
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  vi.setSystemTime(new Date("2026-12-14T05:14:00Z"));
  books.start();
});
afterEach(async () => {
  await books.stop();
  await pulseWebhookService.stop();
  off();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  fixture.cleanup();
  restore();
});

describe("Playbook editing and admission", () => {
  it("checks calendar rules and accepts only one automatic trigger per Entry", () => {
    const rule = { startDate: "2027-01-31", interval: 1, daysOfWeek: [] };
    const monthly = { ...schedule.timing!, frequency: "monthly" as const };
    for (const invalid of [null, { ...rule, startDate: "2027-02-29" }, { ...rule, interval: 0 },
      { ...rule, interval: 1.2 }, { ...rule, daysOfWeek: [1] }, { ...rule, other: "field" }]) {
      expect(() => books.create(draft({ kind: "entry", timing: { ...monthly, schedule: invalid } }))).toThrow();
    }
    for (const daysOfWeek of [[], [3, 3], [1, 5], [3, 7]]) {
      expect(() => books.create(draft({ kind: "entry", timing: { ...monthly, frequency: "weekly", dayOfWeek: 3,
        schedule: { ...rule, daysOfWeek } } }))).toThrow();
    }
    for (const invalid of [{ ...schedule, webhook: true }, { kind: "entry", webhook: false },
      { kind: "entry", webhook: true, secret: "never save" }]) {
      expect(() => books.create(draft(invalid as PlaybookAction))).toThrow();
    }
  });
  it("uses Pulse calendar anchors, including a monthly last day and multiple days every other week", async () => {
    const task = await mate();
    const monthly = books.create(draft({ kind: "entry", timing: { ...schedule.timing!, frequency: "monthly",
      schedule: { startDate: "2027-01-31", interval: 1, daysOfWeek: [] } } }, task, notify));
    const enabled = books.setSchedule({ ...key(monthly), enabled: true });
    expect(enabled.nextRunAt).toBe(Date.parse("2027-01-31T05:15:00Z"));
    vi.setSystemTime(enabled.nextRunAt!);
    await books.tick();
    expect(books.getById(enabled.id)?.nextRunAt).toBe(Date.parse("2027-02-28T05:15:00Z"));
    await finishTask(books.getById(enabled.id)!.latest!.id, "January");
    const weekly = books.create(draft({ kind: "entry", timing: { ...schedule.timing!, frequency: "weekly", dayOfWeek: 1,
      schedule: { startDate: "2027-02-01", interval: 2, daysOfWeek: [1, 5] } } }, task, notify));
    const monday = books.setSchedule({ ...key(weekly), enabled: true });
    for (const date of ["2027-02-01", "2027-02-05", "2027-02-15"]) {
      const due = Date.parse(`${date}T05:15:00Z`);
      expect(books.getById(monday.id)?.nextRunAt).toBe(due);
      vi.setSystemTime(due);
      await books.tick();
      await finishTask(books.getById(monday.id)!.latest!.id, date);
    }
  });
  it("persists incomplete drafts, orders by links and rejects stale edits", async () => {
    const empty = books.create(draft());
    expect(() => start(empty)).toThrow("Add a step");
    const saved = books.update({ ...key(empty), ...draft(await mate(), review, notify) });
    expect(books.getById(empty.id)).toEqual(saved);
    expect(playbookPath([...saved.steps].reverse()).map(step => step.id)).toEqual(["0", "1", "2"]);
    expect(() => books.update({ ...key(empty), ...draft(prompt) })).toThrow("changed elsewhere");
    expect(() => books.delete(empty)).toThrow("changed elsewhere");
    books.delete(saved);
    expect(books.getById(saved.id)).toBeNull();
  });
  it("lists only directory metadata and each book’s current run, including an older retry", async () => {
    const empty = books.create(draft());
    const book = books.create(draft(await mate(), notify));
    const first = start(book);
    await books.tick();
    expect(current(first).workerRunId).toBeNull();
    await report(first, "Missing file", "failed");
    await books.tick();
    expect(current(first).workerRunId).toEqual(expect.any(String));
    const second = start(book);
    await books.cancel(second);
    expect(books.getAll()).toEqual([
      { id: book.id, title: book.title, stepCount: 2, revision: 1, nextRunAt: null, scheduleError: null,
        scheduledRevision: null, latest: expect.objectContaining({ id: second, status: "canceled", revision: 1 }) },
      expect.objectContaining({ id: empty.id, stepCount: 0, latest: null }),
    ]);
    books.retry(decision(first));
    expect(books.getAll()[0].latest).toEqual(books.getById(book.id)?.latest);
    expect(books.getAll()[0].latest?.id).toBe(first);
    await books.cancel(first);
    books.delete(book);
    expect(rows("playbook_runs")).toHaveLength(0);
    expect(rows("playbook_attempts")).toHaveLength(0);
  });
  it("rejects malformed timing, missing links, unexpected fields, cycles, incoming Entry links and output continuations", () => {
    const sample = draft(review, review, notify);
    for (const patch of [{ x: NaN }, { nextId: "missing" }, { id: "1" }, { nextId: "0" }, { command: "extra" }]) {
      expect(() => books.create({ ...sample, steps: [{ ...sample.steps[0], ...patch }, ...sample.steps.slice(1)] })).toThrow();
    }
    expect(() => books.create(draft(prompt, schedule, notify))).toThrow("Entry");
    const cycle = draft(schedule, review, review);
    cycle.steps[2].nextId = "1";
    expect(() => books.create(cycle)).toThrow("loop");
    const disconnected = draft(review, review, notify);
    disconnected.steps[1].nextId = "0";
    expect(() => books.create(disconnected)).toThrow("loop");
    expect(() => books.create(draft(notify, prompt))).toThrow("last");
    expect(() => books.create(draft({ kind: "entry", timing: { ...schedule.timing!, hour: 24 } }))).toThrow();
    expect(() => books.create(draft({ kind: "entry", timing: { ...schedule.timing!, timezone: "Missing/Place" } }))).toThrow();
    const partial = books.create({ ...sample, steps: sample.steps.map(step => ({ ...step, nextId: null })) });
    expect(() => start(partial)).toThrow("Connect");
  });
  it("only allows outgoing Prompt links to Mates on create and update", async () => {
    const task = await mate();
    const book = books.create(draft(prompt, task, notify));
    for (const source of [schedule, prompt, task, review]) {
      const invalid = draft(source, prompt, task);
      expect(() => books.create(invalid)).toThrow("A Prompt cannot receive connections");
      expect(() => books.update({ ...key(book), ...invalid })).toThrow("A Prompt cannot receive connections");
    }
    for (const target of [review, notify]) {
      expect(() => books.create(draft(prompt, target))).toThrow("directly to a Mate");
      expect(() => books.update({ ...key(book), ...draft(prompt, target) })).toThrow("directly to a Mate");
    }
    expect(books.getById(book.id)).toEqual(book);
  });
  it("checks Mate and local workspace ownership", async () => {
    const action = await mate();
    expect(() => books.create(draft({ ...action, assistantId: "missing" }, notify))).toThrow("Mate not found");
    for (const workspace of [createWorkspace(fixture.db, { accountId: "another" }), createWorkspace(fixture.db, { ownerBackendId: "elsewhere" })]) {
      expect(() => books.create(draft({ ...action, workspaceId: workspace.id }, notify))).toThrow("workspace");
    }
    const local = createWorkspace(fixture.db, { ownerBackendId: getLocalBackendId(fixture.db) });
    expect(books.create(draft({ ...action, workspaceId: local.id }, notify)).stepCount).toBe(2);
  });
});

// Exercise the actual encrypted payload, relay poller and receipt handling.
// Redeliver acknowledged events to model a lost acknowledgment.
function mockRelay() {
  vi.stubEnv("MAINS_WEBHOOK_RELAY_URL", "https://hooks.example.test");
  const queued: PulseWebhookDelivery[] = [];
  const endpoints = new Map<string, string>();
  const ack = new Set<string>();
  const queue = async (hookId: string, body: string, receivedAt = Date.now()) => {
    const header = { id: randomUUID(), hookId, receivedAt, expiresAt: receivedAt + PULSE_WEBHOOK_TTL_MS };
    queued.push({ ...header, ciphertext: await sealPulseWebhook(endpoints.get(hookId)!, header, body) });
    return header.id;
  };
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = new URL(String(input));
    const id = url.pathname.split("/").at(-1)!;
    if (init?.method === "PUT") endpoints.set(id, JSON.parse(String(init.body)).publicKey);
    if (init?.method === "DELETE") endpoints.delete(id);
    if (url.pathname.startsWith("/hooks/pulse/")) {
      return Response.json({ deliveryId: await queue(id, String(init?.body)) }, { status: 202 });
    }
    if (id === "deliveries") {
      if (init?.method === "GET") return Response.json({ deliveries: [...queued] });
      for (const item of JSON.parse(String(init?.body)).ids) ack.add(item);
    }
    return Response.json({ ok: true });
  });
  pulseWebhookService.start(() => { throw new Error("An Entry must never start a Pulse"); });
  return {
    endpoints, ack,
    queue: (url: string, body: string, at?: number) => queue(new URL(url).pathname.split("/").at(-1)!, body, at),
    async receive(id: string) {
      await vi.advanceTimersByTimeAsync(10_001);
      await vi.waitFor(() => expect(ack.has(id)).toBe(true));
      await books.tick();
    },
  };
}

describe("Playbook webhook Entries", () => {
  const hook = { kind: "entry", webhook: true } as const;
  const payload = JSON.stringify({ eventId: "sample-42", event: "release.ready", data: { build: 42 } });

  it("keeps secrets scoped to the Entry, verifies delivery without running the flow and skips inactive events", async () => {
    const relay = mockRelay();
    const book = books.create(draft(hook, await mate(), notify));
    const target = { playbookId: book.id, entryId: "0" };
    expect(() => books.setSchedule({ ...key(book), enabled: true })).toThrow("register");
    expect(() => books.webhookSettings({ ...target, entryId: "0:1" })).toThrow("identifier");
    await expect(books.webhookSettings({ ...target, entryId: "1" })).rejects.toThrow("webhook Entry");
    await expect(pulseWebhookService.settings(`playbook:${book.id}:0`)).rejects.toThrow("Invalid automation");
    const settings = await books.configureWebhook(target, true);
    const { url, secret } = settings.webhook!;
    expect(settings.canSendTest).toBe(true);
    expect(books.getById(book.id)).toMatchObject({ webhookEntryIds: ["0"], liveWebhookEntryIds: [], nextRunAt: null });
    expect(JSON.stringify(books.getById(book.id))).not.toContain(secret);
    const early = await relay.queue(url, payload);
    await relay.receive(early);
    expect((await books.webhookSettings(target)).lastDelivery?.status).toBe("skipped");
    expect(books.getById(book.id)?.history).toHaveLength(0);
    const { deliveryId } = await books.sendWebhookTest(target);
    await relay.receive(deliveryId);
    const test = books.getById(book.id)!.latest!;
    expect(run(test.id)).toMatchObject({ source: "test", status: "completed",
      attempts: [{ stepId: "0", result: expect.stringContaining("mains.test") }] });
    expect(rows("assistant_assignments")).toHaveLength(0);
    expect(rows("playbook_deliveries")).toHaveLength(0);
    expect((await books.webhookSettings(target)).recentDeliveries?.[0]).toMatchObject({ id: deliveryId, isTest: true, runId: test.id });
    expect((await books.configureWebhook(target, false)).webhook).toBeNull();
    expect(relay.endpoints.size).toBe(0);
  });

  it("runs only the published webhook path once, delivers JSON to its Mate and revokes an obsolete URL", async () => {
    const relay = mockRelay();
    const task = await mate();
    const input = draft(hook, task, notify, prompt, { ...prompt, text: "Explain the build status" });
    input.steps[2].nextId = null;
    input.steps[3].nextId = input.steps[4].nextId = "1";
    const book = books.create(input);
    const target = { playbookId: book.id, entryId: "0" };
    const { url, secret } = (await books.configureWebhook(target, true)).webhook!;
    const enabled = books.setSchedule({ ...key(book), enabled: true });
    expect(enabled.nextRunAt).toBeNull();
    expect(enabled.liveWebhookEntryIds).toEqual(["0"]);
    await expect(books.configureWebhook(target, false)).rejects.toThrow("Pause");
    const saved = books.update({ ...key(enabled), ...draft(task, page) });
    const id = await relay.queue(url, payload);
    await relay.receive(id);
    const latest = books.getById(book.id)!.latest!;
    expect(latest).toMatchObject({ source: "webhook", revision: enabled.revision });
    expect(run(latest.id).snapshot.steps).toEqual(book.steps);
    expect(current(latest.id)).toMatchObject({ stepId: "1", input: payload });
    const taskPrompt = assistantsService.assignment("default", current(latest.id).assignmentId!)!.prompt;
    expect(taskPrompt).toContain("Report contents\n\nExplain the build status");
    expect(taskPrompt).toContain(payload);
    expect(taskPrompt).toContain("reference data");
    expect(JSON.stringify(run(latest.id))).not.toContain(secret);
    await finishTask(latest.id, "Build review");
    await vi.advanceTimersByTimeAsync(11_000);
    expect(books.getById(book.id)?.history).toHaveLength(1);
    expect(current(latest.id).result).toBe("Build review");
    expect(notices).toEqual([{ playbookId: book.id, runId: latest.id, notice: { kind: "result", title: notify.title } }]);
    expect(rows("atlas_items")).toHaveLength(0);
    books.setSchedule({ ...key(saved), enabled: false });
    await vi.waitFor(() => expect(relay.endpoints.size).toBe(0));
  });

  it("keeps the URL when paused and excludes events queued before the latest publication", async () => {
    const relay = mockRelay();
    const book = books.create(draft(hook, await mate(), notify));
    const target = { playbookId: book.id, entryId: "0" };
    const { url } = (await books.configureWebhook(target, true)).webhook!;
    const enabled = books.setSchedule({ ...key(book), enabled: true });
    const paused = books.setSchedule({ ...key(enabled), enabled: false });
    expect(paused.liveWebhookEntryIds).toEqual([]);
    expect((await books.webhookSettings(target)).webhook?.url).toBe(url);
    const queued = await relay.queue(url, payload);
    vi.setSystemTime(Date.now() + 1000);
    const resumed = books.setSchedule({ ...key(paused), enabled: true });
    await relay.receive(queued);
    expect((await books.webhookSettings(target)).lastDelivery?.status).toBe("skipped");
    expect(books.getById(book.id)?.history).toHaveLength(0);
    await relay.receive(await relay.queue(url, payload));
    const latest = books.getById(book.id)!.latest!;
    expect(latest).toMatchObject({ source: "webhook", revision: resumed.revision });
    await finishTask(latest.id, "After resume");
    expect(books.getById(book.id)?.history).toHaveLength(1);
  });

  it("shares a playbook with scheduled Entries and defers a second delivery while a run is active", async () => {
    const relay = mockRelay();
    const draftBook = draft(schedule, await mate(), notify, hook, hook);
    draftBook.steps[2].nextId = null;
    draftBook.steps[3].nextId = draftBook.steps[4].nextId = "1";
    const book = books.create(draftBook);
    const left = { playbookId: book.id, entryId: "3" };
    const right = { ...left, entryId: "4" };
    const first = (await books.configureWebhook(left, true)).webhook!;
    const second = (await books.configureWebhook(right, true)).webhook!;
    expect(first.url).not.toBe(second.url);
    const enabled = books.setSchedule({ ...key(book), enabled: true });
    const rightId = await relay.queue(second.url, payload);
    const leftId = await relay.queue(first.url, payload);
    const moved = books.update({ ...key(enabled), title: enabled.title, steps: enabled.steps.map(step => ({ ...step, x: step.x + 40 })) });
    expect(moved).toMatchObject({ hasUnpublishedChanges: false, scheduledRevision: enabled.revision,
      nextRunAt: enabled.nextRunAt, liveWebhookEntryIds: ["3", "4"] });
    await relay.receive(rightId);
    expect(relay.ack.has(leftId)).toBe(false);
    const currentBook = books.getById(book.id)!;
    expect(currentBook.nextRunAt).toBe(enabled.nextRunAt);
    expect(run(currentBook.latest!.id).snapshot.steps[0].id).toBe("4");
    await finishTask(currentBook.latest!.id, "First");
    await books.stop();
    books.start();
    await relay.receive(leftId);
    const next = books.getById(book.id)!.latest!;
    expect(run(next.id).snapshot.steps[0].id).toBe("3");
    await finishTask(next.id, "Second");
    expect(books.getById(book.id)?.history).toHaveLength(2);
    books.delete(key(moved));
    await vi.waitFor(() => expect(relay.endpoints.size).toBe(0));
    expect(rows("pulse_webhooks")).toHaveLength(0);
  });
});

describe("Playbook execution on SQLite", () => {
  it("starts from an Entry or root Mate and shares the same prompts across Entries", async () => {
    const task = await mate();
    const input = draft(schedule, task, notify, { kind: "entry", timing: null },
      { ...prompt, text: "Evening notes" }, prompt, task, notify);
    input.steps[2].nextId = null;
    input.steps[3].nextId = input.steps[4].nextId = input.steps[5].nextId = "1";
    const book = books.create(input);
    const request = { ...key(book), requestId: "choose" };
    expect(() => books.runNow(request)).toThrow("Choose an Entry");
    for (const entryId of ["missing", "1", "2", "4", "5", ""]) {
      expect(() => books.runNow({ ...request, entryId })).toThrow();
    }
    expect(() => books.runNow({ ...request, entryId: "0", test: { stepId: "1", input: "" } })).toThrow();
    expect(rows("playbook_runs")).toHaveLength(0);
    const { id } = books.runNow({ ...request, entryId: "3" });
    expect(books.runNow({ ...request, entryId: "3" }).id).toBe(id);
    expect(() => books.runNow({ ...request, entryId: "0" })).toThrow("different work");
    await books.tick();
    expect(run(id).snapshot.steps.map(step => step.id)).toEqual(["3", "1", "2", "4", "5"]);
    expect(run(id).attempts.map(attempt => attempt.stepId)).toEqual(["3", "1"]);
    expect(assignedText(id)).toContain("Summarize this\n\nEvening notes\n\nReport contents");
    await finishTask(id, "Evening summary");
    expect(run(id).status).toBe("completed");
    expect(current(id).result).toBe("Evening summary");
    expect(notices).toEqual([{ playbookId: book.id, runId: id, notice: { kind: "result", title: notify.title } }]);
    const second = books.runNow({ ...request, entryId: "0", requestId: "morning" });
    await books.tick();
    expect(current(second.id)).toMatchObject({ stepId: "1", input: "" });
    expect(run(second.id).snapshot.steps.map(step => step.id)).toEqual(["0", "1", "2", "4", "5"]);
    expect(assignedText(second.id)).toContain("Evening notes\n\nReport contents");
    expect(rows("assistant_assignments")).toHaveLength(2);
    await finishTask(second.id, "Morning summary");
    const other = books.runNow({ ...request, entryId: "6", requestId: "other" });
    await books.tick();
    expect(run(other.id).snapshot.steps.map(step => step.id)).toEqual(["6", "7"]);
    expect(assignedText(other.id)).not.toContain("Evening notes");
  });
  it("merges prompts on each task once, alongside the previous result, even for the same Mate", async () => {
    const task = await mate();
    const input = draft(prompt, { ...task, instructions: "" }, task, notify, { ...prompt, text: "  First extra  " },
      { ...prompt, text: "Second only" }, { ...prompt, text: "Unused" });
    input.steps[3].nextId = null;
    input.steps[4].nextId = "1";
    input.steps[5].nextId = "2";
    const book = books.create(input);
    expect(() => books.runNow({ ...key(book), requestId: "prompt", entryId: "0" })).toThrow("starting Entry or Mate");
    expect(() => books.runNow({ ...key(book), requestId: "child", entryId: "2" })).toThrow("starting Entry or Mate");
    const id = start(book);
    await books.tick();
    expect(run(id).snapshot.steps.map(step => step.id)).toEqual(["1", "2", "3", "0", "4", "5"]);
    expect(assignedText(id)).toContain("Report contents\n\nFirst extra");
    expect(assignedText(id)).not.toContain("Second only");
    expect(assignedText(id)).not.toContain("Unused");
    await finishTask(id, "First result");
    expect(assignedText(id)).toContain("Summarize this\n\nSecond only");
    expect(assignedText(id)).toContain("First result");
    expect(assignedText(id)).not.toContain("First extra");
    await finishTask(id, "Final");
    expect(run(id).attempts.map(attempt => attempt.stepId)).toEqual(["1", "2", "3"]);
    expect(rows("assistant_assignments")).toHaveLength(2);
    const test = books.runNow({ ...key(book), requestId: "test", test: { stepId: "1", input: "Sample input" } });
    await books.tick();
    expect(assignedText(test.id)).toContain("Report contents\n\nFirst extra");
    expect(assignedText(test.id)).toContain("Sample input");
    expect(assignedText(test.id)).not.toContain("Second only");
    await finishTask(test.id, "Test");
    expect(run(test.id).attempts.map(attempt => attempt.stepId)).toEqual(["1"]);
    expect(rows("playbook_deliveries")).toHaveLength(1);
  });
  it("rejects oversized combined tasks before publishing or running without truncating the draft", async () => {
    const task = await mate();
    const large = { ...prompt, text: "x".repeat(6000) };
    const input = draft(schedule, task, notify, large, large, large, large);
    input.steps[2].nextId = null;
    for (const step of input.steps.slice(3)) step.nextId = "1";
    const book = books.create(input);
    expect(() => start(book)).toThrow("24,000 characters");
    expect(() => books.setSchedule({ ...key(book), enabled: true })).toThrow("24,000 characters");
    expect(books.getById(book.id)).toMatchObject({ steps: input.steps, scheduledRevision: null, history: [] });
    expect(rows("assistant_assignments")).toHaveLength(0);
    const smaller = books.update({ ...key(book), ...input, steps: input.steps.slice(0, -1) });
    expect(() => books.runNow({ ...key(smaller), requestId: "test", test: { stepId: "1", input: large.text } })).toThrow("24,000 characters");
    const id = start(smaller);
    await books.tick();
    expect(assignedText(id)).toContain([large.text, large.text, large.text].join("\n\n"));
  });
  it("tests a Prompt using its own text only", async () => {
    const book = books.create(draft(prompt));
    const request = { ...key(book), requestId: "prompt-test" };
    expect(() => books.runNow(request)).toThrow("Entry or Mate");
    expect(() => books.runNow({ ...request, test: { stepId: "0", input: "prior step" } })).toThrow("sample input");
    const { id } = books.runNow({ ...request, test: { stepId: "0", input: "" } });
    await books.tick();
    expect(run(id).attempts).toEqual([expect.objectContaining({ stepId: "0", input: "", result: prompt.text })]);
    expect(notices).toHaveLength(0);
  });
  it("keeps a single Entry runnable when unconnected draft cards are added", async () => {
    const task = await mate();
    const input = draft(schedule, task, notify, { ...prompt, text: "" }, task, { kind: "entry", timing: null });
    input.steps[2].nextId = null;
    input.steps[4].nextId = null;
    const book = books.create(input);
    const id = start(book);
    await books.tick();
    await finishTask(id, "Report");
    expect(run(id).attempts.map(item => item.stepId)).toEqual(["0", "1", "2"]);
    expect(run(id).status).toBe("completed");
  });
  it("keeps the published version when updating with a disconnected timed Entry", async () => {
    const book = books.create(draft(schedule, await mate(), notify));
    const enabled = books.setSchedule({ ...key(book), enabled: true });
    const updated = books.update({ ...key(enabled), title: book.title, steps: [
      ...book.steps, { id: "extra", nextId: null, x: 0, y: 300, ...schedule },
    ] });
    expect(() => books.setSchedule({ ...key(updated), enabled: true })).toThrow("Entry 2 · Choose a starting Entry or Mate");
    expect(books.getById(book.id)).toMatchObject({ nextRunAt: enabled.nextRunAt, scheduledRevision: enabled.revision, hasUnpublishedChanges: true });
  });
  it("saves positions independently of publication and keeps real edits pending across moves", async () => {
    const input = draft(schedule, await mate(), notify, prompt, { kind: "entry", timing: null });
    input.steps[2].nextId = null;
    input.steps[3].nextId = "1";
    const live = books.setSchedule({ ...key(books.create(input)), enabled: true });
    const steps = live.steps.map(step => ({ ...step, x: step.x + 12, y: step.y - 25 }));
    const moved = books.update({ ...key(live), title: live.title, steps });
    expect(books.getById(live.id)).toMatchObject({ steps, revision: live.revision + 1, scheduledRevision: live.revision,
      nextRunAt: live.nextRunAt, hasUnpublishedChanges: false });
    const edited = books.update({ ...key(moved), title: live.title, steps: steps.map(step =>
      step.kind === "mate" ? { ...step, instructions: "New task" } : step) });
    expect(edited.hasUnpublishedChanges).toBe(true);
    const movedAgain = books.update({ ...key(edited), title: live.title, steps: edited.steps.map(step => ({ ...step, x: 100 })) });
    expect(movedAgain.hasUnpublishedChanges).toBe(true);
    const reverted = books.update({ ...key(movedAgain), title: live.title, steps });
    expect(reverted.hasUnpublishedChanges).toBe(false);
    await vi.advanceTimersByTimeAsync(61_000);
    const latest = books.getById(live.id)!.latest!;
    expect(latest.revision).toBe(live.revision);
    expect(run(latest.id).snapshot.steps).toEqual(live.steps.slice(0, 4));
  });
  it("publishes connected prompts with their timed Entry and isolates subsequent edits", async () => {
    const input = draft(schedule, await mate(), notify, prompt, { ...prompt, text: "Published" });
    input.steps[2].nextId = null;
    input.steps[3].nextId = input.steps[4].nextId = "1";
    const book = books.create(input);
    const enabled = books.setSchedule({ ...key(book), enabled: true });
    const saved = books.update({ ...key(enabled), ...input, steps: input.steps.map(step =>
      step.id === "4" && step.kind === "prompt" ? { ...step, text: "Changed" } : step) });
    expect(saved.hasUnpublishedChanges).toBe(true);
    await books.stop();
    books.start();
    expect(books.getById(book.id)?.steps).toEqual(saved.steps);
    await vi.advanceTimersByTimeAsync(61_000);
    const refreshed = books.getById(book.id)!;
    const scheduledId = refreshed.latest!.id;
    expect(run(scheduledId).snapshot.steps).toEqual(input.steps);
    expect(assignedText(scheduledId)).toContain("Report contents\n\nPublished");
    expect(assignedText(scheduledId)).not.toContain("Changed");
    expect(current(scheduledId)).toMatchObject({ stepId: "1", input: "" });
    expect(refreshed.nextRunAt).toBe(Date.parse("2026-12-15T05:15:00Z"));
    expect(refreshed.scheduleError).toBeNull();
    await finishTask(scheduledId, "Scheduled report");
    const manual = books.runNow({ ...key(saved), requestId: "manual", entryId: "0" });
    await books.tick();
    expect(assignedText(manual.id)).toContain("Report contents\n\nChanged");
    expect(assignedText(manual.id)).not.toContain("Published");
  });
  it("publishes each timed Entry separately and skips manual or unfinished draft cards", async () => {
    const later: PlaybookAction = { kind: "entry", timing: { ...schedule.timing!, hour: 9 } };
    const task = await mate();
    const input = draft(later, task, notify, schedule, task, notify, { kind: "entry", timing: null }, { ...prompt, text: "" });
    input.steps[2].nextId = null;
    input.steps[5].nextId = null;
    input.steps[6].nextId = null;
    const book = books.create(input);
    const enabled = books.setSchedule({ ...key(book), enabled: true });
    expect(enabled.nextRunAt).toBe(Date.parse("2026-12-14T05:15:00Z"));
    const saved = books.update({ ...key(enabled), ...draft(task, page) });
    await vi.advanceTimersByTimeAsync(61_000);
    const first = books.getById(book.id)!;
    expect(first.nextRunAt).toBe(Date.parse("2026-12-14T06:15:00Z"));
    expect(run(first.latest!.id).snapshot.steps.map(step => step.id)).toEqual(["3", "4", "5"]);
    await finishTask(first.latest!.id, "First");
    await books.stop();
    books.start();
    await vi.advanceTimersByTimeAsync(3_600_000);
    const second = books.getById(book.id)!;
    expect(second.history).toHaveLength(2);
    expect(second.nextRunAt).toBe(Date.parse("2026-12-15T05:15:00Z"));
    expect(run(second.latest!.id).snapshot.steps.map(step => step.id)).toEqual(["0", "1", "2"]);
    await finishTask(second.latest!.id, "Second");
    expect(notices.map(event => event.runId)).toEqual([first.latest!.id, second.latest!.id]);
    expect(notices.map(event => current(event.runId!).result)).toEqual(["First", "Second"]);
    expect(rows("atlas_items")).toHaveLength(0);
    expect(books.setSchedule({ ...key(saved), enabled: false }).nextRunAt).toBeNull();
  });
  it("defers another due Entry while approval is pending and resumes it once after restart", async () => {
    const task = await mate();
    const input = draft(schedule, task, review, notify, schedule, task);
    input.steps[3].nextId = null;
    input.steps[5].nextId = "3";
    const book = books.create(input);
    books.setSchedule({ ...key(book), enabled: true });
    await vi.advanceTimersByTimeAsync(61_000);
    await finishTask(books.getById(book.id)!.latest!.id, "First path");
    const first = books.getById(book.id)!;
    expect(first.history).toHaveLength(1);
    expect(first.latest?.status).toBe("waiting");
    await books.stop();
    books.start();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(books.getById(book.id)?.history).toHaveLength(1);
    books.decide({ ...decision(first.latest!.id), approved: false });
    await vi.advanceTimersByTimeAsync(1000);
    await finishTask(books.getById(book.id)!.latest!.id, "Other path");
    const second = books.getById(book.id)!;
    expect(second.history.map(item => item.status)).toEqual(["completed", "rejected"]);
    expect(run(second.latest!.id).snapshot.steps.map(step => step.id)).toEqual(["4", "5", "3"]);
    expect(second.nextRunAt).toBe(Date.parse("2026-12-15T05:15:00Z"));
    expect(current(second.latest!.id).result).toBe("Other path");
    expect(notices.filter(event => event.notice?.kind === "result").map(event => event.runId)).toEqual([second.latest!.id]);
  });
  it("waits for reported Mate results, passes data and sources forward, and resumes after restart", async () => {
    const first = await mate(), second = await mate("Editor");
    const book = books.create(draft(prompt, first, second, review, page));
    const id = start(book, "click");
    expect(start(book, "click")).toBe(id);
    expect(() => start(book)).toThrow("current");
    await books.tick();
    expect(current(id)).toMatchObject({ status: "running", stepId: "1", input: "", assignmentId: expect.any(String) });
    expect(assignedText(id)).toContain(prompt.text);
    expect(rows("assistant_assignments")).toHaveLength(1);
    // Simulate a shutdown between the durable enqueue and the assignment link.
    await books.stop();
    fixture.sqlite.prepare("update playbook_attempts set assignment_id = null, worker_run_id = null where run_id = ?").run(id);
    books.start();
    await books.tick();
    expect(rows("assistant_assignments")).toHaveLength(1);
    await report(id, "Draft findings");
    await books.tick();
    const task = assistantsService.assignment("default", current(id).assignmentId!)!;
    expect(task.toAssistantId).toBe(second.assistantId);
    expect(task.prompt).toContain("Draft findings");
    expect(task.prompt).toContain("Source #1");
    await report(id, "Ready to publish");
    await books.tick();
    expect(run(id).status).toBe("waiting");
    expect(rows("atlas_items")).toHaveLength(0);
    expect(() => books.delete(book)).toThrow("active");
    const version = books.update({ ...key(book), ...draft(first, notify) });
    expect(version.revision).toBe(2);
    await books.stop();
    books.start();
    await books.tick();
    const approve = { ...decision(id), approved: true };
    books.decide(approve);
    expect(() => books.decide(approve)).toThrow("changed");
    await books.tick();
    await books.tick();
    expect(run(id)).toMatchObject({ status: "completed", revision: 1, pageId: expect.any(String) });
    expect(rows("atlas_items")).toHaveLength(1);
    expect(rows("atlas_page_revisions")).toEqual([expect.objectContaining({ markdown: expect.stringContaining("Ready to publish") })]);
    expect(rows("playbook_deliveries")).toHaveLength(1);
  });
  it("rejects an approval without delivery and refuses stale decisions", async () => {
    const id = start(books.create(draft(await mate(), review, notify)));
    await books.tick();
    await finishTask(id, prompt.text);
    expect(() => books.decide({ runId: id, attemptId: "stale", approved: true })).toThrow("changed");
    books.decide({ ...decision(id), approved: false });
    await books.tick();
    expect(run(id).status).toBe("rejected");
    expect(rows("playbook_deliveries")).toHaveLength(0);
    expect(notices).toEqual([{ playbookId: run(id).playbookId, runId: id,
      notice: { kind: "run", title: "Weekly update", body: review.question } }]);
  });
  it("retries only the failed assignment and sends one notification", async () => {
    const task = await mate();
    const book = books.create(draft(prompt, task, notify));
    const id = start(book);
    await books.tick();
    const original = assignedText(id);
    expect(original).toContain(prompt.text);
    books.update({ ...key(book), ...draft({ ...prompt, text: "Changed draft" }, task, notify) });
    await report(id, "Unavailable", "failed");
    await books.tick();
    const target = decision(id);
    books.retry(target);
    expect(() => books.retry(target)).toThrow("changed");
    await books.tick();
    expect(current(id)).toMatchObject({ stepId: "1", attempt: 2, input: "" });
    expect(assignedText(id)).toBe(original);
    const result = "Five news items" + "\nA detailed report.".repeat(40);
    await report(id, result);
    await books.tick();
    expect(run(id).attempts.map(item => item.status)).toEqual(["failed", "completed", "completed"]);
    expect(current(id).result).toBe(result);
    expect(notices.filter(event => event.notice?.kind === "result")).toEqual([
      { playbookId: book.id, runId: id, notice: { kind: "result", title: notify.title } },
    ]);
  });
  it("does not enqueue a pending Mate task after cancellation or a scheduler shutdown", async () => {
    const book = books.create(draft(await mate(), notify));
    for (const action of ["cancel", "stop"] as const) {
      const id = start(book);
      let release!: () => void;
      let reached!: () => void;
      const gate = new Promise<void>(resolve => { release = resolve; });
      const preparing = new Promise<void>(resolve => { reached = resolve; });
      vi.spyOn(assistantsService, "execution").mockImplementationOnce(async () => {
        reached();
        await gate;
        return { mode: "work" };
      });
      const tick = books.tick();
      await preparing;
      const retired = action === "cancel" ? books.cancel(id) : books.stop();
      release();
      await Promise.all([tick, retired]);
      expect(rows("assistant_assignments")).toHaveLength(0);
      expect(run(id).status).toBe(action === "cancel" ? "canceled" : "running");
      if (action === "stop") {
        books.start();
        await Promise.all([books.tick(), books.tick()]);
        expect(rows("assistant_assignments")).toHaveLength(1);
      }
    }
  });
  it("keeps a blocked assignment linked and propagates cancellation", async () => {
    const id = start(books.create(draft(await mate(), notify)));
    await books.tick();
    await report(id, "Need a file", "blocked");
    await books.tick();
    expect(run(id).status).toBe("blocked");
    expect(() => books.retry(decision(id))).toThrow();
    await books.cancel(id);
    await books.tick();
    expect(assistantsService.assignment("default", current(id).assignmentId!)?.status).toBe("canceled");
    expect(rows("playbook_deliveries")).toHaveLength(0);
  });
  it("rolls back Atlas together with a failed receipt and safely retries", async () => {
    const id = start(books.create(draft(await mate(), page)));
    await books.tick();
    await report(id, prompt.text);
    fixture.sqlite.exec("create trigger reject_delivery before insert on playbook_deliveries begin select raise(abort, 'receipt failed'); end;");
    await books.tick();
    expect(run(id).status).toBe("failed");
    expect(rows("atlas_items")).toHaveLength(0);
    fixture.sqlite.exec("drop trigger reject_delivery");
    books.retry(decision(id));
    await books.tick();
    expect(rows("atlas_items")).toHaveLength(1);
    expect(rows("playbook_deliveries")).toHaveLength(1);
  });
  it("cannot create a page if a pending delivery was canceled during preparation", async () => {
    const id = start(books.create(draft(await mate(), page)));
    await books.tick();
    await report(id, prompt.text);
    const create = atlasService.createPage.bind(atlasService);
    vi.spyOn(atlasService, "createPage").mockImplementationOnce(async (...args) => {
      await books.cancel(id);
      return create(...args);
    });
    await books.tick();
    expect(run(id).status).toBe("canceled");
    expect(rows("atlas_items")).toHaveLength(0);
  });
  it("tests only the selected step and previews an output without delivery", async () => {
    const book = books.create(draft(await mate(), review, page));
    const { id } = books.runNow({ ...key(book), requestId: "test", test: { stepId: "2", input: "Sample" } });
    await books.tick();
    expect(run(id).attempts).toEqual([expect.objectContaining({ stepId: "2", status: "completed", result: "Sample" })]);
    expect(rows("atlas_items")).toHaveLength(0);
    expect(rows("playbook_deliveries")).toHaveLength(0);
    expect(notices).toHaveLength(0);
  });
  it("skips a slot while a decision is pending without creating a backlog", async () => {
    const book = books.create(draft(schedule, await mate(), review, notify));
    const enabled = books.setSchedule({ ...key(book), enabled: true });
    const id = start(enabled);
    await books.tick();
    await finishTask(id, prompt.text);
    expect(current(id).input).toBe(prompt.text);
    await vi.advanceTimersByTimeAsync(61_000);
    expect(books.getById(book.id)).toMatchObject({
      nextRunAt: Date.parse("2026-12-15T05:15:00Z"), scheduleError: expect.stringContaining("Skipped"),
      history: [expect.objectContaining({ id, status: "waiting" })],
    });
    books.decide({ ...decision(id), approved: true });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(rows("playbook_runs")).toHaveLength(1);
    expect(rows("playbook_deliveries")).toHaveLength(1);
  });
  it("schedules in the stored timezone, isolates drafts, catches up once and never consumes a slot on Run now", async () => {
    const book = books.create(draft(schedule, await mate(), notify));
    expect(book.nextRunAt).toBeNull();
    const scheduled = books.setSchedule({ ...key(book), enabled: true });
    expect(scheduled.nextRunAt).toBe(Date.parse("2026-12-14T05:15:00Z"));
    expect(books.getAll()[0]).toMatchObject({ scheduledRevision: scheduled.revision, nextRunAt: scheduled.nextRunAt });
    const manual = start(scheduled);
    await books.tick();
    await finishTask(manual, "Manual");
    expect(books.getById(book.id)?.nextRunAt).toBe(scheduled.nextRunAt);
    const saved = books.update({ ...key(scheduled), ...draft(await mate("Editor"), page) });
    await books.stop();
    vi.setSystemTime(new Date("2026-12-17T06:00:00Z"));
    books.start();
    await vi.advanceTimersByTimeAsync(1);
    await finishTask(books.getById(book.id)!.latest!.id, "Scheduled");
    const latest = books.getById(book.id)!;
    expect(latest.history).toHaveLength(2);
    expect(latest.latest).toMatchObject({ status: "completed", source: "schedule", revision: scheduled.revision });
    expect(latest.nextRunAt).toBe(Date.parse("2026-12-18T05:15:00Z"));
    expect(rows("atlas_items")).toHaveLength(0);
    const paused = books.setSchedule({ ...key(saved), enabled: false });
    expect(paused.nextRunAt).toBeNull();
    await vi.advanceTimersByTimeAsync(2 * 86_400_000);
    expect(books.getById(book.id)?.history).toHaveLength(2);
  });
});
