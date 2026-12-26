import { LEGACY_COPILOT_PROVIDER_ID } from "@mains/contracts/provider-ids";
import { useCallback } from "react";
import { useNavigate } from "react-router-dom";
import type { ActiveRun } from "@/lib/redux/api";
import { useAppDispatch } from "@/lib/redux/hooks";
import {
  setPendingRunId,
  setSelectedCollectionId,
} from "@/lib/redux/slices/workspaceSlice";
import { WORKSPACE_BASE_PATH } from "@/lib/route-utils";
import { atlasImageCreatorHref } from "@/features/atlas/lib/atlas-navigation";
import { isCursorImageRun } from "@/features/atlas/lib/image-creation";

/** What a jump needs to know about a run: where it lives, and under which agent. */
export type RunJumpTarget = Pick<
  ActiveRun,
  "id" | "spaceId" | "providerId" | "mode" | "workspaceId" | "collectionId" | "assistantId"
> & Partial<Pick<ActiveRun, "configSnapshot" | "sideChatParentId" | "isReplica">>;

/**
 * Open a run from outside the page it lives on — the background-run dock, or a
 * click on a desktop notification. The destination restores its own Space.
 */
export function useJumpToRun(): (run: RunJumpTarget) => Promise<void> {
  const navigate = useNavigate();
  const dispatch = useAppDispatch();

  return useCallback(
    async (run: RunJumpTarget) => {
      if (run.assistantId) {
        navigate(`/assistants?${new URLSearchParams({ assistant: run.assistantId, run: run.id })}`);
        return;
      }
      if (isCursorImageRun(run)) {
        navigate(atlasImageCreatorHref(run.collectionId ?? "", run.id));
        return;
      }
      // Only the parent can occupy the primary workspace tab.
      dispatch(setPendingRunId(run.sideChatParentId ?? run.id));
      dispatch(setSelectedCollectionId(run.collectionId));
      navigate(
        run.mode === "developer" && run.workspaceId && run.providerId !== LEGACY_COPILOT_PROVIDER_ID && !(run.isReplica && run.sideChatParentId)
          ? `${WORKSPACE_BASE_PATH}/${run.workspaceId}`
          : `${WORKSPACE_BASE_PATH}/runs/${run.id}`,
      );
    },
    [dispatch, navigate],
  );
}
