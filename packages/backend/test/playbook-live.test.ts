import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { sealPulseWebhook } from "@mains/contracts/pulse-webhook-crypto";
import { PULSE_WEBHOOK_TTL_MS, type PulseWebhookDelivery } from "@mains/contracts/pulse-webhooks";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { it, expect, vi } from "vitest";
import { link, type PlaybookAction, type PlaybookStep } from "@mains/contracts/playbooks";
import DatabaseClient, { getDb } from "../src/db/client";
import { providers, playbooks } from "../src/db/schema";
import { configureIpcMainAdapter } from "../src/ipc-kit/ipc-main";
import { appSettingsService } from "../src/modules/appSettings";
import { assistantsService } from "../src/modules/assistants";
import { playbooksService as books } from "../src/modules/playbooks";
import { providersService } from "../src/modules/providers";
import { startBackendServer, type BackendServer } from "../src/serve";
import { installTestBackendRuntime } from "./backend-runtime";
import { createSpace } from "./factories";

// Opt-in only. Uses the signed-in local Codex provider with synthetic data and a disposable backend.
const live = it.runIf(process.env.MAINS_LIVE_PLAYBOOKS === "1");
async function liveBackend(work: (model: string, effort: string) => Promise<void>) {
  const directory = mkdtempSync(path.join(os.tmpdir(), "mains-playbook-live-"));
  const restore = installTestBackendRuntime({ getPath: () => directory });
  const restoreIpc = configureIpcMainAdapter(null);
  let server: BackendServer | undefined;
  try {
    server = await startBackendServer({ host: "127.0.0.1", port: 0, token: crypto.randomUUID(), webRoot: null });
    const db = getDb();
    db.update(providers).set({ isEnabled: true }).where(eq(providers.id, "codex")).run();
    const models = await providersService.getModels("codex");
    const model = models.find(m => m.id === process.env.MAINS_LIVE_MODEL) ?? models.find(m => /mini/.test(m.id)) ?? models[0];
    if (!model) throw new Error("Codex needs an available model");
    const effort = model.supportedEffortLevels?.includes("low") ? "low" : model.supportedEffortLevels?.[0] ?? "";
    await work(model.id, effort);
  } finally {
    await server?.close();
    await DatabaseClient.reset();
    restoreIpc();
    restore();
    rmSync(directory, { recursive: true, force: true });
  }
}

const card = (id: string, action: PlaybookAction, to?: string): PlaybookStep => ({ id, ...action, links: link(to), x: 0, y: 0 });

