const ROUTES_WITHOUT_RIGHT_PANEL = ["/settings", "/plugins", "/pulse", "/bridge", "/relay", "/tasks", "/apps"];

export function isWorkspaceRoute(pathname: string): boolean {
  return pathname === "/" ||
    pathname === "/code" || pathname.startsWith("/code/");
}

export function isAssistantsRoute(pathname: string): boolean {
  return pathname === "/assistants" || pathname.startsWith("/assistants/");
}

export function isSettingsRoute(pathname: string): boolean {
  return pathname === "/settings" || pathname.startsWith("/settings/");
}

export function isAtlasRoute(pathname: string): boolean {
  return pathname === "/atlas" || pathname.startsWith("/atlas/");
}

export function isPlaybooksRoute(pathname: string): boolean {
  return pathname === "/playbooks" || pathname.startsWith("/playbooks/");
}

export function isTasksRoute(pathname: string): boolean {
  return pathname === "/tasks" || pathname.startsWith("/tasks/");
}

/** Conversations, settings, Atlas and Tasks each own the shared sidebar panel. */
export function hasSidebarPanel(pathname: string): boolean {
  return (
    isWorkspaceRoute(pathname) ||
    isSettingsRoute(pathname) ||
    isAssistantsRoute(pathname) ||
    isAtlasRoute(pathname) ||
    isTasksRoute(pathname)
  );
}

export function shouldHideRightPanel(pathname: string): boolean {
  return ROUTES_WITHOUT_RIGHT_PANEL.some(
    (route) => pathname === route || pathname.startsWith(`${route}/`)
  );
}

/** Libraries keep previews without displaying workspace tools. */
export function shouldHideWorkspacePanels(pathname: string): boolean {
  return isAtlasRoute(pathname) || isPlaybooksRoute(pathname) || isAssistantsRoute(pathname) || shouldHideRightPanel(pathname);
}

/**
 * How long the sidebar / right-panel slide takes, in ms. The panels animate via
 * a Tailwind `duration-150` class, which can't read this constant — so any
 * change here must be mirrored in `sidebar.tsx`, `panel.tsx`, and the
 * `content-inset` utility in `index.css`. JS timers that unmount a panel derive
 * from this value so they never fire mid-transition.
 *
 * Everything that moves when a panel toggles must land on this one clock —
 * a panel edge is usually the sum of several offsets (content margin + header
 * padding + a local inset), and mismatched durations make the pieces race each
 * other and settle at different times.
 */
export const LAYOUT_PANEL_ANIM_MS = 150;

/**
 * Layout widths are driven at runtime through these CSS custom properties
 * (see `index.css` for the static fallbacks). Persisted values live in the
 * `appSettings` redux slice and are mirrored onto `:root` by
 * `useLayoutWidthVars`. Widths are stored as plain pixel numbers.
 */
export const SIDEBAR_WIDTH_VAR = "--sidebar-width";
/**
 * Room the layout reserves for the navigation rail. An overlay rail reserves
 * `0px` while keeping its own size (`--nav-rail-size`).
 */
export const NAV_RAIL_WIDTH_VAR = "--nav-rail-width";
export const NAV_RAIL_WIDTH = `var(${NAV_RAIL_WIDTH_VAR})`;
/** Content inset when no panel occupies that edge. */
export const EDGE_GUTTER = "var(--shell-edge-inset)";

/** Delay before a pointer resting on the left window edge reveals the rail. */
export const NAV_RAIL_REVEAL_DELAY_MS = 120;
/** Grace period after the pointer leaves the revealed rail before it slides away. */
export const NAV_RAIL_HIDE_DELAY_MS = 300;
export const PANEL_WIDTH_VAR = "--panel-width";
/** Live widths of the fixed titlebar controls, reserved by the tab strips. */
export const SIDEBAR_CONTROLS_WIDTH_VAR = "--sidebar-controls-width";
export const LAYOUT_TOGGLE_WIDTH_VAR = "--layout-toggle-width";

export const SIDEBAR_WIDTH_DEFAULT = 288; // 18rem
export const SIDEBAR_WIDTH_MIN = 244;
export const SIDEBAR_WIDTH_MAX = 420;

export const PANEL_WIDTH_DEFAULT = 352; // 22rem
export const PANEL_WIDTH_MIN = 300;
export const PANEL_WIDTH_MAX = 500;

