import { useEffect } from "react";
import { WORKTREE_CANCELED } from "@mains/contracts/workspace-intake";
import { appEvents } from "@/lib/transport";
import { useAppDispatch } from "@/lib/redux/hooks";
import { workspaceApi } from "@/lib/redux/api/workspaceApi";
import { toast } from "@/components/ui";

/**
 * Listens for workspace events from the main process and invalidates the
 * relevant RTK Query caches so the UI refreshes automatically.
 */
export function useScriptNotifications(): void {
  const dispatch = useAppDispatch();

  useEffect(() => {
    return appEvents.workspace.onScriptComplete((data) => {
      dispatch(workspaceApi.util.invalidateTags(["Workspaces"]));

      if (!data.success && data.error !== WORKTREE_CANCELED) {
        toast.error(`${data.script === "setup" ? "Setup" : "Archive"} script failed${data.error ? `: ${data.error}` : ""}`);
      }
    });
  }, [dispatch]);
}
