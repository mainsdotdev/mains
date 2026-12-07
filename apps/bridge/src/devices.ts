import { BRIDGE_ML_DSA_PUBLIC_KEY_BYTES, BRIDGE_XWING_PUBLIC_KEY_BYTES, bridgeApprovalCode, bridgeBytes, validateBridgeDeviceWrap, validateBridgeRecoveryWrap,
  type BridgeApprovalRequest, type BridgeRegisteredBackend } from "@mains/contracts/bridge-auth";
import { bridgeMembershipEntryHash, validateBridgeMembershipEntry, type BridgeMember, type BridgeMembershipEntry, type BridgeMembershipState } from "@mains/contracts/bridge-membership";
import { digestToken, randomToken, signedInUser, type AuthEnv } from "./identity";
import { HttpError, identifier, json, jsonInput, rateLimit, textField } from "./auth-http";
import { reportBridgeFailure } from "./observability";
import { requireBridgeAccess, requireBridgeBootstrapAccess } from "./beta";
import { currentMember, sameMember, type MembershipAppend } from "./membership";

export interface BackendRow {
  account_id: string; backend_id: string; public_key: string; signing_public_key: string; label: string; platform: string;
  status: "pending" | "approved" | "revoked"; token_hash: string; token_expires_at: number; created_at: number; last_seen: number | null;
  next_token_hash: string | null; next_token_expires_at: number | null;
}
export type CredentialRotated = (accountId: string, backendId: string, oldHash: string) => Promise<void>;
export interface MembershipControl {
  pull(accountId: string, after: number): Promise<{ entries: unknown[]; appendedAt: number | null }>;
  state(accountId: string): Promise<BridgeMembershipState | null>;
  append(accountId: string, entry: unknown): Promise<MembershipAppend>;
  fence(accountId: string, seq: number, after: number): Promise<string[]>;
}
export type IdentityControl = { approval(accountId: string, request: BridgeApprovalRequest): Promise<void>; revoked(accountId: string, backendId: string): Promise<void>;
  rotated?: CredentialRotated; membership: MembershipControl };
const registeredMember = (row: BackendRow): BridgeMember => ({ backendId: row.backend_id, publicKey: row.public_key, signingPublicKey: row.signing_public_key });
const signedBy = (entry: BridgeMembershipEntry, row: BackendRow) =>
  entry.signer.kind === "device" && entry.signer.backendId === row.backend_id && entry.signer.signingPublicKey === row.signing_public_key;
