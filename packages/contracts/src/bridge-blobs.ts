import { bridgeBytes } from "./bridge-auth";

/** Shared bounds; neither the hub nor R2 receives filenames or plaintext hashes. */
export const BRIDGE_BLOB_CHUNK_BYTES = 4 * 1024 * 1024;
export const BRIDGE_BLOB_MAX_BYTES = 50 * 1024 * 1024;
export const BRIDGE_BLOB_CIPHER_OVERHEAD = 24 + 16;
/** Lets in-flight pulls and uploads finish before unreferenced ciphertext is reclaimed. */
export const BRIDGE_BLOB_GC_GRACE_MS = 24 * 60 * 60 * 1000;
export interface BridgeBlobIdentity { blobId: string; size: number }
export function bridgeBlobEpoch(blobId: string): number {
  const bytes = bridgeBytes(blobId, 36);
  return new DataView(bytes.buffer, bytes.byteOffset, 4).getUint32(0);
}
export function bridgeBlobRoots(refs: readonly BridgeBlobIdentity[]): BridgeBlobIdentity[] {
  const roots = new Map<string, number>();
  for (const ref of refs) {
    validateBridgeBlobIdentity(ref);
    if (roots.has(ref.blobId) && roots.get(ref.blobId) !== ref.size) throw new Error("Conflicting Bridge blob lengths");
    roots.set(ref.blobId, ref.size);
  }
  return [...roots].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([blobId, size]) => ({ blobId, size }));
}
/** This manifest only travels inside an authenticated, encrypted record body. */
export interface BridgeBlobRef extends BridgeBlobIdentity {
  /** Schema 4: a JSON-encoded database string, restored before applying its row. */
  kind?: "value";
  column: string;
  name: string;
  mime: string | null;
  /** For matching an already selected output, never a path to read on a replica. */
  sourcePath?: string;
}
export interface BridgeBlobPresignRequest { blobs: BridgeBlobIdentity[]; op: "put" | "get" }
/** `exists` is checked for uploads only, so that stored chunks are skipped; downloads always receive false. */
export interface BridgeBlobChunkUrl { index: number; url: string; exists: boolean }
export interface BridgeBlobPresignResult { blobs: Array<BridgeBlobIdentity & { chunks: BridgeBlobChunkUrl[] }> }
export function validateBridgeBlobIdentity(value: unknown): asserts value is BridgeBlobIdentity {
  const ref = value as BridgeBlobIdentity | null;
  if (!ref || typeof ref.blobId !== "string" || !/^[A-Za-z0-9_-]{48}$/.test(ref.blobId) || bridgeBlobEpoch(ref.blobId) === 0 ||
      !Number.isSafeInteger(ref.size) || ref.size < 0 || ref.size > BRIDGE_BLOB_MAX_BYTES)
    throw new Error("Invalid Bridge blob identity");
}
export function bridgeBlobChunkCount(size: number): number { return Math.max(1, Math.ceil(size / BRIDGE_BLOB_CHUNK_BYTES)); }
export function bridgeBlobChunkSize(size: number, index: number): number {
  if (!Number.isSafeInteger(index) || index < 0 || index >= bridgeBlobChunkCount(size)) throw new Error("Invalid Bridge chunk index");
  return Math.min(BRIDGE_BLOB_CHUNK_BYTES, size - index * BRIDGE_BLOB_CHUNK_BYTES);
}
