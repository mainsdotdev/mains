import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { Buffer } from "node:buffer";
import { importPulseWebhookPublicKey, sealPulseWebhook } from "@mains/contracts/pulse-webhook-crypto";
import {
  PULSE_WEBHOOK_ID, PULSE_WEBHOOK_MAX_BYTES, PULSE_WEBHOOK_TOKEN, PULSE_WEBHOOK_TTL_MS,
  readPulseWebhookEvent, type PulseWebhookDelivery,
} from "@mains/contracts/pulse-webhooks";

interface Env { WEBHOOK_DB: D1Database }

const MAX_ENDPOINTS = 100;
const RECEIPT_TTL_MS = 7 * 24 * 60 * 60_000;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const json = (data: unknown, status = 200) => Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
const fail = (status: number, error: string) => json({ error }, status);

class InputError extends Error { constructor(readonly status: number, message: string) { super(message); } }

async function readJson(request: Request): Promise<unknown> {
  if (Number(request.headers.get("Content-Length")) > PULSE_WEBHOOK_MAX_BYTES) throw new InputError(413, "Webhook payload is too large");
  if (!request.body) throw new InputError(400, "Expected a JSON body");
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const item = await reader.read();
      if (item.done) break;
      length += item.value.length;
      if (length > PULSE_WEBHOOK_MAX_BYTES) {
        await reader.cancel();
        throw new InputError(413, "Webhook payload is too large");
      }
      chunks.push(item.value);
    }
  } finally { reader.releaseLock(); }
  try { return JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(Buffer.concat(chunks, length))); }
  catch { throw new InputError(400, "Expected a JSON body"); }
}

async function rateLimit(db: D1Database, key: string, maximum: number, windowMs = 60_000) {
  const now = Date.now();
  const result = await db.prepare(`INSERT INTO webhook_rate_limits(id,count,expires_at) VALUES(?,1,?)
    ON CONFLICT(id) DO UPDATE SET count=CASE WHEN expires_at<=? THEN 1 ELSE min(count+1,?) END,
      expires_at=CASE WHEN expires_at<=? THEN excluded.expires_at ELSE expires_at END RETURNING count`)
    .bind(key, now + windowMs, now, maximum + 1, now).first<{ count: number }>();
  if (!result || result.count > maximum) throw new InputError(429, "Too many requests; try again shortly");
}

async function expire(db: D1Database) {
  const now = Date.now();
  await db.batch([
    db.prepare(`DELETE FROM pulse_webhook_deliveries WHERE id IN
      (SELECT id FROM pulse_webhook_deliveries WHERE expires_at<=? ORDER BY expires_at LIMIT 1000)`).bind(now - RECEIPT_TTL_MS),
    db.prepare(`UPDATE pulse_webhook_deliveries SET ciphertext=NULL WHERE id IN
      (SELECT id FROM pulse_webhook_deliveries WHERE expires_at<=? AND ciphertext IS NOT NULL ORDER BY expires_at LIMIT 1000)`).bind(now),
    db.prepare(`DELETE FROM webhook_rate_limits WHERE id IN
      (SELECT id FROM webhook_rate_limits WHERE expires_at<=? ORDER BY expires_at LIMIT 1000)`).bind(now),
  ]);
}

async function acceptDelivery(request: Request, db: D1Database, hookId: string, secret: string) {
  const endpoint = await db.prepare("SELECT secret_hash,public_key FROM pulse_webhook_endpoints WHERE id=?")
    .bind(hookId).first<{ secret_hash: string; public_key: string }>();
  const secretHash = hash(secret);
  if (!endpoint || !timingSafeEqual(Buffer.from(endpoint.secret_hash, "hex"), Buffer.from(secretHash, "hex"))) return fail(401, "Unauthorized");
  await rateLimit(db, `send:${hookId}`, 30);
  const event = readPulseWebhookEvent(await readJson(request));
  if (!event) return fail(400, "Expected eventId, event and optional data object");
  const eventHash = createHmac("sha256", secret).update(event.eventId).digest("hex");
  const previous = () => db.prepare("SELECT id FROM pulse_webhook_deliveries WHERE hook_id=? AND event_hash=?")
    .bind(hookId, eventHash).first<{ id: string }>();
  const replay = await previous();
  if (replay) return json({ deliveryId: replay.id }, 202);
  const receivedAt = Date.now();
  const delivery = { id: crypto.randomUUID(), hookId, receivedAt, expiresAt: receivedAt + PULSE_WEBHOOK_TTL_MS };
  const ciphertext = await sealPulseWebhook(endpoint.public_key, delivery, JSON.stringify(event));
  const insert = await db.prepare(`INSERT INTO pulse_webhook_deliveries(id,hook_id,event_hash,received_at,expires_at,ciphertext)
    SELECT ?,e.id,?,?,?,? FROM pulse_webhook_endpoints e WHERE e.id=? AND e.secret_hash=?
    AND (SELECT count(*) FROM pulse_webhook_deliveries WHERE hook_id=e.id AND ciphertext IS NOT NULL AND expires_at>?) < 50
    ON CONFLICT(hook_id,event_hash) DO NOTHING`)
    .bind(delivery.id, eventHash, receivedAt, delivery.expiresAt, ciphertext, hookId, secretHash, receivedAt).run();
  if (insert.meta.changes) return json({ deliveryId: delivery.id }, 202);
  const concurrent = await previous();
  return concurrent ? json({ deliveryId: concurrent.id }, 202) : fail(429, "Webhook is unavailable or its queue is full");
}

