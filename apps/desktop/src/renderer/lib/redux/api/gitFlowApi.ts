// Git Flow API — deterministic commit / push / PR operations driven from the
// git-actions panel (no chat agent). Mutations invalidate the workspace diff
// and activity caches so the Changes tab / activity feed refresh in place.

import { baseApi } from "./baseApi";
import { CHANNELS } from "../../../../shared/ipc-kit/channels";
import type { GitHubCliStatus } from "@mains/contracts/github-cli";
import type { CreatePrPayload, CreatePrResult } from "@mains/contracts/pr-attachments";
import type { ReviewBranchDiff, ReviewCommitList, ReviewDiff } from "@mains/contracts/review-diff";

export interface GitFlowStatus {
  branch: string;
  baseBranch: string | null;
  ahead: number;
  behind: number;
  hasUpstream: boolean;
  hasRemote: boolean;
  additions: number;
  deletions: number;
  changedFiles: number;
  /** The changed files with their line counts and status, from the same snapshot as the totals. */
  files: ChangedFile[];
  isDefaultBranch: boolean;
}

/**
 * Same letters the Changes tab paints. Kept in step with
 * `ChangedFileStatus` on the git-flow service.
 */
export type ChangedFileStatus =
  | "added"
  | "untracked"
  | "deleted"
  | "renamed"
  | "modified";

export interface ChangedFile {
  /** Repo-relative path. */
  path: string;
  additions: number;
  deletions: number;
  /** Created since the last commit — discarding it deletes it. */
  isNew: boolean;
  status: ChangedFileStatus;
  /** Previous path when `status` is "renamed". */
  oldPath?: string;
}

export interface PublishPreflight {
  ghReady: boolean;
  login: string | null;
  suggestedName: string;
  branch: string;
  hasRemote: boolean;
  notReadyReason?: string;
}

export interface PublishResult {
  url: string;
  branch: string;
  owner: string;
  repo: string;
}

export interface PublishRepoPayload {
  operationId?: string;
  workspaceId: string;
  ownerRepo: string;
  visibility: "private" | "public";
  remoteName?: string;
  protocol: "ssh" | "https";
}

export interface CommitResult {
  hash: string;
  summary: string;
  pushed: boolean;
}

export interface PullResult {
  branch: string;
  /** Commits fast-forwarded in. 0 means the branch was already up to date. */
  received: number;
}

export interface CommitGitFlowPayload {
  operationId?: string;
  workspaceId: string;
  message?: string;
  includeUnstaged?: boolean;
  providerId?: string;
  model?: string;
  push?: boolean;
}

export type CreatePrGitFlowPayload = CreatePrPayload;

