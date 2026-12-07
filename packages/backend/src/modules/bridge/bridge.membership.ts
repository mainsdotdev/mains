import { createHash } from "node:crypto";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { bridgeSigningPublicKey, signBridgeMessage } from "./bridge.keys";
import { BRIDGE_ML_DSA_PUBLIC_KEY_BYTES, BRIDGE_ML_DSA_SIGNATURE_BYTES } from "@mains/contracts/bridge-auth";
import { bridgeBase64, bridgeBytes } from "@mains/contracts/bridge-auth";
import { BRIDGE_MEMBERSHIP_PAGE, BRIDGE_FENCE_PAGE, bridgeFenceRoot, bridgeMembershipSigningMessage, extendBridgeMembership, validateBridgeFence, verifyBridgeMembershipLog,
  type BridgeAccountFence, type BridgeMember, type BridgeMembershipChange, type BridgeMembershipEntry, type BridgeMembershipSigner, type BridgeMembershipState,
  type BridgeUnsignedMembershipEntry } from "@mains/contracts/bridge-membership";
import type { BridgeLogRecord, BridgeStream } from "@mains/contracts/bridge-protocol";
import { bridgeHttp } from "./bridge.login";
import { createBridgeWebSocketTransport } from "./bridge.websocket";

/** Receipts and removal fences commit to the canonical signature encoding. */
export const bridgeSignatureId = (signature: string) => createHash("sha256").update(signature, "ascii").digest("base64url");

/** ML-DSA-65 verification, matching record signatures. */
export const verifyBridgeSignature = (signingPublicKey: string, message: Uint8Array, signature: string): boolean => {
  try { return ml_dsa65.verify(bridgeBytes(signature, BRIDGE_ML_DSA_SIGNATURE_BYTES), message, bridgeBytes(signingPublicKey, BRIDGE_ML_DSA_PUBLIC_KEY_BYTES)); }
  catch { return false; }
};

/** Signs the next entry on `state` (or genesis when `state` is null). */
export function signBridgeMembershipEntry(state: Pick<BridgeMembershipState, "accountId" | "seq" | "head"> | { accountId: string; seq: -1; head: null },
  change: BridgeMembershipChange, signer: BridgeMembershipSigner, signingPrivateKey: Uint8Array): BridgeMembershipEntry {
  const unsigned = { v: 1 as const, accountId: state.accountId, seq: state.seq + 1, prev: state.head, ...change, signer } as BridgeUnsignedMembershipEntry;
  if (bridgeBase64(bridgeSigningPublicKey(signingPrivateKey)) !== signer.signingPublicKey) throw new Error("Bridge membership signer does not match its key");
  return { ...unsigned, signature: bridgeBase64(signBridgeMessage(bridgeMembershipSigningMessage(unsigned), signingPrivateKey)) } as BridgeMembershipEntry;
}
export const deviceSigner = (member: Pick<BridgeMember, "backendId" | "signingPublicKey">): BridgeMembershipSigner =>
  ({ kind: "device", backendId: member.backendId, signingPublicKey: member.signingPublicKey });


/** The hub's entries after `after`, across pages, unverified until applied to a verified head. `appendedAt`
 * is the hub's time for its newest entry: an unauthenticated hint, used only to schedule heartbeats. */
