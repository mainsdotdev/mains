import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID, webcrypto } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { basename } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import {
  CONVERSATION_SHARE_MEDIA_OVERHEAD, CONVERSATION_SHARE_NONCE_BYTES, conversationShareBinding, conversationShareMediaBinding,
} from "@mains/contracts/conversation-share";

test("a viewer can open only the published snapshot and only the publisher can turn off its link", async (t) => {
  const { outputFiles } = await build({
    entryPoints: [fileURLToPath(new URL("../src/index.ts", import.meta.url))],
    bundle: true, format: "esm", write: false, outdir: "test-build",
    loader: { ".wasm": "copy" },
  });
  const entry = outputFiles.find((file) => file.path.endsWith(".js"));
  const wasm = outputFiles.filter((file) => file.path.endsWith(".wasm"));
  const worker = new Miniflare(convertV4MiniflareOptions({
    name: "shares-test", compatibilityDate: "2026-07-30",
    modules: [
      { type: "ESModule", path: basename(entry.path), contents: entry.text },
      ...wasm.map((file) => ({ type: "CompiledWasm", path: basename(file.path), contents: Buffer.from(file.contents) })),
    ],
    d1Databases: { SHARES_DB: "shares-test" }, host: "127.0.0.1", port: 0,
    r2Buckets: { SHARES_MEDIA: "shares-test-media" },
    assets: {
      directory: fileURLToPath(new URL("../dist-viewer", import.meta.url)), binding: "ASSETS", run_worker_first: ["/s/*"],
      assetConfig: { html_handling: "none" }, routerConfig: { has_user_worker: true },
    },
  }));
  t.after(() => worker.dispose());
  const db = await worker.getD1Database("SHARES_DB");
  const migrations = new URL("../migrations/", import.meta.url);
  for (const file of (await readdir(migrations)).filter((name) => name.endsWith(".sql")).sort()) {
    const sql = await readFile(new URL(file, migrations), "utf8");
    await db.batch(sql.split(";").filter((part) => part.trim()).map((part) => db.prepare(part)));
  }

  const owner = randomBytes(32).toString("base64url");
  const stranger = randomBytes(32).toString("base64url");
  const id = randomUUID();
  const expiresAt = Date.now() + 60_000;
  const legacy = { version: 1, title: "A private title", messages: [{ role: "user", text: "Günaydın" }] };
  const snapshot = { ...legacy, files: [{ name: "walk.md", format: "markdown", text: "## A private route" }] };
  const key = await webcrypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  async function envelope(shareID, value) {
    const nonce = randomBytes(12);
    const content = await webcrypto.subtle.encrypt(
      { name: "AES-GCM", iv: nonce, additionalData: conversationShareBinding(shareID, expiresAt) },
      key, new TextEncoder().encode(JSON.stringify(value)),
    );
    return { version: 1, nonce: nonce.toString("base64url"), ciphertext: Buffer.from(content).toString("base64url"), expiresAt };
  }
  const publish = {
    ...await envelope(id, snapshot),
    linkPreview: { theme: "daybreak", title: 'A & B "Notes" <Preview>' },
  };
  const call = (path, method = "GET", token, body) => worker.dispatchFetch(`https://shares.example.test${path}`, {
    method, headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), "Content-Type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const manage = `/v1/shares/${id}`;
  const read = `/v1/shared-conversations/${id}`;
  assert.equal((await call(manage, "PUT", undefined, publish)).status, 401);
  assert.equal((await call(manage, "PUT", owner, { ...publish, title: "plaintext" })).status, 400);
  assert.equal((await call(manage, "PUT", owner, { ...publish, linkPreview: { theme: "invalid" } })).status, 400);
  assert.equal((await call(manage, "PUT", owner, { ...publish, linkPreview: { theme: "aura", title: "A".repeat(241) } })).status, 400);
  assert.equal((await call(manage, "PUT", owner, publish)).status, 204);
  assert.equal((await call(manage, "PUT", owner, publish)).status, 204);
  assert.equal((await call(manage, "PUT", owner, await envelope(id, { ...snapshot, title: "Changed" }))).status, 409);
  assert.equal((await call(manage, "GET")).status, 404);
  const page = await call(`/s/${id}?theme=midnight`);
  assert.equal((await call(`/s/${id}?theme=midnight`, "HEAD")).status, 200);
  assert.equal(page.status, 200);
  assert.equal(page.redirected, false);
  assert.equal(page.headers.get("Cache-Control"), "no-store");
  assert.match(page.headers.get("Content-Security-Policy"), /frame-ancestors 'none'/);
  assert.match(page.headers.get("Content-Security-Policy"), /img-src 'self'/);
  assert.equal(page.headers.get("Referrer-Policy"), "no-referrer");
  assert.equal(page.headers.get("X-Content-Type-Options"), "nosniff");
  assert.equal(page.headers.get("X-Robots-Tag"), "noindex, nofollow");
  const pageMarkup = await page.text();
  assert.match(pageMarkup, /property="og:title" content="A &amp; B &quot;Notes&quot; (?:&lt;|<)Preview(?:&gt;|>)"/);
  const card = (theme, shareID = id) => `/s/${shareID}/card-v3/${theme}.jpg`;
  const previousCard = `/s/${id}/card-v2/midnight.jpg`;
  assert.ok(pageMarkup.includes(`property="og:url" content="https://shares.example.test/s/${id}?theme=midnight"`));
  assert.ok(pageMarkup.includes(`property="og:image" content="https://shares.example.test${card("midnight")}"`));
  assert.match(pageMarkup, /property="og:image:type" content="image\/jpeg"/);
  const pageEnvelope = pageMarkup.match(/id="shared-snapshot" type="application\/json">([^<]*)<\/script>/)?.[1];
  assert.ok(pageEnvelope);
  assert.deepEqual(JSON.parse(pageEnvelope), publish);
  assert.match(pageMarkup, /<header class="chat-header">\s*<h1 id="title">Mains conversation<\/h1>/);
  assert.match(pageMarkup, /<dialog id="file-reader"/);
  assert.doesNotMatch(pageMarkup, /A private title|Günaydın|walk\.md|A private route/);
  assert.ok((await (await call(`/s/${id}?theme=unknown`)).text()).includes(card("daybreak")));
  async function cardBytes(path) {
    const response = await call(path);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("Content-Type"), "image/jpeg");
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    const bytes = Buffer.from(await response.arrayBuffer());
    assert.equal(bytes.subarray(0, 3).toString("hex"), "ffd8ff");
    assert.ok(bytes.length < 600_000);
    return bytes;
  }
  const midnight = await cardBytes(card("midnight"));
  assert.deepEqual(await cardBytes(previousCard), midnight);
  assert.deepEqual(await cardBytes(card("midnight") + "?title=Ignored"), midnight);
  assert.notDeepEqual(await cardBytes(card("aura")), midnight);
  assert.notDeepEqual(await cardBytes(card("daybreak")), midnight);
  assert.equal((await call(card("midnight"), "HEAD")).status, 200);
  assert.equal((await call(card("unknown"))).status, 404);
  const favicon = await call("/favicon.ico");
  assert.equal(favicon.status, 200);
  assert.match(favicon.headers.get("Content-Type"), /^image\//);
  await favicon.body?.cancel();
  const stylesheet = await call("/share.css");
  assert.equal(stylesheet.status, 200);
  const markPath = (await stylesheet.text()).match(/(?:\.\/|\/)(assets\/[^"')\s]+\.png)/)?.[1];
  assert.ok(markPath);
  const mark = await call("/" + markPath);
  assert.equal(mark.status, 200);
  assert.match(mark.headers.get("Content-Type"), /image\/png/);
  await mark.body?.cancel();
  const script = await call("/viewer.js");
  assert.equal(script.status, 200);
  assert.match(script.headers.get("Content-Type"), /javascript/);
  const cardModulePath = (await script.text()).match(/\.\/(assets\/file-cards-[^"']+\.js)/)?.[1];
  assert.ok(cardModulePath);
  const cardModule = await call("/" + cardModulePath);
  assert.equal(cardModule.status, 200);
  assert.match(cardModule.headers.get("Content-Type"), /javascript/);
  await cardModule.body?.cancel();
  const result = await call(read);
  assert.equal(result.headers.get("Cache-Control"), "no-store");
  const shared = await result.json();
  assert.deepEqual(shared, publish);
  const content = await webcrypto.subtle.decrypt(
    { name: "AES-GCM", iv: Buffer.from(shared.nonce, "base64url"), additionalData: conversationShareBinding(id, expiresAt) },
    key, Buffer.from(shared.ciphertext, "base64url"),
  );
  assert.deepEqual(JSON.parse(new TextDecoder().decode(content)), snapshot);

  assert.equal((await call(manage, "DELETE", stranger)).status, 404);
  assert.equal((await call(read)).status, 200);
  assert.equal((await call(manage, "DELETE", owner)).status, 204);
  assert.equal((await call(manage, "DELETE", owner)).status, 204);
  assert.equal((await call(read)).status, 404);
  assert.equal((await call(card("midnight"))).status, 404);
  assert.equal((await call(previousCard)).status, 404);
  assert.equal((await call(card("midnight"), "HEAD")).status, 404);
  const revokedPage = await call(`/s/${id}?theme=midnight`);
  assert.equal(revokedPage.status, 404);
  const revokedMarkup = await revokedPage.text();
  assert.match(revokedMarkup, /property="og:title" content="Mains conversation"/);
  assert.match(revokedMarkup, /id="shared-snapshot" type="application\/json">null<\/script>/);
  assert.doesNotMatch(revokedMarkup, /Notes/);
  assert.equal((await call(manage, "PUT", owner, publish)).status, 410);

  // A cancellation can win against an earlier publication whose result is unknown.
  const canceled = randomUUID();
  assert.equal((await call(`/v1/shares/${canceled}`, "DELETE", owner)).status, 204);
  assert.equal((await call(`/v1/shares/${canceled}`, "PUT", owner, await envelope(canceled, snapshot))).status, 410);
  const expiring = randomUUID();
  assert.equal((await call(`/v1/shares/${expiring}`, "PUT", owner, await envelope(expiring, legacy))).status, 204);
  const oldPage = await call(`/s/${expiring}`);
  assert.equal(oldPage.status, 200);
  assert.match(await oldPage.text(), /property="og:title" content="Mains conversation"/);
  assert.notDeepEqual(await cardBytes(card("midnight", expiring)), midnight);
  await db.prepare("UPDATE conversation_shares SET expires_at=? WHERE id=?").bind(Date.now() - 1, expiring).run();
  assert.equal((await call(`/v1/shared-conversations/${expiring}`)).status, 404);
  assert.equal((await call(card("midnight", expiring))).status, 404);

  await t.test("publishes encrypted PDF and image ranges together and erases them on revocation", async () => {
    const publisher = randomBytes(32).toString("base64url");
    const shareID = randomUUID();
    const files = [
      { name: "map.pdf", format: "pdf", mimeType: "application/pdf", data: Buffer.from("PDF fixture") },
      { name: "map.png", format: "image", mimeType: "image/png", data: Buffer.from("Image fixture") },
    ];
    let offset = 0;
    const parts = [];
    const manifest = [];
    for (const { data, ...file } of files) {
      const nonce = randomBytes(CONVERSATION_SHARE_NONCE_BYTES);
      const encrypted = await webcrypto.subtle.encrypt({
        name: "AES-GCM", iv: nonce, additionalData: conversationShareMediaBinding(shareID, expiresAt, offset),
      }, key, data);
      const part = Buffer.concat([nonce, Buffer.from(encrypted)]);
      parts.push(part);
      manifest.push({ ...file, offset, byteSize: data.length });
      offset += part.length;
    }
    const media = Buffer.concat(parts);
    const published = {
      ...await envelope(shareID, { ...legacy, files: manifest }),
      media: { byteSize: media.length, sha256: createHash("sha256").update(media).digest("hex") },
      linkPreview: { theme: "aura", title: "A weekend walk" },
    };
    const management = `/v1/shares/${shareID}`;
    const viewing = `/v1/shared-conversations/${shareID}`;
    const path = (file) => `${viewing}/media?offset=${file.offset}&length=${file.byteSize + CONVERSATION_SHARE_MEDIA_OVERHEAD}`;
    const upload = (token, bytes = media) => worker.dispatchFetch(`https://shares.example.test${management}/media`, {
      method: "PUT", headers: {
        Authorization: `Bearer ${token}`, "Content-Type": "application/octet-stream", "Content-Length": String(bytes.length),
      },
      body: bytes,
    });

    assert.equal((await call(management, "PUT", publisher, published)).status, 204);
    assert.equal((await call(viewing)).status, 404);
    assert.equal((await call(`/s/${shareID}`)).status, 404);
    assert.equal((await call(card("aura", shareID))).status, 404);
    assert.equal((await call(path(manifest[0]))).status, 404);
    assert.equal((await upload(stranger)).status, 404);
    assert.equal((await upload(publisher, media.subarray(1))).status, 400);
    assert.equal((await upload(publisher)).status, 204);
    assert.equal((await upload(publisher)).status, 204);
    assert.deepEqual(await (await call(viewing)).json(), published);
    assert.equal((await call(`${viewing}/media?offset=${media.length}&length=${CONVERSATION_SHARE_MEDIA_OVERHEAD + 1}`)).status, 416);
    for (const [index, file] of manifest.entries()) {
      const response = await call(path(file));
      assert.equal(response.headers.get("Content-Type"), "application/octet-stream");
      assert.equal(response.headers.get("Cache-Control"), "no-store");
      const data = new Uint8Array(await response.arrayBuffer());
      assert.equal(data.length, file.byteSize + CONVERSATION_SHARE_MEDIA_OVERHEAD);
      const decrypted = await webcrypto.subtle.decrypt({
        name: "AES-GCM", iv: data.subarray(0, CONVERSATION_SHARE_NONCE_BYTES),
        additionalData: conversationShareMediaBinding(shareID, expiresAt, file.offset),
      }, key, data.subarray(CONVERSATION_SHARE_NONCE_BYTES));
      assert.deepEqual(Buffer.from(decrypted), files[index].data);
    }
    assert.equal((await call(management, "DELETE", stranger)).status, 404);
    assert.equal((await call(management, "DELETE", publisher)).status, 204);
    assert.equal((await call(viewing)).status, 404);
    assert.equal((await call(path(manifest[1]))).status, 404);
    assert.equal((await upload(publisher)).status, 410);
    assert.equal(await (await worker.getR2Bucket("SHARES_MEDIA")).head(shareID), null);
  });
});
