import type { ProviderId } from "./provider-ids";
import type { RunSettingConfig } from "./run-settings";

export const RUN_HANDOFF_MESSAGE_LIMIT = 4_000;

export interface RunHandoffTarget {
  providerId: ProviderId;
  spaceId: string;
  model: string | null;
}

/** The paired picker needs provider identities only, never worktree details. */
export interface MobileHandoffTargets {
  runId: string;
  sourceProviderId: string;
  sourceSpaceId: string | null;
  targets: Pick<RunHandoffTarget, "providerId" | "spaceId">[];
}

export interface RunHandoffPreview {
  sourceTitle: string;
  workspaceName: string;
  branch: string | null;
  revision: string;
  targets: RunHandoffTarget[];
}

export interface HandoffModelSelection {
  model: string;
  effort: string;
  thinkingMode: boolean;
  /** Target provider controls chosen before sending the first message. */
  config?: RunSettingConfig;
}

/** Switch the next turn of an existing conversation without sending a prompt. */
export interface HandoffInPlacePayload {
  runId: string;
  sourceProviderId: string;
  targetSpaceId: string;
  /** Paired devices bind both spaces and the consented provider to this command. */
  sourceSpaceId?: string | null;
  targetProviderId?: string;
  /** Explicit composer choice. Direct provider switches use the target defaults. */
  selection?: HandoffModelSelection;
}

export interface StartRunHandoffPayload {
  sourceRunId: string;
  targetSpaceId: string;
  revision: string;
  model: string;
  effort: string;
  message?: string;
  requestId: string;
}

export interface StartRunHandoffResponse {
  runId: string;
  workspaceId: string;
  spaceId: string;
  providerId: string;
}

export const DEFAULT_RUN_HANDOFF_MESSAGE = "Continue the task using the handoff context.";
export const RUN_HANDOFF_STALE = "The source chat or worktree changed. Refresh the handoff to continue.";
export const RUN_HANDOFF_AGENT_UNAVAILABLE = "This agent is no longer ready to run. Refresh the available agents.";
export const RUN_HANDOFF_MODEL_UNAVAILABLE = "The selected model or effort is no longer available. Reload the models and choose again.";

export function runHandoffSourceId(snapshot: Record<string, unknown> | null | undefined): string | null {
  const handoff = snapshot?.providerHandoff;
  if (!handoff || typeof handoff !== "object" || !("sourceRunId" in handoff)) return null;
  return typeof handoff.sourceRunId === "string" && handoff.sourceRunId ? handoff.sourceRunId : null;
}
