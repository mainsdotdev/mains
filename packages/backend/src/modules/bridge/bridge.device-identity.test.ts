import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { bridgeApprovalCode, bridgeBase64, formatBridgeVerificationCode } from "@mains/contracts/bridge-auth";

it("binds the device comparison to its account, backend, encryption key and signing key", async () => {
  const identity = { accountId: "account", backendId: "backend", publicKey: bridgeBase64(new Uint8Array(1216).fill(1)),
    signingPublicKey: bridgeBase64(new Uint8Array(1952).fill(2)) };
  const expected = formatBridgeVerificationCode(createHash("sha256").update(JSON.stringify([
    5, "mains.bridge.v5/device-approval", identity.accountId, identity.backendId, identity.publicKey, identity.signingPublicKey,
  ])).digest());
  expect(await bridgeApprovalCode(identity)).toBe(expected);
  for (const change of [{ accountId: "other" }, { backendId: "other" }, { publicKey: bridgeBase64(new Uint8Array(1216).fill(3)) }, { signingPublicKey: bridgeBase64(new Uint8Array(1952).fill(3)) }])
    expect(await bridgeApprovalCode({ ...identity, ...change })).not.toBe(expected);
  await expect(bridgeApprovalCode({ ...identity, signingPublicKey: undefined as unknown as string })).rejects.toThrow();
});
