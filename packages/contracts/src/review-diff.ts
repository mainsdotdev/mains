/**
 * What a Review pane shows: the working tree since HEAD, the working tree since
 * the branch left its base, or one commit on its own.
 */
export type ReviewSource = "uncommitted" | "branch" | "commit";

/** A diff read live from git for Review. */
export interface ReviewDiff {
  diffText: string;
  /** Every changed path, including the ones whose patch was left out of `diffText`. */
  files: string[];
  additions: number;
  deletions: number;
  /** Files listed without a patch because the diff outgrew its budget. */
  omittedFiles: number;
}

/** Everything a branch changed since it left its base, uncommitted and untracked work included. */
export interface ReviewBranchDiff extends ReviewDiff {
  /** The branch compared with, by its plain name ("main", even when read from origin/main). */
  baseBranch: string;
}

export interface ReviewCommit {
  sha: string;
  subject: string;
  author: string;
  /** ISO 8601. */
  committedAt: string;
}

/** The most commits one list carries. */
export const REVIEW_COMMIT_LIMIT = 100;

export interface ReviewCommitList {
  /** Newest first. */
  commits: ReviewCommit[];
  /** The base these commits are not on; null when they are simply the recent history. */
  baseBranch: string | null;
}

/** A full SHA-1 or SHA-256 object name. */
export function isCommitSha(value: unknown): value is string {
  return typeof value === "string" && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(value);
}
