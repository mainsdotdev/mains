/** What a Review pane compares the working tree with: HEAD, or the point the branch left its base. */
export type ReviewSource = "uncommitted" | "branch";

/** Everything a branch changed since it left its base, uncommitted and untracked work included. */
export interface ReviewBranchDiff {
  /** The branch compared with, by its plain name ("main", even when read from origin/main). */
  baseBranch: string;
  diffText: string;
  /** Every changed path, including the ones whose patch was left out of `diffText`. */
  files: string[];
  additions: number;
  deletions: number;
  /** Files listed without a patch because the diff outgrew its budget. */
  omittedFiles: number;
}
