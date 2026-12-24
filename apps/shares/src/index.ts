import {
  CONVERSATION_SHARE_ID,
  CONVERSATION_SHARE_LIFETIME_MS,
  CONVERSATION_SHARE_MAX_BYTES,
  CONVERSATION_SHARE_MAX_MEDIA_CIPHERTEXT_BYTES,
  CONVERSATION_SHARE_MAX_MEDIA_FILE_BYTES,
  CONVERSATION_SHARE_MAX_TITLE_LENGTH,
  CONVERSATION_SHARE_MEDIA_OVERHEAD,
  CONVERSATION_SHARE_TOKEN,
  CONVERSATION_SHARE_VERSION,
  DEFAULT_CONVERSATION_SHARE_PREVIEW_THEME,
  isConversationSharePreviewTheme,
  type ConversationShareLinkPreview,
  type ConversationSharePreviewTheme,
  type EncryptedConversationShare,
} from "@mains/contracts/conversation-share";
import { renderShareCard, SHARE_CARD_CONTENT_TYPE, SHARE_CARD_DEFAULT_TITLE } from "./share-card";

interface Env { SHARES_DB: D1Database; SHARES_MEDIA?: R2Bucket; ASSETS: Fetcher }
interface ShareRow {
  owner_hash: string;
  envelope: string | null;
  expires_at: number;
  media_state: "none" | "pending" | "ready";
}

const MAX_CIPHERTEXT = Math.ceil((CONVERSATION_SHARE_MAX_BYTES + 16) * 4 / 3);
const MAX_BODY = MAX_CIPHERTEXT + 384 + 6 * CONVERSATION_SHARE_MAX_TITLE_LENGTH;
const MAX_ACTIVE_SHARES = 25;
const MEDIA_BYTES_PER_IP_PER_DAY = 1024 * 1024 * 1024;
const CLOCK_SKEW_MS = 5 * 60 * 1000;
const headers = {
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "X-Robots-Tag": "noindex, nofollow",
};
const htmlHeaders = {
  ...headers,
  "Content-Type": "text/html; charset=utf-8",
  "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' blob:; connect-src 'self'; worker-src 'self'; font-src 'self' blob:; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
};

class RequestError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

function fail(status: number, message: string) {
  return Response.json({ error: message }, { status, headers });
}

function acknowledge() {
  return new Response(null, { status: 204, headers });
}

