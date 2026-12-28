import assert from "node:assert/strict";
import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { makePulseWebhookKey, openPulseWebhook } from "@mains/contracts/pulse-webhook-crypto";

async function startRelay(t, bindings = {}) {
  const { outputFiles } = await build({
    entryPoints: [fileURLToPath(new URL("../src/index.ts", import.meta.url))],
    bundle: true, format: "esm", platform: "node", write: false,
  });
  const worker = new Miniflare(convertV4MiniflareOptions({
    name: "webhooks-test", script: outputFiles[0].text, modules: true, compatibilityDate: "2026-07-30",
    compatibilityFlags: ["nodejs_compat"], d1Databases: { WEBHOOK_DB: "webhooks-test" }, host: "127.0.0.1", port: 0,
    bindings,
  }));
  t.after(() => worker.dispose());
  const db = await worker.getD1Database("WEBHOOK_DB");
  for (const migration of ["0001_webhooks", "0002_github_webhooks"]) {
    const sql = await readFile(new URL(`../migrations/${migration}.sql`, import.meta.url), "utf8");
    await db.batch(sql.split(";").filter((part) => part.trim()).map((part) => db.prepare(part)));
  }
  const call = (path, token, body, method = body === undefined ? "GET" : "POST") =>
    worker.dispatchFetch(`https://hooks.example.test${path}`, {
      method, headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), "Content-Type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  return { db, worker, call };
}

test("a device can register, receive, acknowledge and remove a webhook without an account", async (t) => {
  const { db, call } = await startRelay(t);
  const deviceToken = randomBytes(32).toString("base64url");
  const unrelatedToken = randomBytes(32).toString("base64url");
  const senderSecret = randomBytes(32).toString("base64url");
  const id = randomBytes(16).toString("base64url");
  const { publicKey, privateKey } = await makePulseWebhookKey();
  const endpoint = `/v1/pulse-webhooks/${id}`, queue = "/v1/pulse-webhooks/deliveries";
  const settings = { publicKey, secretHash: createHash("sha256").update(senderSecret).digest("hex") };
  assert.equal((await call(endpoint, undefined, settings, "PUT")).status, 401);
  assert.equal((await call(endpoint, deviceToken, settings, "PUT")).status, 200);
  assert.equal((await call(endpoint, deviceToken, settings, "PUT")).status, 200);
  assert.equal((await call(endpoint, unrelatedToken, settings, "PUT")).status, 409);
  assert.equal((await call(`${endpoint}/github`, deviceToken)).status, 503);

  const event = { eventId: "ticket-123", event: "ticket.created", data: { summary: "private issue detail" } };
  const send = (token = senderSecret, body = event) => call(`/hooks/pulse/${id}`, token, body);
  assert.equal((await send(deviceToken)).status, 401);
  assert.equal((await send(senderSecret, { ...event, providerId: "codex" })).status, 400);
  assert.equal((await send(senderSecret, { ...event, data: { text: "x".repeat(17_000) } })).status, 413);
  const [first, concurrent] = await Promise.all([send(), send()]);
  assert.equal(first.status, 202);
  assert.equal(concurrent.status, 202);
  const receipt = await first.json();
  assert.deepEqual(await concurrent.json(), receipt);

  assert.deepEqual(await (await call(queue, senderSecret)).json(), { deliveries: [] });
  assert.deepEqual(await (await call(queue, unrelatedToken)).json(), { deliveries: [] });
  await call(queue, unrelatedToken, { ids: [receipt.deliveryId] });
  await call(endpoint, unrelatedToken, undefined, "DELETE");
  const { deliveries } = await (await call(queue, deviceToken)).json();
  assert.equal(deliveries.length, 1);
  const [delivery] = deliveries;
  assert.equal(delivery.id, receipt.deliveryId);
  assert.ok(!delivery.ciphertext.includes("private issue detail"));
  assert.deepEqual(JSON.parse(await openPulseWebhook(privateKey, delivery)), event);
  await assert.rejects(openPulseWebhook(privateKey, { ...delivery, id: randomUUID() }));
  assert.equal((await call(queue, deviceToken, { ids: [delivery.id] })).status, 200);
  assert.deepEqual(await (await call(queue, deviceToken)).json(), { deliveries: [] });
  assert.deepEqual(await (await send()).json(), receipt);
  assert.deepEqual(await (await call(queue, deviceToken)).json(), { deliveries: [] });

  const expiring = await send(senderSecret, { ...event, eventId: "ticket-124" });
  assert.equal(expiring.status, 202);
  const { deliveryId } = await expiring.json();
  await db.prepare("UPDATE pulse_webhook_deliveries SET expires_at=? WHERE id=?").bind(Date.now() - 1, deliveryId).run();
  assert.deepEqual(await (await call(queue, deviceToken)).json(), { deliveries: [] });
  assert.equal((await call(endpoint, deviceToken, undefined, "DELETE")).status, 200);
  assert.equal((await send()).status, 401);
});

test("GitHub signatures and filters gate delivery to the shared encrypted queue", async (t) => {
  const { db, worker, call } = await startRelay(t, { GITHUB_WEBHOOK_KEY: randomBytes(32).toString("base64url") });
  const owner = randomBytes(32).toString("base64url");
  const stranger = randomBytes(32).toString("base64url");
  const senderSecret = randomBytes(32).toString("base64url");
  const id = randomBytes(16).toString("base64url");
  const { publicKey, privateKey } = await makePulseWebhookKey();
  const endpoint = `/v1/pulse-webhooks/${id}`;
  const github = `${endpoint}/github`;
  const queue = "/v1/pulse-webhooks/deliveries";
  const registration = { publicKey, secretHash: createHash("sha256").update(senderSecret).digest("hex") };
  const filter = { event: "pull_request", actions: ["opened", "reopened"] };
  assert.equal((await call(endpoint, owner, registration, "PUT")).status, 200);
  assert.deepEqual(await (await call(github, owner)).json(), { webhook: null });
  assert.equal((await call(github, stranger, filter, "PUT")).status, 404);
  assert.equal((await call(github, owner, { ...filter, actions: ["*"] }, "PUT")).status, 400);
  const saved = await call(github, owner, filter, "PUT");
  assert.equal(saved.status, 200);
  const { webhook } = await saved.json();
  assert.equal(webhook.url, `https://hooks.example.test/hooks/github/${id}`);
  assert.notEqual(webhook.secret, senderSecret);
  assert.deepEqual(await (await call(github, owner)).json(), { webhook });

  const sign = (raw, secret = webhook.secret) => `sha256=${createHmac("sha256", secret).update(raw).digest("hex")}`;
  const send = (event, raw, signature = sign(raw), deliveryId = randomUUID()) => worker.dispatchFetch(webhook.url, {
    method: "POST", body: raw, headers: { "Content-Type": "application/json", "X-GitHub-Event": event,
      "X-GitHub-Delivery": deliveryId, ...(signature ? { "X-Hub-Signature-256": signature } : {}) },
  });
  const payload = { action: "opened", pull_request: { number: 42, title: "İnceleme 📦", body: "x".repeat(18_000) } };
  const raw = JSON.stringify(payload, null, 2) + "\n";
  assert.equal((await send("pull_request", raw, "")).status, 401);
  assert.equal((await send("pull_request", raw, sign(JSON.stringify(payload)))).status, 401);
  assert.equal((await send("pull_request", raw, sign(raw, senderSecret))).status, 401);
  assert.equal((await send("pull_request", "{")).status, 400);
  assert.equal((await send("pull_request", "x".repeat(256 * 1024 + 1))).status, 413);
  assert.deepEqual(await (await send("ping", '{"zen":"hello"}')).json(), { ok: true });
  assert.deepEqual(await (await send("issues", raw)).json(), { filtered: true });
  assert.deepEqual(await (await send("pull_request", '{"action":"closed"}')).json(), { filtered: true });
  assert.deepEqual(await (await call(queue, owner)).json(), { deliveries: [] });

  const eventId = randomUUID();
  const replay = () => send("pull_request", raw, sign(raw), eventId);
  const result = await replay();
  assert.equal(result.status, 202);
  const receipt = await result.json();
  assert.deepEqual(await (await replay()).json(), receipt);
  const { deliveries } = await (await call(queue, owner)).json();
  assert.equal(deliveries.length, 1);
  assert.equal(deliveries[0].id, receipt.deliveryId);
  assert.deepEqual(JSON.parse(await openPulseWebhook(privateKey, deliveries[0])), { eventId, event: "pull_request", data: payload });
  assert.ok(!JSON.stringify(await db.prepare("SELECT * FROM pulse_github_webhooks").first()).includes(webhook.secret));

  const edited = await call(github, owner, { event: "push", actions: [] }, "PUT");
  assert.deepEqual((await edited.json()).webhook, { ...webhook, event: "push", actions: [] });
  assert.deepEqual(await (await send("pull_request", raw)).json(), { filtered: true });
  assert.equal((await send("push", '{"ref":"refs/heads/main"}')).status, 202);
  assert.equal((await call(github, stranger, undefined, "DELETE")).status, 404);
  assert.deepEqual(await (await call(github, owner, undefined, "DELETE")).json(), { webhook: null });
  assert.equal((await send("push", '{}')).status, 401);
  const restored = await call(github, owner, filter, "PUT");
  assert.notEqual((await restored.json()).webhook.secret, webhook.secret);
  assert.equal((await call(endpoint, owner, undefined, "DELETE")).status, 200);
  assert.equal(await db.prepare("SELECT count(*) AS count FROM pulse_github_webhooks").first("count"), 0);
});
