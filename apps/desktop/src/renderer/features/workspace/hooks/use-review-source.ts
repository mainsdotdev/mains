import { useState } from "react";
import type { ReviewCommit, ReviewDiff, ReviewSource } from "@mains/contracts/review-diff";
import { extractErrorMessage } from "@/lib/extract-error-message";
import { useGetBranchDiffQuery, useGetCommitDiffQuery, useGetLatestWorkspaceDiffQuery, useGetReviewCommitsQuery } from "@/lib/redux/api";

const NO_COMMITS: readonly ReviewCommit[] = [];

/**
 * What one Review pane shows. Only the picked source is read. Uncommitted comes
 * from the stored snapshot; Branch and Commits are read from git and never stored.
 */
export function useReviewSource(workspaceId: string) {
  const [source, setSource] = useState<ReviewSource>("uncommitted");
  const [pickedSha, setPickedSha] = useState<string | null>(null);
  const uncommitted = useGetLatestWorkspaceDiffQuery(workspaceId, { skip: source !== "uncommitted" });
  const branch = useGetBranchDiffQuery(workspaceId, { skip: source !== "branch", refetchOnMountOrArgChange: true });
  const history = useGetReviewCommitsQuery(workspaceId, { skip: source !== "commit", refetchOnMountOrArgChange: true });
  const list = source === "commit" ? history.currentData : undefined;
  const commits = list?.commits ?? NO_COMMITS;
  // An amended or rebased commit leaves the list; fall back to the newest one.
  const commit = commits.find((entry) => entry.sha === pickedSha) ?? commits[0];
  const commitDiff = useGetCommitDiffQuery({ workspaceId, sha: commit?.sha ?? "" }, { skip: !commit, refetchOnFocus: false });

  const live = source === "branch" ? branch : source === "commit" ? (commit ? commitDiff : history) : null;
  const liveDiff: ReviewDiff | undefined = source === "branch" ? branch.currentData : commit ? commitDiff.currentData : undefined;
  return {
    source, setSource,
    commits, commit, pickCommit: setPickedSha,
    /** The base the listed commits are not on; null when they are the recent history. */
    commitsBase: list?.baseBranch ?? null,
    baseBranch: source === "branch" ? branch.currentData?.baseBranch : undefined,
    /** Undefined while loading, null for an authoritative empty snapshot. */
    snapshot: source === "uncommitted" ? uncommitted.currentData : liveDiff,
    /** Totals and left-out files, known only for the sources read from git. */
    liveDiff,
    isFetching: source === "uncommitted" ? uncommitted.isFetching : !!live?.isFetching || (source === "commit" && history.isFetching),
    error: live?.isError && !live.isFetching ? extractErrorMessage(live.error, "Failed to load the changes.") : null,
  };
}
