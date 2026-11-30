import { Buffer } from "node:buffer";
import { webcrypto } from "node:crypto";
import type { PulseWebhookDelivery } from "./pulse-webhooks";

const encoder = new TextEncoder();
const curve = { name: "ECDH", namedCurve: "P-256" } as const;
const aad = ({ id, hookId, receivedAt, expiresAt }: Omit<PulseWebhookDelivery, "ciphertext">) =>
  encoder.encode(JSON.stringify(["mains.pulse.webhook.v1", id, hookId, receivedAt, expiresAt]));

export async function makePulseWebhookKey() {
  const pair = await webcrypto.subtle.generateKey(curve, true, ["deriveBits"]);
  return {
    publicKey: Buffer.from(await webcrypto.subtle.exportKey("raw", pair.publicKey)).toString("base64url"),
    privateKey: Buffer.from(await webcrypto.subtle.exportKey("pkcs8", pair.privateKey)).toString("base64url"),
  };
}

export function importPulseWebhookPublicKey(value: string) {
  return webcrypto.subtle.importKey("raw", Buffer.from(value, "base64url"), curve, false, []);
}

async function payloadKey(privateKey: webcrypto.CryptoKey, publicKey: webcrypto.CryptoKey, nonce: Uint8Array<ArrayBuffer>) {
  const { subtle } = webcrypto;
  const shared = await subtle.deriveBits({ name: "ECDH", public: publicKey }, privateKey, 256);
  const source = await subtle.importKey("raw", shared, "HKDF", false, ["deriveKey"]);
  new Uint8Array(shared).fill(0);
  return subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: nonce, info: encoder.encode("mains.pulse.webhook.v1") },
    source, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

export async function sealPulseWebhook(publicKey: string, delivery: Omit<PulseWebhookDelivery, "ciphertext">, text: string) {
  const { subtle } = webcrypto;
  const ephemeral = await subtle.generateKey(curve, true, ["deriveBits"]);
  const nonce = webcrypto.getRandomValues(new Uint8Array(12));
  const key = await payloadKey(ephemeral.privateKey, await importPulseWebhookPublicKey(publicKey), nonce);
  const ciphertext = await subtle.encrypt({ name: "AES-GCM", iv: nonce, additionalData: aad(delivery) }, key, encoder.encode(text));
  return [Buffer.from(await subtle.exportKey("raw", ephemeral.publicKey)), Buffer.from(nonce), Buffer.from(ciphertext)]
    .map((bytes) => bytes.toString("base64url")).join(".");
}

export async function openPulseWebhook(privateKey: string, delivery: PulseWebhookDelivery) {
  const [ephemeral, iv, body, extra] = delivery.ciphertext.split(".");
  if (!ephemeral || !iv || !body || extra !== undefined || iv.length !== 16) throw new Error("Invalid webhook ciphertext");
  const { subtle } = webcrypto;
  const nonce = new Uint8Array(Buffer.from(iv, "base64url"));
  const recipient = await subtle.importKey("pkcs8", Buffer.from(privateKey, "base64url"), curve, false, ["deriveBits"]);
  const key = await payloadKey(recipient, await importPulseWebhookPublicKey(ephemeral), nonce);
  return new TextDecoder().decode(await subtle.decrypt({ name: "AES-GCM", iv: nonce, additionalData: aad(delivery) }, key, Buffer.from(body, "base64url")));
}
