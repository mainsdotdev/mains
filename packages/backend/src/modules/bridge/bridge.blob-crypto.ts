import { xchacha20poly1305 } from "@noble/ciphers/chacha.js";
import { hkdf } from "@noble/hashes/hkdf.js";
import { hmac } from "@noble/hashes/hmac.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { concatBytes, randomBytes } from "@noble/hashes/utils.js";
import { BRIDGE_BLOB_CIPHER_OVERHEAD, bridgeBlobChunkCount, bridgeBlobChunkSize, bridgeBlobEpoch, validateBridgeBlobIdentity, type BridgeBlobIdentity } from "@mains/contracts/bridge-blobs";
import type { BridgeEpochKeys } from "./bridge.epochs";
import { deriveBridgeSubkey, requireBridgeKey } from "./bridge.keys";
import { toBase64Url, utf8 } from "./bridge.encoding";

export function createBridgeBlobCrypto(accountKey: Uint8Array, epochs?: BridgeEpochKeys) {
  requireBridgeKey(accountKey);
  const account = Uint8Array.from(accountKey), identity = deriveBridgeSubkey(account, "blob-id");
  const aad = (ref: BridgeBlobIdentity, index: number) => utf8(JSON.stringify([1, ref.blobId, ref.size, index, bridgeBlobChunkCount(ref.size)]));
  const epochKey = (epoch: number) => {
    if (epoch === 1) return account;
    if (!epochs || epoch < 1) throw new Error("Unknown Bridge blob epoch");
    return epochs.key(epoch);
  };
  const keyFor = (ref: BridgeBlobIdentity) => hkdf(sha256, epochKey(bridgeBlobEpoch(ref.blobId)), utf8("mains.bridge.v1"), utf8(`mains.bridge.v1/blob:${ref.blobId}`), 32);
  let stopped = false;
  const check = () => { if (stopped) throw new Error("Bridge blob crypto is stopped"); };
  return {
    id(bytes: Uint8Array, existingId?: string): string {
      check();
      const epoch = existingId ? bridgeBlobEpoch(existingId) : epochs?.current() ?? 1;
      const prefix = new Uint8Array(4);
      new DataView(prefix.buffer).setUint32(0, epoch);
      const idKey = epoch === 1 ? identity : deriveBridgeSubkey(epochKey(epoch), "blob-id");
      try { return toBase64Url(concatBytes(prefix, hmac(sha256, idKey, sha256(bytes)))); }
      finally { if (idKey !== identity) idKey.fill(0); }
    },
    seal(ref: BridgeBlobIdentity, index: number, plaintext: Uint8Array): Uint8Array {
      check(); validateBridgeBlobIdentity(ref);
      if (plaintext.length !== bridgeBlobChunkSize(ref.size, index)) throw new Error("Invalid Bridge plaintext chunk length");
      const key = keyFor(ref), nonce = randomBytes(24);
      try { return concatBytes(nonce, xchacha20poly1305(key, nonce, aad(ref, index)).encrypt(plaintext)); }
      finally { key.fill(0); }
    },
    open(ref: BridgeBlobIdentity, index: number, ciphertext: Uint8Array): Uint8Array {
      check(); validateBridgeBlobIdentity(ref);
      if (ciphertext.length !== bridgeBlobChunkSize(ref.size, index) + BRIDGE_BLOB_CIPHER_OVERHEAD) throw new Error("Invalid Bridge ciphertext chunk length");
      const key = keyFor(ref);
      try { return xchacha20poly1305(key, ciphertext.subarray(0, 24), aad(ref, index)).decrypt(ciphertext.subarray(24)); }
      finally { key.fill(0); }
    },
    destroy() { stopped = true; account.fill(0); identity.fill(0); },
  };
}
