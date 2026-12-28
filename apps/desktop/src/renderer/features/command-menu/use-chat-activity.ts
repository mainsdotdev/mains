import { useEffect, useMemo } from "react";
import { useGetRunsByIdsQuery, useGetRunsQuery, useListActiveRunsQuery, type Run } from "@/lib/redux/api";
import { appEvents } from "@/lib/transport";
import { useToolApproval } from "@/features/workspace/hooks/use-tool-approval";
import { selectChatActivity, type ChatActivity } from "./chat-activity";

/** The backend lists chats by creation, so look past the newest few for recently used ones. */
const RECENT_SCAN_LIMIT = 100;
const NO_RUNS: Run[] = [];

/**
 * Chats waiting on the user stay loaded while Search is closed. They are then
 * in its first snapshot, which selects the first row.
 */
export function useChatActivity(open: boolean): ChatActivity[] {
  const { pendingApprovals } = useToolApproval();
  const watching = open || pendingApprovals.length > 0;
  const { currentData: activeRuns, refetch: refetchActive } =
    useListActiveRunsQuery(undefined, { skip: !watching, refetchOnMountOrArgChange: true });
  const { currentData: recentRuns = NO_RUNS, refetch: refetchRecent } =
    useGetRunsQuery(RECENT_SCAN_LIMIT, { skip: !open, refetchOnMountOrArgChange: true });

  // A side chat can wait too, and the active list leaves those out.
  const missingIds = useMemo(() => {
    if (!activeRuns) return [];
    const known = new Set(activeRuns.map(run => run.id));
    return [...new Set(pendingApprovals.map(request => request.runId))].filter(id => !known.has(id)).sort();
  }, [activeRuns, pendingApprovals]);
  const { currentData: missingRuns = NO_RUNS } = useGetRunsByIdsQuery(missingIds, { skip: !missingIds.length });

  useEffect(() => {
    if (!watching) return;
    const refresh = () => {
      void refetchActive();
      if (open) void refetchRecent();
    };
    const offStatus = appEvents.runs.onStatusChanged(refresh);
    const offUpdated = appEvents.runs.onUpdated(refresh);
    return () => { offStatus(); offUpdated(); };
  }, [watching, open, refetchActive, refetchRecent]);

  return useMemo(() => open ? selectChatActivity({
    requests: pendingApprovals,
    activeRuns: activeRuns ?? NO_RUNS,
    recentRuns: [...recentRuns, ...missingRuns],
  }) : [], [open, pendingApprovals, activeRuns, recentRuns, missingRuns]);
}
