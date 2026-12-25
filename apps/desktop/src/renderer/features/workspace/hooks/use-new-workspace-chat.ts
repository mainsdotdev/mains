import { useNavigate } from "react-router-dom";
import { LEGACY_COPILOT_PROVIDER_ID } from "@mains/contracts/provider-ids";
import { toast } from "@/components/ui";
import { useActiveSpace } from "@/hooks/use-active-space";
import type { Workspace } from "@/lib/redux/api";
import { useAppDispatch, useAppSelector } from "@/lib/redux/hooks";
import { activateWorkspaceView, clearPendingRunId, openNewRunTab } from "@/lib/redux/slices/workspaceSlice";
import { WORKSPACE_BASE_PATH } from "@/lib/route-utils";
import { workspaceViewKey } from "../lib/ui-context";

/** Open the draft after restoring its workspace, so a saved chat cannot replace it. */
export function useNewWorkspaceChat() {
  const navigate = useNavigate();
  const dispatch = useAppDispatch();
  const backendId = useAppSelector((state) => state.backends.activeBackendId);
  const { activeSpace } = useActiveSpace();

  return (workspace: Workspace) => {
    if (!activeSpace || activeSpace.providerId === LEGACY_COPILOT_PROVIDER_ID) {
      toast.error("Select an available agent to start a new chat.");
      return;
    }
    if (workspace.isReplica || workspace.isArchived) {
      toast.error("This workspace is read-only. Select a local project to start a new chat.");
      return;
    }
    const workspaceId = workspace.id;
    dispatch(clearPendingRunId());
    dispatch(activateWorkspaceView({
      key: workspaceViewKey({ backendId, mode: "developer", workspaceId }),
      workspaceId, backendId, providerId: activeSpace.providerId,
    }));
    dispatch(openNewRunTab());
    navigate(`${WORKSPACE_BASE_PATH}/${workspaceId}`);
  };
}