async function digest(value: string): Promise<string> {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function owner(request: Request): Promise<string> {
  const authorization = request.headers.get("Authorization");
  const token = authorization?.slice(7) ?? "";
  if (!authorization?.startsWith("Bearer ") || !CONVERSATION_SHARE_TOKEN.test(token)) {
    throw new RequestError(401, "A publishing credential is required.");
  }
  return digest(token);
}

async function publicationLimits(db: D1Database, request: Request, ownerHash: string, now: number, mediaBytes = 0) {
  const address = request.headers.get("CF-Connecting-IP") ?? "local";
  const source = await digest(address);
  const limit = (id: string, maximum: number, amount = 1, windowMs = 60_000) => db.prepare(`
    INSERT INTO share_rate_limits(id, count, expires_at) VALUES (?,?,?)
    ON CONFLICT(id) DO UPDATE SET
      count = CASE WHEN expires_at <= ? THEN excluded.count ELSE min(count + excluded.count, ?) END,
      expires_at = CASE WHEN expires_at <= ? THEN excluded.expires_at ELSE expires_at END
    RETURNING count
  `).bind(id, amount, now + windowMs, now, maximum + 1, now);
  const limits = [40, 12];
  const statements = [limit(`ip:${source}`, limits[0]), limit(`owner:${ownerHash}`, limits[1])];
  if (mediaBytes) {
    limits.push(MEDIA_BYTES_PER_IP_PER_DAY);
    statements.push(limit(`media:${source}`, MEDIA_BYTES_PER_IP_PER_DAY, mediaBytes, 86_400_000));
  }
  const results = await db.batch<{ count: number }>(statements);
  if (results.some((result, index) => (result.results[0]?.count ?? Infinity) > limits[index])) {
    throw new RequestError(429, "Too many sharing requests. Try again shortly.");
  }
}

async function readEnvelope(request: Request, now: number): Promise<EncryptedConversationShare> {
  if (Number(request.headers.get("Content-Length")) > MAX_BODY) throw new RequestError(413, "Conversation is too large.");
  if (!request.body) throw new RequestError(400, "Expected an encrypted conversation.");
  const chunks: Uint8Array[] = [];
  const reader = request.body.getReader();
  let size = 0;
  try {
    for (;;) {
      const item = await reader.read();
      if (item.done) break;
      size += item.value.length;
      if (size > MAX_BODY) {
        await reader.cancel();
        throw new RequestError(413, "Conversation is too large.");
      }
      chunks.push(item.value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  let value: Record<string, unknown>;
  try {
    value = JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes));
  } catch {
    throw new RequestError(400, "Expected an encrypted conversation.");
  }
  const { version, nonce, ciphertext, expiresAt, media, linkPreview } = value ?? {};
  const fieldCount = 4 + Number(media !== undefined) + Number(linkPreview !== undefined);
  if (!value || Object.keys(value).length !== fieldCount || version !== CONVERSATION_SHARE_VERSION ||
      typeof nonce !== "string" || !/^[A-Za-z0-9_-]{16}$/.test(nonce) ||
      typeof ciphertext !== "string" || ciphertext.length < 22 || ciphertext.length > MAX_CIPHERTEXT ||
      !/^[A-Za-z0-9_-]+$/.test(ciphertext) || ciphertext.length % 4 === 1 ||
      typeof expiresAt !== "number" || !Number.isSafeInteger(expiresAt) ||
      expiresAt <= now || expiresAt > now + CONVERSATION_SHARE_LIFETIME_MS + CLOCK_SKEW_MS) {
    throw new RequestError(400, "Invalid encrypted conversation.");
  }
  const preview = readLinkPreview(linkPreview);
  const envelope: EncryptedConversationShare = { version, nonce, ciphertext, expiresAt, ...(preview ? { linkPreview: preview } : {}) };
  if (media === undefined) return envelope;
  const manifest = media as Partial<NonNullable<EncryptedConversationShare["media"]>> | null;
  if (!manifest || typeof manifest !== "object" || Object.keys(manifest).length !== 2 ||
      typeof manifest.byteSize !== "number" || !Number.isSafeInteger(manifest.byteSize) ||
      manifest.byteSize <= CONVERSATION_SHARE_MEDIA_OVERHEAD || manifest.byteSize > CONVERSATION_SHARE_MAX_MEDIA_CIPHERTEXT_BYTES ||
      typeof manifest.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(manifest.sha256)) {
    throw new RequestError(400, "Invalid encrypted media manifest.");
  }
  return { ...envelope, media: { byteSize: manifest.byteSize, sha256: manifest.sha256 } };
}

function readLinkPreview(value: unknown): ConversationShareLinkPreview | undefined {
  if (value === undefined) return undefined;
  const preview = value as Partial<ConversationShareLinkPreview> | null;
  if (!preview || typeof preview !== "object" || !isConversationSharePreviewTheme(preview.theme) ||
      Object.keys(preview).length !== (preview.title === undefined ? 1 : 2) ||
      (preview.title !== undefined && (typeof preview.title !== "string" || !preview.title.trim() ||
        Array.from(preview.title).length > CONVERSATION_SHARE_MAX_TITLE_LENGTH))) {
    throw new RequestError(400, "Invalid link preview.");
  }
  return preview.title === undefined ? { theme: preview.theme } : { theme: preview.theme, title: preview.title };
}

function lookup(db: D1Database, id: string) {
  return db.prepare("SELECT owner_hash, envelope, expires_at, media_state FROM conversation_shares WHERE id=?").bind(id).first<ShareRow>();
}

async function publish(env: Env, request: Request, id: string) {
  const db = env.SHARES_DB;
  const ownerHash = await owner(request);
  const now = Date.now();
  const input = await readEnvelope(request, now);
  if (input.media && !env.SHARES_MEDIA) return fail(503, "Media sharing is temporarily unavailable.");
  const envelope = JSON.stringify(input);
  const exact = (row: ShareRow) => row.owner_hash === ownerHash && row.envelope === envelope && row.expires_at > now;
  const current = await lookup(db, id);
  if (current) {
    if (exact(current)) return acknowledge();
    if (current.owner_hash === ownerHash && current.envelope === null) return fail(410, "This share link has been disabled.");
    return fail(409, "This share link is unavailable.");
  }
  await publicationLimits(db, request, ownerHash, now);
  const write = await db.prepare(`
    INSERT INTO conversation_shares(id, owner_hash, envelope, expires_at, media_state)
    SELECT ?,?,?,?,? WHERE (
      SELECT count(*) FROM conversation_shares WHERE owner_hash=? AND expires_at>? AND envelope IS NOT NULL
    ) < ? ON CONFLICT(id) DO NOTHING
  `).bind(id, ownerHash, envelope, input.expiresAt, input.media ? "pending" : "none", ownerHash, now, MAX_ACTIVE_SHARES).run();
  if (write.meta.changes) return acknowledge();
  const raced = await lookup(db, id);
  if (raced && exact(raced)) return acknowledge();
  if (raced) return fail(409, "This share link is unavailable.");
  return fail(429, "This Mains installation has too many active share links.");
}

async function publishMedia(env: Env, request: Request, id: string) {
  const ownerHash = await owner(request);
  const { SHARES_DB: db, SHARES_MEDIA: bucket } = env;
  const row = await lookup(db, id);
  if (!row || row.owner_hash !== ownerHash) return fail(404, "Share link not found.");
  if (!row.envelope || row.expires_at <= Date.now()) return fail(410, "This share link has been disabled.");
  if (row.media_state === "ready") return acknowledge();
  if (row.media_state !== "pending") return fail(409, "This share has no media upload.");
  if (!bucket) return fail(503, "Media sharing is temporarily unavailable.");
  const manifest = (JSON.parse(row.envelope) as EncryptedConversationShare).media!;
  if (!request.body || Number(request.headers.get("Content-Length")) !== manifest.byteSize) {
    return fail(400, "Invalid encrypted media length.");
  }
  await publicationLimits(db, request, ownerHash, Date.now(), manifest.byteSize);
  // The digest covers ciphertext. The conditional write makes a lost upload response safe to retry.
  const stored = await bucket.put(id, request.body, {
    onlyIf: { etagDoesNotMatch: "*" },
    sha256: manifest.sha256,
    customMetadata: { sha256: manifest.sha256 },
  }) ?? await bucket.head(id);
  if (stored?.size !== manifest.byteSize || stored.customMetadata?.sha256 !== manifest.sha256) {
    return fail(409, "The encrypted media does not match this share.");
  }
  const accepted = await db.prepare(`UPDATE conversation_shares SET media_state='ready'
    WHERE id=? AND owner_hash=? AND envelope=? AND expires_at>?`)
    .bind(id, ownerHash, row.envelope, Date.now()).run();
  if (accepted.meta.changes) return acknowledge();
  // Revocation may have won while R2 was accepting the upload.
  await bucket.delete(id);
  return fail(410, "This share link has been disabled.");
}

async function readMedia(env: Env, url: URL, id: string) {
  const { SHARES_DB: db, SHARES_MEDIA: bucket } = env;
  const available = db.prepare(`SELECT json_extract(envelope,'$.media.byteSize') AS byte_size
    FROM conversation_shares WHERE id=? AND expires_at>? AND envelope IS NOT NULL AND media_state='ready'`);
  const row = await available.bind(id, Date.now()).first<{ byte_size: number }>();
  if (!row || !bucket) return fail(404, "Shared file not found.");
  const offsetParam = url.searchParams.get("offset");
  const lengthParam = url.searchParams.get("length");
  const offset = Number(offsetParam);
  const length = Number(lengthParam);
  if (offsetParam === null || !Number.isSafeInteger(offset) || offset < 0 ||
      !Number.isSafeInteger(length) || length <= CONVERSATION_SHARE_MEDIA_OVERHEAD ||
      length > CONVERSATION_SHARE_MAX_MEDIA_FILE_BYTES + CONVERSATION_SHARE_MEDIA_OVERHEAD ||
      offset > row.byte_size - length) return fail(416, "Invalid shared file range.");
  const object = await bucket.get(id, { range: { offset, length } });
  if (!object) return fail(404, "Shared file not found.");
  if (!await available.bind(id, Date.now()).first()) {
    await object.body.cancel();
    return fail(404, "Shared file not found.");
  }
  return new Response(object.body, { headers: {
    ...headers, "Content-Type": "application/octet-stream", "Content-Length": String(length),
  } });
}

async function deleteMedia(env: Env, ids: string[]) {
  if (!ids.length) return;
  if (!env.SHARES_MEDIA) throw new Error("Share media storage is unavailable.");
  await env.SHARES_MEDIA.delete(ids);
  await env.SHARES_DB.batch(ids.map((id) =>
    env.SHARES_DB.prepare("UPDATE conversation_shares SET media_state='none' WHERE id=? AND envelope IS NULL").bind(id)));
}

async function revoke(env: Env, request: Request, id: string) {
  const db = env.SHARES_DB;
  const ownerHash = await owner(request);
  const now = Date.now();
  const row = await db.prepare("UPDATE conversation_shares SET envelope=NULL WHERE id=? AND owner_hash=? RETURNING media_state")
    .bind(id, ownerHash).first<Pick<ShareRow, "media_state">>();
  if (row) {
    if (row.media_state !== "none") await deleteMedia(env, [id]);
    return acknowledge();
  }
  if (await lookup(db, id)) return fail(404, "Share link not found.");
  // Fence a publish whose request reached the network but has no local acknowledgement.
  await publicationLimits(db, request, ownerHash, now);
  const tombstone = await db.prepare(`
    INSERT INTO conversation_shares(id, owner_hash, envelope, expires_at) VALUES (?, ?, NULL, ?)
    ON CONFLICT(id) DO UPDATE SET envelope=NULL WHERE owner_hash=excluded.owner_hash
  `).bind(id, ownerHash, now + CONVERSATION_SHARE_LIFETIME_MS).run();
  return tombstone.meta.changes ? acknowledge() : fail(404, "Share link not found.");
}

async function readSharedEnvelope(db: D1Database, id: string) {
  const row = await db.prepare("SELECT envelope FROM conversation_shares WHERE id=? AND expires_at>? AND media_state<>'pending'")
    .bind(id, Date.now()).first<{ envelope: string | null }>();
  return row?.envelope ?? null;
}

function shareCardPath(id: string, theme: ConversationSharePreviewTheme) {
  return `/s/${id}/card-v3/${theme}.jpg`;
}

async function renderSharePage(env: Env, url: URL, id: string, envelope: string | null) {
  const template = await env.ASSETS.fetch(new URL("/conversation.html", url));
  if (!template.ok) return fail(503, "The share page is temporarily unavailable.");
  const preview = envelope ? (JSON.parse(envelope) as EncryptedConversationShare).linkPreview : undefined;
  const selectedTheme = url.searchParams.get("theme");
  const theme = isConversationSharePreviewTheme(selectedTheme)
    ? selectedTheme : preview?.theme ?? DEFAULT_CONVERSATION_SHARE_PREVIEW_THEME;
  const title = preview?.title ?? SHARE_CARD_DEFAULT_TITLE;
  const titleAttribute = title.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  const imageURL = new URL(envelope ? shareCardPath(id, theme) : "/share-previews/aura.jpg", url).href;
  const previewURL = new URL(`/s/${id}`, url);
  previewURL.searchParams.set("theme", theme);
  return new HTMLRewriter()
    .on("title", { element: (element) => { element.setInnerContent(title); } })
    .on('meta[property="og:title"]', { element: (element) => { element.setAttribute("content", titleAttribute); } })
    .on('meta[property="og:url"]', { element: (element) => {
      if (envelope) element.setAttribute("content", previewURL.href);
      else element.remove();
    } })
    .on('meta[property="og:image"]', { element: (element) => { element.setAttribute("content", imageURL); } })
    .on('meta[property="og:image:alt"]', { element: (element) => { element.setAttribute("content", titleAttribute); } })
    .on("#shared-snapshot", { element: (element) => {
      element.setInnerContent((envelope ?? "null").replace(/</g, "\\u003c"), { html: true });
    } })
    .transform(new Response(template.body, { status: envelope ? 200 : 404, headers: htmlHeaders }));
}

async function readShareCard(request: Request, env: Env, context: ExecutionContext, url: URL, id: string, theme: string) {
  if (!CONVERSATION_SHARE_ID.test(id) || !isConversationSharePreviewTheme(theme)) return fail(404, "Share link not found.");
  // Recheck availability even when the rendered card is already in the edge cache.
  const share = await env.SHARES_DB.prepare(`SELECT json_extract(envelope, '$.linkPreview.title') AS title
    FROM conversation_shares WHERE id=? AND expires_at>? AND envelope IS NOT NULL AND media_state<>'pending'`)
    .bind(id, Date.now()).first<{ title: string | null }>();
  if (!share) return fail(404, "Share link not found.");
  const imageHeaders = { ...headers, "Content-Type": SHARE_CARD_CONTENT_TYPE };
  if (request.method === "HEAD") return new Response(null, { headers: imageHeaders });
  const key = new Request(new URL(shareCardPath(id, theme), url));
  const cache = await caches.open("conversation-share-cards-v3");
  const cached = await cache.match(key);
  if (cached) return new Response(cached.body, { headers: imageHeaders });
  const bytes = await renderShareCard(env.ASSETS, url, theme, share.title ?? SHARE_CARD_DEFAULT_TITLE);
  context.waitUntil(cache.put(key, new Response(bytes, {
    headers: { "Content-Type": SHARE_CARD_CONTENT_TYPE, "Cache-Control": "public, max-age=86400" },
  })).catch(() => console.error("Could not cache a conversation share card.")));
  return new Response(bytes, { headers: imageHeaders });
}

async function handle(request: Request, env: Env, context: ExecutionContext): Promise<Response> {
  const url = new URL(request.url);
  const { pathname } = url;
  if (request.method === "GET" && pathname === "/health") return Response.json({ ok: true }, { headers });
  if (request.method === "GET" || request.method === "HEAD") {
    const card = /^\/s\/([^/]+)\/card-v[23]\/([^/]+)\.jpg$/.exec(pathname);
    if (card) return readShareCard(request, env, context, url, card[1], card[2]);
  }
  const id = pathname.split("/").at(pathname.endsWith("/media") ? -2 : -1);
  if (!id || !CONVERSATION_SHARE_ID.test(id)) return fail(404, "Share link not found.");
  if ((request.method === "GET" || request.method === "HEAD") && pathname === `/s/${id}`) {
    const envelope = await readSharedEnvelope(env.SHARES_DB, id);
    return request.method === "HEAD"
      ? new Response(null, { status: envelope ? 200 : 404, headers: htmlHeaders })
      : renderSharePage(env, url, id, envelope);
  }
  if (request.method === "GET" && pathname === `/v1/shared-conversations/${id}`) {
    const envelope = await readSharedEnvelope(env.SHARES_DB, id);
    return envelope
      ? new Response(envelope, { headers: { ...headers, "Content-Type": "application/json; charset=utf-8" } })
      : fail(404, "Share link not found.");
  }
  if (request.method === "GET" && pathname === `/v1/shared-conversations/${id}/media`) return readMedia(env, url, id);
  if (request.method === "PUT" && pathname === `/v1/shares/${id}/media`) return publishMedia(env, request, id);
  if (pathname === `/v1/shares/${id}`) {
    if (request.method === "PUT") return publish(env, request, id);
    if (request.method === "DELETE") return revoke(env, request, id);
  }
  return fail(404, "Share link not found.");
}

async function prune(env: Env) {
  const db = env.SHARES_DB;
  const now = Date.now();
  await db.batch([
    db.prepare(`UPDATE conversation_shares SET envelope=NULL WHERE id IN
      (SELECT id FROM conversation_shares WHERE expires_at<=? AND envelope IS NOT NULL ORDER BY expires_at LIMIT 200)`).bind(now),
    db.prepare(`DELETE FROM conversation_shares WHERE id IN
      (SELECT id FROM conversation_shares WHERE expires_at<=? AND envelope IS NULL AND media_state='none' ORDER BY expires_at LIMIT 1000)`)
      .bind(now - CONVERSATION_SHARE_LIFETIME_MS),
    db.prepare(`DELETE FROM share_rate_limits WHERE id IN
      (SELECT id FROM share_rate_limits WHERE expires_at<=? ORDER BY expires_at LIMIT 2000)`).bind(now),
  ]);
  const retired = await db.prepare("SELECT id FROM conversation_shares WHERE envelope IS NULL AND media_state<>'none' ORDER BY expires_at LIMIT 50")
    .all<{ id: string }>();
  await deleteMedia(env, retired.results.map(({ id }) => id));
}

export default {
  async fetch(request: Request, env: Env, context: ExecutionContext) {
    try {
      return await handle(request, env, context);
    } catch (error) {
      if (error instanceof RequestError) return fail(error.status, error.message);
      console.error("Conversation sharing request failed.");
      return fail(503, "Conversation sharing is temporarily unavailable.");
    }
  },
  scheduled(_event: ScheduledController, env: Env, context: ExecutionContext) {
    context.waitUntil(prune(env));
  },
} satisfies ExportedHandler<Env>;
