import { useEffect, useLayoutEffect, useRef, useSyncExternalStore } from "react";
import { CHANNELS } from "@mains/contracts/channels";
import type { PrWatchEvent } from "@mains/contracts/pull-requests";
import { toast } from "@/components/ui";
import { useJumpToRun } from "@/features/workspace/hooks/use-jump-to-run";
import { pullRequestsApi, pullRequestWatchTag } from "@/lib/redux/api/pullRequestsApi";
import { runsApi } from "@/lib/redux/api/runsApi";
import { useAppDispatch } from "@/lib/redux/hooks";
import { getTransport, onTransportChange } from "@/lib/transport";

export function usePullRequestNotifications() {
  const dispatch = useAppDispatch();
  const transport = useSyncExternalStore(onTransportChange, getTransport, getTransport);
  const jumpToRun = useJumpToRun();
  const jump = useRef(jumpToRun);
  useLayoutEffect(() => { jump.current = jumpToRun; }, [jumpToRun]);

  useEffect(() => {
    let current = true;
    const toastIds = new Set<string>();
    const active = () => current && getTransport() === transport;
    const openChat = async (runId: string) => {
      if (!active()) return;
      try {
        const run = await dispatch(runsApi.endpoints.getRunById.initiate(runId, { subscribe: false, forceRefetch: true })).unwrap();
        if (!active()) return;
        if (!run || run.isArchived) {
          toast.error("This chat is no longer available");
          return;
        }
        await jump.current(run);
      } catch {
        if (active()) toast.error("Unable to open the pull request chat");
      }
    };
    const off = transport.subscribe(CHANNELS.pullRequests.watchUpdated, (payload) => {
      const event = payload as PrWatchEvent | null;
      if (!active() || !event?.ref) return;
      dispatch(pullRequestsApi.util.invalidateTags([pullRequestWatchTag(event.ref)]));
      // The local Electron host already delivers a native notification.
      if (transport.kind === "ipc" || !event.notification) return;
      const { title, body, runId } = event.notification;
      const id = toast(`${title} · ${body}`, {
        duration: 15_000,
        action: { label: "Open chat", onClick: () => void openChat(runId) },
        onDismiss: (dismissed) => toastIds.delete(dismissed),
      });
      toastIds.add(id);
    });
    return () => {
      current = false;
      off();
      for (const id of toastIds) toast.dismiss(id);
    };
  }, [dispatch, transport]);
}