/** A membership entry must be exactly the change this request claims, for this account. */
function membershipEntry(value: unknown, account: string, matches: (entry: BridgeMembershipEntry) => boolean): BridgeMembershipEntry {
  try { validateBridgeMembershipEntry(value); } catch { throw new HttpError(400, "Invalid membership entry"); }
  if (value.accountId !== account || !matches(value)) throw new HttpError(400, "The membership entry does not match this request");
  return value;
}
async function appendMembership(control: IdentityControl, account: string, entry: BridgeMembershipEntry, conflict = "Account membership changed; refresh and try again") {
  const result = await control.membership.append(account, entry);
  if (result.status === "conflict") throw new HttpError(409, conflict);
  if (result.status === "invalid") throw new HttpError(403, result.error);
}
const ttl = 90 * 24 * 60 * 60 * 1000;
export async function backendIdentity(request: Request, env: AuthEnv, pending = false, rotated?: CredentialRotated): Promise<BackendRow | null> {
  const token = request.headers.get("Authorization")?.replace(/^Bearer /, "");
  if (!env.AUTH_DB || !token?.startsWith("b7_")) return null;
  const hash = await digestToken(token), now = Date.now();
  let row = await env.AUTH_DB.prepare(`SELECT * FROM bridge_backends WHERE
    (token_hash=? AND token_expires_at>?) OR (next_token_hash=? AND next_token_expires_at>?)`)
    .bind(hash, now, hash, now).first<BackendRow>();
  if (row?.status === "approved" && row.next_token_hash === hash) {
    const previous = row.token_hash;
    row = await env.AUTH_DB.prepare(`UPDATE bridge_backends SET token_hash=next_token_hash,token_expires_at=next_token_expires_at,
      next_token_hash=NULL,next_token_expires_at=NULL WHERE account_id=? AND backend_id=? AND token_hash=? AND next_token_hash=?
      AND next_token_expires_at>? AND status='approved' RETURNING *`)
      .bind(row.account_id, row.backend_id, previous, hash, now).first<BackendRow>();
    if (row) {
      // A committed successor is already durable on the client. Invalidation
      // is best effort and closes only sockets carrying the previous hash.
      try { await rotated?.(row.account_id, row.backend_id, previous); }
      catch { reportBridgeFailure(env, "identity"); }
    } else {
      // Another request may have committed this same successor concurrently.
      // Never restore a revoked row or a superseded pending credential.
      row = await env.AUTH_DB.prepare("SELECT * FROM bridge_backends WHERE token_hash=? AND token_expires_at>?")
        .bind(hash, now).first<BackendRow>();
    }
  }
  return row && row.token_hash === hash && row.status !== "revoked" && (pending || row.status === "approved") ? row : null;
}
/** A revoked registration's own unexpired credential, accepted only for reading the signed membership log. */
async function revokedBackend(request: Request, env: AuthEnv): Promise<BackendRow | null> {
  const token = request.headers.get("Authorization")?.replace(/^Bearer /, "");
  if (!env.AUTH_DB || !token?.startsWith("b7_")) return null;
  return env.AUTH_DB.prepare("SELECT * FROM bridge_backends WHERE token_hash=? AND token_expires_at>? AND status='revoked'")
    .bind(await digestToken(token), Date.now()).first<BackendRow>();
}
export async function backendStillApproved(env: AuthEnv, account: string, backend: string, hash: string): Promise<boolean> {
  return !!await env.AUTH_DB?.prepare("SELECT 1 FROM bridge_backends WHERE account_id=? AND backend_id=? AND token_hash=? AND status='approved' AND token_expires_at>?")
    .bind(account, backend, hash, Date.now()).first();
}
/** A revoked registration's wrap and approval go with it. */
const revocationCleanup = (db: D1Database, account: string, backend: string) => [
  db.prepare("DELETE FROM bridge_key_wraps WHERE account_id=? AND backend_id=? AND EXISTS(SELECT 1 FROM bridge_backends WHERE account_id=? AND backend_id=? AND status='revoked')")
    .bind(account, backend, account, backend),
  db.prepare("DELETE FROM bridge_approvals WHERE account_id=? AND backend_id=? AND EXISTS(SELECT 1 FROM bridge_backends WHERE account_id=? AND backend_id=? AND status='revoked')")
    .bind(account, backend, account, backend),
];
/** Revokes the registration holding keys a removal took out of the log. The signed removal is the authority,
 * so this finishes a revocation interrupted between the log and D1. A newer registration of the same
 * backend holds other keys and stays as it is. Returns whether a registration was still live. */
export async function revokeRemovedRegistration(db: D1Database, account: string, backend: string, signingPublicKey: string): Promise<boolean> {
  const result = await db.batch([
    db.prepare("UPDATE bridge_backends SET status='revoked',next_token_hash=NULL,next_token_expires_at=NULL WHERE account_id=? AND backend_id=? AND signing_public_key=? AND status<>'revoked'")
      .bind(account, backend, signingPublicKey),
    ...revocationCleanup(db, account, backend),
  ]);
  return !!result[0].meta.changes;
}
const format = (row: BackendRow): BridgeRegisteredBackend => ({ backendId: row.backend_id, publicKey: row.public_key, signingPublicKey: row.signing_public_key, label: row.label, platform: row.platform,
  status: row.status, createdAt: new Date(row.created_at).toISOString(), lastSeen: row.last_seen ? new Date(row.last_seen).toISOString() : null });
