/**
 * Run / turn / tool-call / workspace wire shapes — mirrors of the response DTOs
 * in `packages/backend/src/modules/runs/runs.dto.ts` and
 * `workspace/workspace.dto.ts`.
 * Only fields the phone reads are guaranteed here; anything else that arrives
 * is ignored. Dates cross the wire tagged and are revived to `Date` by the
 * codec in ws-protocol.ts.
 */

export { MODE_IDS, providerModes } from "./modes";
export type { ModeId } from "./modes";
import type { ModeId } from "./modes";
import type { ConversationSettings, ModelServiceTier } from "./run-settings";
import type { AsyncQuestionReply } from "./async-questions";

export function modeLabel(mode: ModeId): string {
  switch (mode) {
    case "developer":
      return "Code";
    case "work":
      return "Work";
    case "chat":
      return "Chat";
  }
}
export type RunStatus = "queued" | "running" | "succeeded" | "failed" | "canceled";
export type RunTurnStatus = "active" | "completed";

export const SIDE_CHAT_CAPABILITY = "sideChats";

/** Recent conversations in one mode, optionally scoped to a provider, Page and Space. */
export interface RunExperienceOptions {
  /** Only return this chat's children. Ordinary lists exclude them. */
  sideChatParentId?: string;
  accountId: string;
  providerId?: string;
  mode: ModeId;
  spaceId?: string;
  atlasPageId?: string;
  limit?: number;
}

export interface WorkspaceRunListOptions {
  providerId?: string;
  mode?: ModeId;
  limit?: number;
  /** Include owned pins beyond the recent history covered by the limit. */
  includePinned?: boolean;
}

/** Chronological position; artifacts precede tools when timestamps tie. */
export interface RunHistoryCursor {
  timestamp: number;
  source: "artifact" | "tool";
  id: number;
}

/** Only send a base for a refresh of a complete, retained page. */
export interface RunHistorySyncRequest {
  version: 1;
  base?: string;
}

/** A delta lists all retained ids in final order, including unchanged rows.
 * Its page arrays carry only replacements and insertions. Omitted ids are
 * removed. Page bounds, flags and activity always replace the prior values. */
export type RunHistorySync = { version: 1; token: string } & (
  | { base?: never; order?: never }
  | { base: string; order: { artifacts: number[]; toolCalls: number[]; turns: number[] } }
);

export interface ReadRunHistoryPayload {
  runId: string;
  direction?: "latest" | "older" | "newer" | "refresh";
  /** Inclusive beginning of the current window, or the boundary being crossed. */
  cursor?: RunHistoryCursor;
  /** Exclusive end of a historical window; omitted/null follows live history. */
  end?: RunHistoryCursor | null;
  /** Desktop transcript may fetch large command/read outputs on expansion. */
  deferToolOutput?: boolean;
  /** Bounded row/byte pages and deferred large bodies for phones. */
  profile?: "mobile";
  /** Native conversation layout: complete prompt boundaries with bounded previews. */
  conversationWindow?: boolean;
  /** Bounded detail navigation within a previously returned activity window. */
  range?: { start: RunHistoryCursor; end: RunHistoryCursor };
  /** Opt in to full pages with a token and, on refresh, optional deltas. */
  historySync?: RunHistorySyncRequest;
}

export interface ReadRunHistoryContentPayload {
  runId: string;
  source: "artifact" | "tool-input" | "tool-output" | "turn-diff" | "plan";
  id: number;
  /** SQLite character offset, returned by the previous page. */
  offset?: number;
}

export interface RunHistoryContentPage {
  text: string;
  offset: number;
  nextOffset: number | null;
  totalChars: number;
}

export interface DeferredToolOutput {
  type: "mains/deferred-tool-output";
  preview: string;
  chars: number;
}

export function isDeferredToolOutput(value: unknown): value is DeferredToolOutput {
  return !!value && typeof value === "object" &&
    (value as DeferredToolOutput).type === "mains/deferred-tool-output";
}

