import { useCallback, useContext } from "react";
import { OpenSplitContext } from "@/components/layout/split/context";
import { toast } from "@/components/ui";
import { extractErrorMessage } from "@/lib/extract-error-message";
import { runsApi } from "@/lib/redux/api/runsApi";
import { useAppDispatch, useAppSelector } from "@/lib/redux/hooks";
import { useJumpToRun } from "./use-jump-to-run";

/** Opens a mentioned chat. The browser's floating chat has no pages of its own, so the main window opens it. */
export function useOpenChatMention(): (runId: string) => Promise<void> {
  const dispatch = useAppDispatch();
  const jumpToRun = useJumpToRun();
  const openSplit = useContext(OpenSplitContext);
  const ownerKey = useAppSelector((state) => state.workspace.composerContextKey);

  return useCallback(async (runId: string) => {
    try {
      if (new URLSearchParams(window.location.search).has("browserChatOverlay")) {
        const response = await window.api.browserChat.postAction({ type: "openChat", ownerKey, runId });
        if (!response.success) throw new Error(response.error);
        return;
      }
      const run = await dispatch(runsApi.endpoints.getRunById.initiate(runId, { subscribe: false, forceRefetch: true })).unwrap();
      if (!run) throw new Error("This chat is no longer available");
      if (run.isArchived) throw new Error("This chat is archived");
      if (run.sideChatParentId && !run.isReplica && openSplit && run.workspaceId && run.spaceId) {
        openSplit({ kind: "chat", id: run.id, runId: run.id, title: run.title || "Side chat",
          sideChatParentId: run.sideChatParentId, workspaceId: run.workspaceId, spaceId: run.spaceId });
        return;
      }
      await jumpToRun(run);
    } catch (error) {
      toast.error(extractErrorMessage(error, "Failed to open chat"));
    }
  }, [dispatch, jumpToRun, openSplit, ownerKey]);
}
