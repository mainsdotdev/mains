import { createCipheriv, createDecipheriv, createHash, createPrivateKey, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync, randomBytes, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { OperationsError, sha256, sameTarget, type BackupFile, type OperationsTarget } from "./operations-lib";
import type { HubSnapshot, HubPage } from "../src/hub-backup";

const day = 86_400_000;
const accountRetryDelays = [15_000, 45_000];
const r2RetryDelays = [500, 1_500];
export const RETENTION_DAYS = 35;
export interface SealedFile extends BackupFile { key: string }
export interface AutomaticManifest {
  version: 2; target: OperationsTarget; startedAt: string; completedAt: string;
  files: SealedFile[]; accounts: { accountId: string; snapshot: string; pages: { table: string; path: string }[] }[];
}
export interface ObjectReceipt { key: string; size: number; sha256: string; etag: string }
export interface SnapshotIndex {
  version: 1; root: string; completedAt: string; manifest: ObjectReceipt; objects: ObjectReceipt[];
}
type BackupBinding = "BACKUPS" | NonNullable<BackupFile["object"]>["bucket"];
interface ListedObject {
  key: string; size: number; etag: string; uploaded: Date | string;
  customMetadata?: Record<string, string>;
}

export function backupErrorDetails(error: unknown): { reason: string; retryable: boolean } {
  const failure = error as { status?: unknown; statusCode?: unknown; code?: unknown; cause?: { code?: unknown };
    message?: unknown; retryable?: unknown; overloaded?: unknown } | undefined;
  if (failure?.overloaded === true) return { reason: "Cloudflare overload", retryable: false };
  const message = typeof failure?.message === "string" ? failure.message : "";
  const status = [failure?.statusCode, failure?.status].find((value) => typeof value === "number" && Number.isInteger(value) && value >= 400 && value <= 599)
    ?? Number(message.match(/\b(?:response\.statusCode\s*=\s*|HTTP\s+|status code[: ]+)([45]\d{2})\b/i)?.[1]);
  if (typeof status === "number" && Number.isFinite(status)) {
    return { reason: `HTTP ${status}`, retryable: status >= 500 || status === 408 || status === 429 };
  }
  const code = failure?.code ?? failure?.cause?.code;
  if (typeof code === "string" && /^(ECONNRESET|ETIMEDOUT|EPIPE|EAI_AGAIN|UND_ERR_SOCKET|UND_ERR_CONNECT_TIMEOUT)$/.test(code)) {
    return { reason: code, retryable: true };
  }
  if (/\b(?:timed? out|timeout)\b/i.test(message)) return { reason: "timeout", retryable: true };
  if (/\binternal error; reference\s*=/i.test(message)) return { reason: "Cloudflare internal error", retryable: true };
  if (failure?.retryable === true) return { reason: "transient Cloudflare error", retryable: true };
  return { reason: "unexpected error", retryable: false };
}

// A failed mutation may already have reached R2. Repeat only reads.
export async function r2Request<T>(operation: string, request: () => Promise<T>, readOnly = false): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try { return await request(); }
    catch (error) {
      if (error instanceof OperationsError) throw error;
      const { reason, retryable } = backupErrorDetails(error);
      const delay = r2RetryDelays[attempt];
      if (!readOnly || !retryable || delay === undefined) throw new OperationsError(`${operation} failed (${reason}, attempts=${attempt + 1})`);
      console.warn(`${operation} failed (${reason}). Retrying in ${delay}ms.`);
      await wait(delay);
    }
  }
}

