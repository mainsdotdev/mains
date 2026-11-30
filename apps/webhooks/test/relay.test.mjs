import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { makePulseWebhookKey, openPulseWebhook } from "@mains/contracts/pulse-webhook-crypto";

test("a device can register, receive, acknowledge and remove a webhook without an account", async (t) => {
  const { outputFiles } = await build({
    entryPoints: [fileURLToPath(new URL("../src/index.ts", import.meta.url))],
    bundle: true, format: "esm", platform: "node", write: false,
  });
  const worker = new Miniflare(convertV4MiniflareOptions({
    name: "webhooks-test", script: outputFiles[0].text, modules: true, compatibilityDate: "2026-07-30",
    compatibilityFlags: ["nodejs_compat"], d1Databases: { WEBHOOK_DB: "webhooks-test" }, host: "127.0.0.1", port: 0,
  }));
  t.after(() => worker.dispose());
  const db = await worker.getD1Database("WEBHOOK_DB");
  const sql = await readFile(new URL("../migrations/0001_webhooks.sql", import.meta.url), "utf8");
  await db.batch(sql.split(";").filter((part) => part.trim()).map((part) => db.prepare(part)));

  const deviceToken = randomBytes(32).toString("base64url");
  const unrelatedToken = randomBytes(32).toString("base64url");
  const senderSecret = randomBytes(32).toString("base64url");
  const id = randomBytes(16).toString("base64url");
  const { publicKey, privateKey } = await makePulseWebhookKey();
  const endpoint = `/v1/pulse-webhooks/${id}`, queue = "/v1/pulse-webhooks/deliveries";
  const call = (path, token, body, method = body === undefined ? "GET" : "POST") =>
    worker.dispatchFetch(`https://hooks.example.test${path}`, {
      method, headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), "Content-Type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const settings = { publicKey, secretHash: createHash("sha256").update(senderSecret).digest("hex") };
  assert.equal((await call(endpoint, undefined, settings, "PUT")).status, 401);
  assert.equal((await call(endpoint, deviceToken, settings, "PUT")).status, 200);
  assert.equal((await call(endpoint, deviceToken, settings, "PUT")).status, 200);
  assert.equal((await call(endpoint, unrelatedToken, settings, "PUT")).status, 409);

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