const approvedSql = "EXISTS(SELECT 1 FROM bridge_backends authorizer WHERE authorizer.account_id=? AND authorizer.backend_id=? AND authorizer.token_hash=? AND authorizer.status='approved' AND authorizer.token_expires_at>?)";
const approvalArgs = (b: BackendRow) => [b.account_id, b.backend_id, b.token_hash, Date.now()];
async function approvals(env: AuthEnv, account: string): Promise<BridgeApprovalRequest[]> {
  const rows = await env.AUTH_DB!.prepare(`SELECT a.request_id,a.expires_at,b.* FROM bridge_approvals a JOIN bridge_backends b
    ON a.account_id=b.account_id AND a.backend_id=b.backend_id AND a.public_key=b.public_key AND a.signing_public_key=b.signing_public_key
    WHERE a.account_id=? AND a.status='pending' AND b.status='pending' AND a.expires_at>? ORDER BY a.expires_at`)
    .bind(account, Date.now()).all<BackendRow & { request_id: string; expires_at: number }>();
  return Promise.all(rows.results.map(async (row) => {
    const identity = { backendId: row.backend_id, publicKey: row.public_key, signingPublicKey: row.signing_public_key };
    return { ...identity, requestId: row.request_id, label: row.label, platform: row.platform,
      code: await bridgeApprovalCode({ accountId: account, ...identity }), expiresAt: new Date(row.expires_at).toISOString() };
  }));
}

