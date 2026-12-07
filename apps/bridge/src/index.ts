import { DurableObject, WorkerEntrypoint } from "cloudflare:workers";
import { isBridgeRetiredRunDelete, type BridgeEnvelope, type BridgeRpcRequest, type BridgeRpcResponse, type BridgeServerMessage, type BridgeStream } from "@mains/contracts/bridge-protocol";
import { BRIDGE_MAX_FRAME_BYTES, parseBridgeRpcRequest } from "@mains/contracts/bridge-wire";
import { authenticate, bridgeDevelopmentEnabled, createBridgeSocketAuth, type BridgeIdentity, type DevAuthEnv } from "./auth";
import { handleSignIn } from "./sign-in";
import { handleDevices, revokeRemovedRegistration } from "./devices";
import type { BridgeApprovalRequest } from "@mains/contracts/bridge-auth";
import { BRIDGE_READS_PER_MINUTE, createHubStore } from "./store";
import { handleBlobs, type BlobEnv } from "./blobs";
import { createBlobQuota, BridgeQuotaError, type BlobReservation, type QuotaEnv } from "./quota";
import { createBridgeSubscriptions } from "./subscriptions";
import { listAdminQuotas, type AdminQuotaQuery } from "./admin-quota";
import { signedInUser } from "./identity";
import { bridgeBlobEpoch, type BridgeBlobIdentity } from "@mains/contracts/bridge-blobs";
import { observeBridgeRequest, reportBridgeFailure } from "./observability";
import { createHubBackup } from "./hub-backup";
import { hubMaintenanceDeadline } from "./hub-maintenance-lifecycle";
import { createBridgeLimits } from "./limits";
import { createSqlUsage, type SqlUsageEnv } from "./sql-usage";
import { reportWriteBudget, subscriptionWriteBudgetPeriod, type WriteBudgetPeriod } from "./write-budget";
import { verifyBridgePublication } from "./signatures";
import { createHubMembership, type MembershipAppend } from "./membership";
import { bridgeBetaEmail } from "./beta-admin";
import { BridgeMailLimitError, deliverBridgeMail } from "./auth-mail";
import { bridgeEpochAt, bridgeMember, bridgeOwnerRetiredAt, bridgeWriterKeyAt, validateBridgeFence, validateBridgeMembershipEntry } from "@mains/contracts/bridge-membership";
import { bridgeStorageInventory } from "./storage-inventory";

