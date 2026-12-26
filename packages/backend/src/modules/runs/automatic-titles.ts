/** Shown until a better title arrives, and kept when none does. */
export function fallbackTitle(goal: string): string {
  const firstLine = goal.split("\n")[0].trim();
  if (firstLine.length <= 60) return firstLine;
  const truncated = firstLine.substring(0, 60);
  const lastSpace = truncated.lastIndexOf(" ");
  return (lastSpace > 20 ? truncated.substring(0, lastSpace) : truncated) + "...";
}

/**
 * Who wrote an automatic title, weakest first. A provider's own name for the
 * chat beats a generated one, but not the model the user picked for titles.
 */
const SOURCES = ["generated", "native", "chosen"] as const;
export type AutomaticTitleSource = (typeof SOURCES)[number];

/** The last automatic title of each run in this process. Any other title is the user's own. */
const written = new Map<string, { title: string; source: AutomaticTitleSource }>();
const MAX_TRACKED_RUNS = 500;

export function mayReplaceTitle(
  runId: string,
  current: { title: string | null; goal: string | null },
  source: AutomaticTitleSource,
): boolean {
  const title = current.title?.trim();
  if (!title) return true;
  const last = written.get(runId);
  if (last?.title.trim() === title) return SOURCES.indexOf(source) >= SOURCES.indexOf(last.source);
  return !!current.goal && title === fallbackTitle(current.goal);
}

export function rememberAutomaticTitle(runId: string, title: string, source: AutomaticTitleSource): void {
  written.delete(runId);
  written.set(runId, { title, source });
  if (written.size > MAX_TRACKED_RUNS) written.delete(written.keys().next().value!);
}
