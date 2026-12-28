import type { ReviewSource } from "@mains/contracts/review-diff";

/** UI owners include the backend so local and remote records cannot collide. */
export function runOwnerKey(backendId: string | null, runId: string): string {
  return JSON.stringify([backendId ?? "local", "run", runId]);
}

/** New conversations inherit preferences only from the same backend and provider. */
export function providerSettingsKey(backendId: string | null, providerId: string): string {
  return JSON.stringify([backendId ?? "local", providerId]);
}

/** Legacy Code browser owner, retained for migration and workspace cleanup. */
export function workspaceBrowserExpansionKey(backendId: string | null, workspaceId: string): string {
  return JSON.stringify([backendId ?? "local", "browser-workspace", workspaceId]);
}

/** Recognize legacy browser owners during reconciliation. */
export function workspaceIdFromPreviewOwnerKey(key: string, backendId: string): string | null {
  const parts = keyParts(key);
  return parts?.length === 3 && parts[0] === backendId && parts[1] === "browser-workspace" && typeof parts[2] === "string"
    ? parts[2] : null;
}

/** Sources whose marks are saved. A commit's marks live only as long as its Review. */
export type StoredReviewSource = Exclude<ReviewSource, "commit">;

/**
 * Reviewed patches are shared by conversations and spaces in one workspace. Each
 * Review source keeps its own marks, since loading a diff drops the marks it does
 * not contain. Uncommitted keeps the original key, so saved marks survive.
 */
export function workspaceReviewKey(backendId: string | null, workspaceId: string, source: StoredReviewSource = "uncommitted"): string {
  const parts = [backendId ?? "local", "review-workspace", workspaceId];
  return JSON.stringify(source === "uncommitted" ? parts : [...parts, source]);
}

function keyParts(key: string): unknown[] | null {
  try {
    const parts: unknown = JSON.parse(key);
    return Array.isArray(parts) ? parts : null;
  } catch {
    return null;
  }
}

export function isRunOwnerKey(key: string, backendId: string, runId: string): boolean {
  const parts = keyParts(key);
  return parts?.length === 3 && parts[0] === backendId && parts[1] === "run" && parts[2] === runId;
}

export function runIdFromOwnerKey(key: string, backendId: string): string | null {
  const parts = keyParts(key);
  return parts?.length === 3 && parts[0] === backendId && parts[1] === "run" && typeof parts[2] === "string"
    ? parts[2]
    : null;
}

export function isWorkspaceDraftOwnerKey(key: string, backendId: string, workspaceId: string): boolean {
  return workspaceIdFromDraftOwnerKey(key, backendId) === workspaceId;
}

export function isWorkspaceChatDraftOwnerKey(key: string, backendId: string, workspaceId: string, draftId: string): boolean {
  return isWorkspaceDraftOwnerKey(key, backendId, workspaceId) && keyParts(key)?.[7] === draftId;
}

export function workspaceIdFromDraftOwnerKey(key: string, backendId: string): string | null {
  const parts = keyParts(key);
  return parts && (parts.length === 7 || parts.length === 8) && parts[0] === backendId && parts[1] === "draft" && typeof parts[5] === "string"
    ? parts[5]
    : null;
}

export function isWorkspaceViewKey(key: string, backendId: string, workspaceId: string): boolean {
  const parts = keyParts(key);
  return parts?.length === 5 && parts[0] === backendId && parts[4] === workspaceId;
}

export function workspaceIdFromViewKey(key: string, backendId: string): string | null {
  const parts = keyParts(key);
  return parts?.length === 5 && parts[0] === backendId && typeof parts[4] === "string"
    ? parts[4]
    : null;
}

export function viewKeyBelongsToBackend(key: string, backendId: string): boolean {
  const parts = keyParts(key);
  return parts?.length === 5 && parts[0] === backendId;
}