interface Env extends DevAuthEnv, BlobEnv, QuotaEnv, SqlUsageEnv { ACCOUNT_HUB: DurableObjectNamespace<AccountHub> }
interface Session extends BridgeIdentity { streams: BridgeStream[]; subscriptionId?: string }
const storageManagementEnabled = (env: Env) => env.BRIDGE_ENV === "production" || env.BRIDGE_ENV === "staging" || bridgeDevelopmentEnabled(env);
/** How soon the hub checks that D1 caught up with a removal, and retries while D1 is unavailable. */
const REVOCATION_CHECK_MS = 5_000, REVOCATION_RETRY_MS = 60_000;
export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    return observeBridgeRequest(env, () => handleRequest(request, env));
  },
};
async function handleRequest(request: Request, env: Env): Promise<Response> {
    const rotated = async (account: string, backend: string, oldHash: string) => {
      await env.ACCOUNT_HUB.get(env.ACCOUNT_HUB.idFromName(account)).revoke(backend, oldHash);
    };
    const url = new URL(request.url);
    if (url.pathname === "/health" && request.method === "GET") return Response.json({ ok: true, protocol: 1 });
    if (url.pathname === "/v1/subscription") {
      if (request.method !== "GET") return new Response("Method not allowed", { status: 405, headers: { Allow: "GET" } });
      const identity = await authenticate(request, env, rotated);
      const accountId = identity?.accountId ?? (env.AUTH_DB && request.headers.has("Cookie") ? (await signedInUser(env, request))?.id : null);
      if (!accountId) return new Response("Unauthorized", { status: 401 });
      try { return Response.json(await env.ACCOUNT_HUB.get(env.ACCOUNT_HUB.idFromName(accountId)).getSubscription(accountId), { headers: { "Cache-Control": "no-store" } }); }
      catch { reportBridgeFailure(env, "subscription"); return new Response("Bridge subscription status is unavailable", { status: 503 }); }
    }
    if (env.AUTH_DB && (url.pathname.startsWith("/api/auth/") || ["/sign-in", "/reset-password", "/device", "/authorize", "/v1/beta/activate"].includes(url.pathname) || url.pathname.startsWith("/v1/auth/"))) {
      const response = await handleSignIn(request, env, async (accountId) => {
        await env.ACCOUNT_HUB.get(env.ACCOUNT_HUB.idFromName(accountId)).subscriptionChanged(accountId);
      }); if (response) return response;
    }
    if ((url.pathname === "/v1/membership" || url.pathname === "/v1/membership/fence") && !env.AUTH_DB && bridgeDevelopmentEnabled(env)) {
      // Development tokens have no D1 registration: entries are appended directly, under the same signed rules.
      const identity = await authenticate(request, env);
      if (!identity) return new Response("Unauthorized", { status: 401 });
      const hub = env.ACCOUNT_HUB.get(env.ACCOUNT_HUB.idFromName(identity.accountId));
      if (url.pathname === "/v1/membership/fence") {
        const seq = Number(url.searchParams.get("seq")), after = Number(url.searchParams.get("after") ?? -1);
        if (request.method !== "GET" || !Number.isSafeInteger(seq) || seq < 1 || !Number.isSafeInteger(after) || after < -1) return Response.json({ error: "Invalid fence cursor" }, { status: 400 });
        return Response.json({ signatures: await hub.membershipFence(seq, after) }, { headers: { "Cache-Control": "no-store" } });
      }
      if (request.method === "GET") {
        const after = Number(url.searchParams.get("after") ?? -1);
        if (!Number.isSafeInteger(after) || after < -1) return Response.json({ error: "Invalid membership cursor" }, { status: 400 });
        return Response.json(await hub.membershipPull(after), { headers: { "Cache-Control": "no-store" } });
      }
      if (request.method !== "POST") return new Response("Method not allowed", { status: 405, headers: { Allow: "GET, POST" } });
      const body = await request.json().catch(() => null) as { entry?: { accountId?: unknown } } | null;
      if (body?.entry?.accountId !== identity.accountId) return Response.json({ error: "Membership entry belongs to another account" }, { status: 400 });
      const result = await hub.membershipAppend(body.entry);
      return Response.json(result, { status: result.status === "invalid" ? 403 : result.status === "conflict" ? 409 : 200 });
    }
    if (url.pathname.startsWith("/v1/backends") || url.pathname.startsWith("/v1/keys/") || url.pathname.startsWith("/v1/approvals") || url.pathname.startsWith("/v1/membership"))
      return handleDevices(request, env, {
        rotated,
        async approval(account, entry) { await env.ACCOUNT_HUB.get(env.ACCOUNT_HUB.idFromName(account)).notifyApproval(entry); },
        async revoked(account, backend) { await env.ACCOUNT_HUB.get(env.ACCOUNT_HUB.idFromName(account)).revoke(backend); },
        membership: {
          pull: (account, after) => env.ACCOUNT_HUB.get(env.ACCOUNT_HUB.idFromName(account)).membershipPull(after),
          state: (account) => env.ACCOUNT_HUB.get(env.ACCOUNT_HUB.idFromName(account)).membershipState(),
          append: (account, entry) => env.ACCOUNT_HUB.get(env.ACCOUNT_HUB.idFromName(account)).membershipAppend(entry),
          fence: (account, seq, after) => env.ACCOUNT_HUB.get(env.ACCOUNT_HUB.idFromName(account)).membershipFence(seq, after),
        },
      });
    if (url.pathname.startsWith("/v1/blobs/")) return handleBlobs(request, env, {
      rotated,
      reserve: (identity, entries, expires) => env.ACCOUNT_HUB.get(env.ACCOUNT_HUB.idFromName(identity.accountId)).reserveBlobs(identity, entries, expires),
      put: (identity, key, expires, bytes) => env.ACCOUNT_HUB.get(env.ACCOUNT_HUB.idFromName(identity.accountId)).putBlob(identity, key, expires, bytes),
      read: (identity, blobs, expires) => env.ACCOUNT_HUB.get(env.ACCOUNT_HUB.idFromName(identity.accountId)).protectBlobReads(identity, blobs, expires),
      admits: (identity) => env.ACCOUNT_HUB.get(env.ACCOUNT_HUB.idFromName(identity.accountId)).admits(identity),
    });
    if (url.pathname === "/v1/quota" && request.method === "GET") {
      const identity = await authenticate(request, env, rotated);
      if (!identity) return new Response("Unauthorized", { status: 401 });
      return Response.json(await env.ACCOUNT_HUB.get(env.ACCOUNT_HUB.idFromName(identity.accountId)).getQuota(identity), { headers: { "Cache-Control": "no-store" } });
    }
    if (url.pathname === "/v1/storage" && request.method === "GET" && storageManagementEnabled(env)) {
      const identity = await authenticate(request, env, rotated);
      if (!identity) return new Response("Unauthorized", { status: 401 });
      const result = await env.ACCOUNT_HUB.get(env.ACCOUNT_HUB.idFromName(identity.accountId)).storageInventory(identity);
      return Response.json(result.value, { status: result.status, headers: { "Cache-Control": "no-store" } });
    }
    if (url.pathname !== "/v1/log") return new Response("Not found", { status: 404 });
    // This development auth is deliberately unavailable without explicit local configuration.
    const identity = await authenticate(request, env, rotated);
    if (!identity) return new Response("Unauthorized", { status: 401 });
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") return new Response("WebSocket required", { status: 426 });
    const headers = new Headers(request.headers);
    headers.set("X-Bridge-Identity", JSON.stringify(identity));
    return env.ACCOUNT_HUB.get(env.ACCOUNT_HUB.idFromName(identity.accountId)).fetch(new Request(request, { headers }));
}

