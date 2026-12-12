import { LEGACY_COPILOT_PROVIDER_ID } from "@mains/contracts/provider-ids";
import { useCallback } from "react";
import { useNavigate } from "react-router-dom";
import { toast } from "@/components/ui";
import { useActiveSpace } from "@/hooks/use-active-space";
import {
  useSetActiveSpaceMutation,
  type ActiveRun,
} from "@/lib/redux/api";
import { useAppDispatch } from "@/lib/redux/hooks";
import {
  setPendingRunId,
  setSelectedCollectionId,
} from "@/lib/redux/slices/workspaceSlice";
import { WORKSPACE_BASE_PATH } from "@/lib/route-utils";
import { atlasImageCreatorHref } from "@/features/atlas/lib/atlas-navigation";
import { isImageProvider } from "@/features/atlas/lib/image-creation";
import { resolveRunSpaceTarget } from "../lib/background-runs";

/** What a jump needs to know about a run: where it lives, and under which agent. */
export type RunJumpTarget = Pick<
  ActiveRun,
  "id" | "spaceId" | "providerId" | "mode" | "workspaceId" | "collectionId" | "assistantId"
> & Partial<Pick<ActiveRun, "configSnapshot">>;

/**
 * Open a run from outside the page it lives on — the background-run dock, or a
 * click on a desktop notification. Puts the run's space (and mode) in front
 * first, then navigates to it.
 */
export function useJumpToRun(): (run: RunJumpTarget) => Promise<void> {
  const navigate = useNavigate();
  const dispatch = useAppDispatch();
  const { activeSpaceId, spaces } = useActiveSpace();
  const [setActiveSpace] = useSetActiveSpaceMutation();

  return useCallback(
    async (run: RunJumpTarget) => {
      if (run.assistantId) {
        navigate(`/assistants?${new URLSearchParams({ assistant: run.assistantId, run: run.id })}`);
        return;
      }
      if (run.mode === "work" && isImageProvider(run.providerId) && run.configSnapshot?.atlasImage === true) {
        navigate(atlasImageCreatorHref(run.collectionId ?? "", run.id));
        return;
      }
      // The page shows one provider and one mode at a time, so landing on the
      // workspace is only half the jump — without the right space, the run is
      // filtered out of the tab list and the page falls back to the newest one
      // it can show.
      const target = resolveRunSpaceTarget(run, spaces, activeSpaceId || null);
      if (!target) {
        toast.error("No space is set up for this run's agent");
        return;
      }

      if (target.id !== activeSpaceId) {
        try {
          // Same ordering as the space picker: leave `/code/:workspaceId`
          // before switching, so the incoming space's provider never renders
          // against the outgoing space's workspace param.
          navigate("/", { replace: true });
          await setActiveSpace(target.id).unwrap();
        } catch (error) {
          console.error("Failed to switch space for run:", error);
          toast.error("Failed to switch space");
          return;
        }
      }

      // The outgoing space must not consume this request while a space/mode
      // switch is still in flight, or keep it after a failed switch.
      dispatch(setPendingRunId(run.id));
      dispatch(setSelectedCollectionId(run.collectionId));
      navigate(
        run.mode === "developer" && run.workspaceId && run.providerId !== LEGACY_COPILOT_PROVIDER_ID
          ? `${WORKSPACE_BASE_PATH}/${run.workspaceId}`
          : `${WORKSPACE_BASE_PATH}/runs/${run.id}`,
      );
    },
    [activeSpaceId, spaces, dispatch, navigate, setActiveSpace],
  );
}
