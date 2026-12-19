import { PaneChromeContext } from "../split/context";
import { useContext, type CSSProperties, type ReactNode } from "react";
import { cn } from "@/lib/cn";
import { useMainHeader } from "@/hooks/use-main-header";
import { useShellHeaderChrome } from "@/hooks/use-shell-header-chrome";
import { LAYOUT_PANEL_ANIM_MS } from "@/lib/layout";
import { ShellHeader } from "../shell-header";

interface MainContentProps {
  children: ReactNode;
  /** Standalone margins. SplitWorkspace owns the insets across both layouts. */
  marginLeft?: string;
  marginRight?: string;
  transparentSurface?: boolean;
  /**
   * Shared space for the session and subagent panels inside the content surface.
   * Only regions using `content-inset` move. The surface and bottom terminal
   * keep their full width.
   */
  contentInsetRight?: string;
  sidebarCollapsed?: boolean;
  /** Stays anchored to this pane, outside the scrollable route. */
  contentOverlay?: ReactNode;
  reserveWindowControls?: boolean;
  /** Empty desktop header space for routes that start below the window controls. */
  reserveEmptyHeaderSpace?: boolean;
  /** Preserve header space while an expanded panel owns the workspace. */
  headerHidden?: boolean;
  /** Expanded Work/Chat browsers share this row without owning its title. */
  browserTabsInHeader?: boolean;
}

export { getCollapsedHeaderPaddingLeft } from "@/hooks/use-shell-header-chrome";

export function MainContent({
  children,
  marginLeft,
  marginRight,
  transparentSurface,
  contentInsetRight,
  sidebarCollapsed,
  contentOverlay,
  reserveWindowControls,
  reserveEmptyHeaderSpace = true,
  headerHidden,
  browserTabsInHeader,
}: MainContentProps) {
  const { header, pending, trailingAction, setBrowserTabsHost } = useMainHeader();
  const pane = useContext(PaneChromeContext);
  const { headerInsetLeft: headerPaddingLeft } = useShellHeaderChrome(!pane && sidebarCollapsed);
  const framed = !!pane || marginLeft === undefined;

  return (
    // Clip the tab corner gutter at the main area's edge as tabs scroll.
    // The collapsed-sidebar inset still leaves room for the leading curve.
    <main
      className={cn(
        "relative flex min-w-0 flex-1 flex-col overflow-hidden rounded-2xl mx-1.25 my-1.25 transition-[margin-left,margin-right] ease-out motion-reduce:transition-none",
        framed && "m-0 transition-none",
        !transparentSurface && "bg-primary dark:bg-primary-950",
      )}
      style={{
        marginLeft: framed ? 0 : marginLeft,
        marginRight: framed ? 0 : marginRight,
        // Expanded workspace surfaces inherit the same gap as the tab strip.
        "--shell-header-inset-left": headerPaddingLeft ?? "0px",
        "--tab-leading-corner-opacity": sidebarCollapsed ? 1 : 0,
        // Match the duration and easing of the adjacent panels.
        transitionDuration: framed ? "0ms" : `${LAYOUT_PANEL_ANIM_MS}ms`,
      } as CSSProperties}
    >
      {(pane || header || browserTabsInHeader) && (
        <ShellHeader divider hidden={headerHidden} pending={pending} paddingLeft={headerPaddingLeft}
          reserveWindowControls={!pane && reserveWindowControls} actions={<>{pane?.minimize}{trailingAction}</>}
          className={transparentSurface ? "bg-primary dark:bg-primary-950" : undefined}>
          {pane?.grip}
          {browserTabsInHeader ? (
            <>
              {header && (
                <div className="flex min-w-0 max-w-[40%] items-end">
                  {header}
                </div>
              )}
              <div ref={setBrowserTabsHost} className="min-w-0 flex-1" data-browser-tabs-host="" />
            </>
          ) : header}
        </ShellHeader>
      )}
      {reserveEmptyHeaderSpace && !pane && !header && !browserTabsInHeader && (
        <div className={cn("hidden h-(--shell-header-height) shrink-0 md:block", transparentSurface && "bg-primary dark:bg-primary-950")} aria-hidden="true" />
      )}
      <div
        data-main-content-surface=""
        className="relative min-h-0 flex-1 overflow-hidden"
      >
        <div
          className="h-full overflow-auto overscroll-none"
          style={
            {
              "--content-inset-right": contentInsetRight ?? "0px",
            } as React.CSSProperties
          }
        >
          {children}
        </div>
        {contentOverlay && (
          <div
            className="pointer-events-none absolute inset-0"
            hidden={headerHidden}
          >
            {contentOverlay}
          </div>
        )}
      </div>
    </main>
  );
}