export const ASSISTANT_INFO_PANEL_WIDTH_DEFAULT = 672; // 42rem
export const ASSISTANT_INFO_PANEL_WIDTH_MIN = 320;
export const ASSISTANT_INFO_PANEL_WIDTH_MAX = 832;

export const BROWSER_PANEL_WIDTH_VAR = "--browser-panel-width";
export const BROWSER_PANEL_WIDTH_DEFAULT = 608; // 38rem
export const BROWSER_PANEL_WIDTH_MIN = 420;
export const BROWSER_PANEL_WIDTH_MAX = 1260;
/** App previews use the browser's width range with an independent live width. */
export const MCP_APP_PANEL_WIDTH_VAR = "--mcp-app-panel-width";

/** Inset for the session overlay and the bottom-right subagent panel. */
export const SESSION_PANEL_GUTTER = "0.4375rem";

/** Without a visible sidebar the surface spans the window controls. */
export function getSidebarLayout(options: {
  pathname: string;
  isMobile: boolean;
  sidebarCollapsed: boolean;
  navRailAutoHide: boolean;
  splitActive: boolean;
}) {
  const { pathname, isMobile, sidebarCollapsed, navRailAutoHide, splitActive } = options;
  const hasPanel = hasSidebarPanel(pathname);
  const settings = isSettingsRoute(pathname);
  const sidebarVisible = isMobile ? !sidebarCollapsed : hasPanel && (settings || !sidebarCollapsed);
  // The standalone Playbook canvas pans beneath the rail. Its dock uses the
  // reserved rail width to keep zoom controls clear of the fixed profile button.
  const standaloneCanvas = !splitActive && /^\/playbooks\/[^/]+\/?$/.test(pathname);
  const railOverlaysContent = !isMobile && (navRailAutoHide || standaloneCanvas);
  const contentLeft = isMobile || (!sidebarVisible && railOverlaysContent)
    ? EDGE_GUTTER
    : sidebarVisible
      ? `calc(${NAV_RAIL_WIDTH} + var(${SIDEBAR_WIDTH_VAR}))`
      : `calc(${NAV_RAIL_WIDTH} + 0.5rem)`;
  // Split panes start below their shared titlebar and need the entire rail column.
  const extendUnderRail = !isMobile && !sidebarVisible && !railOverlaysContent && !splitActive;
  return {
    sidebarVisible,
    railOverlaysContent,
    canToggleSidebar: isMobile || (hasPanel && !settings),
    contentLeft,
    surfaceLeft: extendUnderRail ? EDGE_GUTTER : contentLeft,
    contentInsetLeft: extendUnderRail ? `calc(${contentLeft} - ${EDGE_GUTTER})` : undefined,
  };
}

/** A standalone chat makes room once for both panels sharing its right edge. */
export function getChatPanelLayout(options: {
  isMobile: boolean;
  splitActive: boolean;
  rightEdgeOccupied: boolean;
  sessionPanelOpen: boolean;
  hasSubagents: boolean;
  subagentPanelCollapsed: boolean;
}) {
  const standalone = !options.splitActive && !options.rightEdgeOccupied;
  const subagentPanelShown = standalone && options.hasSubagents;
  const needsSpace = options.sessionPanelOpen || (subagentPanelShown && !options.subagentPanelCollapsed);
  return {
    subagentPanelShown,
    contentInsetRight: standalone && !options.isMobile && needsSpace
      ? `calc(var(--session-panel-width) + ${SESSION_PANEL_GUTTER})`
      : undefined,
  };
}

/**
 * The content column's live left/right edges, published on `:root` by
 * `AppContent` (sidebar, right-lane panel and the shared chat panel inset).
 * Viewport-fixed overlays that should center over the *content* rather than
 * the window (the `Toaster`) consume these with a `0px` fallback, paired with
 * a `LAYOUT_PANEL_ANIM_MS` transition so they track the panel slide.
 */
export const CONTENT_LEFT_VAR = "--content-left";
export const CONTENT_RIGHT_VAR = "--content-right";

export const TASKS_DETAIL_WIDTH_DEFAULT = 640; // 40rem
export const TASKS_DETAIL_WIDTH_MIN = 440;
export const TASKS_DETAIL_WIDTH_MAX = 1100;

export const DOC_VIEWER_PANEL_WIDTH_VAR = "--doc-viewer-panel-width";
export const DOC_VIEWER_PANEL_WIDTH_DEFAULT = 720; // 45rem
export const DOC_VIEWER_PANEL_WIDTH_MIN = 480;
export const DOC_VIEWER_PANEL_WIDTH_MAX = 1100;

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}