live("executes a real manual and scheduled Morning brief", () => liveBackend(async (model, effort) => {
    const db = getDb();
    const space = createSpace(db, { id: "brief", providerId: "codex", mode: "work" });
    async function task(name: string, instructions: string, to: string) {
      const mate = await assistantsService.create({ accountId: "default", name, spaceId: space.id, model, effort,
        instructions: "Use only the supplied test inputs. Do not use files, web, other Mates or external services. Immediately report through ReportAssistantTask with evidence from the task." });
      return card(name, { kind: "mate", assistantId: mate.id, instructions, workspaceId: null }, to);
    }
    const fork = card("fork", { kind: "parallel", mergeId: "merge", limit: 2, branches: ["one", "two"] });
    fork.links = [...link("News", "one"), ...link("Researcher", "two")];
    const review = card("review", { kind: "approval", question: "Publish?" });
    review.links = [...link("atlas"), ...link("notify")];
    const book = books.create({ title: "Morning brief", steps: [
      card("entry", { kind: "entry", timing: { timezone: "UTC", hour: 8, minute: 0, dayOfWeek: null, frequency: "daily" } }, "fork"),
      fork, await task("News", "Report exactly Silver as the headline. Evidence: test headline Silver.", "merge"),
      await task("Researcher", "Report exactly Ocean as your source. Evidence: test source Ocean.", "merge"),
      card("merge", { kind: "merge", format: "sections", threshold: null, failure: "stop" }, "Editor"),
      await task("Editor", "Report the two words from the previous results in order. Cite each provided section as evidence.", "review"),
      review, card("atlas", { kind: "output", title: "", destination: "atlas" }),
      card("notify", { kind: "output", title: "", destination: "notification" }),
    ] });
    for (const source of ["manual", "schedule"]) {
      if (source === "manual") books.runNow({ id: book.id, revision: book.revision, requestId: source });
      else {
        books.setSchedule({ id: book.id, revision: book.revision, enabled: true });
        // Bring the timed Entry due without changing the host clock or the 08:00 rule.
        db.update(playbooks).set({ nextRunAt: new Date(Date.now() - 1000) }).where(eq(playbooks.id, book.id)).run();
      }
      await books.tick();
      const id = books.getById(book.id)!.latest!.id;
      const read = () => books.getRun(id)!;
      expect(read().source).toBe(source);
      await vi.waitFor(() => expect(read().status).not.toBe("running"), { interval: 500, timeout: 120000 });
      const run = read();
      expect(run.status, JSON.stringify(run.attempts.map(a => [a.stepId, a.status, a.error]))).toBe("waiting");
      const editor = run.attempts.filter(a => a.stepId === "Editor");
      expect(editor).toHaveLength(1);
      expect(editor[0].input).toMatch(/## News[\s\S]*Silver[\s\S]*## Researcher[\s\S]*Ocean/i);
      expect(editor[0].result).toMatch(/Silver[\s\S]*Ocean/i);
      books.decide({ runId: id, attemptId: run.attempts.find(a => a.stepId === "review")!.id, approved: true });
      await books.tick();
      await vi.waitFor(() => expect(read().status).toBe("completed"));
      expect(read().deliveries).toHaveLength(2);
      expect(read().pageId).toBeTruthy();
    }
}), 270000);

// Keep webhook traffic on loopback. Exercise the real sender, encrypted envelopes,
// receiver, scheduler, model and delivery receipts without registering a public hook.
live("routes encrypted webhook events through rules and live AI", async () => {
  const endpoints = new Map<string, {publicKey: string; secretHash: string}>();
  const queue = new Map<string, PulseWebhookDelivery>();
  const relay = createServer(async (req, res) => {
    try {
      let body = "";
      for await (const chunk of req) body += chunk;
      const hookId = req.url!.split("/").at(-1)!;
      res.setHeader("Content-Type", "application/json");
      if (req.method === "PUT") endpoints.set(hookId, JSON.parse(body));
      if (hookId === "deliveries") {
        if (req.method === "GET") { res.end(JSON.stringify({ deliveries: [...queue.values()] })); return; }
        for (const id of JSON.parse(body).ids) queue.delete(id);
      } else if (req.url!.startsWith("/hooks/pulse/")) {
        const target = endpoints.get(hookId)!;
        if (createHash("sha256").update(req.headers.authorization?.slice(7) ?? "").digest("hex") !== target.secretHash) {
          res.writeHead(401).end(); return;
        }
        const receivedAt = Date.now();
        const header = { id: crypto.randomUUID(), hookId, receivedAt, expiresAt: receivedAt + PULSE_WEBHOOK_TTL_MS };
        queue.set(header.id, { ...header, ciphertext: await sealPulseWebhook(target.publicKey, header, body) });
        res.writeHead(202).end(JSON.stringify({deliveryId: header.id})); return;
      }
      res.end("{}");
    } catch { res.writeHead(400).end(); }
  });
  relay.listen(0, "127.0.0.1");
  await once(relay, "listening");
  const address = relay.address();
  if (!address || typeof address === "string") throw new Error("No loopback listener");
  vi.stubEnv("MAINS_WEBHOOK_RELAY_URL", `http://127.0.0.1:${address.port}`);
  try {
    await liveBackend(async model => {
      await appSettingsService.updateSettings({ playbookCondition: { providerId: "codex", model } });
      const cases = [
        ["rule", "yes", "high"], ["rule", "no", "low"],
        ["ai", "a", "My printer is broken"], ["ai", "b", "What is the price?"], ["ai", "c", "Happy holidays!"],
      ] as const;
      for (const [mode, port, message] of cases) {
        const exits = mode === "rule" ? [{id: "yes", label: "Yes"}, {id: "no", label: "No"}] :
          [{id: "a", label: "Complaint"}, {id: "b", label: "Sales"}, {id: "c", label: "Other"}];
        const decision = card("decision", { kind: "condition", mode, exits, field: "data.message", operator: "equals", value: "high",
          criteria: "Classify data.message. A report of broken equipment is a complaint, a price request is sales. Otherwise choose Other." });
        decision.links = exits.map(e => ({port: e.id, to: e.id}));
        const book = books.create({ title: "Route", steps: [
          card("hook", { kind: "entry", webhook: true }, "decision"), decision,
          ...exits.map(e => card(e.id, { kind: "output", destination: "notification", title: e.label })),
        ] });
        const { url, secret } = (await books.configureWebhook({playbookId: book.id, entryId: "hook"}, true)).webhook!;
        books.setSchedule({id: book.id, revision: book.revision, enabled: true});
        const sent = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${secret}` },
          body: JSON.stringify({eventId: port, event: "message", data: {message}}) });
        expect(sent.status).toBe(202);
      }
      for (const book of books.getAll()) {
        await vi.waitFor(() => expect(books.getById(book.id)?.latest?.status).toMatch(/completed|failed/), {timeout: 90000, interval: 500});
        const run = books.getRun(books.getById(book.id)!.latest!.id)!;
        const expected = JSON.parse(run.attempts[0].input).eventId;
        expect(run.source).toBe("webhook");
        expect(run.attempts[1].trace?.port, run.attempts[1].error ?? undefined).toBe(expected);
        expect(run.deliveries?.map(d => d.stepId)).toEqual([expected]);
      }
    });
  } finally {
    vi.unstubAllEnvs();
    relay.close();
  }
}, 150000);
