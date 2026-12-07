import { xchacha20poly1305 } from "@noble/ciphers/chacha.js";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { randomBytes } from "@noble/hashes/utils.js";
import { ml_kem768_x25519 } from "@noble/post-quantum/hybrid.js";
import { fromBase64Url, toBase64Url, utf8 } from "./bridge.encoding";
import { BRIDGE_XWING_PUBLIC_KEY_BYTES, bridgeBytes, formatBridgeVerificationCode, validateBridgeDeviceWrap,
  type BridgeSealedAccountKey } from "@mains/contracts/bridge-auth";
export type { BridgeSealedAccountKey } from "@mains/contracts/bridge-auth";

const salt = utf8("mains.bridge.v1");
export function requireBridgeKey(key: Uint8Array): void {
  if (!(key instanceof Uint8Array) || key.length !== 32) throw new Error("Bridge keys must contain 32 bytes");
}
export function deriveBridgeSubkey(accountKey: Uint8Array, label: "body" | "record" | "blob-id") {
  requireBridgeKey(accountKey);
  return hkdf(sha256, accountKey, salt, utf8(`mains.bridge.v1/${label}`), 32);
}
export function deriveBridgeKeys(accountKey: Uint8Array) {
  return { bodyKey: deriveBridgeSubkey(accountKey, "body"), recordKey: deriveBridgeSubkey(accountKey, "record"), blobIdKey: deriveBridgeSubkey(accountKey, "blob-id") };
}
export function generateBridgeAccountKey(): Uint8Array { return randomBytes(32); }
/** A separate domain from device codes, recovery signing, record and blob keys. */
export function bridgeAccountFingerprint(accountKey: Uint8Array): string {
  requireBridgeKey(accountKey);
  const bytes = hkdf(sha256, accountKey, utf8("mains.bridge.v2"), utf8("account-verification"), 32);
  try { return formatBridgeVerificationCode(bytes); } finally { bytes.fill(0); }
}
/** Pinned in the membership genesis; replaces the recovery key as the account key's verifier. */
export function bridgeAccountKeyCommitment(accountKey: Uint8Array): string {
  requireBridgeKey(accountKey);
  const bytes = hkdf(sha256, accountKey, utf8("mains.bridge.v3"), utf8("account-commitment"), 32);
  try { return toBase64Url(bytes); } finally { bytes.fill(0); }
}
/** Binds the approval comparison to the membership entry that admitted `backendId`, so the new device
 * pins exactly the history its approver had. Only holders of the account key can derive it. */
export function bridgeJoinCode(accountKey: Uint8Array, accountId: string, backendId: string, admittedBy: string): string {
  requireBridgeKey(accountKey);
  const bytes = hkdf(sha256, accountKey, utf8("mains.bridge.v3"), utf8(JSON.stringify(["join", accountId, backendId, admittedBy])), 32);
  try { return formatBridgeVerificationCode(bytes); } finally { bytes.fill(0); }
}
export function generateBridgeDeviceKeyPair(seed?: Uint8Array) { return ml_kem768_x25519.keygen(seed); }
export const bridgeRecipientPublicKey = (seed: Uint8Array) => ml_kem768_x25519.getPublicKey(seed);
export function bridgeSigningPublicKey(seed: Uint8Array): Uint8Array {
  const pair = ml_dsa65.keygen(seed);
  try { return pair.publicKey; } finally { pair.secretKey.fill(0); }
}
export function generateBridgeSigningKeyPair() {
  const secretKey = randomBytes(32);
  return { secretKey, publicKey: bridgeSigningPublicKey(secretKey) };
}
export function signBridgeMessage(message: Uint8Array, seed: Uint8Array): Uint8Array {
  const { secretKey } = ml_dsa65.keygen(seed);
  try { return ml_dsa65.sign(message, secretKey); } finally { secretKey.fill(0); }
}
export function verifyBridgeDeviceKeyPairs(identity: { publicKey: string; privateKey: string; signingPublicKey: string; signingPrivateKey: string }) {
  const recipient = bridgeBytes(identity.privateKey, 32), signing = bridgeBytes(identity.signingPrivateKey, 32);
  try {
    if (identity.privateKey === identity.signingPrivateKey ||
        toBase64Url(ml_kem768_x25519.getPublicKey(recipient)) !== identity.publicKey ||
        toBase64Url(bridgeSigningPublicKey(signing)) !== identity.signingPublicKey)
      throw new Error("Bridge device key pairs do not match or are reused");
  } finally { recipient.fill(0); signing.fill(0); }
}
type KeyShareContext = { accountId: string; backendId: string; purpose?: string };

function hybridWrapMaterial(shared: Uint8Array, context: KeyShareContext, publicKey: string, encapsulation: string) {
  const aad = utf8(JSON.stringify([2, "mains.bridge.v2/account-key", context.accountId, context.backendId, context.purpose ?? "account-root", publicKey, encapsulation]));
  return { aad, key: hkdf(sha256, shared, utf8("mains.bridge.v2/device-wrap"), aad, 32) };
}

export function sealBridgeAccountKey(accountKey: Uint8Array, recipientKey: Uint8Array, context: KeyShareContext): BridgeSealedAccountKey {
  requireBridgeKey(accountKey);
  const publicKey = toBase64Url(recipientKey);
  const recipient = bridgeBytes(publicKey, BRIDGE_XWING_PUBLIC_KEY_BYTES);
  const nonce = randomBytes(24);
  const { sharedSecret, cipherText } = ml_kem768_x25519.encapsulate(recipient);
  const encapsulation = toBase64Url(cipherText);
  const material = hybridWrapMaterial(sharedSecret, context, publicKey, encapsulation);
  try {
    const payload = xchacha20poly1305(material.key, nonce, material.aad).encrypt(accountKey);
    return { v: 2, encapsulation, nonce: toBase64Url(nonce), payload: toBase64Url(payload) };
  } finally { sharedSecret.fill(0); material.key.fill(0); }
}

export function openBridgeAccountKey(wrap: BridgeSealedAccountKey, seed: Uint8Array, context: KeyShareContext): Uint8Array {
  validateBridgeDeviceWrap(wrap);
  const publicKey = toBase64Url(ml_kem768_x25519.getPublicKey(seed));
  const ciphertext = fromBase64Url(wrap.encapsulation, ml_kem768_x25519.lengths.cipherText);
  const shared = ml_kem768_x25519.decapsulate(ciphertext, seed);
  const material = hybridWrapMaterial(shared, context, publicKey, wrap.encapsulation);
  try {
    return xchacha20poly1305(material.key, bridgeBytes(wrap.nonce, 24), material.aad).decrypt(bridgeBytes(wrap.payload, 48));
  } finally { shared.fill(0); material.key.fill(0); }
}