export interface RunHistoryPage<A = RunArtifactResponse, C = ToolCallResponse, T = RunTurnResponse> {
  /** Absence, including on older servers, means a complete page. */
  historySync?: RunHistorySync;
  artifacts: A[];
  toolCalls: C[];
  turns: T[];
  start: RunHistoryCursor | null;
  end: RunHistoryCursor | null;
  last: RunHistoryCursor | null;
  hasOlder: boolean;
  hasNewer: boolean;
  /** Omitted rows remain available through ordinary mobile pages in this range. */
  activity?: { start: RunHistoryCursor; end: RunHistoryCursor; omittedCount: number };
}

/** Explicit input for an active turn. Settings stay owned by that turn. */
/** Snapshot taken before a device prepares input for a mutable conversation. */
export interface RunTarget {
  providerId: string;
  spaceId: string | null;
}

export interface RunCompactContextPayload {
  runId: string;
  accountId: string;
  expectedTarget: RunTarget;
}

export interface RunSteerPayload {
  expectedTarget?: RunTarget;
  runId: string;
  accountId: string;
  clientUserMessageId: string;
  message: string;
  asyncQuestionReply?: AsyncQuestionReply;
  attachments?: Array<{ name: string; type: string; data?: string; sourcePath?: string; mimeType: string }>;
  additionalContext?: Array<{ kind: "file" | "diff" | "selection" | "note"; ref?: string; content?: string; metadata?: Record<string, unknown> }>;
  contextIssues?: Array<{ provider: string; number?: number | null; title: string; body?: string | null }>;
  contextSignals?: Array<{ source: string; level: string; category: string; title: string; body?: string | null; stackTrace?: string | null; eventCount?: number }>;
  contextFiles?: Array<{ path: string; type?: "file" | "directory" }>;
  contextSkills?: Array<{ name: string; path?: string; mentionPath?: string; displayName?: string; description?: string; shortDescription?: string; iconSmall?: string; iconLarge?: string; brandColor?: string; scope?: string }>;
}

export interface RunInputStatusPayload {
  runId: string;
  accountId: string;
  clientUserMessageId: string;
  /** Frozen renderer input for recovering a confirmed, previously lost ACK. */
  input?: Omit<RunSteerPayload, "runId" | "accountId" | "clientUserMessageId">;
  delivery?: "queue" | "steer";
}

export interface RunSteerResponse {
  runId: string;
  turnId: string;
}
export type ToolCallStatus = "queued" | "running" | "done" | "error" | "canceled";

