# Bridge content keys and device removal

The desktop, standalone server and Worker use the same mandatory suite. Each device has an independent X-Wing recipient (ML-KEM-768 with X25519) and ML-DSA-65 signing key. The protected version-4 vault holds the two private seeds. Membership entries, recovery admissions, writes and permanent deletes are signed. The account hub orders the ciphertext and the membership log.

## Publications

A version-3 publication carries the account, epoch, membership sequence and hash, random publication ID, routing header, nonce, ciphertext and signature. The receiver obtains the author's signing key for that sequence from its verified membership log. It checks the signature and epoch before decryption. The hub checks the entire batch before mutating any rows. Receipts and removal lists use SHA-256 digests of the canonical base64url signatures.

The initial random 256-bit account key provides stable row and register addressing and the first content key. Each later epoch has a fresh random 256-bit content key. HKDF separates record bodies, blob identities and chunk encryption. The opaque blob ID encodes a four-byte big-endian epoch followed by a 32-byte keyed digest. Identical bytes produce different blob IDs in different epochs. An existing manifest keeps the ID and epoch of the bytes it references.

New chunk reservations and uploads require the current epoch, including uploads using previously issued URLs. A surviving device that staged an output offline verifies its saved bytes, uploads them under the current key, and publishes the resulting blob ID. It releases the local snapshot after acknowledgement. Historical files remain readable under their original IDs.

## Removal

A removal is one signed compare-and-swap append. It commits to the remaining device IDs, an X-Wing envelope of the new key for each of them, one envelope for the active recovery recipient, a key commitment and the previous content key encrypted with the new one. Envelopes bind their purpose, account, recipient and epoch. Clients verify the recipient list and epoch progression. The receiving device also verifies its unwrapped content key against the signed commitment.

The remover reads the account stream and the retiring writer's run streams before signing. It commits to the sorted digest list. The hub independently derives that list from the records it can serve. A concurrent change that alters the list requires a fresh read and signature. Receivers use the removal's verified list for historical account records and lazy run history from that writer. New writes must bind a head at or after the last rotation. A retained writer with a stale queued publication refreshes membership and reseals it.

Disconnecting an admitted device rotates the key even when it was the last member. The recovery recipient still receives an envelope. Removed devices retain plaintext, files and keys they already obtained. An offline device learns of a rotation when it reconnects. Revocation cannot make copies of earlier ciphertext confidential from a device that already knew its key.

## Approval and recovery

An approving device checks the 60-bit code over both public keys and the account and device IDs. The new device then compares the join code for its signed admission before starting replication. A post-rotation admission includes a grant for the current key. That key unwraps its predecessor for historical reads. Row and register addresses stay stable across all rotations.

The 52-character random base32 recovery code and salt go through Argon2id (64 MiB, three passes, one lane). Separate HKDF labels derive the root wrapping key, ML-DSA signing seed and X-Wing recipient seed. The encrypted root wrap authenticates the account and a trusted membership checkpoint. Initial setup pins genesis. Code replacement pins an already verified head, and the signed replacement rotates the content key, grants it to every active device and the new recovery recipient, and publishes the new authority and encrypted root wrap in one append. A replacement interrupted after acceptance can return the saved code after restart.

Recovery requires a signed-in pending device, the current code and a log containing its checkpoint. The device checks the root commitment and both recovery keys, opens the current epoch, signs its own admission and can read historical records and files while every previous device is offline. Anyone who retains the current recovery code can use this path. Replacing the code also protects subsequent ciphertext from a holder of the old code and previous content keys. An isolated device still relies on the hub to show updates made after its last independently trusted checkpoint.

## Deployment and verification

Use a fresh Bridge account store and new enrollments for this wire format. The existing D1 device public-key columns hold the mandatory keys. Local acceptance uses isolated profiles, a workerd hub, D1 and R2. From the Bridge package, run `npm test`, `npm run test:replication` and `npm run test:hosts`. The host tests cover two-device writes and permanent deletes, loss of a device credential, replacement of a recovery code, and offline recovery of records and file bytes across a rotation.