/** Available only through an authenticated Cloudflare service binding. The
 * public fetch handler has no operations route or data-restore endpoint. */
export class BridgeOperations extends WorkerEntrypoint<Env> {
  private async account(accountId: string) {
    if (typeof accountId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(accountId)) throw new Error("Invalid backup account");
    if (!this.env.AUTH_DB || !await this.env.AUTH_DB.prepare("SELECT 1 FROM bridge_accounts WHERE account_id=?").bind(accountId).first()) throw new Error("Unknown backup account");
    return this.env.ACCOUNT_HUB.get(this.env.ACCOUNT_HUB.idFromName(accountId));
  }
  async snapshotBegin(accountId: string) { return (await this.account(accountId)).snapshotBegin(); }
  async snapshotPage(accountId: string, token: string, table: string, after: number) { return (await this.account(accountId)).snapshotPage(token, table, after); }
  async snapshotValid(accountId: string, token: string) { return (await this.account(accountId)).snapshotValid(token); }
  async accounts(after = "") {
    if (typeof after !== "string" || after.length > 128) throw new Error("Invalid backup cursor");
    if (!this.env.AUTH_DB) throw new Error("Authentication database is not configured");
    const result = await this.env.AUTH_DB.prepare("SELECT account_id FROM bridge_accounts WHERE account_id>? ORDER BY account_id LIMIT 100").bind(after).all<{ account_id: string }>();
    return result.results.map((row) => row.account_id);
  }
  /** The invitation email, once per invitation unless `resend`; the operator's beta CLI calls this after
   * writing the invitation, so the mail provider's key never leaves the Worker. */
  async sendBetaInvite(email: string, resend = false): Promise<{ sent: boolean; reason?: "not-invited" | "already-sent" | "skipped" | "daily-limit" }> {
    if (typeof email !== "string" || typeof resend !== "boolean") throw new Error("Invalid invitation");
    if (!this.env.AUTH_DB) throw new Error("Authentication database is not configured");
    const address = bridgeBetaEmail(email);
    const invite = await this.env.AUTH_DB.prepare("SELECT status,mailed_at FROM bridge_beta_invites WHERE email=?").bind(address).first<{ status: string; mailed_at: number | null }>();
    if (invite?.status !== "invited") return { sent: false, reason: "not-invited" };
    if (invite.mailed_at !== null && !resend) return { sent: false, reason: "already-sent" };
    try { if (await deliverBridgeMail(this.env, { kind: "beta-invite", to: address }) === "skipped") return { sent: false, reason: "skipped" }; }
    catch (error) { if (error instanceof BridgeMailLimitError) return { sent: false, reason: "daily-limit" }; throw error; }
    await this.env.AUTH_DB.prepare("UPDATE bridge_beta_invites SET mailed_at=? WHERE email=?").bind(Date.now(), address).run();
    return { sent: true };
  }
  async checkpoint(accountId: string) {
    if (typeof accountId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(accountId)) throw new Error("Invalid backup account");
    if (!this.env.AUTH_DB || !await this.env.AUTH_DB.prepare("SELECT 1 FROM bridge_accounts WHERE account_id=?").bind(accountId).first()) throw new Error("Unknown backup account");
    const id = this.env.ACCOUNT_HUB.idFromName(accountId);
    const value = await this.env.ACCOUNT_HUB.get(id).recoveryCheckpoint();
    return { ...value, objectId: id.toString() };
  }
}