export const gitFlowApi = baseApi.injectEndpoints({
  endpoints: (builder) => ({
    getGitFlowStatus: builder.query<GitFlowStatus | null, string>({
      query: (workspaceId) => ({
        handler: CHANNELS.gitFlow.getStatus,
        args: [workspaceId],
      }),
      keepUnusedDataFor: 30,
      // Intentionally untagged: this is the panel's own live read. Keeping it
      // off the WorkspaceDiffs tag stops the on-open resync (which refreshes
      // the sidebar) from triggering a redundant refetch here. The component
      // refetches this explicitly after commit/push instead.
    }),

    // Review's Branch view. Computed from git on every read and never stored, so
    // the uncommitted counts in the sidebar and session panel stay as they are.
    // The shared tag refreshes it whenever the working tree or HEAD moves.
    getBranchDiff: builder.query<ReviewBranchDiff, string>({
      query: (workspaceId) => ({
        handler: CHANNELS.gitFlow.getBranchDiff,
        args: [workspaceId],
      }),
      // Diff text can be huge; drop it quickly when no subscribers remain.
      keepUnusedDataFor: 15,
      providesTags: (_result, _error, workspaceId) => [
        { type: "WorkspaceDiffs", id: workspaceId },
      ],
    }),

    getReviewCommits: builder.query<ReviewCommitList, string>({
      query: (workspaceId) => ({
        handler: CHANNELS.gitFlow.listCommits,
        args: [workspaceId],
      }),
      keepUnusedDataFor: 15,
      providesTags: (_result, _error, workspaceId) => [
        { type: "WorkspaceDiffs", id: workspaceId },
      ],
    }),

    // Untagged: a commit never changes, so nothing can make this diff outdated.
    getCommitDiff: builder.query<ReviewDiff, { workspaceId: string; sha: string }>({
      query: ({ workspaceId, sha }) => ({
        handler: CHANNELS.gitFlow.getCommitDiff,
        args: [workspaceId, sha],
      }),
    }),

    commitGitFlow: builder.mutation<CommitResult, CommitGitFlowPayload>({
      query: (payload) => ({
        handler: CHANNELS.gitFlow.commit,
        args: [payload],
      }),
      invalidatesTags: (_result, _error, { workspaceId }) => [
        { type: "WorkspaceDiffs", id: workspaceId },
      ],
    }),

    pushGitFlow: builder.mutation<CommitResult, string>({
      query: (workspaceId) => ({
        handler: CHANNELS.gitFlow.push,
        args: [workspaceId],
      }),
      invalidatesTags: (_result, _error, workspaceId) => [
        { type: "WorkspaceDiffs", id: workspaceId },
      ],
    }),

    // Fast-forward from upstream and refresh the diff after HEAD moves.
    pullGitFlow: builder.mutation<PullResult, string>({
      query: (workspaceId) => ({
        handler: CHANNELS.gitFlow.pull,
        args: [workspaceId],
      }),
      invalidatesTags: (_result, _error, workspaceId) => [
        { type: "WorkspaceDiffs", id: workspaceId },
      ],
    }),

    createPrGitFlow: builder.mutation<CreatePrResult, CreatePrGitFlowPayload>({
      query: (payload) => ({
        handler: CHANNELS.gitFlow.createPr,
        args: [payload],
      }),
      invalidatesTags: (_result, _error, { workspaceId }) => [
        { type: "WorkspaceDiffs", id: workspaceId },
      ],
    }),

    generateCommitMessageGitFlow: builder.mutation<
      string,
      {
        workspaceId: string;
        providerId: string;
        model?: string;
        includeUnstaged?: boolean;
        /** Read-only prefill: summarize without staging as a side effect. */
        preview?: boolean;
      }
    >({
      query: (payload) => ({
        handler: CHANNELS.gitFlow.generateCommitMessage,
        args: [payload],
      }),
    }),

    generatePrBodyGitFlow: builder.mutation<
      { title: string; body: string },
      {
        workspaceId: string;
        providerId: string;
        model?: string;
        /** Base the PR will target — the summary describes the diff against it. */
        base?: string;
      }
    >({
      query: (payload) => ({
        handler: CHANNELS.gitFlow.generatePrBody,
        args: [payload],
      }),
    }),

    getGitHubCliStatus: builder.query<GitHubCliStatus, void | true>({
      query: (includeProfile) => ({
        handler: CHANNELS.gitFlow.getGitHubCliStatus,
        args: includeProfile ? [true] : undefined,
      }),
    }),

    getPublishPreflight: builder.query<PublishPreflight, string>({
      query: (workspaceId) => ({
        handler: CHANNELS.gitFlow.getPublishPreflight,
        args: [workspaceId],
      }),
      keepUnusedDataFor: 0,
    }),

    publishRepo: builder.mutation<PublishResult, PublishRepoPayload>({
      query: (payload) => ({
        handler: CHANNELS.gitFlow.publish,
        args: [payload],
      }),
      // A published repo now has a remote — refresh the workspace diff (sidebar)
      // and projects cache. The panel refetches its own gitFlow status directly.
      invalidatesTags: (_result, _error, { workspaceId }) => [
        { type: "WorkspaceDiffs", id: workspaceId },
        "Projects",
      ],
    }),
  }),
});

export const {
  useGetGitFlowStatusQuery,
  useGetBranchDiffQuery,
  useGetReviewCommitsQuery,
  useGetCommitDiffQuery,
  useCommitGitFlowMutation,
  usePushGitFlowMutation,
  usePullGitFlowMutation,
  useCreatePrGitFlowMutation,
  useGenerateCommitMessageGitFlowMutation,
  useGeneratePrBodyGitFlowMutation,
  useGetGitHubCliStatusQuery,
  useGetPublishPreflightQuery,
  usePublishRepoMutation,
} = gitFlowApi;
