import type { ToolApprovalRequest } from "@mains/contracts/runs";
import type { Run } from "@/lib/redux/api";
import { formatCompactRelativeDate, toDate } from "@/lib/format-date";
import { getProviderVariantById } from "@/lib/provider-variants";
import type { NativeCommandMenuStatus } from "../../../shared/native-command-menu";

export const ACTIVITY_LIMIT = 5;

export interface ChatActivity {
  run: Run;
  /** Absent for a chat that is simply recent. */
  status?: NativeCommandMenuStatus;
  label: string;
}

function requestLabel(requests: readonly ToolApprovalRequest[]): string {
  if (requests.length > 1) return `${requests.length} requests waiting`;
  switch (requests[0].kind) {
    case "tool_approval": return "Approval needed";
    case "ask_user": return "Answer needed";
    default: return "Input needed";
  }
}

/**
 * The chats Search Mains opens with: every chat waiting on the user, then
 * running ones, then the most recently active, filling at least five rows.
 * `activeRuns` is authoritative for running, because a saved row can still say
 * "running" after a crash or belong to another computer.
 */
export function selectChatActivity({ requests, activeRuns, recentRuns, limit = ACTIVITY_LIMIT }: {
  requests: readonly ToolApprovalRequest[];
  activeRuns: readonly Run[];
  recentRuns: readonly Run[];
  limit?: number;
}): ChatActivity[] {
  const requestsByRun = new Map<string, ToolApprovalRequest[]>();
  for (const request of requests) {
    requestsByRun.set(request.runId, [...requestsByRun.get(request.runId) ?? [], request]);
  }
  const activeIds = new Set(activeRuns.map(run => run.id));
  const runs = [...new Map([...recentRuns, ...activeRuns].map(run => [run.id, run])).values()]
    .filter(run => !run.isArchived && getProviderVariantById(run.providerId))
    .sort((a, b) => toDate(b.updatedAt).getTime() - toDate(a.updatedAt).getTime());

  const waiting: ChatActivity[] = [];
  const running: ChatActivity[] = [];
  const recent: ChatActivity[] = [];
  for (const run of runs) {
    const pending = requestsByRun.get(run.id);
    if (pending) waiting.push({ run, status: "waiting", label: requestLabel(pending) });
    else if (activeIds.has(run.id)) running.push({ run, status: "running", label: run.status === "queued" ? "Queued" : "Running" });
    else {
      const age = formatCompactRelativeDate(run.updatedAt);
      recent.push(run.status === "failed" ? { run, status: "failed", label: `Failed · ${age}` } : { run, label: age });
    }
  }
  return [...waiting, ...[...running, ...recent].slice(0, Math.max(0, limit - waiting.length))];
}
