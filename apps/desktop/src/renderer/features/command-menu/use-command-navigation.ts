import { useCallback } from "react";
import { useNavigate } from "react-router-dom";
import type { GlobalSearchRunResult } from "@mains/contracts/search";
import type { ModeId } from "@mains/contracts/modes";
import { toast } from "@/components/ui";
import { useActiveSpace, useRememberMode } from "@/hooks/use-active-space";
import { useAppDispatch } from "@/lib/redux/hooks";
import {
  openNewRunTab,
  setSelectedCollectionId,
} from "@/lib/redux/slices/workspaceSlice";
import { WORKSPACE_BASE_PATH } from "@/lib/route-utils";
import { useJumpToRun } from "@/features/workspace/hooks/use-jump-to-run";

export function useCommandNavigation() {
  const navigate = useNavigate();
  const dispatch = useAppDispatch();
  const { activeSpace, spaces } = useActiveSpace();
  const rememberMode = useRememberMode();
  const jumpToRun = useJumpToRun();

  const openWorkspace = useCallback(
    async (workspaceId: string) => {
      const targetSpace = activeSpace ?? spaces[0];
      if (!targetSpace) {
        toast.error("Set up an agent before opening a workspace");
        return false;
      }

      navigate(`${WORKSPACE_BASE_PATH}/${workspaceId}`);
      return true;
    }, [activeSpace, spaces, navigate],
  );

  const openRun = useCallback(
    async (result: GlobalSearchRunResult) => {
      if (!result.runId || !result.providerId || !result.mode) {
        toast.error("This chat is missing its agent context");
        return false;
      }

      await jumpToRun({ id: result.runId, spaceId: result.spaceId, providerId: result.providerId,
        mode: result.mode, workspaceId: result.workspaceId, collectionId: result.collectionId });
      return true;
    }, [jumpToRun],
  );

  const newChat = useCallback(() => {
    if (activeSpace) rememberMode(activeSpace.mode);
    dispatch(setSelectedCollectionId(null));
    navigate(WORKSPACE_BASE_PATH);
    dispatch(openNewRunTab());
  }, [dispatch, navigate, activeSpace, rememberMode]);

  const switchMode = useCallback(
    (mode: ModeId) => {
      if (activeSpace && rememberMode(mode)) navigate(WORKSPACE_BASE_PATH);
    }, [activeSpace, navigate, rememberMode],
  );

  return { newChat, openRun, jumpToRun, openWorkspace, switchMode };
}