/** Named, private binding for the quota dashboard. */
export class BridgeQuotaAdmin extends WorkerEntrypoint<Env> {
  list(query: AdminQuotaQuery) {
    if (!this.env.AUTH_DB) throw new Error("Authentication database is not configured");
    return listAdminQuotas(this.env.AUTH_DB, query, accountId =>
      this.env.ACCOUNT_HUB.get(this.env.ACCOUNT_HUB.idFromName(accountId)).getAdminQuota(accountId));
  }
}

/** Cloudflare requires a class at this runtime boundary; storage/domain helpers remain functions. */
export class AccountHub extends DurableObject<Env> {
  private store: ReturnType<typeof createHubStore>;
  private quota: ReturnType<typeof createBlobQuota>;
  private subscriptions: ReturnType<typeof createBridgeSubscriptions>;
  private backup: ReturnType<typeof createHubBackup>;
  private membership: ReturnType<typeof createHubMembership>;
  private socketAuth: ReturnType<typeof createBridgeSocketAuth>;
  private usage: ReturnType<typeof createSqlUsage>;
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.usage = createSqlUsage(ctx.storage, env, ctx.id.toString());
    const domain = this.usage.run("initialize", () => {
      const store = createHubStore(this.usage.storage), subscriptions = createBridgeSubscriptions(env);
      const limits = createBridgeLimits(env, { onCache: (hit) => this.usage.limitsCache(hit) });
      return { store, subscriptions, quota: createBlobQuota(this.usage.storage, env, store.recordBytes, subscriptions, limits, store.retainedBlobBytes),
        backup: createHubBackup(this.usage.storage), membership: createHubMembership(this.usage.storage) };
    });
    this.store = domain.store; this.subscriptions = domain.subscriptions; this.quota = domain.quota; this.backup = domain.backup; this.membership = domain.membership;
    this.socketAuth = createBridgeSocketAuth(env);
  }
  private async replayHorizon() {
    // Pushes without a log never get here: boundToMembership already refused them.
    const state = await this.membershipState();
    return state ? { horizon: Math.max(this.membership.horizon(), state.rotations.at(-1)?.seq ?? 0), head: { seq: state.seq, hash: state.head } } : undefined;
  }
  membershipPull(after: number) {
    if (!Number.isSafeInteger(after) || after < -1) throw new Error("Invalid membership cursor");
    return this.usage.run("membership", () => this.membership.pull(after));
  }
  membershipState() { return this.usage.run("membership", () => this.membership.state()); }
  /** Only a current member's key reads, uploads or connects. D1 approval alone is not enough: a removal
   * lands in the log first, and its D1 revocation can be interrupted. */
  private async admitted(identity: BridgeIdentity) {
    const state = await this.membership.state();
    return !!state && bridgeMember(state, identity.backendId)?.signingPublicKey === identity.signingPublicKey;
  }
  /** The same check for blob capabilities, which are used outside the hub. */
  admits(identity: BridgeIdentity) { return this.usage.run("membership", () => this.admitted(identity)); }
  private async requireCurrentBlobEpoch(keys: string[]) {
    const state = await this.membership.state();
    if (!state) throw new BridgeQuotaError(403, "Backend access revoked");
    const epoch = bridgeEpochAt(state);
    if (keys.some(key => bridgeBlobEpoch(key.split("/")[1]) !== epoch))
      throw new BridgeQuotaError(409, "Bridge file key changed; refresh membership and retry");
  }
  /** Only a current member publishes, and each record binds a head of this log at which the session's key
   * was its backend's (MEMBERSHIP.md §5). A removal therefore fences everything after it. */
  private async boundToMembership(session: Session, records: BridgeEnvelope[]) {
    const state = await this.membershipState();
    return !!state && await this.admitted(session) &&
      records.every(({ auth }) => !!auth && state.hashes[auth.membership.seq] === auth.membership.hash && bridgeEpochAt(state, auth.membership.seq) === auth.epoch &&
        bridgeWriterKeyAt(state, session.backendId, session.signingPublicKey, auth.membership.seq));
  }
  /** Serialized with publications. Expected refusals return a status and never reset the object. */
  membershipFence(seq: number, after: number): string[] {
    if (!Number.isSafeInteger(seq) || seq < 1 || !Number.isSafeInteger(after) || after < -1) throw new Error("Invalid fence cursor");
    return this.usage.run("membership", () => this.membership.fence(seq, after));
  }
  membershipAppend(entry: unknown): Promise<MembershipAppend> {
    return this.usage.run("membership", () => this.ctx.blockConcurrencyWhile(async () => {
      try { validateBridgeMembershipEntry(entry); }
      catch (error) { return { status: "invalid" as const, error: error instanceof Error ? error.message : "Invalid Bridge membership entry" }; }
      // A removal's fence must be exactly the writer's account records stored here, so nobody uploads the
      // list. Anything published or compacted after the remover's read makes it read again and sign on the
      // new head, so no device applies a record the fence refuses.
      let fence: string[] | undefined;
      if (entry.kind === "remove") {
        fence = [...new Set(this.store.accountSignatures(entry.body.backendId))].sort();
        try { await validateBridgeFence(fence, entry.body.account); }
        catch {
          const state = await this.membership.state();
          return { status: "conflict" as const, head: state ? { seq: state.seq, hash: state.head } : null };
        }
      }
      const result = await this.membership.append(entry, fence);
      if (result.status === "appended") {
        if (entry.kind === "remove") { await this.closeRemoved(); await this.schedule(Date.now() + REVOCATION_CHECK_MS); }
        this.broadcast({ type: "membership", seq: result.head.seq }); await this.schedule(this.membership.nextHorizonAt());
      }
      return result;
    }));
  }
  snapshotBegin() { return this.usage.run("snapshot", () => this.backup.begin()); }
  snapshotPage(token: string, table: string, after: number) { return this.usage.run("snapshot", () => this.backup.page(token, table, after)); }
  snapshotValid(token: string) { return this.usage.run("snapshot", () => this.backup.valid(token)); }
  async getSubscription(accountId: string) { return this.subscriptions.status(accountId); }
  /** Internal RPC seam for a future billing event consumer; no HTTP mutation route. */
  async subscriptionChanged(accountId: string) { this.subscriptions.invalidate(accountId); this.quota.invalidateLimits(accountId); }
  async recoveryCheckpoint() {
    return this.usage.run("checkpoint", () => this.ctx.blockConcurrencyWhile(async () => ({ bookmark: await this.ctx.storage.getCurrentBookmark(), capturedAt: new Date().toISOString() })));
  }
  getAdminQuota(accountId: string) {
    return this.usage.run("quota", () => this.ctx.blockConcurrencyWhile(() => this.quota.readStatus(accountId)));
  }
  async getQuota(identity: BridgeIdentity) {
    return this.usage.run("quota", () => this.ctx.blockConcurrencyWhile(async () => {
      const quota = await this.quota.status(identity.accountId);
      // Also arms collection for inventories imported from pre-GC stores that
      // have no new writes (and therefore no existing maintenance alarm).
      const deadlines = [this.store.nextExpiry(), this.quota.nextExpiry()].filter((value): value is number => value !== null);
      await this.schedule(hubMaintenanceDeadline(deadlines));
      return storageManagementEnabled(this.env) ? { ...quota, storageManagement: true } : quota;
    }));
  }
  storageInventory(identity: BridgeIdentity) {
    return this.usage.run("quota", () => this.ctx.blockConcurrencyWhile(async () => {
      const state = storageManagementEnabled(this.env) ? await this.membership.state() : null;
      if (!state || bridgeMember(state, identity.backendId)?.signingPublicKey !== identity.signingPublicKey)
        return { status: 403, value: { error: "Bridge account access was revoked" } };
      if (!this.store.takeWrite(`${identity.backendId}:storage`, 20))
        return { status: 429, value: { error: "Refresh storage again in a minute" } };
      const inventory = bridgeStorageInventory(this.usage.storage.sql);
      return { status: 200, value: { ...inventory, items: inventory.items.map(item => item.ownerBackendId ?
        { ...item, ownerRetired: bridgeOwnerRetiredAt(state, item.ownerBackendId, state.seq) } : item) } };
    }));
  }
  async reserveBlobs(identity: BridgeIdentity, entries: BlobReservation[], expires: number) {
    return this.usage.run("reserve", () => this.ctx.blockConcurrencyWhile(async () => {
      try {
        if (!await this.admitted(identity)) return { status: 401, error: "Backend access expired or was revoked" };
        if (!(await this.subscriptions.status(identity.accountId)).subscription.canUpload) return { status: 403, error: "Bridge subscription required; local changes remain queued" };
        await this.requireCurrentBlobEpoch(entries.map(entry => entry.key));
        const limit = (await this.quota.status(identity.accountId)).writesPerMinute;
        if (!this.store.takeWrite(identity.backendId, limit)) return { status: 429, error: "Bridge write rate limit reached" };
        await this.quota.reserve(identity, entries, expires);
        await this.schedule(this.quota.nextExpiry());
        return { status: 200, error: null };
      } catch (error) { if (error instanceof BridgeQuotaError) return { status: error.status, error: error.message }; throw error; }
    }));
  }
  async putBlob(identity: BridgeIdentity, key: string, expires: number, bytes: Uint8Array) {
    const task = this.usage.run("put", async () => {
      // Expected admission/authorization failures must not reset the object.
      const gate = async <T>(work: () => Promise<T>): Promise<T> => {
        const result = await this.ctx.blockConcurrencyWhile(async () => {
          try { return { value: await work() }; } catch (error) { return { error }; }
        });
        if ("error" in result) throw result.error;
        return result.value;
      };
      if (!await this.admitted(identity)) return { status: 403, error: "Backend access revoked" };
      try { await this.quota.put(identity, key, expires, bytes, gate, () => this.requireCurrentBlobEpoch([key])); return { status: 204, error: null }; }
      catch (error) { if (error instanceof BridgeQuotaError) return { status: error.status, error: error.message }; throw error; }
      finally { await gate(async () => this.schedule(this.quota.nextExpiry())); }
    });
    // A caller disconnect must not abandon a dispatched R2 write or its
    // receipt. A full object reset is handled by the durable upload intent.
    this.ctx.waitUntil(task.catch(() => {}));
    return task;
  }
  async protectBlobReads(identity: BridgeIdentity, blobs: BridgeBlobIdentity[], expires: number) {
    return this.usage.run("protectRead", () => this.ctx.blockConcurrencyWhile(async () => {
      try {
        if (!await this.admitted(identity)) return { status: 401, error: "Backend access expired or was revoked" };
        // Backend ids never contain ':', so this bucket cannot collide with the write ones.
        if (!this.store.takeWrite(`${identity.backendId}:read`, BRIDGE_READS_PER_MINUTE)) return { status: 429, error: "Bridge download rate limit reached" };
        await this.quota.protectReads(identity, blobs, expires); return { status: 200, error: null };
      }
      catch (error) { if (error instanceof BridgeQuotaError) return { status: error.status, error: error.message }; throw error; }
    }));
  }
  async fetch(request: Request): Promise<Response> {
    return this.usage.run("connect", async () => {
      const identity = JSON.parse(request.headers.get("X-Bridge-Identity")!) as BridgeIdentity;
      if (!await this.admitted(identity)) return new Response("Backend access expired or was revoked", { status: 401 });
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);
      this.ctx.acceptWebSocket(server);
      server.serializeAttachment({ ...identity, streams: [] } satisfies Session);
      this.store.seen(identity.backendId);
      for (const entry of this.store.presence()) this.send(server, { type: "presence", backendId: entry.backend_id,
        online: this.sockets().some((socket) => this.session(socket).backendId === entry.backend_id), lastSeen: new Date(entry.last_seen).toISOString(),
        ...(entry.label ? { label: entry.label } : {}), ...(entry.platform ? { platform: entry.platform } : {}) });
      this.broadcast({ type: "presence", backendId: identity.backendId, online: true, lastSeen: new Date().toISOString() });
      return new Response(null, { status: 101, webSocket: client });
    });
  }
  async webSocketMessage(socket: WebSocket, data: string | ArrayBuffer): Promise<void> {
    try { await this.receiveMessage(socket, data); }
    catch { reportBridgeFailure(this.env, "websocket"); socket.close(1011, "Bridge is temporarily unavailable"); }
  }
  private async receiveMessage(socket: WebSocket, data: string | ArrayBuffer): Promise<void> {
    const session = this.session(socket);
    if (socket.readyState !== WebSocket.OPEN) return;
    if (!await this.socketAuth.active(session) || !await this.admitted(session)) { socket.close(1008, "Backend access expired or was revoked"); return; }
    if (socket.readyState !== WebSocket.OPEN) return;
    if (typeof data !== "string" || data.length > BRIDGE_MAX_FRAME_BYTES) { socket.close(1009, "Invalid message size"); return; }
    let request: BridgeRpcRequest;
    try { request = parseBridgeRpcRequest(data); }
    catch { socket.close(1008, "Invalid Bridge request"); return; }
    const { message, requestId } = request;
    if (message.type === "push" && !await verifyBridgePublication(session, message.records)) {
      this.send(socket, { requestId, error: { code: "invalidSignature", message: "Bridge device signature is invalid" } }); return;
    }
    if (message.type === "push" && !await this.boundToMembership(session, message.records)) {
      this.send(socket, { requestId, error: { code: "invalidMembership", message: "Bridge records must bind this account's membership" } }); return;
    }
    // Maintenance runs on its own alarms; only local development and tests run it on demand.
    if (message.type === "compact" && !bridgeDevelopmentEnabled(this.env)) {
      this.send(socket, { requestId, error: { code: "forbidden", message: "Bridge compaction runs on its own schedule" } }); return;
    }
    try {
      await this.usage.run(message.type, async () => {
        let response: BridgeServerMessage;
        switch (message.type) {
          case "hello":
            this.store.identify(session.backendId, message.label, message.platform);
            this.broadcast({ type: "presence", backendId: session.backendId, online: true, lastSeen: new Date().toISOString(), label: message.label.trim(), platform: message.platform });
            response = { type: "identified", backendId: session.backendId }; break;
          case "push": {
            let period: WriteBudgetPeriod | undefined;
            const publication = await this.ctx.blockConcurrencyWhile(async () => {
              try {
                if (socket.readyState !== WebSocket.OPEN || !await this.socketAuth.active(session) || !await this.admitted(session)) return null;
                const replay = await this.replayHorizon();
                if (message.records.every((record) => record.header.op === "delete")) {
                  const state = storageManagementEnabled(this.env) && message.records.some(record => isBridgeRetiredRunDelete(record.header))
                    ? await this.membership.state() : null;
                  const allowed = state && bridgeMember(state, session.backendId)?.signingPublicKey === session.signingPublicKey;
                  return this.store.push(session.backendId, message.stream, message.records, undefined, replay,
                    allowed ? ({ header, auth }) => !!auth && bridgeOwnerRetiredAt(state, header.owner!, state.seq) &&
                      bridgeOwnerRetiredAt(state, header.owner!, auth.membership.seq) : undefined);
                }
                const quota = await this.quota.status(session.accountId);
                period = subscriptionWriteBudgetPeriod(quota.subscription);
                return this.store.push(session.backendId, message.stream, message.records, { ...quota, blobBytes: quota.blobBytes + quota.reservedBytes, canUpload: quota.subscription!.canUpload,
                  hasBlobs: (blobs) => this.quota.hasBlobs(blobs), periodStart: period.start }, replay);
              } catch { return null; } // A lookup failure denies publication without resetting every socket in the DO.
            });
            if (!publication) throw new Error("Bridge publication unavailable");
            const { results, changed, periodRecords } = publication;
            if (period && periodRecords) reportWriteBudget(this.env, this.ctx.id.toString(), period, periodRecords.before, periodRecords.after);
            response = { type: "ack", stream: message.stream, results };
            if (changed.length) {
              this.broadcast({ type: "changed", stream: message.stream }, message.stream, socket);
              await this.schedule(Date.now() + 60_000);
            }
            break;
          }
          case "pull": response = { type: "records", stream: message.stream, ...this.store.pull(message.stream, message.after, message.limit) }; break;
          case "subscribe":
            session.streams = [...new Set(message.streams)]; this.saveSubscriptions(socket, session);
            response = { type: "subscribed", streams: session.streams }; break;
          case "compact": await this.maintain(); response = { type: "compacted" }; break;
        }
        this.send(socket, { requestId, message: response });
      });
    } catch {
      reportBridgeFailure(this.env, "rpc");
      this.send(socket, { requestId, error: { code: "storageError", message: "Bridge hub could not commit this request" } });
    }
  }
  webSocketClose(socket: WebSocket, code: number, reason: string): void {
    this.usage.run("disconnect", () => {
      const session = this.session(socket);
      if (session.subscriptionId) this.usage.storage.sql.exec("DELETE FROM socket_subscriptions WHERE id=?", session.subscriptionId);
      try { socket.close(code, reason); } catch { /* Already closed. */ }
      this.store.seen(session.backendId);
      this.broadcast({ type: "presence", backendId: session.backendId,
        online: this.sockets().some((other) => other !== socket && this.session(other).backendId === session.backendId), lastSeen: new Date().toISOString() });
    });
  }
  webSocketError(socket: WebSocket): void { this.webSocketClose(socket, 1011, "Connection error"); }
  async alarm(): Promise<void> {
    return this.usage.run("compact", async () => {
      try { await this.maintain(); }
      catch { reportBridgeFailure(this.env, "maintenance"); throw new Error("Bridge maintenance failed"); }
    });
  }
  private async maintain() {
    const revoked = await this.finishRevocations();
    await this.ctx.blockConcurrencyWhile(async () => {
      const { hasMore } = this.store.compact();
      await this.quota.collect();
      const receipts = this.store.compactReceipts(this.membership.horizon());
      const deadlines = [this.store.nextExpiry(), this.quota.nextExpiry(), this.membership.nextHorizonAt()].filter((value): value is number => value !== null);
      if (!revoked) deadlines.push(Date.now() + REVOCATION_RETRY_MS);
      await this.schedule(hubMaintenanceDeadline(deadlines, hasMore || receipts.hasMore));
    });
  }
  private async schedule(at: number | null) {
    at = hubMaintenanceDeadline([at]);
    if (at === null) return;
    const alarm = await this.ctx.storage.getAlarm();
    if (alarm === null || alarm > at) await this.ctx.storage.setAlarm(at);
  }
  async notifyApproval(request: BridgeApprovalRequest): Promise<void> { this.broadcast({ type: "approval", ...request }); }
  /** Revokes in D1, from the log, each registration whose keys a removal took out. The removing request
   * does this right after the entry lands; this finishes one interrupted in between. Returns false while
   * D1 is unavailable, so maintenance tries again. */
  private async finishRevocations(): Promise<boolean> {
    const pending = this.membership.revocations();
    if (!pending.length) return true;
    const state = await this.membership.state(), db = this.env.AUTH_DB;
    try {
      for (const key of pending) {
        if (db && state) await revokeRemovedRegistration(db, state.accountId, key.backendId, key.signingPublicKey);
        this.membership.revocationFinished(key);
      }
      return true;
    } catch { reportBridgeFailure(this.env, "maintenance"); return false; }
  }
  /** Closes every session whose key the log no longer admits, before anything else reaches it. */
  private async closeRemoved() {
    for (const socket of this.sockets()) if (!await this.admitted(this.session(socket))) socket.close(1008, "Backend access revoked");
  }
  async revoke(backendId: string, credentialHash?: string): Promise<void> {
    this.socketAuth.invalidate(backendId, credentialHash);
    for (const socket of this.sockets()) {
      const session = this.session(socket);
      if (session.backendId === backendId && (!credentialHash || session.credentialHash === credentialHash)) socket.close(1008, "Backend access revoked");
    }
  }
  private saveSubscriptions(socket: WebSocket, session: Session) {
    const streams = JSON.stringify(session.streams);
    // Keep the ML-DSA identity and subscriptions within the 16 KiB hibernation attachment limit.
    if (streams.length > 8 * 1024) {
      const id = session.subscriptionId ?? crypto.randomUUID();
      this.usage.storage.sql.exec("CREATE TABLE IF NOT EXISTS socket_subscriptions(id TEXT PRIMARY KEY,streams TEXT NOT NULL)");
      this.usage.storage.sql.exec("INSERT OR REPLACE INTO socket_subscriptions VALUES(?,?)", id, streams);
      socket.serializeAttachment({ ...session, streams: [], subscriptionId: id });
    } else {
      if (session.subscriptionId) this.usage.storage.sql.exec("DELETE FROM socket_subscriptions WHERE id=?", session.subscriptionId);
      delete session.subscriptionId;
      socket.serializeAttachment(session);
    }
  }
  private session(socket: WebSocket): Session {
    const session = socket.deserializeAttachment() as Session;
    if (session.subscriptionId) {
      const row = this.usage.storage.sql.exec<{ streams: string }>("SELECT streams FROM socket_subscriptions WHERE id=?", session.subscriptionId).toArray()[0];
      session.streams = row ? JSON.parse(row.streams) : [];
    }
    return session;
  }
  private sockets() { return this.ctx.getWebSockets().filter((socket) => socket.readyState === WebSocket.OPEN); }
  private broadcast(message: BridgeServerMessage, stream?: BridgeStream, except?: WebSocket) {
    for (const socket of this.sockets()) if (socket !== except && (!stream || this.session(socket).streams.includes(stream))) this.send(socket, message);
  }
  private send(socket: WebSocket, value: BridgeServerMessage | BridgeRpcResponse) {
    try { socket.send(JSON.stringify(value)); } catch { /* A disconnected client will pull from its durable cursor. */ }
  }
}
