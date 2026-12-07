import { expect, it } from "vitest";
import { bridgeBase64, bridgeBytes } from "@mains/contracts/bridge-auth";
import { applyBridgeMembershipEntry, bridgeFenceRoot, type BridgeMembershipChange, type BridgeMembershipState } from "@mains/contracts/bridge-membership";
import { createBridgeEpochKeys, createBridgeRotation, currentContentKey, sealEpochGrant } from "./bridge.epochs";
import { bridgeAccountKeyCommitment, generateBridgeAccountKey, generateBridgeDeviceKeyPair, generateBridgeSigningKeyPair, openBridgeAccountKey } from "./bridge.keys";
import { deviceSigner, signBridgeMembershipEntry, verifyBridgeSignature } from "./bridge.membership";
import { createBridgeBlobCrypto } from "./bridge.blob-crypto";
import { fixtureRecoveryWrap } from "../../../test/bridge-membership";

it("lets a newly approved device read three epochs while each retired recipient loses future content", async () => {
  const make = (backendId: string) => {
    const kem = generateBridgeDeviceKeyPair(), sign = generateBridgeSigningKeyPair();
    return { kem, sign, member: { backendId, publicKey: bridgeBase64(kem.publicKey), signingPublicKey: bridgeBase64(sign.publicKey) } };
  };
  const a = make("A"), b = make("B"), c = make("C"), d = make("D"), recovery = make("recovery");
  const root = generateBridgeAccountKey(), accountId = "account", account = { through: 0, count: 0, root: await bridgeFenceRoot([]) };
  let state: BridgeMembershipState;
  const append = async (change: BridgeMembershipChange) => {
    const entry = signBridgeMembershipEntry(state ?? { accountId, seq: -1, head: null }, change, deviceSigner(a.member), a.sign.secretKey);
    state = await applyBridgeMembershipEntry(state ?? null, entry, verifyBridgeSignature);
  };
  await append({ kind: "genesis", body: { member: a.member, recoverySigningPublicKey: recovery.member.signingPublicKey, recoveryPublicKey: recovery.member.publicKey, accountKeyCommitment: bridgeAccountKeyCommitment(root) } });
  for (const device of [b, c]) await append({ kind: "add", body: { member: device.member, via: "approval" } });
  const keys = (device: typeof a) => createBridgeEpochKeys(root, device.member.backendId, device.kem.secretKey, () => state);
  const writer = keys(a), firstRemoved = keys(b), secondRemoved = keys(c);
  const blobs = createBridgeBlobCrypto(root, writer), bytes = new TextEncoder().encode("same file");
  const oldId = blobs.id(bytes);
  const second = createBridgeRotation(state!, { removedBackendId: "B" }, root);
  expect(second.devices.map(grant => grant.backendId)).toEqual(["A", "C"]);
  await expect(append({ kind: "remove", body: { backendId: "B", account, rotation: { ...second, devices: second.devices.slice(0, 1) } } })).rejects.toThrow(/surviving/);
  await append({ kind: "remove", body: { backendId: "B", account, rotation: second } });
  const secondKey = Uint8Array.from(writer.key(2));
  expect(secondKey).not.toEqual(root);
  expect(secondRemoved.key(2)).toEqual(secondKey);
  expect(() => firstRemoved.key(2)).toThrow();
  expect(() => openBridgeAccountKey(second.devices[0].wrap, b.kem.secretKey, { accountId, backendId: "A", purpose: JSON.stringify(["device", "content", 2]) })).toThrow();
  const ref = { blobId: blobs.id(bytes), size: bytes.length }, ciphertext = blobs.seal(ref, 0, bytes);
  expect(ref.blobId).not.toBe(oldId);
  // Attempt actual AEAD decryption with the retired member's known content key.
  const stale = createBridgeBlobCrypto(root, { current: () => 2, key: () => root, destroy() {} });
  expect(() => stale.open(ref, 0, ciphertext)).toThrow();
  const third = createBridgeRotation(state!, { removedBackendId: "C" }, secondKey);
  await append({ kind: "remove", body: { backendId: "C", account, rotation: third } });
  expect(() => secondRemoved.key(3)).toThrow();
  const recovered = currentContentKey(state!, root, "recovery", recovery.kem.secretKey, true);
  expect(recovered).toEqual(writer.key(3));
  expect(recovered).not.toEqual(secondKey);
  await append({ kind: "add", body: { member: d.member, via: "approval", epochShare: sealEpochGrant(recovered, d.member.publicKey, accountId, "D", 3) } });
  const fresh = keys(d);
  expect(fresh.key(1)).toEqual(root);
  expect(fresh.key(2)).toEqual(secondKey);
  expect(fresh.key(3)).toEqual(recovered);
  expect(createBridgeBlobCrypto(root, fresh).open(ref, 0, ciphertext)).toEqual(bytes);
  expect(bridgeBytes(blobs.id(bytes), 36).subarray(0, 4)).toEqual(Uint8Array.of(0, 0, 0, 3));
  const replacement = make("new-recovery");
  const rotation = createBridgeRotation(state!, { recoveryPublicKey: replacement.member.publicKey }, recovered);
  await append({ kind: "recovery", body: { recoverySigningPublicKey: replacement.member.signingPublicKey, recoveryPublicKey: replacement.member.publicKey,
    recovery: fixtureRecoveryWrap({ accountId, seq: state!.seq, hash: state!.head }), rotation } });
  const current = currentContentKey(state!, root, "recovery", replacement.kem.secretKey, true);
  expect(current).toEqual(fresh.key(4));
  expect(current).not.toEqual(recovered);
  const newFile = { blobId: blobs.id(bytes), size: bytes.length }, sealed = blobs.seal(newFile, 0, bytes);
  const retained = createBridgeBlobCrypto(root, { current: () => 4, key: () => recovered, destroy() {} });
  expect(() => retained.open(newFile, 0, sealed)).toThrow();
  expect(() => openBridgeAccountKey(rotation.recovery, recovery.kem.secretKey, { accountId, backendId: "recovery", purpose: JSON.stringify(["recovery", "content", 4]) })).toThrow();
});
