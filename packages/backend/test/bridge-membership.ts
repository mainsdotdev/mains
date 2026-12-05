import { createHash } from "node:crypto";
import { bridgeBase64, type BridgeRecoveryWrap, type BridgeRecoveryAnchor } from "@mains/contracts/bridge-auth";
import { bridgeEpochAt, type BridgeMembershipChange, type BridgeMembershipState } from "@mains/contracts/bridge-membership";
import { createBridgeRotation, currentContentKey, sealEpochGrant } from "../src/modules/bridge/bridge.epochs";
import { bridgeRecipientPublicKey } from "../src/modules/bridge/bridge.keys";

type OptionalFixtureField<T extends BridgeMembershipChange, K extends keyof T["body"]> =
  { kind: T["kind"]; body: Omit<T["body"], K> & Partial<Pick<T["body"], K>> };
export type FixtureChange = Extract<BridgeMembershipChange, { kind: "add" | "checkpoint" }>
  | OptionalFixtureField<Extract<BridgeMembershipChange, { kind: "genesis" }>, "recoveryPublicKey">
  | OptionalFixtureField<Extract<BridgeMembershipChange, { kind: "recovery" }>, "recoveryPublicKey" | "recovery" | "rotation">
  | OptionalFixtureField<Extract<BridgeMembershipChange, { kind: "remove" }>, "rotation">;

export function fixtureRecoveryWrap(anchor: BridgeRecoveryAnchor): BridgeRecoveryWrap {
  return { v: 2, anchor, kdf: { name: "argon2id", memoryKiB: 65536, iterations: 3, parallelism: 1, salt: bridgeBase64(new Uint8Array(16)) },
    nonce: bridgeBase64(new Uint8Array(24)), payload: bridgeBase64(new Uint8Array(48)) };
}
const seedFor = (signingKey: string) => createHash("sha256").update("fixture-recovery-kem:").update(signingKey).digest();
export function fixtureRecoveryRecipient(signingKey: string): string {
  return bridgeBase64(bridgeRecipientPublicKey(seedFor(signingKey)));
}

/** Builds real recipient grants for synthetic membership logs. Production recovery uses a secret code. */
export function fixtureChange(change: FixtureChange, state: BridgeMembershipState | null, root: Uint8Array): BridgeMembershipChange {
  if (change.kind === "genesis") return { kind: "genesis", body: { ...change.body, recoveryPublicKey: change.body.recoveryPublicKey ?? fixtureRecoveryRecipient(change.body.recoverySigningPublicKey) } };
  if (!state) throw new Error("Fixture is missing genesis");
  if (change.kind === "checkpoint") return change;
  const epoch = bridgeEpochAt(state);
  const current = () => epoch === 1 ? root : currentContentKey(state, root, "recovery", seedFor(state.recoverySigningPublicKey), true);
  if (change.kind === "remove") return { kind: "remove", body: { ...change.body, rotation: change.body.rotation ?? createBridgeRotation(state, { removedBackendId: change.body.backendId }, current()) } };
  if (change.kind === "add") return epoch === 1 ? change : { kind: "add", body: { ...change.body,
    epochShare: sealEpochGrant(current(), change.body.member.publicKey, state.accountId, change.body.member.backendId, epoch) } };
  const recoveryPublicKey = change.body.recoveryPublicKey ?? fixtureRecoveryRecipient(change.body.recoverySigningPublicKey);
  return { kind: "recovery", body: { ...change.body, recoveryPublicKey, recovery: change.body.recovery ?? fixtureRecoveryWrap({ accountId: state.accountId, seq: state.seq, hash: state.head }),
    rotation: change.body.rotation ?? createBridgeRotation(state, { recoveryPublicKey }, current()) } };
}
