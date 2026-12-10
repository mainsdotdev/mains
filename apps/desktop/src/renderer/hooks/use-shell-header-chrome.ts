import { useEffect, useState } from "react";
import { useCapabilities, useIsMobile } from "@/lib/platform";
import { NAV_RAIL_HIDDEN_OFFSET } from "@/lib/layout";

export function getCollapsedHeaderPaddingLeft(sidebarCollapsed: boolean | undefined, macWindowChrome: boolean, isFullscreen: boolean, isMobile: boolean): string | undefined {
  if (!sidebarCollapsed) return undefined;
  // Mobile has no rail: the content starts at the window edge.
  if (isMobile) return macWindowChrome && !isFullscreen ? "4.5rem" : "3rem";
  // Desktop insets are measured from content that starts after the rail; an
  // auto-hidden rail gives that column back, so add it to keep the same spot.
  // The desktop rail already clears the toggle in fullscreen. Leave room for the leading tab curve.
  const inset = isFullscreen ? "0.75rem" : macWindowChrome ? "4.5rem" : "3rem";
  return `calc(${inset} + ${NAV_RAIL_HIDDEN_OFFSET})`;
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
