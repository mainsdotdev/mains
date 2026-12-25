import type { ReviewSource } from "@mains/contracts/review-diff";
import { Select, type SelectOption } from "@/components/ui";

const SOURCES: SelectOption<ReviewSource>[] = [
  { value: "uncommitted", label: "Uncommitted" },
  { value: "branch", label: "Branch" },
];

/** What Review compares: work since the last commit, or everything on the branch. */
export function ReviewSourceSelect({ source, onChange }: {
  source: ReviewSource;
  onChange: (source: ReviewSource) => void;
}) {
  return <div className="w-32 shrink-0 [&>div>button]:h-7 [&>div>button]:min-w-0 [&>div>button]:px-2.5 [&>div>button]:py-0">
    <Select size="sm" aria-label="Changes to review" value={source} options={SOURCES} onChange={onChange} />
  </div>;
}