export interface RunResponse {
  sideChatParentId?: string;
  /** Paired devices should hide fork actions for unsupported or not-yet-started sessions. */
  forkUnavailable?: boolean;
  handoffUnavailable?: boolean;
  ownerBackendId?: string;
  isReplica?: boolean;
  id: string;
  accountId: string;
  workspaceId: string | null;
  collectionId: string | null;
  spaceId: string | null;
  providerId: string;
  /** Other providers that handled turns in this chat, ordered by last use. */
  previousProviderIds?: string[];
  mode: ModeId;
  model: string | null;
  /** Includes the conversation's next-message preferences and legacy execution settings. */
  configSnapshot?: Record<string, unknown> | null;
  title: string | null;
  goal: string | null;
  status: RunStatus;
  startedAt: Date | null;
  endedAt: Date | null;
  lastError: string | null;
  stopReason: string | null;
  isArchived: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface RunTurnResponse {
  id: number;
  runId: string;
  turnIndex: number;
  promptContent: string | null;
  responseContent: string | null;
  startedAt: Date | null;
  endedAt: Date | null;
  elapsedMs: number | null;
  status: RunTurnStatus;
  model: string | null;
  /** Mobile pre-handoff turns carry priorSession=true (cannot fork) and, when available, the original handoffProviderId. */
  metadata?: Record<string, unknown> | null;
  changes?: RunTurnChangesSummary | null;
  createdAt: Date;
}

export interface TurnFileChange {
  path: string;
  oldPath?: string;
  status: "added" | "modified" | "deleted" | "renamed";
  additions: number;
  deletions: number;
  binary: boolean;
  shared?: boolean;
}

export interface RunTurnChangesSummary {
  id: string;
  files: TurnFileChange[];
  /** Total count when a bounded phone preview omits the file list. */
  fileCount?: number;
  additions: number;
  deletions: number;
  truncated: boolean;
  undoneAt: Date | null;
}

export interface ToolCallResponse {
  id: number;
  runId: string | null;
  /** Provider-side tool-use id, stable within the run. */
  toolId: string | null;
  /** Provider tool-use id of the call that spawned this one. */
  parentToolCallId: string | null;
  toolName: string;
  status: ToolCallStatus;
  input: Record<string, unknown> | null;
  output: unknown;
  error: string | null;
  startedAt: Date | null;
  endedAt: Date | null;
  /** Provider lifecycle data, including `subagent` and `task`. */
  metadata: Record<string, unknown> | null;
  createdAt: Date;
  updatedAt: Date;
}

export type RunArtifactKind =
  | "patch"
  | "file"
  | "log"
  | "report"
  | "command_result"
  | "result"
  | "prompt_suggestion"
  | "image"
  | "document"
  | "visualization";

/**
 * `runArtifacts:getByRun` row. `metadata.kind` is the transcript's real
 * discriminator: "user-prompt" (a prompt), "thinking", "image",
 * "prompt_suggestion", or anything else (an assistant message).
 */
export interface RunArtifactResponse {
  /** Positive persisted row ID, or a stable negative ID for a selected output projection. */
  id: number;
  runId: string;
  kind: RunArtifactKind;
  path: string | null;
  content: string | null;
  metadata: Record<string, unknown> | null;
  createdAt: Date;
}

/**
 * `runArtifacts:readImage` — an image artifact's pixels for a paired device,
 * which has no path to the Mac's disk and no signed protocol to read it by.
 */
export interface ReadArtifactImagePayload {
  artifactId: number;
  /** Required for a derived output row (negative artifact ID). */
  runId?: string;
  /** Longest side the image is scaled down to before it travels; the Mac caps it. */
  maxSide?: number;
}

export interface ArtifactImage {
  /** `image/jpeg` once the Mac has scaled it; the file's own type when sent as is. */
  mime: string;
  base64: string;
  /**
   * The pixels' size, or null when the Mac sent the file untouched — a format
   * it cannot decode (WebP, GIF, HEIC) but the phone can; the phone measures it.
   */
  width: number | null;
  height: number | null;
}
/** Resolve a selected replica file into this backend's verified, read-only cache. */
export interface ResolveArtifactPathPayload { runId: string; artifactId?: number; sourcePath?: string }

/** Compact, durable prompt attachment. Bytes and host paths never live in history. */
export interface StoredAttachment {
  attachmentId: string;
  name: string;
  type: "image" | "document";
  mimeType: string;
  byteSize: number;
}

/** Upload input; sourcePath is restricted to backend-owned captures. */
export interface FileAttachment {
  name: string;
  type: "image" | "document";
  mimeType: string;
  data?: string;
  sourcePath?: string;
}

export interface ReadAttachmentImagePayload {
  runId: string;
  attachmentId: string;
  /** 256 for transcript tiles; capped at 1600 for an expanded preview. */
  maxSide?: number;
}

export interface ResolveAttachmentPathPayload {
  runId: string;
  attachmentId: string;
}

/** Fetched only when the user downloads an original, never with history. */
export interface AttachmentFile extends StoredAttachment {
  base64: string;
}

/** Antigravity's artifact directory relative to the backend user's home. */
export const ANTIGRAVITY_ARTIFACT_DIRECTORY = ".gemini/antigravity-cli/brain";

/**
 * `runs:readTextFile` — one Markdown link from a Work/Chat run directory
 * or a Gemini Code session's visible Antigravity artifacts.
 */
export interface ReadRunTextFilePayload {
  runId: string;
  filePath: string;
}

export interface RunTextFile {
  fileName: string;
  /** Path relative to the run or provider artifact directory. */
  relativePath: string;
  content: string;
}

/**
 * One user-facing file found in a Work/Chat run's managed execution directory.
 * Internal context snapshots and hidden files are excluded by the backend.
 */
export interface RunOutputFile {
  fileName: string;
  relativePath: string;
  absolutePath: string;
  size: number;
  modifiedAt: number;
}

/** `space:getAll` row — a run's home: it pins the provider and the mode. */
export interface SpaceRecord {
  id: string;
  name: string;
  slug: string;
  icon: string | null;
  providerId: string;
  mode: ModeId;
  model: string | null;
  sortOrder: number | null;
  isArchived: boolean | null;
}

/** `space:update` payload — the phone only ever changes the mode. */
export interface SpaceModePayload {
  mode: ModeId;
}

/**
 * `providers:getEnabled` row (subset). `config` is the provider's settings
 * blob; paired devices receive only safe run preferences and the Codex voice.
 */
export interface ProviderSummary {
  id: string;
  displayName: string;
  isEnabled: boolean;
  config?: Record<string, unknown> | null;
}

/** Reasoning-effort levels, low → high (mirror of mains `shared/effort-levels.ts`). */
export { EFFORT_LEVELS } from "./effort-levels";
export type { EffortLevel } from "./effort-levels";

/** `providers:getModels` row — the subset of the desktop's `ModelInfo` the picker shows. */
export interface ModelInfo {
  id: string;
  displayName: string;
  description?: string;
  isDefault?: boolean;
  supportsEffort?: boolean;
  supportedEffortLevels?: string[];
  supportsFastMode?: boolean;
  serviceTiers?: ModelServiceTier[];
}

/** `providers:modelsUpdated` push. */
export interface ProviderModelsUpdatedEvent {
  providerId: string;
}

/**
 * `providers:updateRunSettings` patch — only the keys present change.
 * `effortLevel` "" = reasoning off; `permissionMode` is one of the provider's
 * ids (see `lib/models`); `goalMode` / `planMode` are Codex-only.
 */
export interface UpdateRunSettingsPayload {
  effortLevel?: string;
  permissionMode?: string;
  fastMode?: boolean;
  goalMode?: boolean;
  planMode?: boolean;
  /** Codex voice preference; applies to the next realtime session. */
  realtimeVoice?: string;
}

/** `collections:list` row (subset). */
export interface CollectionResponse {
  id: string;
  name: string;
  icon: string | null;
  isArchived: boolean;
}

/** The subset of `runs:execute`'s payload the phone sends. */
/**
 * `providers:getSkills` row, as a paired device sees it. A narrowing of the
 * desktop's `SkillInfo`: what the composer's picker needs to list a skill and
 * echo it back as context, and nothing else.
 *
 * `iconSmall` / `iconLarge` are, for a plugin, its artwork inlined as a data
 * URL (or a remote https URL), which a device draws as is. Paired-device
 * discovery may omit large artwork and send only one small icon per row to
 * keep the catalogue within the mobile response budget; clients use a default
 * icon when artwork is absent. For any other skill
 * they are absolute paths on the Mac — a device cannot read those, and carries
 * them only so the value round-trips into the prompt's artifact metadata
 * untouched.
 */
export interface SkillSummary {
  name: string;
  displayName?: string;
  description?: string;
  shortDescription?: string;
  argumentHint?: string;
  /** False for skills the model invokes on its own — those never list. */
  userInvokable?: boolean;
  path?: string;
  iconSmall?: string;
  iconLarge?: string;
  brandColor?: string;
  /** "plugin" | "mac" | "user" | "project" | "system" — the picker's buckets. */
  scope?: string;
}

/** `providers:getCommands` row — a slash command the provider offers. */
export interface CommandSummary {
  name: string;
  description?: string;
  argumentHint?: string;
  /** False for internal commands; those never list. */
  userFacing?: boolean;
}

export interface StartRunPayload {
  conversationSettings?: ConversationSettings;
  accountId: string;
  spaceId: string;
  providerId: string;
  goal: string;
  /** Optional native Page context, separate from the visible user message. */
  atlasPageId?: string;
  workspaceId?: string;
  collectionId?: string;
  model?: string;
  /** Images/documents picked on the phone. */
  attachments?: FileAttachment[];
  /** Skills the composer attached — the Mac injects them and chips the prompt. */
  contextSkills?: SkillSummary[];
}

export interface StartRunResponse {
  runId: string;
}

export interface WorkspaceResponse {
  ownerBackendId?: string;
  isReplica?: boolean;
  id: string;
  projectId: string;
  name: string;
  rootPath: string;
  sortOrder: number;
  pinnedAt: Date | null;
  /** backlog | todo | in_progress | in_review | done | canceled | duplicate */
  status?: string;
  isArchived: boolean;
  updatedAt: Date;
}

/** `workspace:listGitStates` row, also the `workspace:gitStateChanged` push. */
export interface WorkspaceGitState {
  workspaceId: string;
  branch: string | null;
  /** False once the workspace's folder is gone from disk. */
  pathExists: boolean;
}

/** `workspace:getLatestDiffSummary` — the last diff snapshot, without its text. */
export interface WorkspaceDiffSummary {
  id: string;
  workspaceId: string;
  runId: string | null;
  /** `shortstat` is git's "3 files changed, 286 insertions(+), 5 deletions(-)". */
  stats: { shortstat: string; files: number; newFiles?: number } | null;
  createdAt: Date;
}

/** `projects:list` row (subset) — a workspace's parent, named and iconed. */
export interface ProjectResponse {
  id: string;
  name: string;
  icon: string | null;
  sortOrder: number;
  isArchived?: boolean;
}

// ── Push events (payload shapes from mains's preload `runs.on*` listeners) ──

/** `runs:diffUpdated` push — the Mac snapshotted a workspace's diff for a run. */
export interface RunDiffUpdatedEvent {
  runId: string;
  workspaceId: string | null;
  ts: number;
}

export interface RunStatusChangedEvent {
  runId: string;
  status: string;
  ts: number;
}

export interface RunEventPersistedEvent {
  runId: string;
  ts: number;
}

/** A live, successful PR creation tool result; never replayed from history. */
export interface RunPullRequestCreatedEvent {
  runId: string;
  workspaceId: string | null;
  mode: ModeId;
  toolCallId: number;
  url: string;
}

/**
 * `runs:ephemeralEvent` carries live message, thought and tool progress snapshots.
 * Clients discard these on disconnect and recover from normal run history.
 */
export interface RunEphemeralEvent {
  runId: string;
  event: {
    type: "artifact";
    kind: string;
    content?: string;
    metadata?: Record<string, unknown>;
    streamId?: string;
  };
  ts: number;
}

export interface RunUpdatedEvent {
  runId: string;
  ts: number;
}

// ── Approvals (mirror of runs.dto.ts ToolApprovalRequest / PendingApproval) ──

export type ApprovalKind = "tool_approval" | "ask_user" | "elicitation";

/** JSON-encoded in the approval response's answer field for opted-in questions. */
export interface StructuredQuestionAnswer {
  type: "mains/question-answer";
  selectedOptions: string[];
  customAnswer?: string;
}

/** The `runs:toolApprovalRequest` push — an agent waiting on the user. */
export interface ToolApprovalRequest {
  requestId: string;
  /** Opaque broker incarnation; echo with a response to reject stale decisions. */
  approvalToken?: string;
  runId: string;
  toolName: string;
  toolInput?: Record<string, unknown>;
  kind: ApprovalKind;
  header?: string;
  question?: string;
  options?: { label: string; description?: string }[];
  multiSelect?: boolean;
  questionAnswerFormat?: "structured";
  /** The question also accepts a free-form "Other" answer. */
  isOther?: boolean;
  isSecret?: boolean;
  /** Provider-requested timeout before the question auto-resolves. */
  autoResolutionMs?: number;
  serverName?: string;
  elicitationMode?: "form" | "url";
  /** Flat JSON Schema for a form elicitation. */
  requestedSchema?: Record<string, unknown>;
  url?: string;
  description?: string;
  /** Start on decline and disable implicit keyboard approval. */
  defaultToNo?: boolean;
  /** Only this call can be approved; offer no persistent permission grant. */
  suppressAlwaysAllowRule?: boolean;
  /** The provider can remember this exact shell command and directory for the conversation. */
  sessionApprovalScope?: "command";
  /** Claude could not run its Auto check. A person must review this call. */
  autoModeUnchecked?: boolean;
  timestamp: number;
}

/** `runs:listPendingApprovals` row: the request plus when the Mac auto-denies it. */
export interface PendingApproval extends ToolApprovalRequest {
  expiresAt: number;
}

export interface ToolApprovalResolvedEvent {
  requestId: string;
  approvalToken?: string;
}

/**
 * Body of `runs:toolApprovalResponse`. `answer` formats mirror the desktop's
 * dialog: chosen option labels joined with ", " or free text for a question;
 * a JSON-encoded StructuredQuestionAnswer for questions that opt in;
 * "acceptForSession" to allow a tool at the request's session scope; a JSON object
 * string for an elicitation form; "cancel" with approved: false to cancel it.
 */
export interface ToolApprovalResponse {
  requestId: string;
  approvalToken?: string;
  approved: boolean;
  answer?: string;
}

/** `account:get` — the phone needs the id for run mutations. */
export interface AccountResponse {
  id: string;
  displayName: string | null;
}

/** The subset of `runs:continue`'s payload the phone sends. */
export interface ContinueRunPayload {
  expectedTarget?: RunTarget;
  conversationSettings?: ConversationSettings;
  runId: string;
  accountId: string;
  /** The follow-up message to send. */
  message: string;
  /** Optional Page identity for a page-chat continuation. */
  atlasPageId?: string;
  /** Legacy model override; omitted = the conversation's saved model. */
  model?: string | null;
  /** Images/documents picked on the phone. */
  attachments?: FileAttachment[];
  /** Skills attached to this follow-up. */
  contextSkills?: SkillSummary[];
}

export interface ContinueRunResponse {
  runId: string;
  resumed: boolean;
}

/** Older Mains hosts unconditionally run a prompt on runs:fork. */
export const IDLE_FORK_CAPABILITY = "idleConversationFork";
/** Older hosts ignore an unknown message boundary and would fork the entire chat. */
export const CLAUDE_MESSAGE_FORK_CAPABILITY = "claudeMessageFork";

/** Only the server resolves this saved reply to a native transcript UUID. */
export function isClaudeForkReply(meta: Record<string, unknown>): meta is Record<string, unknown> & { providerMessageId: string } {
  return meta.source === "assistant.message" && typeof meta.providerMessageId === "string" &&
    !!meta.providerMessageId.trim() && (meta.messagePhase == null || meta.messagePhase === "final_answer") &&
    !meta.streaming && !meta.isFromSubagent && !meta.parentToolCallId && !meta.parentToolUseId &&
    !meta.agentId && !meta.voice && !meta.voiceWorkId;
}

/** The backend inherits the session, workspace, mode, model and policy. */
export interface ForkRunPayload {
  expectedTarget?: RunTarget;
  sourceRunId: string;
  accountId: string;
  /** Inclusive, completed Codex turn. Omit to branch the whole session. */
  lastTurnId?: string;
  /** Inclusive Claude reply, identified by a run-local report artifact. */
  lastMessageArtifactId?: number;
  /** Legacy callers can explicitly submit a prompt. Omit to open an idle chat. */
  message?: string;
}

export interface ForkRunResponse {
  runId: string;
  sourceRunId: string;
}

/** The broker's cap on how long any request may wait (user-input-broker.ts). */
export const APPROVAL_TIMEOUT_MS = 5 * 60 * 1000;

export function isTerminalRunStatus(status: string): boolean {
  return status === "succeeded" || status === "failed" || status === "canceled";
}