export async function fetchBridgeMembership(hubUrl: string, token: string, after: number): Promise<{ entries: BridgeMembershipEntry[]; appendedAt: number | null }> {
  const entries: BridgeMembershipEntry[] = [];
  for (let cursor = after; ;) {
    const page = await bridgeHttp<{ entries: BridgeMembershipEntry[]; appendedAt?: unknown }>(hubUrl, `/v1/membership?after=${cursor}`, token);
    if (!Array.isArray(page?.entries) || page.entries.length > BRIDGE_MEMBERSHIP_PAGE) throw new Error("Invalid Bridge membership response");
    entries.push(...page.entries); cursor += page.entries.length;
    if (page.entries.length < BRIDGE_MEMBERSHIP_PAGE) return { entries, appendedAt: Number.isSafeInteger(page.appendedAt) ? page.appendedAt as number : null };
  }
}
/** The hub's history does not contain the one this backend verified. */
export class BridgeMembershipConflictError extends Error {}
/** A verified history is being adopted and its removal fences are not ready yet. Retry locally. */
export class BridgeMembershipNotReadyError extends Error {
  constructor() { super("Bridge account membership is not verified yet; retry after refreshing membership"); }
}
export const bridgeMembershipConflict = (failure: unknown) =>
  new BridgeMembershipConflictError(`Bridge account membership conflict: ${failure instanceof Error ? failure.message : "invalid log"}`);

export interface BridgeRemovalFence { account: BridgeAccountFence; signatures: string[] }
/** Commit to the exact signed publications visible before removal, including lazy run histories.
 * The account stream identifies each run by its permanent root or tombstone. */
export async function collectBridgeAccountFence(pull: (after: number, stream: BridgeStream) => Promise<{ records: BridgeLogRecord[]; next: number; hasMore: boolean }>,
  backendId: string): Promise<BridgeRemovalFence> {
  const signatures = new Set<string>(), runs = new Set<BridgeStream>();
  async function read(stream: BridgeStream) {
    let after = 0;
    for (;;) {
      const page = await pull(after, stream);
      for (const { envelope } of page.records) {
        const { header, auth } = envelope;
        if (header.stream !== stream) throw new Error("Invalid Bridge fence stream");
        if (header.origin === backendId && auth) signatures.add(bridgeSignatureId(auth.signature));
        if (stream === "account" && header.owner === backendId && header.runId) runs.add(`run:${header.runId}`);
      }
      if (!Number.isSafeInteger(page.next) || page.next < after || page.hasMore && page.next === after) throw new Error("Invalid Bridge account read");
      after = page.next;
      if (!page.hasMore) return after;
    }
  }
  const through = await read("account");
  for (const stream of runs) await read(stream);
  const sorted = [...signatures].sort();
  return { signatures: sorted, account: { through, count: sorted.length, root: await bridgeFenceRoot(sorted) } };
}
export async function pullBridgeAccountFence(logUrl: string, token: string, backendId: string): Promise<BridgeRemovalFence> {
  const transport = createBridgeWebSocketTransport({ url: logUrl, token });
  try { return await collectBridgeAccountFence((after, stream) => transport.pull(stream, after, 1000), backendId); }
  finally { transport.close(); }
}
/** The hub's copy of a removal's list, accepted only if it is exactly what the signed entry commits to. */
export async function fetchBridgeFence(hubUrl: string, token: string, seq: number, fence: BridgeAccountFence): Promise<ReadonlySet<string>> {
  const signatures: string[] = [];
  for (let after = -1; ;) {
    const page = await bridgeHttp<{ signatures: string[] }>(hubUrl, `/v1/membership/fence?seq=${seq}&after=${after}`, token);
    if (!Array.isArray(page?.signatures) || page.signatures.length > BRIDGE_FENCE_PAGE) throw new Error("Invalid Bridge removal fence response");
    signatures.push(...page.signatures); after += page.signatures.length;
    if (page.signatures.length < BRIDGE_FENCE_PAGE || signatures.length > fence.count) break;
  }
  try { return new Set(await validateBridgeFence(signatures, fence)); }
  catch (failure) { throw bridgeMembershipConflict(failure); }
}

export interface BridgeVerifiedMembership { state: BridgeMembershipState; entries: BridgeMembershipEntry[] }
/** Replication's view of the verified log. The signing codec reads it synchronously; it advances only by
 * verified extensions of its own head, so the hub can neither rewind nor fork it. */
