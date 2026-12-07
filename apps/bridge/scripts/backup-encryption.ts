import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import { ml_kem768_x25519 as xwing } from "@noble/post-quantum/hybrid.js";
import { OperationsError, sha256, type OperationsTarget } from "./operations-lib";

// Canonical DER for id-XWing (1.3.6.1.4.1.62253.25722), absent parameters.
// The fixed-size SPKI bit string and PKCS#8 seed follow the X-Wing spec §5.8.
const keyFormats = {
  public: { label: "PUBLIC KEY", prefix: Buffer.from("308204d4300d060b2b0601040183e62d81c87a038204c100", "hex"), size: 1216 },
  private: { label: "PRIVATE KEY", prefix: Buffer.from("3034020100300d060b2b0601040183e62d81c87a0420", "hex"), size: 32 },
};
type KeyKind = keyof typeof keyFormats;

function writePem(kind: KeyKind, raw: Uint8Array): string {
  const { label, prefix } = keyFormats[kind];
  const der = Buffer.concat([prefix, raw]);
  try {
    const lines = der.toString("base64").match(/.{1,64}/g)!;
    return [`-----BEGIN ${label}-----`, ...lines, `-----END ${label}-----`, ""].join("\n");
  } finally { der.fill(0); }
}

function readPem(kind: KeyKind, pem: string): Buffer {
  const { label, prefix, size } = keyFormats[kind];
  const lines = pem.trim().split(/\r?\n/);
  const body = lines.slice(1, -1).join("");
  const der = Buffer.from(body, "base64");
  if (lines[0] !== `-----BEGIN ${label}-----` || lines.at(-1) !== `-----END ${label}-----` ||
      der.length !== prefix.length + size || !der.subarray(0, prefix.length).equals(prefix) || der.toString("base64") !== body) {
    der.fill(0);
    throw new OperationsError(`Expected an X-Wing backup ${kind} key`);
  }
  return der.subarray(prefix.length);
}

export function backupKeyPair() {
  const pair = xwing.keygen();
  try { return { publicKey: writePem("public", pair.publicKey), privateKey: writePem("private", pair.secretKey) }; }
  finally { pair.secretKey.fill(0); }
}

export function backupPublicKey(privatePem: string): string {
  const seed = readPem("private", privatePem);
  try { return writePem("public", xwing.getPublicKey(seed)); }
  finally { seed.fill(0); }
}

export function backupRoot(target: OperationsTarget, publicPem: string): string {
  const resources = sha256(JSON.stringify([target.accountId, target.worker, target.databaseId, target.blobs, target.archive]));
  return `v2/${target.environment}/${resources}/${sha256(readPem("public", publicPem))}`;
}

// MBK2 | 1120-byte X-Wing encapsulation | 12-byte nonce | 16-byte GCM tag | ciphertext.
const magic = Buffer.from("MBK2");
const nonceOffset = magic.length + 1120;
const tagOffset = nonceOffset + 12;
const payloadOffset = tagOffset + 16;

export function isBackupEnvelope(bytes: Buffer): boolean {
  return bytes.length >= payloadOffset && bytes.subarray(0, magic.length).equals(magic);
}

function aesKey(sharedSecret: Uint8Array, objectKey: string): Buffer {
  try {
    return Buffer.from(hkdfSync("sha256", sharedSecret, Buffer.from(sha256(objectKey), "hex"), "mains-bridge-backup:v2:X-Wing:AES-256-GCM", 32));
  } finally { sharedSecret.fill(0); }
}

export function seal(bytes: Uint8Array, publicPem: string, objectKey: string): Buffer {
  const { cipherText, sharedSecret } = xwing.encapsulate(readPem("public", publicPem));
  const key = aesKey(sharedSecret, objectKey);
  try {
    const nonce = randomBytes(12);
    const header = Buffer.concat([magic, cipherText, nonce]);
    const cipher = createCipheriv("aes-256-gcm", key, nonce);
    cipher.setAAD(Buffer.concat([header, Buffer.from(objectKey)]));
    const ciphertext = cipher.update(bytes), final = cipher.final();
    return Buffer.concat([header, cipher.getAuthTag(), ciphertext, final]);
  } finally { key.fill(0); }
}

export function unseal(bytes: Uint8Array, privatePem: string, objectKey: string): Buffer {
  const source = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  try {
    if (!isBackupEnvelope(source)) throw new Error();
    const seed = readPem("private", privatePem);
    let shared: Uint8Array;
    try { shared = xwing.decapsulate(source.subarray(magic.length, nonceOffset), seed); }
    finally { seed.fill(0); }
    const key = aesKey(shared, objectKey);
    try {
      const decipher = createDecipheriv("aes-256-gcm", key, source.subarray(nonceOffset, tagOffset));
      decipher.setAAD(Buffer.concat([source.subarray(0, tagOffset), Buffer.from(objectKey)]));
      decipher.setAuthTag(source.subarray(tagOffset, payloadOffset));
      return Buffer.concat([decipher.update(source.subarray(payloadOffset)), decipher.final()]);
    } finally { key.fill(0); }
  } catch { throw new OperationsError("Backup decryption/authentication failed"); }
}
