import { useEffect, useLayoutEffect, useRef } from "react";
import { useNavigate } from "react-router-dom";
import { useActiveSpace } from "@/hooks/use-active-space";
import { toast } from "@/components/ui";
import { useCapabilities } from "@/lib/platform";
import { restartToUpdate } from "@/lib/restart-to-update";
import { useCommandNavigation } from "@/features/command-menu/use-command-navigation";
import { useJumpToRun, type RunJumpTarget } from "@/features/workspace/hooks/use-jump-to-run";
import { useAppDispatch, useAppSelector } from "@/lib/redux/hooks";
import { setActiveBackend } from "@/lib/redux/slices/backendsSlice";
import { setPendingAppEditWelcome } from "@/lib/redux/slices/workspaceSlice";
import { disconnectRemoteBackend, getTransport } from "@/lib/transport";
import type { WindowRequest } from "../../shared/window-request";
import type { ServiceResponse } from "../../shared/ipc-kit/service-response";
import { createWindowRequestDelivery } from "../../shared/window-lifecycle";

/**
 * Carries out what a desktop notification, the menu bar or the Dock menu asked
 * the window to do. Main parks the request and pings; the window collects it —
 * on the ping, or on mount when the click had to re-create a closed window.
 * Collection waits for the spaces to load, since opening a run has to pick its
 * space.
 */
export function useWindowRequests(): void {
  const caps = useCapabilities();
  const { isLoaded, allSpaces } = useActiveSpace();
  const dispatch = useAppDispatch();
  const backendId = useAppSelector((state) => state.backends.activeBackendId);
  const navigate = useNavigate();
  const jumpToRun = useJumpToRun();
  const { newChat, openWorkspace } = useCommandNavigation();
  const pendingLocalRun = useRef<RunJumpTarget | null>(null);
  useEffect(() => {
    const localRun = pendingLocalRun.current;
    if (!localRun || backendId || getTransport().kind !== "ipc" || !isLoaded || !allSpaces.length) return;
    pendingLocalRun.current = null;
    void jumpToRun(localRun);
  }, [backendId, isLoaded, allSpaces.length, jumpToRun]);

  const carryOut = useRef<(request: WindowRequest) => void | Promise<unknown>>(() => {});
  useLayoutEffect(() => {
    carryOut.current = (request) => {
      pendingLocalRun.current = null;
      switch (request.kind) {
        case "openRun": {
          const { runId, ...run } = request.run;
          if (request.animateAppEditWelcome) dispatch(setPendingAppEditWelcome(runId));
          if (request.localBackend && getTransport().kind !== "ipc") {
            pendingLocalRun.current = { id: runId, ...run };
            return disconnectRemoteBackend(() => dispatch(setActiveBackend(null)));
          }
          return jumpToRun({ id: runId, ...run });
        }
        case "openWorkspace":
          return openWorkspace(request.workspaceId);
        case "newChat":
          newChat();
          return;
        case "navigate":
          navigate(request.path);
          return;
        case "installUpdate":
          return restartToUpdate().catch((error: unknown) => {
            toast.error(error instanceof Error ? error.message : "Couldn't restart to update");
          });
      }
    };
  }, [dispatch, jumpToRun, newChat, openWorkspace, navigate]);

  useEffect(() => {
    if (!caps.windowChrome || !isLoaded) return;
    const delivery = createWindowRequestDelivery<WindowRequest>();
    const app = window.api.app;

    const collect = () => {
      void delivery.collect(async () => {
        const response: ServiceResponse<WindowRequest | null> = await app.consumeWindowRequest();
        return response.success ? response.data : null;
      }, (request) => carryOut.current(request)).catch((error) => {
        console.error("Unable to deliver window request:", error);
      });
    };

    const unsubscribe = app.onWindowRequest(collect);
    collect();
    return () => {
      delivery.close();
      unsubscribe();
    };
  }, [caps.windowChrome, isLoaded]);
}