export interface BridgeMembershipView {
  /** Null until every removal in the state has its fence loaded. */
  current(): BridgeMembershipState | null;
  /** The signatures of the removed writer's account records that the removal at `seq` admits. */
  fence(seq: number): ReadonlySet<string> | undefined;
  /** Pulls and verifies the hub's newer entries and their fences; concurrent callers share one refresh. */
  refresh(): Promise<BridgeMembershipState>;
  /** The hub's time for its newest entry at the last refresh; a hint, never verified. */
  headAppendedAt(): number | null;
  /** Takes a history the caller verified itself, so the hub cannot keep this view behind a removal this
   * backend already knows. A longer history replaces the view's and stays hidden until the next refresh
   * loads its fences; one that does not agree with the view's makes every later refresh a conflict. */
  adopt(membership: BridgeVerifiedMembership): void;
}
export function createBridgeMembershipView(options: {
  hubUrl: string; token: () => Promise<string>; accountId: string; accountKeyCommitment: string;
  /** A history already verified from a pinned head; without one, the hub's log is verified from genesis. */
  initial?: BridgeVerifiedMembership;
  /** Each verified extension, for the caller to persist; never awaited. */
  extended?: (membership: BridgeVerifiedMembership) => void;
}): BridgeMembershipView {
  let verified = options.initial ?? null, loaded = false, running: Promise<BridgeMembershipState> | undefined, appendedAt: number | null = null;
  let conflict: Error | null = null;
  // Keyed by the removal's chain hash, never its position: another branch can hold a different removal, with
  // a different fence, at the same seq (a refresh still loading the hub's while this view adopts its own).
  const fences = new Map<string, ReadonlySet<string>>();
  async function loadFences(membership: BridgeVerifiedMembership, token: string) {
    for (const entry of membership.entries) {
      const id = membership.state.hashes[entry.seq];
      if (entry.kind === "remove" && !fences.has(id)) fences.set(id, await fetchBridgeFence(options.hubUrl, token, entry.seq, entry.body.account));
    }
  }
  async function load(): Promise<BridgeMembershipState> {
    if (conflict) throw conflict;
    const token = await options.token(), base = verified;
    const { entries: more, appendedAt: newest } = await fetchBridgeMembership(options.hubUrl, token, base?.state.seq ?? -1);
    appendedAt = newest;
    if (base && !more.length) {
      if (!loaded) await loadFences(base, token);
      // A history adopted meanwhile is newer than this one: load that instead, or report its conflict.
      if (conflict || verified !== base) return load();
      loaded = true;
      return base.state;
    }
    let state: BridgeMembershipState;
    try {
      state = base ? await extendBridgeMembership(base.state, more, verifyBridgeSignature) : await verifyBridgeMembershipLog(more, verifyBridgeSignature);
      if (state.accountId !== options.accountId || state.accountKeyCommitment !== options.accountKeyCommitment) throw new Error("the log belongs to another account key");
    } catch (failure) { throw bridgeMembershipConflict(failure); }
    const next = { state, entries: [...base?.entries ?? [], ...more] };
    // A removal becomes visible to the codec only together with what it admits.
    await loadFences(next, token);
    if (conflict || verified !== base) return load();
    verified = next; loaded = true;
    options.extended?.(verified);
    return state;
  }
  return {
    current: () => loaded && !conflict ? verified?.state ?? null : null,
    fence: (seq) => { const id = verified?.state.hashes[seq]; return id === undefined ? undefined : fences.get(id); },
    headAppendedAt: () => appendedAt,
    refresh() { return running ??= load().finally(() => { running = undefined; }); },
    adopt(next) {
      if (conflict || next.state.accountId !== options.accountId || next.state.accountKeyCommitment !== options.accountKeyCommitment) return;
      const own = verified?.state;
      if (own && (next.state.seq > own.seq ? next.state.hashes[own.seq] !== own.head : own.hashes[next.state.seq] !== next.state.head)) {
        conflict = bridgeMembershipConflict(new Error("this backend verified a different history")); return;
      }
      if (own && next.state.seq <= own.seq) return;
      verified = next; loaded = false;
    },
  };
}
