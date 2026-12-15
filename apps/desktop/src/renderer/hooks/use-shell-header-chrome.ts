import { useEffect, useState } from "react";
import { useCapabilities, useIsMobile } from "@/lib/platform";
import { NAV_RAIL_WIDTH, SIDEBAR_CONTROLS_WIDTH_VAR } from "@/lib/layout";

function sidebarControlsLeft(macWindowChrome: boolean, isFullscreen: boolean) {
  return macWindowChrome && !isFullscreen ? "5.25rem" : "0.75rem";
}

export function getCollapsedHeaderPaddingLeft(sidebarCollapsed: boolean | undefined, macWindowChrome: boolean, isFullscreen: boolean, isMobile: boolean): string | undefined {
  if (!sidebarCollapsed) return undefined;
  // Mobile has no rail: the content starts at the window edge.
  if (isMobile) return macWindowChrome && !isFullscreen ? "4.5rem" : "3rem";
  // Content starts half a rem after the rail (zero width when auto-hidden).
  // Leave a full rem after the last control for the first tab's curve.
  const left = sidebarControlsLeft(macWindowChrome, isFullscreen);
  return `calc(${left} + var(${SIDEBAR_CONTROLS_WIDTH_VAR}, 0px) + 0.5rem - ${NAV_RAIL_WIDTH})`;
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
    sidebarToggleLeft: sidebarControlsLeft(macWindowChrome, isFullscreen),
    // The native lights in mainWindow.ts are 14px tall and start at y=18.
    sidebarToggleTop: reserveTrafficLights
      ? "calc(25px - var(--shell-header-height) / 2 + env(safe-area-inset-top))"
      : "calc(var(--shell-header-top) + env(safe-area-inset-top))",
    headerInsetLeft: getCollapsedHeaderPaddingLeft(sidebarCollapsed, macWindowChrome, isFullscreen, isMobile),
  };
}
