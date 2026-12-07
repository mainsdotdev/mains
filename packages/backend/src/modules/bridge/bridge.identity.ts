import { BridgeAuthCancelledError, createBridgeAuthLifecycle } from "./bridge.auth-lifecycle";
import { createBridgeRotation, currentContentKey, sealEpochGrant, type BridgeRotationChange } from "./bridge.epochs";
import { hostname } from "node:os";
import { createHash, randomBytes } from "node:crypto";
import { BRIDGE_XWING_PUBLIC_KEY_BYTES, bridgeApprovalCode, bridgeBase64, bridgeBytes, normalizeBridgeVerificationCode, type BridgeApprovalRequest, type BridgeAuthStatus, type BridgeJoinCode,
  type BridgeRegisteredBackend, type BridgeSignInInput, type BridgeSealedAccountKey, type BridgeAccountKeys } from "@mains/contracts/bridge-auth";
import { bridgeEpochAt, applyBridgeMembershipEntry, bridgeMember, bridgeMembershipEntryHash, currentBridgeMembers, extendBridgeMembership, verifyBridgeMembershipLog, type BridgeMember,
  type BridgeMembershipChange, type BridgeMembershipEntry, type BridgeMembershipHead, type BridgeMembershipSigner, type BridgeMembershipState } from "@mains/contracts/bridge-membership";
import type { SecretStorageAdapter } from "../../runtime/backend-runtime";
import { createBridgeIdentityStorage, createBridgeMembershipStorage, type BridgeSavedIdentity } from "./bridge.identity-storage";
import { bridgeAccountKeyCommitment, bridgeJoinCode, bridgeRecipientPublicKey, generateBridgeAccountKey, generateBridgeDeviceKeyPair, generateBridgeSigningKeyPair,
  openBridgeAccountKey, sealBridgeAccountKey } from "./bridge.keys";
import { generateBridgeRecoveryCode, openBridgeRecovery, sealBridgeRecovery } from "./bridge.recovery";
import { bridgeHttp, bridgeHubUrl, BridgeHttpError, pollBridgeDeviceLogin, startBridgeDeviceLogin, startBridgeLoopback } from "./bridge.login";
import { bridgeMembershipConflict, BridgeMembershipConflictError, createBridgeMembershipView, deviceSigner, fetchBridgeMembership, pullBridgeAccountFence, signBridgeMembershipEntry, verifyBridgeSignature,
  type BridgeMembershipView, type BridgeRemovalFence, type BridgeVerifiedMembership } from "./bridge.membership";
import type { BridgeDevConfig } from "./bridge.config";

const sameMember = (a: BridgeMember | undefined, b: BridgeMember) =>
  !!a && a.backendId === b.backendId && a.publicKey === b.publicKey && a.signingPublicKey === b.signingPublicKey;
/** The hub refused an entry signed on a head that moved; re-sign on the new head. */
const membershipMoved = (failure: unknown) => failure instanceof BridgeHttpError && failure.status === 409 && /membership changed/i.test(failure.message);

