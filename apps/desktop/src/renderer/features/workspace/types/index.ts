// Re-export Workspace and Provider from API modules as single source of truth
export type { Workspace } from "@/lib/redux/api/workspaceApi";
export type { Provider } from "@/lib/redux/api/providersApi";

export interface RunEvent {
  /** The pending first message and the saved creation log share this identity. */
  worktree?: import("@mains/contracts/workspace-intake").WorktreeSummary;
  /** Persisted voice rows keep their stream id for reconciliation. */
  voiceArtifactId?: number;
  id: string;
  type: "log" | "tool_call" | "artifact" | "status";
  content: string;
  timestamp: Date;
  metadata?: Record<string, unknown>;
}

export interface Run {
  sideChatParentId?: string;
  ownerBackendId?: string;
  isReplica?: boolean;
  isArchived?: boolean;
  sessionId?: string | null;
  id: string;
  workspaceId?: string | null;
  assistantId?: string | null;
  collectionId?: string | null;
  spaceId?: string | null;
  mode?: "developer" | "work" | "chat";
  status: "queued" | "running" | "succeeded" | "failed" | "canceled";
  goal: string;
  title?: string;
  providerId: string;
  previousProviderIds?: string[];
  model?: string | null;
  configSnapshot?: Record<string, unknown> | null;
  startedAt?: Date;
  endedAt?: Date;
  lastError?: string;
  createdAt?: Date;
  pinnedAt?: Date | number | string | null;
}

export interface ToolCall {
  id: number;
  runId: string;
  providerId?: string | null;
  toolId?: string;
  toolName: string;
  toolCallId?: string;
  /** Provider tool-use id of the call that spawned this one (subagent children). */
  parentToolCallId?: string | null;
  input?: string;
  output?: string;
  metadata?: Record<string, unknown> | string | null;
  status: string;
  startedAt?: Date;
  endedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

export interface RunArtifact {
  id: number;
  runId: string;
  kind: string;
  path?: string;
  content?: string;
  contentHash?: string | null;
  metadata?: string;
  createdAt: Date;
}
