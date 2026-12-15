import type { PlaybookSummary } from "@mains/contracts/playbooks";

export function needsPlaybookReview(book: PlaybookSummary) {
  return book.latest?.status === "waiting" || book.latest?.status === "blocked";
}

export const PLAYBOOKS_PATH = "/assistants/playbooks";

export function playbookHref(id: string, runId?: string, stepId?: string) {
  return `${PLAYBOOKS_PATH}/${encodeURIComponent(id)}${runId ? "?history=" + encodeURIComponent(runId) + (stepId ? "&step=" + encodeURIComponent(stepId) : "") : ""}`;
}
