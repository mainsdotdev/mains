import { createHash, hkdfSync, randomBytes } from "node:crypto";

import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { ml_kem768_x25519 } from "@noble/post-quantum/hybrid.js";

export function fixtureBlobId(epoch = 1) {
  const bytes = randomBytes(36);
  bytes.writeUInt32BE(epoch);
  return bytes.toString("base64url");
}

/** Deterministic test devices only. Never used by a runtime or development enrollment. */
/** @param {string} accountId @param {string} backendId */
export function fixtureSigningKey(accountId, backendId) {
  return createHash("sha256").update("mains.bridge/test-device-key\0").update(JSON.stringify([accountId, backendId])).digest();
}
const deviceKeys = new Map();
/** @param {Uint8Array} seed */
function keysFor(seed) {
  const id = Buffer.from(seed).toString("hex");
  if (!deviceKeys.has(id)) deviceKeys.set(id, ml_dsa65.keygen(seed));
  return deviceKeys.get(id);
}
/** @param {Uint8Array} seed */
const publicKey = (seed) => Buffer.from(keysFor(seed).publicKey).toString("base64url");
/** @param {Uint8Array} seed @param {Uint8Array} message */
const signature = (seed, message) => Buffer.from(ml_dsa65.sign(message, keysFor(seed).secretKey)).toString("base64url");
/** @param {string} accountId @param {string} backendId */
export function fixturePublicKey(accountId, backendId) { return publicKey(fixtureSigningKey(accountId, backendId)); }
/** The account key a fixture account's genesis commits to unless a test supplies its own.
 * @param {string} accountId */
export function fixtureAccountKey(accountId) {
  return createHash("sha256").update("mains.bridge/test-account-key\0").update(accountId).digest();
}
/** @param {Uint8Array} accountKey */
export function fixtureAccountCommitment(accountKey) {
  return Buffer.from(hkdfSync("sha256", accountKey, "mains.bridge.v3", "account-commitment", 32)).toString("base64url");
}
/** The independent fixture backend can derive the same recipient seed.
 * @param {string} accountId @param {string} backendId */
export function fixtureRecipientSeed(accountId, backendId) {
  return createHash("sha256").update("mains.bridge/test-device-box\0").update(JSON.stringify([accountId, backendId])).digest();
}
/** @param {string} accountId @param {string} backendId */
export function fixtureMember(accountId, backendId) {
  return { backendId, publicKey: Buffer.from(ml_kem768_x25519.getPublicKey(fixtureRecipientSeed(accountId, backendId))).toString("base64url"), signingPublicKey: fixturePublicKey(accountId, backendId) };
}

/** Independent implementation of the membership entry format (contracts/bridge-membership.ts).
 * @param {any} entry */
function membershipFields(entry) {
  const m = (/** @type {any} */ member) => [member.backendId, member.publicKey, member.signingPublicKey];
  const wrap = (/** @type {any} */ w) => w ? [w.v, w.encapsulation, w.nonce, w.payload] : null;
  const rotation = (/** @type {any} */ r) => [r.epoch, r.commitment, r.previous.nonce, r.previous.payload,
    r.devices.map((/** @type {any} */ d) => [d.backendId, wrap(d.wrap)]), wrap(r.recovery)];
  const { body: b } = entry;
  let body;
  switch (entry.kind) {
    case "genesis": body = [...m(b.member), b.recoverySigningPublicKey, b.recoveryPublicKey, b.accountKeyCommitment]; break;
    case "add": body = [...m(b.member), b.via, wrap(b.epochShare)]; break;
    case "remove": body = [b.backendId, b.account.through, b.account.count, b.account.root, rotation(b.rotation)]; break;
    case "recovery": {
      const { v, anchor, kdf, nonce, payload } = b.recovery;
      body = [b.recoverySigningPublicKey, b.recoveryPublicKey, rotation(b.rotation),
        [v, anchor.accountId, anchor.seq, anchor.hash, kdf.name, kdf.memoryKiB, kdf.iterations, kdf.parallelism, kdf.salt, nonce, payload]];
      break;
    }
    case "checkpoint": body = [b.horizon]; break;
    default: throw new Error("Unknown fixture membership entry");
  }
  return [1, "mains.bridge.pq/membership", entry.accountId, entry.seq, entry.prev, entry.kind, body,
    entry.signer.kind, entry.signer.kind === "device" ? entry.signer.backendId : null, entry.signer.signingPublicKey];
}
/** @param {any} entry */
export function fixtureEntryHash(entry) {
  return createHash("sha256").update(JSON.stringify([...membershipFields(entry), entry.signature])).digest("base64url");
}
/** Signs the entry after `head` (null for genesis) with a fixture device key.
 * @param {string} accountId @param {{ seq: number, hash: string } | null} head @param {string} kind @param {any} body @param {string} signer */