type Mine = { accountId: string; initialized: boolean; backend: BridgeRegisteredBackend; wrap: BridgeSealedAccountKey | null; recoveryPublicKey: string | null; approval: { status: string; expires_at: number } | null; tokenRenewal?: string };
export interface BridgeIdentityOptions {
  backendId: string; dataDir: string; storage: SecretStorageAdapter; kind: "electron" | "node";
  openExternal(url: string): Promise<unknown>;
  ready(config: BridgeDevConfig, includeExisting: boolean, firstEnrollment: boolean, accountId: string): Promise<void>;
  changed(): void;
  approval(request: BridgeApprovalRequest): void;
  revoked(): Promise<void>;
  /** Reads the account stream for a removal's fence; defaults to a short-lived connection to the hub. */
  accountFence?(backendId: string): Promise<BridgeRemovalFence>;
}
/** Identity/key state owns no SQLite and has no renderer-facing credential getter. */
export function createBridgeIdentity(options: BridgeIdentityOptions) {
  const vault = createBridgeIdentityStorage(options.dataDir, options.storage);
  const membershipFiles = createBridgeMembershipStorage(options.dataDir);
  const lifecycle = createBridgeAuthLifecycle();
  let saved: BridgeSavedIdentity | null = null, error: string | null = null;
  let hub: string | null = null, label = hostname(), code: string | null = null, recoveryCode: string | null = null;
  /** Verified from a pinned head; never trusted from the hub alone. */
  let membership: BridgeVerifiedMembership | null = null;
  /** The view of the replica started last, which every newer pinned history reaches as well. */
  let replica: BridgeMembershipView | null = null;
  let joinCodes: BridgeJoinCode[] = [];
  let login: BridgeAuthStatus["login"] = null, timer: ReturnType<typeof setTimeout> | undefined, running: Promise<void> | undefined;
  let stopLogin: (() => void) | undefined, deviceCode: string | null = null, interval = 5000;
  let requests: BridgeApprovalRequest[] = [], backends: BridgeRegisteredBackend[] = [];
  const exclusive = lifecycle.run;
  const notified = new Set<string>();
  function cancelLogin() {
    if (timer) clearTimeout(timer); timer = undefined;
    stopLogin?.(); stopLogin = undefined; deviceCode = null; login = null; pendingInput = null;
  }
  const notify = () => { if (!lifecycle.closed) options.changed(); };
  const schedule = (ms = lifecycle.state === "ready" || lifecycle.state === "needs-verification" ? 300_000 : lifecycle.state === "signing-in" ? interval : 5000) => {
    if (timer) clearTimeout(timer); timer = undefined;
    if (lifecycle.closed || lifecycle.leaving || lifecycle.state === "revoked" || !saved && !deviceCode) return;
    timer = setTimeout(() => { timer = undefined; void refresh(); }, ms); timer.unref();
  };
  const persist = (value: BridgeSavedIdentity) => lifecycle.checked(() => vault.write(value));
  async function request<T>(path: string, body?: unknown, method?: string): Promise<T> {
    lifecycle.assert();
    if (!saved) throw new Error("Sign in to Bridge first");
    const identity = saved;
    return lifecycle.checked(() => bridgeHttp<T>(identity.hubUrl, path, identity.token, body, method));
  }
  const self = (): BridgeMember => ({ backendId: options.backendId, publicKey: saved!.publicKey, signingPublicKey: saved!.signingPublicKey });
  function sealForDevice(key: Uint8Array, device: BridgeMember) {
    return sealBridgeAccountKey(key, bridgeBytes(device.publicKey, BRIDGE_XWING_PUBLIC_KEY_BYTES), { accountId: saved!.accountId, backendId: device.backendId });
  }
  function sealForSelf(key: Uint8Array) { return sealForDevice(key, self()); }
  function openMyWrap(wrap: BridgeSealedAccountKey): Uint8Array {
    const seed = bridgeBytes(saved!.privateKey, 32);
    try { return openBridgeAccountKey(wrap, seed, saved!); } finally { seed.fill(0); }
  }
  async function fetchMembership(after: number) {
    lifecycle.assert();
    if (!saved) throw new Error("Sign in to Bridge first");
    const identity = saved;
    return (await lifecycle.checked(() => fetchBridgeMembership(identity.hubUrl, identity.token, after))).entries;
  }
  /** The account's whole log from the hub, verified from genesis; `anchor` must be part of it. */
  async function verifiedRemote(anchor?: BridgeMembershipHead) {
    const entries = await fetchMembership(-1);
    return { state: await verifyBridgeMembershipLog(entries, verifyBridgeSignature, anchor), entries };
  }
  function computeJoinCodes() {
    joinCodes = [];
    if (!saved?.accountKey || !membership) return;
    const key = bridgeBytes(saved.accountKey, 32);
    try {
      for (const member of currentBridgeMembers(membership.state)) {
        const admitted = membership.entries[member.from];
        if (member.backendId === options.backendId || admitted?.kind !== "add" || admitted.body.via !== "approval") continue;
        joinCodes.push({ backendId: member.backendId, label: backends.find((entry) => entry.backendId === member.backendId)?.label ?? member.backendId,
          code: bridgeJoinCode(key, saved.accountId, member.backendId, membership.state.hashes[member.from]) });
      }
    } finally { key.fill(0); }
  }
  /** Persists verified entries first, then advances the pinned head, so the copy is never behind it. The
   * running replica takes it too: the hub must not keep it applying records against a history this backend
   * already verified past, such as before a removal it made or saw. */
  async function pinMembership(next: BridgeMembershipState, entries: BridgeMembershipEntry[]) {
    membership = { state: next, entries };
    await lifecycle.checked(() => membershipFiles.write(saved!.accountId, entries));
    if (saved!.membership?.seq !== next.seq || saved!.membership.hash !== next.head) { saved!.membership = { seq: next.seq, hash: next.head }; await persist(saved!); }
    replica?.adopt(membership);
    computeJoinCodes();
  }
  /** Loads the pinned log (local copy, else the hub), then extends it with the hub's newer entries.
   * Any history that does not contain the pinned head is a membership conflict, never a reset. */
  async function syncMembership(offline = false): Promise<BridgeMembershipState> {
    if (!saved?.membership) throw new Error("Bridge account membership is not pinned on this backend");
    if (!membership) {
      const local = await lifecycle.checked(() => membershipFiles.read(saved!.accountId));
      if (local) try { membership = { state: await verifyBridgeMembershipLog(local, verifyBridgeSignature, saved.membership), entries: local as BridgeMembershipEntry[] }; } catch { membership = null; }
      if (!membership && offline) throw new Error("Bridge account membership is unavailable offline");
      if (!membership) {
        // Only a history that fails verification is a conflict; a refused or failed request stays what it is.
        const entries = await fetchMembership(-1);
        try { membership = { state: await verifyBridgeMembershipLog(entries, verifyBridgeSignature, saved.membership), entries }; }
        catch (failure) { throw bridgeMembershipConflict(failure); }
        await lifecycle.checked(() => membershipFiles.write(saved!.accountId, membership!.entries));
      }
      computeJoinCodes();
    }
    if (offline) return membership.state;
    const more = await fetchMembership(membership.state.seq);
    if (more.length) {
      let next: BridgeMembershipState;
      try { next = await extendBridgeMembership(membership.state, more, verifyBridgeSignature); }
      catch (failure) { throw bridgeMembershipConflict(failure); }
      await pinMembership(next, [...membership.entries, ...more]);
    }
    return membership.state;
  }
  /** Signs `change` on the newest verified head and sends it, re-signing if another change lands first.
   * `read` supplies that head; without a log there is nothing to sign. */
  async function changeMembership(change: (state: BridgeMembershipState) => BridgeMembershipChange | null | Promise<BridgeMembershipChange | null>,
    send: (entry: BridgeMembershipEntry | undefined) => Promise<unknown>, refreshAfter = true, read: () => Promise<BridgeMembershipState | null> = syncMembership) {
    for (let attempt = 0; ; attempt++) {
      const current = await read(), wanted = current && await change(current);
      const secret = bridgeBytes(saved!.signingPrivateKey, 32);
      let entry: BridgeMembershipEntry | undefined;
      try { entry = wanted ? signBridgeMembershipEntry(current!, wanted, deviceSigner(self()), secret) : undefined; } finally { secret.fill(0); }
      try { await send(entry); break; }
      catch (failure) { if (!membershipMoved(failure) || attempt >= 2) throw failure; }
    }
    // A backend that removed itself no longer has access to read the result.
    if (refreshAfter) await syncMembership();
  }
  function accountFence(backendId: string) {
    lifecycle.assert();
    const readFence = options.accountFence;
    if (readFence) return lifecycle.checked(() => readFence(backendId));
    return lifecycle.checked(() => pullBridgeAccountFence(new URL("/v1/log", saved!.hubUrl).toString().replace(/^http/, "ws"), saved!.token, backendId));
  }
  function grantFor(state: BridgeMembershipState, root: Uint8Array, recipient: { backendId: string; publicKey: string }) {
    const epoch = bridgeEpochAt(state);
    if (epoch === 1) return {};
    const seed = bridgeBytes(saved!.privateKey, 32);
    try {
      const key = currentContentKey(state, root, options.backendId, seed);
      try { return { epochShare: sealEpochGrant(key, recipient.publicKey, state.accountId, recipient.backendId, epoch) }; }
      finally { key.fill(0); }
    } finally { seed.fill(0); }
  }
  async function rotationFor(state: BridgeMembershipState, change: BridgeRotationChange) {
    const encoded = saved!.accountKey ?? saved!.pendingAccountKey ?? saved!.pendingBootstrap?.accountKey;
    let root: Uint8Array;
    if (encoded) root = bridgeBytes(encoded, 32);
    else {
      const mine = await request<Mine>("/v1/keys/mine");
      if (!mine.wrap) throw new Error("The device's Bridge account key is unavailable");
      root = openMyWrap(mine.wrap);
    }
    const seed = bridgeBytes(saved!.privateKey, 32);
    try {
      const previous = currentContentKey(state, root, options.backendId, seed);
      try { return createBridgeRotation(state, change, previous); } finally { previous.fill(0); }
    } finally { root.fill(0); seed.fill(0); }
  }
  /** Removes a member with the fence of its account records, read again on every attempt: the hub derives
   * the list from what it stores and refuses a removal whose fence no longer matches it. Keys its
   * registration holds leave with that registration; keys no registration holds any more (it re-enrolled
   * with new ones) leave through the membership route, apart from any newer registration. */
  async function removeMember(backendId: string, refreshAfter = true, via: "registration" | "membership" = "registration", read?: () => Promise<BridgeMembershipState | null>) {
    await changeMembership(async (current) => {
      if (!bridgeMember(current, backendId)) return null;
      return { kind: "remove", body: { backendId, account: (await accountFence(backendId)).account, rotation: await rotationFor(current, { removedBackendId: backendId }) } };
    }, async (entry) => {
      if (via === "membership") { if (entry) await request("/v1/membership", { entry }); }
      else await request(`/v1/backends/${encodeURIComponent(backendId)}`, entry ? { entry } : undefined, "DELETE");
    }, refreshAfter, read);
  }
  /** This backend leaving. Before it pins a head (its join code not yet entered, or its bootstrap reply lost)
   * the log may already admit it, and then only its own signed, fenced removal revokes it. It signs on the
   * hub's current log, verified from the entry that admitted it when it has one; a registration whose keys
   * the log never admitted is revoked by credential alone. */
  function removeSelf() {
    if (saved!.accountKey && saved!.membership) return removeMember(options.backendId, false);
    const anchor = saved!.pendingMembership ?? undefined;
    return removeMember(options.backendId, false, "registration", async () => {
      const entries = await fetchMembership(-1);
      let state: BridgeMembershipState | null = null;
      try { if (entries.length) state = await verifyBridgeMembershipLog(entries, verifyBridgeSignature, anchor); }
      catch (failure) { throw bridgeMembershipConflict(failure); }
      // Keys an earlier registration of this backend left in the log are not this registration's to remove.
      return state && sameMember(bridgeMember(state, options.backendId), self()) ? state : null;
    });
  }
  /** Replication extends its own copy without waiting on this queue; its verified progress is pinned here. */
  async function adoptMembership(next: BridgeVerifiedMembership) {
    if (!saved?.accountKey || !membership || next.state.accountId !== saved.accountId || next.state.seq <= membership.state.seq ||
        next.state.hashes[membership.state.seq] !== membership.state.head) return;
    await pinMembership(next.state, next.entries);
    notify();
  }
  function config(): BridgeDevConfig {
    if (!saved?.accountKey || !membership) throw new Error("Backend approval is required");
    return { url: new URL("/v1/log", saved.hubUrl).toString().replace(/^http/, "ws"), token: saved.token,
      accountKey: bridgeBytes(saved.accountKey, 32), backendId: options.backendId, label: saved.label,
      accountId: saved.accountId, recipientPrivateKey: bridgeBytes(saved.privateKey, 32), signingPrivateKey: bridgeBytes(saved.signingPrivateKey, 32),
      membership: replica = createBridgeMembershipView({ hubUrl: saved.hubUrl, token: async () => api.token(), accountId: saved.accountId,
        accountKeyCommitment: membership.state.accountKeyCommitment, initial: membership,
        extended: (next) => { void exclusive(() => adoptMembership(next)).catch(() => {}); } }) };
  }
  async function renewToken() {
    if (!saved?.accountKey) throw new Error("Backend approval is required");
    if (!saved.pendingToken) {
      const proposed = { ...saved, pendingToken: `b7_${randomBytes(32).toString("hex")}` };
      // Persist before contacting the hub, including before a request whose
      // reply is lost. Retry/restart always proposes the same random token.
      await persist(proposed); saved = proposed;
    }
    const token = saved.pendingToken!, body = { nextTokenHash: createHash("sha256").update(token).digest("hex") };
    let reply: { nextTokenHash: string; expiresAt: number };
    try { reply = await request("/v1/backends/refresh", body); }
    catch (failure) {
      if (!(failure instanceof BridgeHttpError && failure.status === 401)) throw failure;
      // Both credentials are already durable. The proposal may have been
      // accepted before an outage outlasted the predecessor's natural expiry.
      reply = await lifecycle.checked(() => bridgeHttp<{ nextTokenHash: string; expiresAt: number }>(saved!.hubUrl, "/v1/backends/refresh", token, body));
    }
    if (!reply || reply.nextTokenHash !== body.nextTokenHash || !Number.isSafeInteger(reply.expiresAt) || reply.expiresAt <= Date.now()) throw new Error("Invalid Bridge token renewal response");
    const renewed = { ...saved, token, expiresAt: reply.expiresAt, pendingToken: null };
    // Replication only sees the successor after this write succeeds. A failed
    // write retains the saved proposal and retries the acknowledgement.
    await persist(renewed); saved = renewed;
  }
  /** Requires verified membership from a pinned head; the key must match its genesis commitment. */
  async function activate(key: Uint8Array) {
    lifecycle.assert();
    if (!saved) throw new Error("Sign-in was cancelled");
    if (!membership || bridgeAccountKeyCommitment(key) !== membership.state.accountKeyCommitment) throw new Error("The approved account key does not match this account");
    if (!sameMember(bridgeMember(membership.state, options.backendId), self())) throw new Error("This device is no longer a Bridge member");
    if (membership.state.rotations.length) {
      const seed = bridgeBytes(saved.privateKey, 32);
      try { currentContentKey(membership.state, key, options.backendId, seed).fill(0); } finally { seed.fill(0); }
    }
    saved.accountKey = bridgeBase64(key); saved.pendingAccountKey = null; saved.pendingMembership = null; saved.accountInitialized = true;
    await persist(saved); computeJoinCodes();
    if (!lifecycle.activated) {
      const value = config();
      try { await lifecycle.checked(() => options.ready(value, saved!.includeExisting, saved!.activationPending, saved!.accountId)); lifecycle.activate(); saved.includeExisting = true; saved.activationPending = false; await persist(saved); }
      finally { value.accountKey.fill(0); value.signingPrivateKey.fill(0); value.recipientPrivateKey.fill(0); }
    }
    lifecycle.transition("ready"); error = null; login = null; deviceCode = null; stopLogin = undefined; schedule(); notify();
  }
  /** Initializes the account from a proposal saved before it is first sent. A lost reply is then resent
   * unchanged, or found accepted (`accepted`: the hub approved this backend), and never strands the account's
   * only key and recovery code on the hub. */
  async function bootstrap(accepted: boolean) {
    if (!saved!.pendingBootstrap) {
      const key = generateBridgeAccountKey(), code = generateBridgeRecoveryCode(), secret = bridgeBytes(saved!.signingPrivateKey, 32);
      try {
        let entry!: BridgeMembershipEntry;
        const recovery = await sealBridgeRecovery(key, code, async authority => {
          entry = signBridgeMembershipEntry({ accountId: saved!.accountId, seq: -1, head: null }, { kind: "genesis", body: { member: self(),
            recoverySigningPublicKey: authority.signingPublicKey, recoveryPublicKey: authority.publicKey, accountKeyCommitment: bridgeAccountKeyCommitment(key) } }, deviceSigner(self()), secret);
          return { accountId: saved!.accountId, seq: 0, hash: await bridgeMembershipEntryHash(entry) };
        });
        if (lifecycle.closed || lifecycle.leaving) return;
        const proposed = { ...saved!, pendingBootstrap: { accountKey: bridgeBase64(key), recoveryCode: code,
          wrap: sealForSelf(key), recovery: recovery.wrap, entry } };
        // Persist before contacting the hub, including before a request whose reply is lost.
        await persist(proposed); saved = proposed;
      } finally { key.fill(0); secret.fill(0); }
    }
    const proposal = saved!.pendingBootstrap!;
    if (lifecycle.closed || lifecycle.leaving) return;
    // The log must start with exactly the proposed genesis, which only this backend could sign.
    const genesis = await applyBridgeMembershipEntry(null, proposal.entry, verifyBridgeSignature);
    if (!accepted) {
      try { await request("/v1/keys/bootstrap", { wrap: proposal.wrap, recovery: proposal.recovery, entry: proposal.entry }); }
      catch (failure) {
        if (!(failure instanceof BridgeHttpError && failure.status === 409)) throw failure;
        // A retry is refused too once its own earlier attempt has completed in the meantime. Only another
        // backend's genesis rules this proposal out; with its own, it activates once the hub approves it.
        const [first] = await fetchMembership(-1);
        if (first && await bridgeMembershipEntryHash(first as BridgeMembershipEntry) !== genesis.head) {
          const declined = { ...saved!, pendingBootstrap: null }; await persist(declined); saved = declined;
          return;
        }
        if ((await request<Mine>("/v1/keys/mine")).backend.status !== "approved") throw failure;
      }
    }
    const remote = await verifiedRemote({ seq: 0, hash: genesis.head }), key = bridgeBytes(proposal.accountKey, 32);
    try {
      await pinMembership(remote.state, remote.entries);
      recoveryCode = proposal.recoveryCode; saved!.pendingBootstrap = null;
      await activate(key);
    } finally { key.fill(0); }
    // Read devices and requests now rather than at the next scheduled refresh; that refresh retries a failure.
    if (saved?.accountKey) await update().catch(() => {});
  }
  async function update() {
    if (!saved || lifecycle.closed || lifecycle.leaving) return;
    if (saved.pendingToken) await renewToken();
    const mine = await request<Mine>("/v1/keys/mine");
    if (mine.accountId !== saved.accountId || mine.backend.backendId !== options.backendId || mine.backend.publicKey !== saved.publicKey || mine.backend.signingPublicKey !== saved.signingPublicKey) {
      lifecycle.revoke(); joinCodes = [];
      await lifecycle.checked(() => options.revoked());
      throw new Error("Backend identity changed; sign in again");
    }
    if (typeof mine.initialized !== "boolean") throw new Error("Invalid Bridge account initialization state");
    if (mine.initialized && !saved.accountInitialized) { saved.accountInitialized = true; await persist(saved); }
    if (saved.accountKey) {
      // A locally trusted key is never replaced by a hub-provided wrap/verifier.
      if (mine.backend.status !== "approved") throw new Error("Backend approval changed; sign in again");
      const members = await syncMembership();
      if (!sameMember(bridgeMember(members, options.backendId), self())) throw new Error("This backend was removed from the account; sign out and sign in again");
      if (!lifecycle.activated) {
        const key = bridgeBytes(saved.accountKey, 32);
        try { await activate(key); } finally { key.fill(0); }
      } else { lifecycle.transition("ready"); error = null; }
      if (saved.expiresAt - Date.now() < 7 * 24 * 60 * 60 * 1000) {
        // Do not let an older hub issue a different, server-generated token
        // which this client cannot safely acknowledge as its own proposal.
        if (mine.tokenRenewal !== "client-hash-v1") throw new Error("Update the Bridge hub before renewing this device's credential");
        await renewToken();
      }
      const [incoming, devices] = await Promise.all([request<BridgeApprovalRequest[]>("/v1/approvals"), request<BridgeRegisteredBackend[]>("/v1/backends")]);
      const verified = await Promise.all(incoming.map(async (entry) => {
        if (!entry || typeof entry.requestId !== "string" || !entry.requestId || typeof entry.backendId !== "string" || !entry.backendId ||
          !Number.isFinite(Date.parse(entry.expiresAt))) throw new Error("Invalid Bridge approval request");
        // The hub's code is not an authentication source, including for notifications/CLI.
        return { ...entry, code: await bridgeApprovalCode({ ...entry, accountId: saved!.accountId }) };
      }));
      requests = verified.filter((entry) => Date.parse(entry.expiresAt) > Date.now()); backends = devices; computeJoinCodes();
      for (const entry of requests) if (!notified.has(entry.requestId)) { notified.add(entry.requestId); options.approval(entry); }
      return;
    }
    // A proposal whose reply was lost is resent unchanged, or found accepted, before anything else.
    if (saved.pendingBootstrap) { login = null; await bootstrap(mine.backend.status === "approved"); return; }
    if (mine.backend.status === "approved") {
      if (!mine.wrap) throw new Error("Approved account key is unavailable");
      const key = openMyWrap(mine.wrap);
      try {
        // Pin the entry that admitted exactly these keys; the join code from the approver covers it.
        const remote = await verifiedRemote(), admitted = bridgeMember(remote.state, options.backendId);
        if (!sameMember(admitted, self())) throw new Error("The account membership does not include this backend yet");
        if (bridgeAccountKeyCommitment(key) !== remote.state.accountKeyCommitment) throw new Error("The offered account key does not match the account");
        const encoded = bridgeBase64(key), head = { seq: admitted!.from, hash: remote.state.hashes[admitted!.from] };
        if (saved.pendingAccountKey && (saved.pendingAccountKey !== encoded || saved.pendingMembership?.hash !== head.hash))
          throw new Error("Account key or membership changed during verification; disconnect and try again");
        if (!saved.pendingAccountKey) { saved.pendingAccountKey = encoded; saved.pendingMembership = head; await persist(saved); }
        lifecycle.transition("needs-verification"); error = null; login = null; notify();
      } finally { key.fill(0); }
      return;
    }
    // An untrusted status/initialized flag cannot reset an in-progress comparison.
    if (saved.pendingAccountKey) { lifecycle.transition("needs-verification"); return; }
    login = null;
    if (!mine.initialized) {
      if (saved.accountInitialized) throw new Error("Account keys disappeared; use recovery or disconnect instead of creating a new key");
      await bootstrap(false);
      return;
    }
    lifecycle.transition("needs-approval");
    if (!mine.approval) await request("/v1/approvals", {});
    else if (mine.approval.status === "rejected") error = "This backend's approval request was declined";
    else if (mine.approval.expires_at <= Date.now()) error = "Approval expired; request access again";
    notify();
  }
  async function complete(token: string, input: BridgeSignInInput, generation: number) {
    if (!lifecycle.current(generation)) {
      await bridgeHttp(hub!, "/api/auth/sign-out", token, {}).catch(() => {});
      return;
    }
    const pair = generateBridgeDeviceKeyPair(), signing = generateBridgeSigningKeyPair();
    const publicKey = bridgeBase64(pair.publicKey), signingPublicKey = bridgeBase64(signing.publicKey);
    try {
      const registered = await bridgeHttp<{ accountId: string; email: string; token: string; expiresAt: number; backend: BridgeRegisteredBackend }>(hub!, "/v1/backends", token,
        { backendId: options.backendId, publicKey, signingPublicKey, label, platform: process.platform });
      if (generation !== lifecycle.generation || lifecycle.closed) {
        await bridgeHttp(hub!, `/v1/backends/${encodeURIComponent(options.backendId)}`, registered.token, undefined, "DELETE").catch(() => {});
        return;
      }
      try {
        if (registered.backend.backendId !== options.backendId || registered.backend.publicKey !== publicKey || registered.backend.signingPublicKey !== signingPublicKey)
          throw new Error("Registered Bridge device keys changed");
        const candidate: BridgeSavedIdentity = { v: 4, backendId: options.backendId, hubUrl: hub!, label, accountId: registered.accountId, email: registered.email,
          publicKey, privateKey: bridgeBase64(pair.secretKey), signingPublicKey, signingPrivateKey: bridgeBase64(signing.secretKey), token: registered.token, expiresAt: registered.expiresAt,
          accountKey: null, includeExisting: input.includeExisting, activationPending: true };
        await persist(candidate); saved = candidate;
      } catch (failure) {
        // Use the issued device credential and the requested id, never a
        // substituted response id or the browser session, to revoke this attempt.
        await bridgeHttp(hub!, `/v1/backends/${encodeURIComponent(options.backendId)}`, registered.token, undefined, "DELETE").catch(() => {});
        throw failure;
      }
      code = await bridgeApprovalCode(saved); lifecycle.transition("signing-in"); login = null; deviceCode = null;
      await update(); schedule();
    } finally {
      pair.secretKey.fill(0); signing.secretKey.fill(0);
      await bridgeHttp(hub!, "/api/auth/sign-out", token, {}).catch(() => {});
    }
  }
  /** Judges a hub's refusal (401) by the account log, which a registration reads with its own credential even
   * after revocation: only a verified log that removed this backend is "removed", the one verdict that forgets
   * the account key. The whole log is verified from genesis to contain the pinned head, never just entries
   * after a cached copy, so a forged history of any length is a conflict. "refused" means the hub refuses the
   * log too (an expired or replaced credential, or a hostile hub): nothing proves a removal. Otherwise the
   * result is why the log contradicts the refusal. A backend without a pinned key has nothing to protect. */
  async function judgeRefusal(): Promise<"removed" | "refused" | { contested: string }> {
    if (!saved?.accountKey || !saved.membership) return "removed";
    let entries: BridgeMembershipEntry[];
    try { entries = await fetchMembership(-1); }
    catch (failure) {
      if (failure instanceof BridgeHttpError && failure.status === 401) return "refused";
      return { contested: failure instanceof Error ? failure.message : "The Bridge account log is unavailable" };
    }
    let log: BridgeMembershipState;
    try { log = await verifyBridgeMembershipLog(entries, verifyBridgeSignature, saved.membership); }
    catch (failure) { return { contested: bridgeMembershipConflict(failure).message }; }
    // What the log proved is kept, the running replica included: a later, shorter history no longer
    // contains the pinned head, and the replica applies nothing until it has this head's fences.
    if (log.seq > saved.membership.seq) await pinMembership(log, entries);
    return sameMember(bridgeMember(log, options.backendId), self())
      ? { contested: "The Bridge hub refused this backend although the account log still lists it; sync waits until it is admitted again" } : "removed";
  }
  async function refresh(afterCurrent = false): Promise<void> {
    if (lifecycle.closed || lifecycle.leaving) return;
    // A notification received during a stale HTTP snapshot must run once more
    // afterwards, rather than disappear until the five-minute fallback.
    if (running) return afterCurrent ? running.catch(() => {}).then(() => refresh()) : running;
    const generation = lifecycle.generation;
    running = exclusive(async () => {
      try {
        if (saved) await update();
        else if (deviceCode && login) {
          if (Date.parse(login.expiresAt) <= Date.now()) throw new Error("Sign-in expired; try again");
          const token = await pollBridgeDeviceLogin(hub!, deviceCode);
          await complete(token.access_token, pendingInput!, generation);
        }
      } catch (failure) {
        if (generation !== lifecycle.generation || lifecycle.closed) return;
        if (failure instanceof BridgeHttpError && /authorization_pending|slow_down/i.test(failure.code ?? failure.message)) { if (/slow_down/i.test(failure.code ?? failure.message)) interval += 5000; }
        else if (failure instanceof BridgeHttpError && failure.status === 401 && saved) {
          // A refusal the log contradicts is reported like any other failure: nothing is forgotten, the hub
          // refuses records meanwhile, replication halts on a conflict by itself, and the next refresh retries.
          const verdict = await judgeRefusal();
          if (typeof verdict === "object") error = verdict.contested;
          else {
            // Either way this credential is finished; only a verified removal also forgets the account key.
            // A kept key is judged again when the app restarts.
            if (verdict === "removed") { saved.accountKey = null; saved.pendingAccountKey = null; saved.pendingMembership = null; saved.pendingToken = null; saved.pendingRecovery = null; await persist(saved); }
            lifecycle.revoke(); joinCodes = []; await lifecycle.checked(() => options.revoked());
            error = verdict === "removed" ? "Backend access expired or was revoked; sign out and sign in again"
              : "The Bridge hub refused this backend and its account log; the account key is kept. Sign out and sign in again";
          }
        } else { error = failure instanceof Error ? failure.message : "Bridge sign-in failed"; if (!saved) lifecycle.transition("error"); }
      } finally { if (generation === lifecycle.generation && !lifecycle.closed) { notify(); schedule(); } }
    });
    try { await running; }
    catch (failure) { if (!(failure instanceof BridgeAuthCancelledError)) throw failure; }
    finally { running = undefined; }
  }
  let pendingInput: BridgeSignInInput | null = null;
  const api = {
    async start() { return exclusive(async () => {
      saved = await lifecycle.checked(() => vault.read());
      // Earlier device key suites require fresh enrollment.
      if (!saved) { if (vault.superseded) { error = "Bridge was reset in this version of Mains. Sign in again to sync this backend."; notify(); } return; }
      if (saved.backendId !== options.backendId) throw new Error("Bridge identity does not match this backend");
      hub = bridgeHubUrl(saved.hubUrl); label = saved.label; code = await bridgeApprovalCode(saved);
      // A stored key can read the local replica offline once its pinned membership verifies from the
      // local copy; network access is still checked by the hub and stops on a revoked response.
      if (saved.accountKey) {
        try { await syncMembership(true); } catch { membership = null; }
        if (membership) { const key = bridgeBytes(saved.accountKey, 32); try { await activate(key); } finally { key.fill(0); } }
        else lifecycle.transition("signing-in"); // The first update verifies the pinned history from the hub, then activates.
      }
      else if (saved.pendingAccountKey) lifecycle.transition("needs-verification");
      else lifecycle.transition("needs-approval");
      schedule(0); notify();
    }); },
    async signIn(input: BridgeSignInInput) { return exclusive(async () => {
      if (saved) throw new Error("Bridge sign-in is already active");
      if (typeof input.includeExisting !== "boolean") throw new Error("Choose whether to sync existing history");
      if (!await lifecycle.checked(() => options.storage.isEncryptionAvailable())) throw new Error("Secure key storage is unavailable");
      const nextHub = bridgeHubUrl(input.hubUrl), nextLabel = input.label?.trim() || hostname();
      if (nextLabel.length > 128 || [...nextLabel].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)) throw new Error("Backend name is too long or invalid");
      lifecycle.beginLogin(); cancelLogin(); hub = nextHub; label = nextLabel;
      pendingInput = input; error = null; const generation = lifecycle.generation;
      try {
      if (input.flow === "loopback" && options.kind === "electron") {
        const loginHub = hub;
        const listener = await startBridgeLoopback(hub, async (token) => {
          try { await exclusive(() => complete(token, input, generation)); }
          catch (failure) {
            if (failure instanceof BridgeAuthCancelledError) await bridgeHttp(loginHub, "/api/auth/sign-out", token, {}).catch(() => {});
            throw failure;
          }
        }, (failure) => {
          if (!lifecycle.current(generation)) return;
          void exclusive(async () => {
            if (!lifecycle.current(generation)) return;
            error = failure instanceof Error ? failure.message : "Sign-in failed"; lifecycle.transition("error"); notify();
          }).catch(() => {});
        });
        if (!lifecycle.current(generation)) { listener.close(); throw new BridgeAuthCancelledError(); }
        stopLogin = listener.close; login = { url: listener.url, code: null, expiresAt: listener.expiresAt };
        await lifecycle.checked(() => options.openExternal(listener.url));
      } else {
        const auth = await lifecycle.checked(() => startBridgeDeviceLogin(nextHub));
        if (generation !== lifecycle.generation || lifecycle.closed || lifecycle.leaving) throw new Error("Sign-in was cancelled");
        deviceCode = auth.device_code; interval = Math.max(5000, auth.interval * 1000);
        login = { url: auth.verification_uri_complete, code: auth.user_code, expiresAt: new Date(Date.now() + auth.expires_in * 1000).toISOString() };
        schedule(interval);
      }
      notify(); return api.status();
      } catch (failure) {
        if (generation !== lifecycle.generation || lifecycle.closed || lifecycle.leaving) throw failure;
        stopLogin?.(); stopLogin = undefined; lifecycle.transition("error"); error = failure instanceof Error ? failure.message : "Sign-in failed"; notify(); throw failure;
      }
    }); },
    status(): Omit<BridgeAuthStatus, "existing"> {
      // A signed removal takes effect before the hub's registration snapshot
      // catches up. Presence alone never changes an approved device's access.
      const devices = membership ? backends.map((backend) =>
        backend.status === "approved" && !sameMember(bridgeMember(membership!.state, backend.backendId), backend)
          ? { ...backend, status: "revoked" as const }
          : backend) : backends;
      return { state: lifecycle.state, hubUrl: hub, accountId: saved?.accountId ?? null, email: saved?.email ?? null, backendId: options.backendId,
        label, verificationCode: lifecycle.state === "needs-approval" ? code : null,
        joinCodes: lifecycle.canUseCredentials(!!saved?.accountKey) && lifecycle.state === "ready" ? joinCodes : [], login, approvals: requests, backends: devices,
        recoveryCodeAvailable: lifecycle.canUseCredentials(!!saved?.accountKey) && recoveryCode !== null, error };
    },
    token(): string { if (!lifecycle.canUseCredentials(!!saved?.accountKey)) throw new Error("Bridge backend approval is required"); return saved!.token; },
    refresh,
    async requestApproval() { return exclusive(async () => {
      lifecycle.require("requestApproval");
      await request("/v1/approvals", {}); error = null; await update(); notify();
    }); },
    async approve(input: Pick<BridgeApprovalRequest, "requestId" | "backendId" | "publicKey" | "signingPublicKey" | "code">) { return exclusive(async () => {
      lifecycle.require("approve");
      if (!saved?.accountKey) throw new Error("Backend approval is required");
      const pending = requests.find((entry) => entry.requestId === input.requestId);
      const supplied = normalizeBridgeVerificationCode(input.code);
      const expected = await bridgeApprovalCode({ ...input, accountId: saved.accountId });
      if (supplied !== expected) throw new Error("The approval codes do not match");
      if (!pending || pending.backendId !== input.backendId || pending.publicKey !== input.publicKey || pending.signingPublicKey !== input.signingPublicKey || Date.parse(pending.expiresAt) <= Date.now())
        throw new Error("Approval expired or changed; compare the current pending request again");
      const member: BridgeMember = { backendId: pending.backendId, publicKey: pending.publicKey, signingPublicKey: pending.signingPublicKey };
      // A backend that re-enrolled with new keys while its old ones are still admitted replaces them:
      // the old keys are removed with their fence first, which leaves the new registration pending.
      const previous = membership && bridgeMember(membership.state, member.backendId);
      if (previous && !sameMember(previous, member)) await removeMember(member.backendId, true, "membership");
      const key = bridgeBytes(saved.accountKey, 32);
      try {
        // A retry after a lost response finds the addition already in the log and only releases the wrap.
        await changeMembership((current) => sameMember(bridgeMember(current, member.backendId), member) ? null : { kind: "add", body: { member, via: "approval", ...grantFor(current, key, member) } },
          (entry) => request("/v1/keys/wraps", { requestId: pending.requestId, ...member,
            code: expected, wrap: sealForDevice(key, pending), ...(entry ? { entry } : {}) }));
      } finally { key.fill(0); }
      await update(); notify();
    }); },
    /** Confirms the join code shown by the approving device, which binds the offered key to the exact
     * membership entry that admitted this backend. */
    async confirmAccountKey(joinCode: string) { return exclusive(async () => {
      lifecycle.require("verify");
      if (!saved?.pendingAccountKey || !saved.pendingMembership || saved.accountKey) throw new Error("No account key is waiting for verification");
      const supplied = normalizeBridgeVerificationCode(joinCode), key = bridgeBytes(saved.pendingAccountKey, 32);
      try {
        if (supplied !== bridgeJoinCode(key, saved.accountId, options.backendId, saved.pendingMembership.hash)) throw new Error("Join codes do not match; do not enable sync");
        const remote = await verifiedRemote(saved.pendingMembership);
        await pinMembership(remote.state, remote.entries);
        await activate(key);
      } finally { key.fill(0); }
      // Read devices and requests now rather than at the next scheduled refresh; that refresh retries a failure.
      await update().catch(() => {}); notify();
    }); },
    async reject(requestId: string) { return exclusive(async () => { await request(`/v1/approvals/${encodeURIComponent(requestId)}`, undefined, "DELETE"); await update(); notify(); }); },
    async revoke(backendId: string) { return exclusive(async () => {
      const path = `/v1/backends/${encodeURIComponent(backendId)}`, leaving = backendId === options.backendId;
      if (saved?.accountKey && saved.membership) {
        // A registration holding the member's keys leaves with a signed removal. Otherwise the backend
        // re-enrolled with new keys: its old keys leave the log, and its newer registration is revoked by
        // credential, each on its own.
        const member = bridgeMember(await syncMembership(), backendId);
        const registration = (await request<BridgeRegisteredBackend[]>("/v1/backends")).find((entry) => entry.backendId === backendId);
        if (member && registration?.signingPublicKey === member.signingPublicKey) await removeMember(backendId, !leaving);
        else {
          if (member) await removeMember(backendId, true, "membership");
          if (registration && registration.status !== "revoked") await request(path, undefined, "DELETE");
        }
      }
      else if (leaving) await removeSelf();
      else await request(path, undefined, "DELETE");
      if (leaving && saved) { saved.accountKey = null; saved.pendingAccountKey = null; saved.pendingMembership = null; saved.pendingToken = null; saved.pendingRecovery = null; joinCodes = []; await persist(saved); lifecycle.revoke(); await lifecycle.checked(() => options.revoked()); }
      else await update(); notify();
    }); },
    async enterRecoveryCode(value: string) { return exclusive(async () => {
      lifecycle.require("recover");
      if (!saved) throw new Error("Sign in on the new backend first");
      const keys = await request<BridgeAccountKeys>("/v1/keys/recovery"), opened = await openBridgeRecovery(keys.recovery, value);
      try {
        const anchor = keys.recovery.anchor;
        let remote = await verifiedRemote();
        if (bridgeAccountKeyCommitment(opened.accountKey) !== remote.state.accountKeyCommitment) throw new Error("Recovery key does not match the account");
        if (opened.signingPublicKey !== remote.state.recoverySigningPublicKey) throw new Error("This recovery code was replaced; use the account's current recovery code");
        if (anchor.accountId !== saved.accountId || remote.state.hashes[anchor.seq] !== anchor.hash ||
            bridgeBase64(bridgeRecipientPublicKey(opened.recipientSeed)) !== remote.state.recoveryPublicKey) throw new Error("Recovery history does not match the code's pinned membership");
        if (lifecycle.state === "needs-verification" && saved.pendingAccountKey !== bridgeBase64(opened.accountKey)) throw new Error("Recovery key does not match the key offered to this backend");
        if (lifecycle.state === "needs-approval") {
          const authority: BridgeMembershipSigner = { kind: "recovery", signingPublicKey: opened.signingPublicKey };
          for (let attempt = 0; ; attempt++) {
            // A retry after a lost response finds this backend already admitted and only uploads its wrap.
            if (opened.signingPublicKey !== remote.state.recoverySigningPublicKey) throw new Error("This recovery code was replaced");
            const epoch = bridgeEpochAt(remote.state);
            const current = currentContentKey(remote.state, opened.accountKey, "recovery", opened.recipientSeed, true);
            let entry: BridgeMembershipEntry | undefined;
            try {
              if (!sameMember(bridgeMember(remote.state, options.backendId), self())) {
                const grant = epoch > 1 ? { epochShare: sealEpochGrant(current, saved.publicKey, saved.accountId, options.backendId, epoch) } : {};
                entry = signBridgeMembershipEntry(remote.state, { kind: "add", body: { member: self(), via: "recovery", ...grant } }, authority, opened.signingSecret);
              }
            } finally { current.fill(0); }
            try { await request("/v1/keys/recovery/unlock", { wrap: sealForSelf(opened.accountKey), ...(entry ? { entry } : {}) }); break; }
            catch (failure) { if (!membershipMoved(failure) || attempt >= 2) throw failure; }
            remote = await verifiedRemote(anchor);
          }
          remote = await verifiedRemote(anchor);
        }
        if (opened.signingPublicKey !== remote.state.recoverySigningPublicKey) throw new Error("This recovery code was replaced");
        await pinMembership(remote.state, remote.entries);
        // Recovery authenticates the locally decrypted key, never a subsequent hub wrap.
        await activate(opened.accountKey); await update(); notify();
      } finally { opened.accountKey.fill(0); opened.signingSecret.fill(0); opened.recipientSeed.fill(0); }
    }); },
    takeRecoveryCode() { if (!lifecycle.canUseCredentials(!!saved?.accountKey) || lifecycle.state !== "ready") return null; const result = recoveryCode; recoveryCode = null; notify(); return result; },
    /** Replaces the code together with the recovery authority derived from it. */
    async regenerateRecoveryCode() { return exclusive(async () => {
      lifecycle.require("approve");
      if (!saved?.accountKey) throw new Error("Backend approval is required");
      const key = bridgeBytes(saved.accountKey, 32);
      try {
        const current = await syncMembership();
        let proposal = saved.pendingRecovery;
        if (!proposal || (current.recoverySigningPublicKey !== proposal.previousAuthority && current.recoverySigningPublicKey !== proposal.signingPublicKey)) {
          const code = generateBridgeRecoveryCode();
          const sealed = await sealBridgeRecovery(key, code, { accountId: current.accountId, seq: current.seq, hash: current.head });
          proposal = { code, previousAuthority: current.recoverySigningPublicKey, ...sealed };
          const updated = { ...saved, pendingRecovery: proposal };
          await persist(updated); saved = updated;
        }
        const { code, signingPublicKey, publicKey, wrap } = proposal;
        if (current.recoverySigningPublicKey !== signingPublicKey) {
          const previous = proposal.previousAuthority;
          await changeMembership(async state => {
            if (state.recoverySigningPublicKey !== previous) throw new Error("Recovery code changed on another device. Retry to create a new code.");
            return { kind: "recovery", body: { recoverySigningPublicKey: signingPublicKey, recoveryPublicKey: publicKey, recovery: wrap,
              rotation: await rotationFor(state, { recoveryPublicKey: publicKey }) } };
          }, entry => request("/v1/keys/recovery", { entry }, "PUT"));
        }
        const updated = { ...saved, pendingRecovery: null };
        await persist(updated); saved = updated;
        recoveryCode = null; notify(); return code;
      } finally { key.fill(0); }
    }); },
    /** Fence auth before the service pauses replication/preserves local files. */
    prepareSignOut() { lifecycle.fence(); cancelLogin(); },
    async signOut(logout: { skipRevoke?: boolean } = {}) {
      api.prepareSignOut();
      const leaving = lifecycle.leave(async () => {
        try {
          if (!logout.skipRevoke && saved && lifecycle.state !== "revoked" && saved.expiresAt > Date.now()) {
            try { await removeSelf(); }
            catch (failure) { if (!(failure instanceof BridgeHttpError && failure.status === 401 || failure instanceof BridgeMembershipConflictError)) throw failure; }
          }
          await options.revoked(); await vault.remove(); await membershipFiles.remove();
          saved = null; membership = null; joinCodes = []; recoveryCode = null;
          requests = []; backends = []; error = null;
        } catch (failure) {
          error = failure instanceof Error ? failure.message : "Sign-out cleanup failed; retry signing out";
          throw failure;
        } finally { notify(); }
      });
      await leaving; notify();
    },
    async stop() {
      const stopped = lifecycle.stop();
      cancelLogin();
      await stopped; saved = null; membership = null; joinCodes = []; recoveryCode = null;
    },
  };
  return api;
}
export type BridgeIdentityClient = ReturnType<typeof createBridgeIdentity>;