async function queue(request: Request, db: D1Database, owner: string) {
  if (request.method === "GET") {
    const { results } = await db.prepare(`SELECT d.id,d.hook_id AS hookId,d.received_at AS receivedAt,d.expires_at AS expiresAt,d.ciphertext
      FROM pulse_webhook_endpoints e JOIN pulse_webhook_deliveries d ON d.hook_id=e.id
      WHERE e.owner_hash=? AND d.ciphertext IS NOT NULL AND d.expires_at>? ORDER BY d.received_at,d.id LIMIT 20`)
      .bind(owner, Date.now()).all<PulseWebhookDelivery>();
    return json({ deliveries: results });
  }
  if (request.method !== "POST") return fail(405, "Method not allowed");
  const input = await readJson(request) as { ids?: unknown } | null;
  const ids = input?.ids;
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > 20 || ids.some((id) => typeof id !== "string" || !uuid.test(id))) {
    return fail(400, "Invalid delivery IDs");
  }
  await db.prepare(`UPDATE pulse_webhook_deliveries SET ciphertext=NULL WHERE id IN (${ids.map(() => "?").join(",")})
    AND hook_id IN (SELECT id FROM pulse_webhook_endpoints WHERE owner_hash=?)`).bind(...ids, owner).run();
  return json({ ok: true });
}

async function configure(request: Request, db: D1Database, hookId: string, owner: string) {
  if (request.method === "DELETE") {
    await db.prepare("DELETE FROM pulse_webhook_endpoints WHERE id=? AND owner_hash=?").bind(hookId, owner).run();
    return json({ ok: true });
  }
  if (request.method !== "PUT") return fail(405, "Method not allowed");
  const input = await readJson(request) as { secretHash?: unknown; publicKey?: unknown } | null;
  const { secretHash, publicKey } = input ?? {};
  if (typeof secretHash !== "string" || !/^[a-f0-9]{64}$/.test(secretHash) || secretHash === owner ||
      typeof publicKey !== "string" || !/^[A-Za-z0-9_-]{87}$/.test(publicKey) ||
      !await importPulseWebhookPublicKey(publicKey).catch(() => null)) return fail(400, "Invalid webhook credentials");
  const exactRegistration = () => db.prepare("SELECT 1 FROM pulse_webhook_endpoints WHERE id=? AND owner_hash=? AND secret_hash=? AND public_key=?")
    .bind(hookId, owner, secretHash, publicKey).first();
  if (await exactRegistration()) return json({ ok: true });
  const ip = request.headers.get("CF-Connecting-IP") ?? "";
  await rateLimit(db, `register:source:${hash(/^[0-9a-f.:]{3,64}$/i.test(ip) ? ip : "local")}`, 40, 15 * 60_000);
  await rateLimit(db, `register:owner:${owner}`, 20);
  await db.prepare(`INSERT INTO pulse_webhook_endpoints(id,owner_hash,secret_hash,public_key)
    SELECT ?,?,?,? WHERE (SELECT count(*) FROM pulse_webhook_endpoints WHERE owner_hash=?) < ?
    ON CONFLICT(id) DO NOTHING`).bind(hookId, owner, secretHash, publicKey, owner, MAX_ENDPOINTS).run();
  return await exactRegistration() ? json({ ok: true }) : fail(409, "Webhook registration limit reached or endpoint is unavailable");
}

async function handle(request: Request, db: D1Database) {
  const { pathname } = new URL(request.url);
  if (pathname === "/health" && request.method === "GET") return json({ ok: true });
  const id = pathname.split("/").at(-1) ?? "";
  const publicHook = PULSE_WEBHOOK_ID.test(id) && pathname === `/hooks/pulse/${id}`;
  const endpoint = PULSE_WEBHOOK_ID.test(id) && pathname === `/v1/pulse-webhooks/${id}`;
  const deliveries = pathname === "/v1/pulse-webhooks/deliveries";
  if (!publicHook && !endpoint && !deliveries) return fail(404, "Not found");
  const authorization = request.headers.get("Authorization");
  const token = authorization?.startsWith("Bearer ") ? authorization.slice(7) : "";
  if (!PULSE_WEBHOOK_TOKEN.test(token)) return fail(401, "Unauthorized");
  if (publicHook) return request.method === "POST" ? acceptDelivery(request, db, id, token) : fail(405, "Method not allowed");
  return deliveries ? queue(request, db, hash(token)) : configure(request, db, id, hash(token));
}

export default {
  async fetch(request: Request, env: Env) {
    try { return await handle(request, env.WEBHOOK_DB); }
    catch (error) {
      if (error instanceof InputError) return fail(error.status, error.message);
      console.error("Webhook relay request failed");
      return fail(503, "Webhook relay is temporarily unavailable");
    }
  },
  scheduled(_event: ScheduledController, env: Env, context: ExecutionContext) {
    context.waitUntil(expire(env.WEBHOOK_DB));
  },
} satisfies ExportedHandler<Env>;
