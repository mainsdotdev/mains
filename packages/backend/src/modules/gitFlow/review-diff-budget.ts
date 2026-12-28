/**
 * Bounds the diff text Review receives. The uncommitted diff is naturally small;
 * a long-lived branch is not, and one regenerated lockfile can outweigh all of it.
 *
 * Whole files are kept or left out, never cut mid-hunk: a partial patch would
 * read as the file's full change. Smaller files are kept first, so one huge file
 * costs only itself. Pure: text in, text out.
 */
export const MAX_REVIEW_DIFF_CHARS = 2_000_000;

export function budgetReviewDiff(
  diffText: string,
  maxChars = MAX_REVIEW_DIFF_CHARS,
): { diffText: string; omittedFiles: number } {
  if (diffText.length <= maxChars) return { diffText, omittedFiles: 0 };
  const sections = diffText.split(/^(?=diff --git )/m).filter((section) => section.trim());
  const kept = new Set<number>();
  let used = 0;
  const bySize = sections.map((_, index) => index).sort((a, b) => sections[a].length - sections[b].length);
  for (const index of bySize) {
    if (used + sections[index].length > maxChars) break;
    used += sections[index].length;
    kept.add(index);
  }
  return {
    diffText: sections.filter((_, index) => kept.has(index)).join(""),
    omittedFiles: sections.length - kept.size,
  };
}
