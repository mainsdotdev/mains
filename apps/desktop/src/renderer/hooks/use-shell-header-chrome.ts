import { useEffect, useState } from "react";
import { useCapabilities, useIsMobile } from "@/lib/platform";

export function getCollapsedHeaderPaddingLeft(sidebarCollapsed: boolean | undefined, macWindowChrome: boolean, isFullscreen: boolean, isMobile: boolean): string | undefined {
  if (!sidebarCollapsed) return undefined;
  // The desktop rail already clears the toggle in fullscreen. Leave room for the leading tab curve.
  if (isFullscreen && !isMobile) return "0.75rem";
  return macWindowChrome && !isFullscreen ? "4.5rem" : "3rem";
}

/** Native window controls have one spacing policy across every header owner. */
export function useShellHeaderChrome(sidebarCollapsed?: boolean) {
  const { windowChrome, macWindowChrome } = useCapabilities();
  const isMobile = useIsMobile();
  const [isFullscreen, setIsFullscreen] = useState(false);
  useEffect(() => {
    if (!windowChrome) return;
    return window.api.app.onFullscreenChange(setIsFullscreen);
  }, [windowChrome]);
  const reserveTrafficLights = macWindowChrome && !isFullscreen;
  return {
    sidebarToggleLeft: reserveTrafficLights ? "5.25rem" : "0.75rem",
    // The native lights in mainWindow.ts are 14px tall and start at y=18.
    sidebarToggleTop: reserveTrafficLights
      ? "calc(25px - var(--shell-header-height) / 2 + env(safe-area-inset-top))"
      : "calc(var(--shell-header-top) + env(safe-area-inset-top))",
    headerInsetLeft: getCollapsedHeaderPaddingLeft(sidebarCollapsed, macWindowChrome, isFullscreen, isMobile),
  };
}
