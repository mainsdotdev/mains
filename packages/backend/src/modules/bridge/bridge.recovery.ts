import { xchacha20poly1305 } from "@noble/ciphers/chacha.js";
import { argon2idAsync } from "@noble/hashes/argon2.js";
import { bridgeRecipientPublicKey, bridgeSigningPublicKey } from "./bridge.keys";
import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { randomBytes } from "@noble/hashes/utils.js";
import { BRIDGE_RECOVERY_ALPHABET, bridgeBase64, bridgeBytes, validateBridgeRecoveryWrap, type BridgeRecoveryAnchor, type BridgeRecoveryWrap } from "@mains/contracts/bridge-auth";
import { requireBridgeKey } from "./bridge.keys";

const utf8 = (value: string) => new TextEncoder().encode(value);
// Thirteen groups of four base32 symbols supply 260 random bits to the 256-bit KDF.
const recoveryCodeLength = 52;
function recoveryAad(kdf: BridgeRecoveryWrap["kdf"], anchor: BridgeRecoveryAnchor) {
  return utf8(JSON.stringify([2, "mains.bridge.pq/recovery", anchor.accountId, anchor.seq, anchor.hash, kdf.name, kdf.memoryKiB, kdf.iterations, kdf.parallelism, kdf.salt]));
}
function normalize(code: string) {
  if (typeof code !== "string") throw new Error("Enter your recovery code");
  const normalized = code.toUpperCase().replace(/[\s-]/g, "");
  if (normalized.length !== recoveryCodeLength || [...normalized].some((c) => !BRIDGE_RECOVERY_ALPHABET.includes(c))) throw new Error("Invalid recovery code");
  return utf8(normalized);
}
export function generateBridgeRecoveryCode(): string {
  const bytes = randomBytes(recoveryCodeLength);
  return Array.from(bytes, (b) => BRIDGE_RECOVERY_ALPHABET[b & 31]).join("").match(/.{4}/g)!.join("-");
}
/** One Argon2id run yields independent wrapping, signing and recipient keys. The authority comes
 * from the code alone, so a device that holds only the account key cannot sign as recovery. */
async function recoveryMaterial(code: string, salt: Uint8Array) {
  const password = normalize(code);
  let stretched: Uint8Array | undefined;
  try {
    stretched = await argon2idAsync(password, salt, { m: 65536, t: 3, p: 1, dkLen: 32, asyncTick: 10 });
    return { wrapKey: hkdf(sha256, stretched, utf8("mains.bridge.v3"), utf8("recovery-wrap"), 32),
      recipientSeed: hkdf(sha256, stretched, utf8("mains.bridge.pq"), utf8("recovery-recipient"), 32),
      signingSecret: hkdf(sha256, stretched, utf8("mains.bridge.v3"), utf8("recovery-signing"), 32) };
  } finally { password.fill(0); stretched?.fill(0); }
}
export interface BridgeSealedRecovery { wrap: BridgeRecoveryWrap; signingPublicKey: string; publicKey: string }
export async function sealBridgeRecovery(accountKey: Uint8Array, code: string,
  pin: BridgeRecoveryAnchor | ((authority: Omit<BridgeSealedRecovery, "wrap">) => Promise<BridgeRecoveryAnchor>)): Promise<BridgeSealedRecovery> {
  requireBridgeKey(accountKey);
  const salt = randomBytes(16), nonce = randomBytes(24), { wrapKey, signingSecret, recipientSeed } = await recoveryMaterial(code, salt);
  const kdf = { name: "argon2id" as const, memoryKiB: 65536 as const, iterations: 3 as const, parallelism: 1 as const, salt: bridgeBase64(salt) };
  try {
    const authority = { publicKey: bridgeBase64(bridgeRecipientPublicKey(recipientSeed)), signingPublicKey: bridgeBase64(bridgeSigningPublicKey(signingSecret)) };
    const anchor = typeof pin === "function" ? await pin(authority) : pin;
    return { ...authority, wrap: { v: 2, kdf, anchor, nonce: bridgeBase64(nonce),
      payload: bridgeBase64(xchacha20poly1305(wrapKey, nonce, recoveryAad(kdf, anchor)).encrypt(accountKey)) } };
  } finally { wrapKey.fill(0); signingSecret.fill(0); recipientSeed.fill(0); }
}
/** The caller zeroes the account key and both private seeds. */
export async function openBridgeRecovery(wrap: BridgeRecoveryWrap, code: string): Promise<{ accountKey: Uint8Array; signingSecret: Uint8Array; recipientSeed: Uint8Array; signingPublicKey: string }> {
  validateBridgeRecoveryWrap(wrap);
  const { wrapKey, signingSecret, recipientSeed } = await recoveryMaterial(code, bridgeBytes(wrap.kdf.salt, 16));
  try {
    const accountKey = xchacha20poly1305(wrapKey, bridgeBytes(wrap.nonce, 24), recoveryAad(wrap.kdf, wrap.anchor)).decrypt(bridgeBytes(wrap.payload, 48));
    return { accountKey, signingSecret, recipientSeed, signingPublicKey: bridgeBase64(bridgeSigningPublicKey(signingSecret)) };
  } catch { signingSecret.fill(0); recipientSeed.fill(0); throw new Error("Recovery code does not match this account"); }
  finally { wrapKey.fill(0); }
}
