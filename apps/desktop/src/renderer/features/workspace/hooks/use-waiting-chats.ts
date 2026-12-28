import { useContext, useLayoutEffect, useMemo, useSyncExternalStore } from "react";
import { PaneVisibleContext } from "@/hooks/pane-context";
import { createChatPresence } from "../lib/chat-presence";
import { useToolApproval } from "./use-tool-approval";

/** Chats whose pending request the user can already see and answer. */
const shownRequests = createChatPresence();

/** Registers a chat while its request is on screen. A minimized pane stays mounted, so it does not count. */
export function useShownRequest(runId: string | null | undefined) {
  const visible = useContext(PaneVisibleContext);
  useLayoutEffect(() => runId && visible ? shownRequests.show(runId) : undefined, [runId, visible]);
}

/** How many chats wait on the user somewhere they are not looking. */
export function useWaitingChatCount(): number {
  const { pendingApprovals } = useToolApproval();
  const shown = useSyncExternalStore(shownRequests.subscribe, shownRequests.getSnapshot, shownRequests.getSnapshot);
  return useMemo(() => new Set(
    pendingApprovals.flatMap(({ runId }) => shown.has(runId) ? [] : [runId]),
  ).size, [pendingApprovals, shown]);
}