export function backupKeyPair() {
  const pair = generateKeyPairSync("x25519");
  return { publicKey: pair.publicKey.export({ type: "spki", format: "pem" }).toString(), privateKey: pair.privateKey.export({ type: "pkcs8", format: "pem" }).toString() };
}
function publicId(pem: string) { return sha256(createPublicKey(pem).export({ type: "spki", format: "der" })); }
export function backupRoot(target: OperationsTarget, publicKey: string) {
  return `v1/${target.environment}/${sha256(JSON.stringify([target.accountId, target.worker, target.databaseId, target.blobs, target.archive]))}/${publicId(publicKey)}`;
}
/** X25519 + HKDF-SHA256 + AES-256-GCM. The scheduler has ONLY the public key.
 * Environment/object path and the complete header are authenticated as AAD. */
export function seal(bytes: Uint8Array, publicKey: string, key: string): Buffer {
  const recipient = createPublicKey(publicKey);
  if (recipient.asymmetricKeyType !== "x25519") throw new OperationsError("Use an X25519 backup public key");
  const ephemeral = generateKeyPairSync("x25519"), nonce = randomBytes(12);
  const header = Buffer.from(JSON.stringify({ version: 1, ephemeral: ephemeral.publicKey.export({ type: "spki", format: "der" }).toString("base64") }));
  const secret = diffieHellman({ privateKey: ephemeral.privateKey, publicKey: recipient });
  const aes = hkdfSync("sha256", secret, Buffer.from(sha256(key), "hex"), "mains-bridge-backup:v1", 32);
  const cipher = createCipheriv("aes-256-gcm", Buffer.from(aes), nonce);
  cipher.setAAD(Buffer.concat([Buffer.from(key + "\n"), header]));
  const ciphertext = Buffer.concat([cipher.update(bytes), cipher.final()]), length = Buffer.alloc(4);
  length.writeUInt32BE(header.length);
  return Buffer.concat([Buffer.from("MBK1"), length, header, nonce, cipher.getAuthTag(), ciphertext]);
}
export function unseal(bytes: Uint8Array, privateKey: string, key: string): Buffer {
  try {
    const source = Buffer.from(bytes), length = source.readUInt32BE(4);
    if (source.subarray(0, 4).toString() !== "MBK1" || length > 1024 || source.length < 8 + length + 28) throw new Error();
    const header = source.subarray(8, 8 + length), parsed = JSON.parse(header.toString());
    if (parsed.version !== 1) throw new Error();
    const secret = diffieHellman({ privateKey: createPrivateKey(privateKey), publicKey: createPublicKey({ key: Buffer.from(parsed.ephemeral, "base64"), type: "spki", format: "der" }) });
    const aes = hkdfSync("sha256", secret, Buffer.from(sha256(key), "hex"), "mains-bridge-backup:v1", 32);
    const decipher = createDecipheriv("aes-256-gcm", Buffer.from(aes), source.subarray(8 + length, 20 + length));
    decipher.setAAD(Buffer.concat([Buffer.from(key + "\n"), header]));
    decipher.setAuthTag(source.subarray(20 + length, 36 + length));
    return Buffer.concat([decipher.update(source.subarray(36 + length)), decipher.final()]);
  } catch { throw new OperationsError("Backup decryption/authentication failed"); }
}
async function body(bucket: any, key: string): Promise<Buffer> {
  return r2Request("BACKUPS GET", async () => {
    const object = await bucket.get(key);
    // Remote binding proxies transfer .body on access; read that property once.
    const stream = object?.body;
    if (!stream) throw new OperationsError("Backup object is missing");
    return Buffer.from(await new Response(stream).arrayBuffer());
  }, true);
}
export async function listObjects(bucket: any, prefix: string, binding: BackupBinding = "BACKUPS", include?: "customMetadata"[]): Promise<ListedObject[]> {
  const objects: ListedObject[] = [];
  let cursor: string | undefined;
  do {
    const page = await r2Request(`${binding} LIST`, async () => bucket.list({ prefix, cursor, limit: 1000, include }), true);
    objects.push(...page.objects);
    if (page.truncated && (!page.cursor || page.cursor === cursor)) throw new OperationsError(`Invalid ${binding} pagination`);
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return objects;
}

// R2 LIST is strongly consistent, and the lease serializes writes to this pool.
export async function backupPool(bucket: any, root: string, withMetadata = false) {
  const objects = await listObjects(bucket, `${root}/objects/`, "BACKUPS", withMetadata ? ["customMetadata"] : undefined);
  return new Map(objects.map((object) => [object.key, object]));
}

export async function backupLease(bucket: any, root: string, handle: (guard: () => void) => Promise<void>, now = Date.now()) {
  const key = `${root}/lease`, expiresAt = now + 2 * 3_600_000;
  const previous = await r2Request("BACKUPS lease GET", async () => {
    const object = await bucket.get(key);
    if (!object) return undefined;
    const { expiresAt } = JSON.parse(await new Response(object.body).text());
    return { expiresAt, etag: object.etag };
  }, true);
  if (previous && previous.expiresAt > now) throw new OperationsError("Another backup/retention job holds the environment lease");
  const locked = await r2Request("BACKUPS lease acquire", async () =>
    bucket.put(key, JSON.stringify({ expiresAt }), { onlyIf: previous ? { etagMatches: previous.etag } : { etagDoesNotMatch: "*" } }));
  if (!locked) throw new OperationsError("Another backup acquired the environment lease");
  const guard = () => { if (Date.now() >= expiresAt - 60_000) throw new OperationsError("Backup lease expired; no snapshot may be published"); };
  // Conditional replacement protects a newer owner's lease.
  const release = () => r2Request("BACKUPS lease release", async () =>
    bucket.put(key, JSON.stringify({ expiresAt: 0 }), { onlyIf: { etagMatches: locked.etag } }));
  try { await handle(guard); }
  catch (error) {
    await release().catch((cleanup: unknown) => console.warn(cleanup instanceof OperationsError ? cleanup.message : "BACKUPS lease release failed"));
    throw error;
  }
  await release();
}
function describeSealedObject(key: string, object: ListedObject) {
  const meta = object.customMetadata;
  if (!meta || !/^[a-f0-9]{64}$/.test(meta.sealedSha ?? "") || !/^[a-f0-9]{64}$/.test(meta.plainSha ?? "") || !/^\d+$/.test(meta.plainSize ?? "") ||
    meta.sealedMd5 !== object.etag) throw new OperationsError("Backup object integrity metadata mismatch");
  const receipt: ObjectReceipt = { key, size: object.size, sha256: meta.sealedSha, etag: object.etag };
  return { receipt, plainSize: Number(meta.plainSize), plainSha: meta.plainSha };
}

/** One immutable object per source key+ETag (or file digest), per environment
 * and encryption key. The pool inventory covers existing objects. New writes
 * are read back and checked before any completed snapshot can refer to them. */
export async function storeSealed(bucket: any, root: string, id: string, publicKey: string, load: () => Promise<Uint8Array>,
  verified = new Map<string, ObjectReceipt>(), pool?: Map<string, ListedObject>) {
  const key = `${root}/objects/${sha256(id)}`;
  const head = () => r2Request<ListedObject | null>("BACKUPS HEAD", async () => bucket.head(key), true);
  let stored = pool ? pool.get(key) : await head();
  if (stored && !stored.customMetadata && pool) stored = await head();
  if (!stored) {
    const plain = await load(), bytes = seal(plain, publicKey, key);
    stored = await r2Request<ListedObject | null>("BACKUPS encrypted object PUT", async () => bucket.put(key, bytes, { onlyIf: { etagDoesNotMatch: "*" },
      customMetadata: { plainSize: String(plain.byteLength), plainSha: sha256(plain), sealedSha: sha256(bytes), sealedMd5: createHash("md5").update(bytes).digest("hex") },
      httpMetadata: { contentType: "application/octet-stream" } }));
    stored ??= await head();
  }
  if (!stored) throw new OperationsError("Backup write was not committed");
  const sealed = describeSealedObject(key, stored), proof = sealed.receipt, prior = verified.get(key);
  if (!prior || prior.etag !== proof.etag || prior.sha256 !== proof.sha256 || prior.size !== proof.size) {
    // A previous process can die between PUT and verification. Only references
    // from a completed snapshot (or this run's read-back) may skip this GET.
    const bytes = await body(bucket, key);
    if (bytes.length !== proof.size || sha256(bytes) !== proof.sha256) throw new OperationsError("New backup object verification failed");
    verified.set(key, proof);
  }
  pool?.set(key, stored);
  return sealed;
}

async function hubBookmark(ops: any, accountId: string): Promise<string> {
  const point = await ops.checkpoint(accountId);
  if (typeof point?.bookmark !== "string" || !/^[A-Za-z0-9-]{1,128}$/.test(point.bookmark)) throw new OperationsError("Invalid Durable Object backup checkpoint");
  return point.bookmark;
}

export async function captureAccount(ops: any, accountId: string, write: (path: string, bytes: string, table?: string) => Promise<void>, prefix: string,
  waitBeforeRetry: (milliseconds: number) => Promise<void> = wait) {
  // Cloudflare's durable commit bookmark survives a read-only hibernation;
  // total_changes + the instance nonce deliberately do not. Local workerd has
  // no PITR log and retains the stricter session-only fence. A failed native
  // checkpoint must never silently downgrade to that local path.
  const durable = typeof ops.checkpoint === "function";
  let storageChanges = 0, sessionChanges = 0;
  for (let attempt = 0; attempt < 3; attempt++) {
    const previousStorageChanges = storageChanges;
    const bookmark = durable ? await hubBookmark(ops, accountId) : undefined;
    const snapshot: HubSnapshot = await ops.snapshotBegin(accountId), pages: { table: string; path: string }[] = [];
    if (snapshot.version !== 1 || !Array.isArray(snapshot.tables) || snapshot.tables.length > 64) throw new OperationsError("Unsupported hub snapshot");
    const schema = JSON.stringify([snapshot.tables, snapshot.schema]);
    let changed = false, token = snapshot.token;
    for (const table of snapshot.tables) {
      let after = 0, resumes = 0;
      for (;;) {
        const page: HubPage = await ops.snapshotPage(accountId, token, table, after);
        if (page.changed) {
          if (!durable) { changed = true; sessionChanges++; break; }
          if (await hubBookmark(ops, accountId) !== bookmark) { changed = true; storageChanges++; break; }
          // Resume only the unread page. Bound restart loops that make no
          // progress; successful pages reset the budget. The final bookmark
          // check also catches writes racing this check and snapshotBegin.
          if (++resumes > 3) { changed = true; sessionChanges++; break; }
          const resumed: HubSnapshot = await ops.snapshotBegin(accountId);
          if (resumed.version !== snapshot.version || JSON.stringify([resumed.tables, resumed.schema]) !== schema) throw new OperationsError("Hub schema changed during backup");
          token = resumed.token;
          continue;
        }
        resumes = 0;
        if (!Array.isArray(page.rows) || (!page.done && (!Number.isSafeInteger(page.next) || page.next <= after))) throw new OperationsError("Invalid hub snapshot page");
        const path = `${prefix}/${attempt}/${pages.length}.json`;
        await write(path, JSON.stringify(page), table); pages.push({ table, path }); after = page.next;
        if (page.done) break;
      }
      if (changed) break;
    }
    if (!changed) {
      const valid = durable ? await hubBookmark(ops, accountId) === bookmark : await ops.snapshotValid(accountId, token);
      if (valid) {
        const path = `${prefix}/${attempt}/snapshot.json`;
        await write(path, JSON.stringify({ ...snapshot, ...(bookmark ? { sourceBookmark: bookmark } : {}) }));
        return { accountId, snapshot: path, pages };
      }
      if (durable) storageChanges++; else sessionChanges++;
    }
    // Give a burst of writes time to settle before reading a new bookmark.
    const retryDelay = accountRetryDelays[attempt];
    if (retryDelay !== undefined && storageChanges > previousStorageChanges) await waitBeforeRetry(retryDelay);
  }
  throw new OperationsError(`Account invalidated during all three backup attempts (storage changes: ${storageChanges}; session churn: ${sessionChanges}); no completed backup was published. Retry when activity settles`);
}

/** Caller serializes runs per environment (the workflow has a concurrency
 * group). No live bucket is ever passed to retention. A completion index is the
 * LAST write and contains opaque references only, not identities/auth SQL. */
export async function publishSnapshot(bucket: any, root: string, publicKey: string, manifest: AutomaticManifest, refs: ObjectReceipt[], guard?: () => void) {
  const bytes = Buffer.from(JSON.stringify(manifest));
  const sealed = await storeSealed(bucket, root, `manifest:${sha256(bytes)}`, publicKey, async () => bytes);
  const index: SnapshotIndex = { version: 1, root, completedAt: manifest.completedAt, manifest: sealed.receipt, objects: [...new Map(refs.map((ref) => [ref.key, ref])).values()] };
  const pool = await backupPool(bucket, root);
  for (const ref of [index.manifest, ...index.objects]) {
    const object = pool.get(ref.key);
    if (!object || object.size !== ref.size || object.etag !== ref.etag) throw new OperationsError("Backup changed before completion");
  }
  const key = `${root}/snapshots/${manifest.completedAt.replace(/[:.]/g, "-")}-${randomUUID()}.json`;
  const encoded = JSON.stringify(index);
  guard?.();
  if (!await r2Request("BACKUPS snapshot index PUT", async () =>
    bucket.put(key, encoded, { onlyIf: { etagDoesNotMatch: "*" }, httpMetadata: { contentType: "application/json" } }))) {
    throw new OperationsError("Snapshot completion write failed");
  }
  if ((await body(bucket, key)).toString() !== encoded) throw new OperationsError("Snapshot completion verification failed");
  return key;
}
function validateIndex(index: SnapshotIndex, root: string): void {
  if (!index || index.version !== 1 || index.root !== root || !Number.isFinite(Date.parse(index.completedAt)) || !Array.isArray(index.objects)) throw new OperationsError("Invalid backup completion index; retention stopped");
  for (const ref of [index.manifest, ...index.objects]) {
    if (!ref || !new RegExp(`^${root}/objects/[a-f0-9]{64}$`).test(ref.key) || !Number.isSafeInteger(ref.size) || ref.size <= 0 || !/^[a-f0-9]{64}$/.test(ref.sha256) || !/^[a-f0-9]{32}$/.test(ref.etag)) throw new OperationsError("Invalid backup reference; retention stopped");
  }
}
export async function snapshotIndexes(bucket: any, root: string) {
  const indexes = [];
  for (const item of await listObjects(bucket, `${root}/snapshots/`)) {
    const index = JSON.parse((await body(bucket, item.key)).toString()) as SnapshotIndex;
    validateIndex(index, root); indexes.push({ key: item.key, index });
  }
  return indexes;
}
export async function checkFreshness(bucket: any, root: string, now = Date.now(), maxAgeHours = 36) {
  const indexes = await snapshotIndexes(bucket, root), newest = Math.max(...indexes.map(({ index }) => Date.parse(index.completedAt)));
  if (!Number.isFinite(newest)) throw new OperationsError("Bridge backup is missing: no completed snapshot");
  const completedAt = new Date(newest).toISOString(), ageHours = (now - newest) / 3_600_000;
  if (newest > now + 300_000) throw new OperationsError(`Bridge backup timestamp is in the future (${completedAt})`);
  if (ageHours > maxAgeHours) throw new OperationsError(`Bridge backup is stale: last completed ${completedAt}, ${ageHours.toFixed(2)}h old (limit ${maxAgeHours}h)`);
  return completedAt;
}
export async function pruneSnapshots(bucket: any, root: string, now = Date.now(), guard?: () => void) {
  const indexes = await snapshotIndexes(bucket, root);
  // Never discard the last known successful backup because a scheduler stopped.
  const newest = Math.max(...indexes.map(({ index }) => Date.parse(index.completedAt)));
  const keep = indexes.filter(({ index }) => Date.parse(index.completedAt) >= now - RETENTION_DAYS * day || Date.parse(index.completedAt) === newest);
  if (!keep.length) throw new OperationsError("No completed backup; retention stopped");
  const referenced = new Map<string, ObjectReceipt>();
  // Validate ALL retained references before deleting even one expired snapshot.
  for (const { index } of keep) for (const ref of [index.manifest, ...index.objects]) {
    const previous = referenced.get(ref.key);
    if (previous && (previous.etag !== ref.etag || previous.size !== ref.size || previous.sha256 !== ref.sha256)) {
      throw new OperationsError("Retained backup references disagree; retention stopped");
    }
    referenced.set(ref.key, ref);
  }
  const pool = await backupPool(bucket, root);
  for (const ref of referenced.values()) {
    const object = pool.get(ref.key);
    if (!object || object.etag !== ref.etag || object.size !== ref.size) throw new OperationsError("Retained backup is incomplete; retention stopped");
  }
  const expired = indexes.filter((item) => !keep.includes(item)).map((item) => item.key);
  // Orphans from interrupted attempts have 48h grace. A workflow times out in
  // 90 minutes; concurrency serialization also covers the freshness job.
  const orphans = [...pool.values()].filter((item) => !referenced.has(item.key) && new Date(item.uploaded).getTime() < now - 2 * day).map((item) => item.key);
  // Remove expired indexes before deleting the objects they could reference.
  for (const [operation, keys] of [["BACKUPS expired snapshot DELETE", expired], ["BACKUPS orphan DELETE", orphans]] as const) {
    for (let start = 0; start < keys.length; start += 1000) {
      guard?.();
      await r2Request(operation, async () => bucket.delete(keys.slice(start, start + 1000)));
    }
  }
  return { retainedSnapshots: keep.length, deletedObjects: orphans.length };
}

export async function downloadSnapshot(bucket: any, indexKey: string, target: OperationsTarget, privateKey: string,
  write: (path: string, bytes: Uint8Array) => Promise<void>): Promise<AutomaticManifest> {
  const root = backupRoot(target, createPublicKey(privateKey).export({ type: "spki", format: "pem" }).toString());
  if (!indexKey.startsWith(`${root}/snapshots/`)) throw new OperationsError("Backup belongs to another environment or key");
  const index = JSON.parse((await body(bucket, indexKey)).toString()) as SnapshotIndex; validateIndex(index, root);
  const open = async (ref: ObjectReceipt) => {
    const bytes = await body(bucket, ref.key);
    if (bytes.length !== ref.size || sha256(bytes) !== ref.sha256) throw new OperationsError("Backup ciphertext checksum mismatch");
    return unseal(bytes, privateKey, ref.key);
  };
  const manifest = JSON.parse((await open(index.manifest)).toString()) as AutomaticManifest;
  if (manifest.version !== 2 || !sameTarget(manifest.target, target) || !Array.isArray(manifest.files) || !Array.isArray(manifest.accounts)) throw new OperationsError("Invalid encrypted backup manifest");
  for (const file of manifest.files) {
    const ref = index.objects.find((candidate) => candidate.key === file.key);
    if (!ref) throw new OperationsError("Backup file is not in the completed index");
    const bytes = await open(ref);
    if (bytes.length !== file.size || sha256(bytes) !== file.sha256) throw new OperationsError("Decrypted backup checksum mismatch");
    await write(file.path, bytes);
  }
  return manifest;
}
export async function readBackupKey(path: string) { return readFile(join(path), "utf8"); }
