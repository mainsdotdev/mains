import { useEffect, useState } from "react";
import { useCapabilities, useIsMobile } from "@/lib/platform";
import { CONTENT_LEFT_VAR, NAV_RAIL_WIDTH, SIDEBAR_CONTROLS_WIDTH_VAR } from "@/lib/layout";

function sidebarControlsLeft(macWindowChrome: boolean, isFullscreen: boolean) {
  return macWindowChrome && !isFullscreen ? "5.25rem" : "0.75rem";
}

export function getCollapsedHeaderPaddingLeft(sidebarCollapsed: boolean | undefined, macWindowChrome: boolean, isFullscreen: boolean, isMobile: boolean): string | undefined {
  if (!sidebarCollapsed) return undefined;
  // Mobile has no rail: the content starts at the window edge.
  if (isMobile) return macWindowChrome && !isFullscreen ? "4.5rem" : "3rem";
  // Leave a full rem after the last control for the first tab's curve.
  const left = sidebarControlsLeft(macWindowChrome, isFullscreen);
  const contentLeft = `var(${CONTENT_LEFT_VAR}, calc(${NAV_RAIL_WIDTH} + 0.5rem))`;
  return `calc(${left} + var(${SIDEBAR_CONTROLS_WIDTH_VAR}, 0px) + 1rem - ${contentLeft})`;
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
  return {
    sidebarToggleLeft: sidebarControlsLeft(macWindowChrome, isFullscreen),
    sidebarToggleTop: "calc(var(--shell-header-top) + env(safe-area-inset-top))",
    headerInsetLeft: getCollapsedHeaderPaddingLeft(sidebarCollapsed, macWindowChrome, isFullscreen, isMobile),
  };
}
