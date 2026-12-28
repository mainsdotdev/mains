import { useMemo } from "react";
import { REVIEW_COMMIT_LIMIT, type ReviewCommit, type ReviewSource } from "@mains/contracts/review-diff";
import { Select, type SelectOption } from "@/components/ui";
import { cn } from "@/lib/cn";
import { formatDate } from "@/lib/format-date";

const SOURCES: SelectOption<ReviewSource>[] = [
  { value: "uncommitted", label: "Uncommitted" },
  { value: "branch", label: "Branch" },
  { value: "commit", label: "Commits" },
];
const COMPACT = "[&>div>button]:h-7 [&>div>button]:min-w-0 [&>div>button]:px-2.5 [&>div>button]:py-0";
/** Below this the whole list is in view and a search field only takes room. */
const SEARCHABLE_COMMITS = 8;

/** What Review shows: work since the last commit, everything on the branch, or one commit. */
export function ReviewSourceSelect({ source, onChange }: {
  source: ReviewSource;
  onChange: (source: ReviewSource) => void;
}) {
  return <div className={cn("w-32 shrink-0", COMPACT)}>
    <Select size="sm" aria-label="Changes to review" value={source} options={SOURCES} onChange={onChange} />
  </div>;
}

export function ReviewCommitSelect({ commits, commit, baseBranch, onChange }: {
  commits: readonly ReviewCommit[];
  commit: ReviewCommit;
  baseBranch: string | null;
  onChange: (sha: string) => void;
}) {
  const options = useMemo(() => {
    const scope = baseBranch ? `Since ${baseBranch}` : "Recent commits";
    const group = commits.length >= REVIEW_COMMIT_LIMIT ? `${scope} · newest ${REVIEW_COMMIT_LIMIT}` : scope;
    return commits.map(({ sha, subject, author, committedAt }): SelectOption => ({
      value: sha, label: subject || "(no message)", group,
      description: `${sha.slice(0, 7)} · ${author} · ${formatDate(committedAt)}`,
    }));
  }, [commits, baseBranch]);
  // The basis keeps the subject readable: in a narrow pane the file count gives way first.
  return <div className={cn("min-w-20 max-w-88 shrink grow basis-56", COMPACT)}>
    <Select size="sm" aria-label="Commit to review" value={commit.sha} options={options} onChange={onChange}
      dropdownClassName="min-w-72" dropdownMaxHeight={24}
      searchable={commits.length > SEARCHABLE_COMMITS} searchPlaceholder="Search commits" emptyMessage="No matching commits" />
  </div>;
}
