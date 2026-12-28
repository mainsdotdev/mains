import { pauseRunQueue } from "../slices/runQueueSlice";
import { runOwnerKey } from "../../../../shared/ui-state-keys";
import { baseApi } from "./baseApi";
import { CHANNELS } from "../../../../shared/ipc-kit/channels";
import type { ModeId } from "../../../../shared/modes";
import type { ConversationSettings } from "@mains/contracts/run-settings";
import type { BackendOwnership } from "@mains/contracts/bridge";
import type { RunExperienceOptions, RunOutputFile } from "@mains/contracts/runs";
import type { Assistant } from "@mains/contracts/assistants";
import type { MentionableChat, MentionableChatsQuery } from "@mains/contracts/chat-mentions";
import type { AppDispatch, RootState } from "../index";
import { forgetDeletedUiContext } from "../ui-state-cleanup";
import { detachArchivedRun } from "../slices/workspaceSlice";

export type { RunOutputFile } from "@mains/contracts/runs";

export type RunStatus =
  | "queued"
  | "running"
  | "succeeded"
  | "failed"
  | "canceled";
export type RunContextKind =
  | "file"
  | "selection"
  | "diff"
  | "git"
  | "terminal"
  | "env"
  | "note";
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

export interface Run extends Partial<BackendOwnership> {
  assistantId?: string | null;
  id: string;
  accountId: string;
  workspaceId: string | null;
  chatSectionId?: string | null;
  sideChatParentId?: string;
  collectionId: string | null;
  spaceId: string | null;
  providerId: string;
  previousProviderIds?: string[];
  /** Experience mode snapshotted at run start (see shared/modes.ts). */
  mode: ModeId;
  model: string | null;
  title: string | null;
  goal: string | null;
  status: RunStatus;
  systemPrompt: string | null;
  configSnapshot: Record<string, unknown> | null;
  toolPolicySnapshot: Record<string, unknown> | null;
  startedAt: number | null;
  endedAt: number | null;
  lastError: string | null;
  sessionId: string | null;
  isArchived: boolean;
  /**
   * When the chat was pinned, or null. Uses the same wire timestamp as the
   * other run dates.
   */
  pinnedAt: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface ArchivedRunWorkspace {
  id: string;
  name: string;
  isArchived: boolean;
  /** The workspace's project icon — what the sidebar prints beside it. */
  icon: string | null;
}

/** The project a chat is filed under — its collection, named and iconed. */
export interface ArchivedRunCollection {
  id: string;
  name: string;
  icon: string | null;
}

export interface ArchivedRun extends Run {
  workspace: ArchivedRunWorkspace | null;
  collection: ArchivedRunCollection | null;
  assistant?: Pick<Assistant, "id" | "name" | "avatar"> | null;
}

export interface ActiveRunWorkspace {
  id: string;
  name: string;
}

/** A run with a live session, labelled with the workspace it is working in. */
export interface ActiveRun extends Run {
  workspace: ActiveRunWorkspace | null;
}

export type RecentRun = Run;

export interface CreateRunPayload {
  id: string;
  accountId: string;
  workspaceId?: string;
  collectionId?: string;
  spaceId?: string;
  providerId: string;
  model?: string;
  title?: string;
  goal?: string;
  status?: RunStatus;
  systemPrompt?: string;
  configSnapshot?: Record<string, unknown>;
  toolPolicySnapshot?: Record<string, unknown>;
}

export interface UpdateRunPayload {
  conversationSettings?: ConversationSettings;
  title?: string;
  goal?: string;
  status?: RunStatus;
  model?: string;
  systemPrompt?: string;
  configSnapshot?: Record<string, unknown>;
  toolPolicySnapshot?: Record<string, unknown>;
  startedAt?: number;
  endedAt?: number;
  lastError?: string;
}

export interface RunContext {
  id: number;
  runId: string;
  kind: RunContextKind;
  ref: string | null;
  content: string | null;
  entityId: string | null;
  contentHash: string | null;
  metadata: Record<string, unknown> | null;
  createdAt: number;
}

export interface CreateRunContextPayload {
  runId: string;
  kind: RunContextKind;
  ref?: string;
  content?: string;
  entityId?: string;
  contentHash?: string;
  metadata?: Record<string, unknown>;
}

export interface RunArtifact {
  id: number;
  runId: string;
  kind: RunArtifactKind;
  path: string | null;
  content: string | null;
  entityId: string | null;
  contentHash: string | null;
  metadata: Record<string, unknown> | null;
  createdAt: number;
}

export interface CreateRunArtifactPayload {
  runId: string;
  kind: RunArtifactKind;
  path?: string;
  content?: string;
  entityId?: string;
  contentHash?: string;
  metadata?: Record<string, unknown>;
}


export type RunTurnStatus = "active" | "completed";

export interface ModelUsageEntry {
  costUSD: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadInputTokens: number;
  cacheCreationInputTokens: number;
  webSearchRequests?: number;
  contextWindow?: number;
  maxOutputTokens?: number;
}

export interface RunTurn {
  id: number;
  runId: string;
  turnIndex: number;
  promptContent: string | null;
  responseContent: string | null;
  startedAt: number | null;
  endedAt: number | null;
  elapsedMs: number | null;
  status: RunTurnStatus;
  inputTokens: number | null;
  outputTokens: number | null;
  cacheReadTokens: number | null;
  cacheWriteTokens: number | null;
  costMicros: number | null;
  model: string | null;
  modelUsage: Record<string, ModelUsageEntry> | null;
  metadata: Record<string, unknown> | null;
  /** What this turn did to the working tree; null when it changed nothing. */
  changes?: RunTurnChanges | null;
  createdAt: number;
}

export type TurnFileChangeStatus = "added" | "modified" | "deleted" | "renamed";

export interface TurnFileChange {
  path: string;
  /** Path before the move — set only when `status` is "renamed". */
  oldPath?: string;
  status: TurnFileChangeStatus;
  additions: number;
  deletions: number;
  binary: boolean;
  /** A parallel run in the same worktree may have written this file too; the turn can't be undone. */
  shared?: boolean;
}

/** A turn's changes as the transcript card shows them (see CONTEXT.md "turn changes"). */
export interface RunTurnChanges {
  id: string;
  files: TurnFileChange[];
  additions: number;
  deletions: number;
  /** Legacy records may have an incomplete patch; new records are stored in full. */
  truncated: boolean;
  undoneAt: number | null;
}

export interface RunTurnChangesDiff extends RunTurnChanges {
  diffText: string;
}

export interface RunTurnRef {
  runId: string;
  turnId: number;
}

export const runsApi = baseApi.injectEndpoints({
  endpoints: (builder) => ({
    getRuns: builder.query<Run[], number | void>({
      query: (limit) => ({
        handler: CHANNELS.runs.getAll,
        args: limit ? [limit] : [],
      }),
      providesTags: ["Runs"],
    }),

    listArchivedRuns: builder.query<ArchivedRun[], void>({
      query: () => ({ handler: CHANNELS.runs.listArchived }),
      // The response embeds the labels this list groups by — workspace name and
      // archive state, project icon, collection, and Mate name and avatar.
      providesTags: ["Runs", "Workspaces", "Projects", "Collections", "Assistants"],
    }),

    listActiveRuns: builder.query<ActiveRun[], void>({
      query: () => ({ handler: CHANNELS.runs.listActive }),
      // Workspace renames change the label the dock prints, so both aggregates
      // can make this list stale.
      providesTags: ["Runs", "Workspaces"],
    }),

    listRecentRuns: builder.query<
      RecentRun[],
      RunExperienceOptions
    >({
      query: (options) => ({
        handler: CHANNELS.runs.listRecent,
        args: [options],
      }),
      // Coarse "Runs" keeps every run mutation refreshing this for free;
      // "RunsRecent" lets the runs:updated title event invalidate only this.
      providesTags: ["Runs", "RunsRecent", "Collections"],
    }),

    /** Runs named by an event, for callers whose bounded lists left them out. */
    getRunsByIds: builder.query<Run[], string[]>({
      async queryFn(ids, _api, _extra, baseQuery) {
        const replies = await Promise.all(ids.map((id) =>
          baseQuery({ handler: CHANNELS.runs.getById, args: [id], timeoutMs: 10_000 })));
        return { data: replies.flatMap(({ data }) => data ? [data as Run] : []) };
      },
      providesTags: ["Runs"],
    }),

    /** Chats offered in the composer's `@` menu. */
    listMentionableChats: builder.query<MentionableChat[], MentionableChatsQuery>({
      query: (input) => ({
        handler: CHANNELS.runs.listMentionableChats,
        args: [input],
      }),
      providesTags: ["Runs", "RunsRecent"],
    }),

    // Absence rule: a missing run arrives as null data, not an error.
    getRunById: builder.query<Run | null, string>({
      query: (id) => ({
        handler: CHANNELS.runs.getById,
        args: [id],
        timeoutMs: 10_000,
      }),
      providesTags: (run, _error, id) => run?.mode === "developer" && run.workspaceId && !run.isReplica
        ? [{ type: "Runs", id }, "ChatSections"]
        : [{ type: "Runs", id }],
    }),

    listRunOutputFiles: builder.query<RunOutputFile[], string>({
      query: (runId) => ({
        handler: CHANNELS.runs.listOutputFiles,
        args: [runId],
      }),
      providesTags: (_result, _error, runId) => [
        { type: "RunOutputs", id: runId },
      ],
    }),

    getRunsByAccount: builder.query<
      Run[],
      { accountId: string; limit?: number }
    >({
      query: ({ accountId, limit }) => ({
        handler: CHANNELS.runs.getByAccount,
        args: [accountId, limit],
      }),
      providesTags: ["Runs"],
    }),

    getRunsByWorkspace: builder.query<
      Run[],
      {
        workspaceId: string;
        providerId?: string;
        mode?: ModeId;
        limit?: number;
      }
    >({
      query: ({ workspaceId, ...options }) => ({
        handler: CHANNELS.runs.getByWorkspace,
        args: [workspaceId, options],
      }),
      providesTags: ["Runs"],
    }),

    getRunsByStatus: builder.query<
      Run[],
      { accountId: string; status: RunStatus }
    >({
      query: ({ accountId, status }) => ({
        handler: CHANNELS.runs.getByStatus,
        args: [accountId, status],
      }),
      providesTags: ["Runs"],
    }),

    createRun: builder.mutation<string, CreateRunPayload>({
      query: (payload) => ({
        handler: CHANNELS.runs.create,
        args: [payload],
      }),
      invalidatesTags: ["Runs"],
    }),

    updateRun: builder.mutation<Run, { id: string; payload: UpdateRunPayload }>(
      {
        query: ({ id, payload }) => ({
          handler: CHANNELS.runs.update,
          args: [id, payload],
        }),
        // `RunsRecent` too: the chat sidebar reads that list, and a renamed
        // chat has to change there — that is where the rename happens.
        invalidatesTags: (run, _error, { id, payload }) => [
          "Runs",
          "RunsRecent",
          { type: "Runs", id },
          ...(run?.assistantId && payload.title !== undefined ? ["AssistantChats" as const] : []),
        ],
      },
    ),

    moveRunToCollection: builder.mutation<
      Run,
      { runId: string; accountId: string; collectionId: string | null }
    >({
      query: (payload) => ({
        handler: CHANNELS.runs.moveToCollection,
        args: [payload],
      }),
      invalidatesTags: ["Runs", "RunsRecent", "Collections"],
    }),

    setRunPinned: builder.mutation<
      Run,
      { runId: string; accountId: string; pinned: boolean }
    >({
      query: (payload) => ({
        handler: CHANNELS.runs.setPinned,
        args: [payload],
      }),
      invalidatesTags: ["Runs", "RunsRecent"],
    }),

    startRun: builder.mutation<Run, string>({
      query: (id) => ({
        handler: CHANNELS.runs.start,
        args: [id],
      }),
      invalidatesTags: (_result, _error, id) => ["Runs", { type: "Runs", id }],
    }),

    completeRun: builder.mutation<Run, string>({
      query: (id) => ({
        handler: CHANNELS.runs.complete,
        args: [id],
      }),
      invalidatesTags: (_result, _error, id) => ["Runs", { type: "Runs", id }],
    }),

    failRun: builder.mutation<Run, { id: string; error: string }>({
      query: ({ id, error }) => ({
        handler: CHANNELS.runs.fail,
        args: [id, error],
      }),
      invalidatesTags: (_result, _error, { id }) => [
        "Runs",
        { type: "Runs", id },
      ],
    }),

    cancelRun: builder.mutation<Run, string>({
      query: (id) => ({
        handler: CHANNELS.runs.cancel,
        args: [id],
      }),
      invalidatesTags: (_result, _error, id) => ["Runs", { type: "Runs", id }],
    }),

    abortRun: builder.mutation<void, string>({
      async queryFn(runId, { dispatch, getState }, _extra, baseQuery) {
        const backendId = (getState() as RootState).backends.activeBackendId ?? "local";
        dispatch(pauseRunQueue({ ownerKey: runOwnerKey(backendId, runId), reason: "Run stopped. Queued messages are paused." }));
        const result = await baseQuery({ handler: CHANNELS.runs.abort, args: [runId] });
        return result.error ? { error: result.error } : { data: undefined };
      },
      invalidatesTags: (_result, _error, runId) => ["Runs", { type: "Runs", id: runId }],
    }),

    deleteRun: builder.mutation<void, string>({
      async queryFn(id, { dispatch, getState }, _extra, baseQuery) {
        const backendId = (getState() as RootState).backends.activeBackendId ?? "local";
        const result = await baseQuery({ handler: CHANNELS.runs.delete, args: [id] });
        if (result.error) return { error: result.error };
        forgetDeletedUiContext(dispatch as AppDispatch, { backendId, kind: "run", id }, (getState() as RootState).runQueue?.byOwner);
        return { data: undefined };
      },
      invalidatesTags: ["Runs", "AssistantChats"],
    }),

    archiveRun: builder.mutation<Run, string>({
      async queryFn(id, { dispatch, getState }, _extra, baseQuery) {
        const backendId = (getState() as RootState).backends.activeBackendId ?? "local";
        const result = await baseQuery({ handler: CHANNELS.runs.archive, args: [id] });
        if (result.error) return { error: result.error };
        dispatch(pauseRunQueue({ ownerKey: runOwnerKey(backendId, id), reason: "This conversation is archived." }));
        dispatch(detachArchivedRun({ backendId, runId: id }));
        return { data: result.data as Run };
      },
      invalidatesTags: (run, _error, id) => ["Runs", { type: "Runs", id }, ...(run?.assistantId ? ["AssistantChats" as const] : [])],
    }),

    unarchiveRun: builder.mutation<Run, string>({
      query: (id) => ({
        handler: CHANNELS.runs.unarchive,
        args: [id],
      }),
      invalidatesTags: (run, _error, id) => ["Runs", { type: "Runs", id }, ...(run?.assistantId ? ["AssistantChats" as const] : [])],
    }),

    getRunContext: builder.query<RunContext[], string>({
      query: (runId) => ({
        handler: CHANNELS.runContext.getByRun,
        args: [runId],
      }),
      providesTags: (_result, _error, runId) => [
        { type: "RunContext", id: runId },
      ],
    }),

    addRunContext: builder.mutation<number, CreateRunContextPayload>({
      query: (payload) => ({
        handler: CHANNELS.runContext.add,
        args: [payload],
      }),
      invalidatesTags: (_result, _error, { runId }) => [
        "RunContext",
        { type: "RunContext", id: runId },
      ],
    }),

    removeRunContext: builder.mutation<void, { id: number; runId: string }>({
      query: ({ id }) => ({
        handler: CHANNELS.runContext.remove,
        args: [id],
      }),
      invalidatesTags: (_result, _error, { runId }) => [
        "RunContext",
        { type: "RunContext", id: runId },
      ],
    }),

    getRunArtifacts: builder.query<RunArtifact[], string>({
      query: (runId) => ({
        handler: CHANNELS.runArtifacts.getByRun,
        args: [runId],
      }),
      providesTags: (_result, _error, runId) => [
        { type: "RunArtifacts", id: runId },
      ],
    }),

    addRunArtifact: builder.mutation<number, CreateRunArtifactPayload>({
      query: (payload) => ({
        handler: CHANNELS.runArtifacts.add,
        args: [payload],
      }),
      invalidatesTags: (_result, _error, { runId }) => [
        "RunArtifacts",
        { type: "RunArtifacts", id: runId },
      ],
    }),

    removeRunArtifact: builder.mutation<void, { id: number; runId: string }>({
      query: ({ id }) => ({
        handler: CHANNELS.runArtifacts.remove,
        args: [id],
      }),
      invalidatesTags: (_result, _error, { runId }) => [
        "RunArtifacts",
        { type: "RunArtifacts", id: runId },
      ],
    }),


    executeReview: builder.mutation<
      { runId: string },
      {
        accountId: string;
        workspaceId: string;
        spaceId?: string;
        providerId: string;
        target: {
          type: "uncommittedChanges" | "baseBranch" | "commit" | "custom";
          branch?: string;
          sha?: string;
          title?: string;
          instructions?: string;
        };
        model?: string;
        conversationSettings?: ConversationSettings;
        systemPrompt?: string;
        configSnapshot?: Record<string, unknown>;
        toolPolicySnapshot?: Record<string, unknown>;
      }
    >({
      query: (payload) => ({
        handler: CHANNELS.runs.executeReview,
        args: [payload],
      }),
      invalidatesTags: ["Runs"],
    }),

    getRunTurns: builder.query<RunTurn[], string>({
      query: (runId) => ({
        handler: CHANNELS.runTurns.getByRun,
        args: [runId],
      }),
      providesTags: (_result, _error, runId) => [
        { type: "RunTurns", id: runId },
      ],
    }),

    getRunFollowUpSuggestion: builder.query<string | null, RunTurnRef>({
      query: ({ runId, turnId }) => ({
        handler: CHANNELS.runs.getFollowUpSuggestion,
        args: [runId, turnId],
      }),
    }),

    getRunTurnChangesDiff: builder.query<RunTurnChangesDiff | null, RunTurnRef>({
      query: ({ runId, turnId }) => ({
        handler: CHANNELS.runTurns.getChangesDiff,
        args: [runId, turnId],
      }),
      providesTags: (_result, _error, { runId }) => [
        { type: "RunTurns", id: runId },
      ],
    }),

    undoRunTurnChanges: builder.mutation<RunTurnChanges, RunTurnRef>({
      query: ({ runId, turnId }) => ({
        handler: CHANNELS.runTurns.undoChanges,
        args: [runId, turnId],
      }),
      invalidatesTags: (_result, _error, { runId }) => [
        { type: "RunTurns", id: runId },
      ],
    }),

  }),
});

export const {
  useGetRunsQuery,
  useLazyGetRunsQuery,
  useListArchivedRunsQuery,
  useListActiveRunsQuery,
  useListRecentRunsQuery,
  useListMentionableChatsQuery,
  useGetRunByIdQuery,
  useGetRunsByIdsQuery,
  useLazyGetRunByIdQuery,
  useListRunOutputFilesQuery,
  useGetRunsByAccountQuery,
  useLazyGetRunsByAccountQuery,
  useGetRunsByWorkspaceQuery,
  useLazyGetRunsByWorkspaceQuery,
  useGetRunsByStatusQuery,
  useLazyGetRunsByStatusQuery,
  useCreateRunMutation,
  useUpdateRunMutation,
  useMoveRunToCollectionMutation,
  useSetRunPinnedMutation,
  useStartRunMutation,
  useCompleteRunMutation,
  useFailRunMutation,
  useCancelRunMutation,
  useAbortRunMutation,
  useDeleteRunMutation,
  useArchiveRunMutation,
  useUnarchiveRunMutation,
  useGetRunContextQuery,
  useLazyGetRunContextQuery,
  useAddRunContextMutation,
  useRemoveRunContextMutation,
  useGetRunArtifactsQuery,
  useLazyGetRunArtifactsQuery,
  useAddRunArtifactMutation,
  useRemoveRunArtifactMutation,
  useGetRunTurnsQuery,
  useGetRunFollowUpSuggestionQuery,
  useLazyGetRunTurnsQuery,
  useGetRunTurnChangesDiffQuery,
  useUndoRunTurnChangesMutation,
  useExecuteReviewMutation,
} = runsApi;
