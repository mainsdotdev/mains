import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { BRIDGE_ML_DSA_PUBLIC_KEY_BYTES, BRIDGE_ML_DSA_SIGNATURE_BYTES, bridgeBytes } from "@mains/contracts/bridge-auth";
import { bridgeSigningMessage } from "@mains/contracts/bridge-signing";
import { validateEncryptedBridgeEnvelope } from "@mains/contracts/bridge-wire";
import type { BridgeEnvelope } from "@mains/contracts/bridge-protocol";
import type { BridgeIdentity } from "./auth";

/** Verify the complete batch before any publication state, including clocks or tombstones, changes. */
export async function verifyBridgePublication(identity: BridgeIdentity, envelopes: BridgeEnvelope[]): Promise<boolean> {
  try {
    const key = bridgeBytes(identity.signingPublicKey, BRIDGE_ML_DSA_PUBLIC_KEY_BYTES);
    for (const envelope of envelopes) {
      validateEncryptedBridgeEnvelope(envelope);
      const { auth, header } = envelope;
      if (auth.accountId !== identity.accountId || header.origin !== identity.backendId ||
          !ml_dsa65.verify(bridgeBytes(auth.signature, BRIDGE_ML_DSA_SIGNATURE_BYTES), bridgeSigningMessage(envelope, auth), key)) return false;
    }
    return true;
  } catch { return false; }
}