export async function handleDevices(request: Request, env: AuthEnv, control: IdentityControl): Promise<Response> {
  const path = new URL(request.url).pathname, db = env.AUTH_DB;
  if (!db) return json({ error: "Bridge sign-in is not configured" }, 503);
  try {
    if (path === "/v1/backends" && request.method === "POST") {
      const user = await signedInUser(env, request);
      if (!user) throw new HttpError(401, "Sign in first");
      await rateLimit(env, `register:${user.id}`, 20);
      await requireBridgeAccess(env, user);
      const body = await jsonInput(request), backendId = identifier(body.backendId), label = textField(body.label, "label"), platform = textField(body.platform, "platform", 32);
      bridgeBytes(body.publicKey, BRIDGE_XWING_PUBLIC_KEY_BYTES); bridgeBytes(body.signingPublicKey, BRIDGE_ML_DSA_PUBLIC_KEY_BYTES);
      const publicKey = body.publicKey as string, signingPublicKey = body.signingPublicKey as string;
      // The membership log never admits a key twice, so a reused key could never become a member.
      const history = await control.membership.state(user.id), used = new Set(history?.keys.flatMap((key) => [key.publicKey, key.signingPublicKey]));
      if (used.has(publicKey) || used.has(signingPublicKey) || history?.recoverySigningPublicKey === signingPublicKey || history?.recoveryPublicKey === publicKey) throw new HttpError(409, "These device keys were already used in this account");
      const token = `b7_${randomToken()}`, hash = await digestToken(token), now = Date.now();
      // Live registrations cannot be replaced merely by logging into the account.
      const row = await db.prepare(`INSERT INTO bridge_backends(account_id,backend_id,public_key,signing_public_key,label,platform,status,token_hash,token_expires_at,created_at)
        VALUES(?,?,?,?,?,?,'pending',?,?,?) ON CONFLICT(account_id,backend_id) DO UPDATE SET public_key=excluded.public_key,signing_public_key=excluded.signing_public_key,
        label=excluded.label,
        platform=excluded.platform,status='pending',token_hash=excluded.token_hash,token_expires_at=excluded.token_expires_at,created_at=excluded.created_at,
        next_token_hash=NULL,next_token_expires_at=NULL
        WHERE bridge_backends.status='revoked' OR (bridge_backends.token_expires_at<? AND coalesce(bridge_backends.next_token_expires_at,0)<?) RETURNING *`)
        .bind(user.id, backendId, publicKey, signingPublicKey, label, platform, hash, now + ttl, now, now, now).first<BackendRow>();
      if (!row) throw new HttpError(409, "This backend is already registered; revoke its old registration before signing in again");
      await db.batch([db.prepare("DELETE FROM bridge_key_wraps WHERE account_id=? AND backend_id=?").bind(user.id, backendId),
        db.prepare("DELETE FROM bridge_approvals WHERE account_id=? AND backend_id=?").bind(user.id, backendId)]);
      return json({ accountId: user.id, email: user.email, backend: format(row), token, expiresAt: row.token_expires_at }, 201);
    }
    const reading = path === "/v1/membership" && request.method === "GET";
    const backend = await backendIdentity(request, env, true, control.rotated) ?? (reading ? await revokedBackend(request, env) : null);
    if (!backend) throw new HttpError(401, "Backend sign-in expired or was revoked");
    await rateLimit(env, `backend:${backend.account_id}:${backend.backend_id}`, 180);
    const account = backend.account_id, id = backend.backend_id, ready = backend.status === "approved";
    // Every registration reads the log with its own unexpired credential, member or not and even revoked: it is
    // signed metadata, never records. A pending backend verifies it before activating, and a refused or removed
    // one checks its refusal there rather than taking the hub's word for it.
    if (reading) {
      const after = Number(new URL(request.url).searchParams.get("after") ?? -1);
      if (!Number.isSafeInteger(after) || after < -1) throw new HttpError(400, "Invalid membership cursor");
      return json(await control.membership.pull(account, after));
    }
    // The log decides membership: an approval whose keys it no longer admits is revoked, even before D1 has
    // caught up with an interrupted removal (the hub finishes that revocation on its own).
    if (ready && !sameMember(currentMember(await control.membership.state(account), id), registeredMember(backend)))
      throw new HttpError(401, "Backend sign-in expired or was revoked");
    const requireApproved = () => { if (!ready) throw new HttpError(403, "Approve this backend on another device or enter its recovery code"); };
    if (path === "/v1/keys/mine" && request.method === "GET") {
      const keys = await db.prepare("SELECT 1 AS initialized FROM bridge_accounts WHERE account_id=?").bind(account).first();
      const mine = ready ? await db.prepare("SELECT wrap FROM bridge_key_wraps WHERE account_id=? AND backend_id=?").bind(account, id).first<{ wrap: string }>() : null;
      const approval = await db.prepare("SELECT status,expires_at FROM bridge_approvals WHERE account_id=? AND backend_id=?").bind(account, id).first();
      return json({ accountId: account, backend: format(backend), initialized: !!keys,
        wrap: mine ? JSON.parse(mine.wrap) : null, approval, tokenRenewal: "client-hash-v1" });
    }
    if (path === "/v1/membership" && request.method === "POST") {
      // A member appends the replay-horizon checkpoint here, or removes keys that no registration holds any
      // more (a backend that re-enrolled with new keys). Every other change goes with its registration.
      requireApproved();
      const body = await jsonInput(request, 512 * 1024);
      const entry = membershipEntry(body.entry, account, (value) => (value.kind === "checkpoint" || value.kind === "remove") && signedBy(value, backend));
      if (entry.kind === "remove") {
        const member = currentMember(await control.membership.state(account), entry.body.backendId);
        if (member && await db.prepare("SELECT 1 FROM bridge_backends WHERE account_id=? AND backend_id=? AND signing_public_key=? AND status<>'revoked'")
          .bind(account, member.backendId, member.signingPublicKey).first()) throw new HttpError(409, "This backend's registration still holds these keys; revoke the backend instead");
      }
      await appendMembership(control, account, entry);
      return json({ ok: true });
    }
    if (path === "/v1/membership/fence" && request.method === "GET") {
      requireApproved();
      const query = new URL(request.url).searchParams, seq = Number(query.get("seq")), after = Number(query.get("after") ?? -1);
      if (!Number.isSafeInteger(seq) || seq < 1 || !Number.isSafeInteger(after) || after < -1) throw new HttpError(400, "Invalid fence cursor");
      return json({ signatures: await control.membership.fence(account, seq, after) });
    }
    if (path === "/v1/keys/bootstrap" && request.method === "POST") {
      await requireBridgeBootstrapAccess(env, account);
      const body = await jsonInput(request);
      validateBridgeDeviceWrap(body.wrap); validateBridgeRecoveryWrap(body.recovery);
      if (ready) throw new HttpError(409, "This account already has keys");
      // The log arbitrates concurrent initializers before any D1 state changes.
      const genesis = membershipEntry(body.entry, account, (entry) => entry.kind === "genesis" && sameMember(entry.body.member, registeredMember(backend)));
      if (genesis.kind !== "genesis") throw new HttpError(400, "Invalid membership entry");
      if (body.recovery.anchor.accountId !== account || body.recovery.anchor.seq !== 0 || body.recovery.anchor.hash !== await bridgeMembershipEntryHash(genesis))
        throw new HttpError(400, "Recovery must pin this membership genesis");
      await appendMembership(control, account, genesis, "This account is initialized; use device approval or recovery");
      const now = Date.now();
      await db.batch([
        db.prepare(`INSERT OR IGNORE INTO bridge_accounts(account_id,initializer_backend_id,initializer_token_hash,recovery_public_key,recovery_wrap,created_at)
          SELECT ?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM bridge_backends WHERE account_id=? AND backend_id=? AND token_hash=? AND status='pending' AND token_expires_at>?)`)
          .bind(account, id, backend.token_hash, genesis.body.recoverySigningPublicKey, JSON.stringify(body.recovery), now, account, id, backend.token_hash, now),
        db.prepare(`INSERT OR IGNORE INTO bridge_key_wraps(account_id,backend_id,wrap) SELECT ?,?,? FROM bridge_accounts
          WHERE account_id=? AND initializer_backend_id=? AND initializer_token_hash=? AND EXISTS(SELECT 1 FROM bridge_backends WHERE account_id=? AND backend_id=? AND token_hash=? AND status='pending' AND token_expires_at>?)`)
          .bind(account, id, JSON.stringify(body.wrap), account, id, backend.token_hash, account, id, backend.token_hash, now),
        db.prepare(`UPDATE bridge_backends SET status='approved' WHERE account_id=? AND backend_id=? AND token_hash=?
          AND EXISTS(SELECT 1 FROM bridge_key_wraps WHERE account_id=? AND backend_id=?)`)
          .bind(account, id, backend.token_hash, account, id),
      ]);
      const initialized = await db.prepare("SELECT initializer_token_hash FROM bridge_accounts WHERE account_id=?").bind(account).first<{ initializer_token_hash: string }>();
      if (initialized?.initializer_token_hash !== backend.token_hash) throw new HttpError(409, "This account is initialized; use device approval or recovery");
      return json({ ok: true });
    }
    if (path === "/v1/backends" && request.method === "GET") {
      requireApproved();
      const result = await db.prepare("SELECT * FROM bridge_backends WHERE account_id=? ORDER BY created_at").bind(account).all<BackendRow>();
      return json(result.results.map(format));
    }
    if (path.startsWith("/v1/backends/") && request.method === "DELETE") {
      const target = identifier(decodeURIComponent(path.slice("/v1/backends/".length)));
      if (target !== id) requireApproved();
      // This revokes the backend's registration. A registration holding a member's keys leaves only with a
      // removal signed by a current member, itself included, carrying the fence of its account records.
      // Any other registration (pending, or re-enrolled with new keys while old ones remain in the log)
      // never was that member and is revoked by credential alone; old keys leave via POST /v1/membership.
      const registration = await db.prepare("SELECT signing_public_key FROM bridge_backends WHERE account_id=? AND backend_id=?").bind(account, target).first<{ signing_public_key: string }>();
      if (!registration) throw new HttpError(404, "Backend unavailable");
      const member = currentMember(await control.membership.state(account), target);
      if (member?.signingPublicKey === registration.signing_public_key) {
        const body = await jsonInput(request, 512 * 1024);
        await appendMembership(control, account, membershipEntry(body.entry, account, (entry) => entry.kind === "remove" && entry.body.backendId === target && signedBy(entry, backend)));
      }
      const authorized = target === id ? "token_hash=? AND token_expires_at>?" : approvedSql;
      const authorizedArgs = target === id ? [backend.token_hash, Date.now()] : approvalArgs(backend);
      const result = await db.batch([
        db.prepare(`UPDATE bridge_backends SET status='revoked',next_token_hash=NULL,next_token_expires_at=NULL WHERE account_id=? AND backend_id=? AND ${authorized} AND signing_public_key=?`)
          .bind(account, target, ...authorizedArgs, registration.signing_public_key),
        ...revocationCleanup(db, account, target),
      ]);
      if (!result[0].meta.changes) throw new HttpError(404, "Backend unavailable");
      await control.revoked(account, target); return json({ ok: true });
    }
    if (path === "/v1/approvals" && request.method === "GET") { requireApproved(); return json(await approvals(env, account)); }
    if (path === "/v1/approvals" && request.method === "POST") {
      if (ready) throw new HttpError(409, "Backend is already approved");
      await rateLimit(env, `approval:${account}:${id}`, 5);
      const now = Date.now();
      await db.prepare(`INSERT INTO bridge_approvals(request_id,account_id,backend_id,public_key,signing_public_key,status,expires_at) VALUES(?,?,?,?,?,'pending',?)
        ON CONFLICT(account_id,backend_id) DO UPDATE SET request_id=excluded.request_id,public_key=excluded.public_key,signing_public_key=excluded.signing_public_key,status='pending',expires_at=excluded.expires_at
        WHERE bridge_approvals.status<>'pending' OR bridge_approvals.expires_at<?`).bind(crypto.randomUUID(), account, id, backend.public_key, backend.signing_public_key, now + 600_000, now).run();
      const entry = (await approvals(env, account)).find((r) => r.backendId === id)!;
      await control.approval(account, entry); return json(entry, 201);
    }
    if (path === "/v1/keys/wraps" && request.method === "POST") {
      requireApproved(); const body = await jsonInput(request);
      const target = identifier(body.backendId), publicKey = body.publicKey as string; bridgeBytes(publicKey, BRIDGE_XWING_PUBLIC_KEY_BYTES);
      const signingPublicKey = body.signingPublicKey as string; bridgeBytes(signingPublicKey, BRIDGE_ML_DSA_PUBLIC_KEY_BYTES);
      const code = await bridgeApprovalCode({ accountId: account, backendId: target, publicKey, signingPublicKey });
      if (body.code !== code) throw new HttpError(400, "The approval codes do not match");
      validateBridgeDeviceWrap(body.wrap);
      const requestId = textField(body.requestId, "request id");
      const pendingRequest = await db.prepare(`SELECT 1 FROM bridge_backends b JOIN bridge_approvals a ON a.account_id=b.account_id AND a.backend_id=b.backend_id
        WHERE b.account_id=? AND b.backend_id=? AND b.public_key=? AND b.signing_public_key=? AND b.status='pending'
        AND a.request_id=? AND a.public_key=b.public_key AND a.signing_public_key=b.signing_public_key AND a.status='pending' AND a.expires_at>?`)
        .bind(account, target, publicKey, signingPublicKey, requestId, Date.now()).first();
      if (!pendingRequest) throw new HttpError(409, "Approval expired, changed or was already completed");
      // The log decides membership. A retry after a lost response may omit the entry it already appended.
      const member = { backendId: target, publicKey, signingPublicKey };
      if (body.entry !== undefined) await appendMembership(control, account, membershipEntry(body.entry, account, (entry) =>
        entry.kind === "add" && entry.body.via === "approval" && sameMember(entry.body.member, member) && signedBy(entry, backend)));
      if (!sameMember(currentMember(await control.membership.state(account), target), member)) throw new HttpError(409, "Add this backend to the account membership first");
      const result = await db.batch([
        db.prepare(`INSERT OR IGNORE INTO bridge_key_wraps(account_id,backend_id,wrap) SELECT b.account_id,b.backend_id,? FROM bridge_backends b
          JOIN bridge_approvals a ON a.account_id=b.account_id AND a.backend_id=b.backend_id
          WHERE b.account_id=? AND b.backend_id=? AND b.public_key=? AND b.signing_public_key=? AND b.status='pending'
          AND a.request_id=? AND a.public_key=b.public_key AND a.signing_public_key=b.signing_public_key
          AND a.status='pending' AND a.expires_at>? AND ${approvedSql}`)
          .bind(JSON.stringify(body.wrap), account, target, publicKey, signingPublicKey, requestId, Date.now(), ...approvalArgs(backend)),
        db.prepare(`UPDATE bridge_backends SET status='approved' WHERE account_id=? AND backend_id=? AND public_key=? AND signing_public_key=? AND status='pending'
          AND EXISTS(SELECT 1 FROM bridge_key_wraps WHERE account_id=? AND backend_id=?)`).bind(account, target, publicKey, signingPublicKey, account, target),
        db.prepare("UPDATE bridge_approvals SET status='approved' WHERE account_id=? AND backend_id=? AND request_id=? AND EXISTS(SELECT 1 FROM bridge_backends WHERE account_id=? AND backend_id=? AND status='approved')")
          .bind(account, target, requestId, account, target),
      ]);
      if (!result[0].meta.changes) throw new HttpError(409, "Approval expired, changed or was already completed");
      return json({ ok: true });
    }
    if (path.startsWith("/v1/approvals/") && request.method === "DELETE") {
      requireApproved(); const requestId = textField(decodeURIComponent(path.slice("/v1/approvals/".length)), "request id");
      const result = await db.prepare(`UPDATE bridge_approvals SET status='rejected' WHERE account_id=? AND request_id=? AND status='pending' AND ${approvedSql}`)
        .bind(account, requestId, ...approvalArgs(backend)).run();
      if (!result.meta.changes) throw new HttpError(404, "Approval unavailable"); return json({ ok: true });
    }
    if (path === "/v1/keys/recovery" && request.method === "GET") {
      const state = await control.membership.state(account);
      if (state?.recoveryWrap) return json({ recoverySigningPublicKey: state.recoverySigningPublicKey, recovery: state.recoveryWrap });
      const row = await db.prepare("SELECT recovery_public_key,recovery_wrap FROM bridge_accounts WHERE account_id=?").bind(account).first<{ recovery_public_key: string; recovery_wrap: string }>();
      if (!row) throw new HttpError(404, "Account keys are not initialized");
      return json({ recoverySigningPublicKey: row.recovery_public_key, recovery: JSON.parse(row.recovery_wrap) });
    }
    if (path === "/v1/keys/recovery" && request.method === "PUT") {
      // The new code's authority, root wrap and all current-device grants commit together.
      requireApproved(); const body = await jsonInput(request, 512 * 1024);
      const entry = membershipEntry(body.entry, account, (candidate) => candidate.kind === "recovery" && signedBy(candidate, backend));
      if (entry.kind !== "recovery") throw new HttpError(400, "Invalid membership entry");
      await appendMembership(control, account, entry);
      return json({ ok: true });
    }
    if (path === "/v1/keys/recovery/unlock" && request.method === "POST") {
      // The proof is an addition of exactly this registration, signed by the account's recovery authority.
      if (ready) throw new HttpError(409, "Backend is already approved");
      await rateLimit(env, `recover:${account}:${id}`, 10);
      const body = await jsonInput(request); validateBridgeDeviceWrap(body.wrap);
      const member = registeredMember(backend);
      // A retry after a lost response finds the backend already admitted and sends no entry.
      if (body.entry !== undefined) await appendMembership(control, account, membershipEntry(body.entry, account, (entry) =>
        entry.kind === "add" && entry.body.via === "recovery" && entry.signer.kind === "recovery" && sameMember(entry.body.member, member)));
      if (!sameMember(currentMember(await control.membership.state(account), id), member)) throw new HttpError(409, "Recovery did not admit this backend");
      const result = await db.batch([
        db.prepare(`INSERT OR IGNORE INTO bridge_key_wraps(account_id,backend_id,wrap) SELECT account_id,backend_id,? FROM bridge_backends
          WHERE account_id=? AND backend_id=? AND token_hash=? AND status='pending'`)
          .bind(JSON.stringify(body.wrap), account, id, backend.token_hash),
        db.prepare(`UPDATE bridge_backends SET status='approved' WHERE account_id=? AND backend_id=? AND token_hash=?
          AND EXISTS(SELECT 1 FROM bridge_key_wraps WHERE account_id=? AND backend_id=?)`).bind(account, id, backend.token_hash, account, id),
        db.prepare("UPDATE bridge_approvals SET status='approved' WHERE account_id=? AND backend_id=? AND EXISTS(SELECT 1 FROM bridge_backends WHERE account_id=? AND backend_id=? AND status='approved')")
          .bind(account, id, account, id),
      ]);
      if (!result[0].meta.changes) throw new HttpError(409, "Recovery was already completed"); return json({ ok: true });
    }
    if (path === "/v1/backends/refresh" && request.method === "POST") {
      requireApproved();
      const { nextTokenHash: hash } = await jsonInput(request);
      if (typeof hash !== "string" || !/^[a-f0-9]{64}$/.test(hash)) throw new HttpError(400, "Provide a SHA-256 successor token hash");
      // A saved proposal can authenticate itself if its predecessor expired
      // during an outage, or a previous first use already committed it.
      // This acknowledges the existing expiry; it never extends that token.
      if (hash === backend.token_hash) return json({ nextTokenHash: hash, expiresAt: backend.token_expires_at });
      const now = Date.now();
      const next = await db.prepare(`UPDATE bridge_backends SET next_token_hash=?,next_token_expires_at=CASE WHEN next_token_expires_at>? THEN next_token_expires_at ELSE ? END
        WHERE account_id=? AND backend_id=? AND token_hash=? AND status='approved' AND token_expires_at>?
        AND (next_token_hash IS NULL OR next_token_hash=?) RETURNING next_token_expires_at`)
        .bind(hash, now, now + ttl, account, id, backend.token_hash, now, hash).first<{ next_token_expires_at: number }>();
      if (!next) {
        if (!await backendStillApproved(env, account, id, backend.token_hash)) throw new HttpError(401, "Backend access changed");
        throw new HttpError(409, "Bridge token renewal conflict; another successor is already pending");
      }
      // The client generated and saved the token before proposing this hash.
      // A holder of the predecessor cannot retrieve it from the hub.
      return json({ nextTokenHash: hash, expiresAt: next.next_token_expires_at });
    }
    return json({ error: "Not found" }, 404);
  } catch (error) {
    if (!(error instanceof HttpError)) reportBridgeFailure(env, "identity", 400);
    return json({ error: error instanceof HttpError ? error.message : "Invalid identity or key request" }, error instanceof HttpError ? error.status : 400);
  }
}
