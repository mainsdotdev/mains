import { xchacha20poly1305 } from "@noble/ciphers/chacha.js";
import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { randomBytes } from "@noble/hashes/utils.js";
import { BRIDGE_XWING_PUBLIC_KEY_BYTES, bridgeBase64, bridgeBytes } from "@mains/contracts/bridge-auth";
import { bridgeEpochAt, bridgeMember, currentBridgeMembers, type BridgeMembershipState, type BridgeRotation } from "@mains/contracts/bridge-membership";
import { utf8 } from "./bridge.encoding";
import { bridgeAccountKeyCommitment, bridgeRecipientPublicKey, openBridgeAccountKey, sealBridgeAccountKey } from "./bridge.keys";

const domain = utf8("mains.bridge.pq/epochs");
const commitment = (key: Uint8Array) => bridgeBase64(hkdf(sha256, key, domain, utf8("commitment"), 32));
const purpose = (epoch: number, recovery: boolean) => JSON.stringify([recovery ? "recovery" : "device", "content", epoch]);

export function sealEpochGrant(key: Uint8Array, publicKey: string, accountId: string, backendId: string, epoch: number, recovery = false) {
  return sealBridgeAccountKey(key, bridgeBytes(publicKey, BRIDGE_XWING_PUBLIC_KEY_BYTES), { accountId, backendId, purpose: purpose(epoch, recovery) });
}

/** Only the successor opens its predecessor. A retired member cannot derive the next key. */
function historyCipher(key: Uint8Array, accountId: string, parent: string, epoch: number, nonce: Uint8Array) {
  const aad = utf8(JSON.stringify(["mains.bridge.pq/history", accountId, parent, epoch]));
  const wrappingKey = hkdf(sha256, key, domain, aad, 32);
  return { cipher: xchacha20poly1305(wrappingKey, nonce, aad), wrappingKey };
}

export type BridgeRotationChange = { removedBackendId: string } | { recoveryPublicKey: string };
export function createBridgeRotation(state: BridgeMembershipState, change: BridgeRotationChange, previousKey: Uint8Array): BridgeRotation {
  const epoch = bridgeEpochAt(state) + 1, next = randomBytes(32), nonce = randomBytes(24);
  const { cipher, wrappingKey } = historyCipher(next, state.accountId, state.head, epoch, nonce);
  try {
    const devices = currentBridgeMembers(state).filter(member => !("removedBackendId" in change) || member.backendId !== change.removedBackendId)
      .sort((a, b) => a.backendId === b.backendId ? 0 : a.backendId < b.backendId ? -1 : 1)
      .map(member => ({ backendId: member.backendId, wrap: sealEpochGrant(next, member.publicKey, state.accountId, member.backendId, epoch) }));
    return { epoch, commitment: commitment(next), previous: { nonce: bridgeBase64(nonce), payload: bridgeBase64(cipher.encrypt(previousKey)) }, devices,
      recovery: sealEpochGrant(next, "recoveryPublicKey" in change ? change.recoveryPublicKey : state.recoveryPublicKey, state.accountId, "recovery", epoch, true) };
  } finally { next.fill(0); wrappingKey.fill(0); }
}

export function currentContentKey(state: BridgeMembershipState, root: Uint8Array, backendId: string, seed: Uint8Array, recovery = false): Uint8Array {
  if (bridgeAccountKeyCommitment(root) !== state.accountKeyCommitment) throw new Error("Bridge content belongs to another account");
  const latest = state.rotations.at(-1);
  if (!latest) return Uint8Array.from(root);
  const member = bridgeMember(state, backendId);
  const publicKey = recovery ? state.recoveryPublicKey : member?.publicKey;
  if (!publicKey || bridgeBase64(bridgeRecipientPublicKey(seed)) !== publicKey) throw new Error("Re-enroll this device to access the current Bridge epoch");
  let grant;
  if (recovery) grant = latest.recovery;
  else if (member && member.from > latest.seq) grant = member.epochShare;
  else grant = latest.devices.find(device => device.backendId === backendId)?.wrap;
  if (!grant) throw new Error("This device has no current Bridge epoch grant");
  const key = openBridgeAccountKey(grant, seed, { accountId: state.accountId, backendId, purpose: purpose(latest.epoch, recovery) });
  if (commitment(key) !== latest.commitment) { key.fill(0); throw new Error("Bridge epoch commitment mismatch"); }
  return key;
}

export type BridgeEpochKeys = ReturnType<typeof createBridgeEpochKeys>;
export function createBridgeEpochKeys(rootKey: Uint8Array, backendId: string, recipientSeed: Uint8Array, membership: () => BridgeMembershipState | null) {
  const root = Uint8Array.from(rootKey), seed = Uint8Array.from(recipientSeed), history = new Map<number, Uint8Array>();
  let head: string | undefined;
  const clear = () => { for (const key of history.values()) key.fill(0); history.clear(); };
  const verified = () => {
    const state = membership();
    if (!state) throw new Error("Bridge membership must be verified before using its content keys");
    return state;
  };
  return {
    current: () => bridgeEpochAt(verified()),
    key(epoch: number): Uint8Array {
      if (epoch === 1) return root;
      const state = verified(), latest = state.rotations.at(-1);
      if (!latest || epoch < 2 || epoch > latest.epoch) throw new Error("Bridge content key is unavailable");
      if (head !== state.hashes[latest.seq]) {
        clear(); head = undefined;
        history.set(latest.epoch, currentContentKey(state, root, backendId, seed));
        head = state.hashes[latest.seq];
      }
      if (history.has(epoch)) return history.get(epoch)!;
      for (let n = latest.epoch; n > epoch; n--) {
        if (history.has(n - 1)) continue;
        // The first rotation is epoch 2. Each link authenticates its predecessor and the parent head.
        const rotation = state.rotations[n - 2];
        const { cipher, wrappingKey } = historyCipher(history.get(n)!, state.accountId, state.hashes[rotation.seq - 1], n, bridgeBytes(rotation.previous.nonce, 24));
        try {
          const previous = cipher.decrypt(bridgeBytes(rotation.previous.payload, 48));
          if (commitment(previous) !== state.rotations[n - 3].commitment) { previous.fill(0); throw new Error("Bridge history key mismatch"); }
          history.set(n - 1, previous);
        } finally { wrappingKey.fill(0); }
      }
      return history.get(epoch)!;
    },
    destroy() { clear(); root.fill(0); seed.fill(0); },
  };
}
