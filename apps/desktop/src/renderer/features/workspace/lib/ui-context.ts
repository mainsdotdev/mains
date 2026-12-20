import { isRunTab } from "./repo-utils";
import { runOwnerKey } from "../../../../shared/ui-state-keys";

export interface UiContextParts {
  backendId: string | null;
  spaceId: string;
  providerId: string;
  mode: string;
  assistantId?: string;
  workspaceId?: string;
  collectionId?: string | null;
  draftId?: string;
}

export type NewConversationContext =
  | { workspaceId: string }
  | { collectionId: string | null };

/** One tab strip per backend, mode and workspace. Keep the tuple positions
 * understood by saved-view cleanup, with no Space or provider partition. */
export function workspaceViewKey(parts: Pick<UiContextParts, "backendId" | "mode" | "workspaceId">): string {
  return JSON.stringify([
    parts.backendId ?? "local",
    null,
    null,
    parts.mode,
    parts.workspaceId ?? null,
  ]);
}

export function mcpAppConversationKey(parts: UiContextParts, entrypointId: string): string {
  return JSON.stringify([parts.backendId ?? "local", parts.spaceId, parts.providerId,
    parts.mode, ...(parts.assistantId ? [["assistant", parts.assistantId]] : []), ["mcp-app", entrypointId]]);
}

/** A pre-run draft gets a stable owner; its browser tabs move to the run on send. */
export function composerOwnerKey(
  parts: UiContextParts,
  runId: string | null,
): string {
  const backend = parts.backendId ?? "local";
  if (runId && isRunTab(runId)) return runOwnerKey(backend, runId);
  if (parts.assistantId) return `${backend}:assistant:${parts.assistantId}:draft`;
  return JSON.stringify([
    backend,
    "draft",
    parts.spaceId,
    parts.providerId,
    parts.mode,
    parts.workspaceId ?? null,
    parts.collectionId ?? null,
    ...(parts.draftId ? [parts.draftId] : []),
  ]);
}