export function fixtureMembershipEntry(accountId, head, kind, body, signer) {
  const entry = { v: 1, accountId, seq: head ? head.seq + 1 : 0, prev: head?.hash ?? null, kind, body,
    signer: { kind: "device", backendId: signer, signingPublicKey: fixturePublicKey(accountId, signer) } };
  return { ...entry, signature: signature(fixtureSigningKey(accountId, signer), Buffer.from(JSON.stringify(membershipFields(entry)))) };
}
/** A removal fence over exactly `signatures` (apps/bridge/MEMBERSHIP.md §6).
 * @param {string[]} signatures @param {number} through */
export function fixtureFence(signatures, through) {
  const sorted = [...new Set(signatures.map(value => createHash("sha256").update(value, "ascii").digest("base64url")))].sort();
  return { signatures: sorted, account: { through, count: sorted.length, root: createHash("sha256").update(JSON.stringify(sorted)).digest("base64url") } };
}
/** @param {string} accountId @param {string} backendId @param {Uint8Array} accountKey */
export function fixtureGenesis(accountId, backendId, accountKey) {
  const recovery = publicKey(createHash("sha256").update("mains.bridge/test-recovery-key\0").update(accountId).digest());
  return fixtureMembershipEntry(accountId, null, "genesis", { member: fixtureMember(accountId, backendId), recoverySigningPublicKey: recovery,
    recoveryPublicKey: fixtureMember(accountId, "fixture-recovery-kem").publicKey, accountKeyCommitment: fixtureAccountCommitment(accountKey) }, backendId);
}

/** The newest membership head this process admitted fixture backends on, per account. */
const heads = new Map();
/** @param {string} accountId @param {{ seq: number, hash: string }} head */
export function rememberFixtureHead(accountId, head) { if ((heads.get(accountId)?.seq ?? -1) < head.seq) heads.set(accountId, head); }
/** Store-level fixtures never reach the Worker's membership check; a Worker refuses this head. */
const unbound = { seq: 0, hash: createHash("sha256").update("mains.bridge/test-unbound-membership").digest("base64url") };
/** @param {string} accountId @returns {{ seq: number, hash: string }} */
export function fixtureMembershipHead(accountId) { return heads.get(accountId) ?? unbound; }

/** Independent canonical field encoding for Worker acceptance fixtures. */
/** @template {{header: any, body: any, auth?: any}} T @param {T} envelope @param {string} accountId @param {string} [backendId] @param {{ seq: number, hash: string }} [membership] @returns {T} */
export function signFixture(envelope, accountId, backendId = envelope.header.origin, membership = fixtureMembershipHead(accountId)) {
  const seed = fixtureSigningKey(accountId, backendId);
  const h = envelope.header;
  const fields = [h.v, h.stream, h.rowKey, h.registerKey ?? null, h.hlc.physicalMs, h.hlc.counter, h.origin, h.op, h.owner ?? null, h.runId ?? null,
    ...(h.blobs === undefined ? h.retention === undefined ? [] : [h.retention] : [h.retention ?? null, h.blobs.map((/** @type {{blobId: string, size: number}} */ blob) => [blob.blobId, blob.size])])];
  const message = (/** @type {any} */ auth) => Buffer.from(JSON.stringify([3, "mains.bridge.pq/signed-record", auth.accountId, auth.epoch, auth.membership.seq, auth.membership.hash,
    auth.publicationId, fields, envelope.body.nonce, envelope.body.payload]));
  const existing = envelope.auth;
  if (existing?.v === 3 && existing.accountId === accountId &&
      ml_dsa65.verify(Buffer.from(existing.signature, "base64url"), message(existing), keysFor(seed).publicKey)) return envelope;
  const auth = { v: 3, accountId, epoch: 1, membership: { seq: membership.seq, hash: membership.hash },
    publicationId: randomBytes(32).toString("base64url") };
  envelope.auth = { ...auth, signature: signature(seed, message(auth)) };
  return envelope;
}
