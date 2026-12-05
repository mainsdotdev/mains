import { bridgeSigningPublicKey, signBridgeMessage } from "./bridge.keys";
import { randomBytes } from "@noble/hashes/utils.js";
import { bridgeBase64 } from "@mains/contracts/bridge-auth";
import { bridgeEpochAt, bridgeMember, bridgeOwnerRetiredAt } from "@mains/contracts/bridge-membership";
import { isBridgeRetiredRunDelete } from "@mains/contracts/bridge-protocol";
import { bridgeSigningMessage } from "@mains/contracts/bridge-signing";
import { validateEncryptedBridgeEnvelope } from "@mains/contracts/bridge-wire";
import type { BridgeCodec } from "./bridge.crypto";
import { bridgeSignatureId, BridgeMembershipNotReadyError, verifyBridgeSignature, type BridgeMembershipView } from "./bridge.membership";

export interface BridgeSigningIdentity {
  accountId: string;
  backendId: string;
  signingPrivateKey: Uint8Array;
}
/** Verified membership is the only source of writer keys; the envelope cannot choose its own author key. */
export type BridgeSigningMembership = Pick<BridgeMembershipView, "current" | "fence">;

export function createBridgeSigningCodec(codec: BridgeCodec, identity: BridgeSigningIdentity, membership: BridgeSigningMembership): BridgeCodec {
  const { accountId, backendId } = identity;
  if (![accountId, backendId].every((id) => typeof id === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(id))) throw new Error("Invalid Bridge signing identity");
  const secret = Uint8Array.from(identity.signingPrivateKey), publicKey = bridgeBase64(bridgeSigningPublicKey(secret));
  return {
    destroy() { secret.fill(0); codec.destroy?.(); },
    seal(header, body) {
      if (header.origin !== backendId) throw new Error("Cannot sign another Bridge writer's record");
      // A writer binds the newest head it verified, which must still list its current key.
      const state = membership.current();
      if (!state) throw new BridgeMembershipNotReadyError();
      if (bridgeMember(state, backendId)?.signingPublicKey !== publicKey) throw new Error("This backend is not a member of the Bridge account");
      if (header.owner && header.owner !== backendId &&
          !(isBridgeRetiredRunDelete(header) && bridgeOwnerRetiredAt(state, header.owner, state.seq)))
        throw new Error("Cannot sign another Bridge writer's record");
      const epoch = bridgeEpochAt(state);
      const envelope = codec.seal(header, body, epoch);
      const auth = { v: 3 as const, accountId, epoch, membership: { seq: state.seq, hash: state.head },
        publicationId: bridgeBase64(randomBytes(32)) };
      envelope.auth = { ...auth, signature: bridgeBase64(signBridgeMessage(bridgeSigningMessage(envelope, auth), secret)) };
      validateEncryptedBridgeEnvelope(envelope);
      return envelope;
    },
    open(envelope) {
      validateEncryptedBridgeEnvelope(envelope);
      const { auth, header } = envelope, bound = auth.membership, state = membership.current();
      if (auth.accountId !== accountId) throw new Error("Bridge record belongs to another account");
      // Replication refreshes membership before a page that binds a newer head (MEMBERSHIP.md §5).
      if (!state) throw new BridgeMembershipNotReadyError();
      if (bound.seq > state.seq) throw new Error("Bridge record binds membership this device has not verified");
      if (bridgeEpochAt(state, bound.seq) !== auth.epoch) throw new Error("Bridge record epoch does not match its membership");
      if (state.hashes[bound.seq] !== bound.hash) throw new Error("Bridge record binds a different membership history");
      const key = state.keys.find(member => member.backendId === header.origin && member.from <= bound.seq && (member.until === null || member.until > bound.seq));
      if (!key) throw new Error("Bridge record writer is not a member of this account");
      if (isBridgeRetiredRunDelete(header) && !bridgeOwnerRetiredAt(state, header.owner!, bound.seq))
        throw new Error("Bridge run owner was active when the deletion was signed");
      // After a removal, the removed writer's records are exactly those its fence admits, however
      // early they bind, including records in lazily fetched run streams.
      if (key.until !== null && !membership.fence(key.until)?.has(bridgeSignatureId(auth.signature)))
        throw new Error("Bridge record from a removed writer is outside its removal fence");
      if (!verifyBridgeSignature(key.signingPublicKey, bridgeSigningMessage(envelope, auth), auth.signature))
        throw new Error("Bridge device signature is invalid");
      return codec.open(envelope);
    },
  };
}
