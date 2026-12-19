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
 * Room the layout reserves for the navigation rail. Auto-hide sets it to `0px`
 * so the content and sidebar take the rail's column, while the rail keeps its
 * own size (`--nav-rail-size`) and slides over them on demand.
 */
export const NAV_RAIL_WIDTH_VAR = "--nav-rail-width";
export const NAV_RAIL_WIDTH = `var(${NAV_RAIL_WIDTH_VAR})`;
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
 * Fixed height of the bottom terminal drawer. Shared between the drawer itself
 * and the corner-anchored subagent box, which lifts above the terminal when it
 * opens — one constant so the two can't drift apart.
 */
export const BOTTOM_TERMINAL_HEIGHT = "15.5rem";
export const BOTTOM_TERMINAL_ANIM_MS = 300;
export const BOTTOM_TERMINAL_EASE = "cubic-bezier(0.33, 0, 0.67, 1)";
/** Keep xterm's grid stable while the drawer's outer height animates. */
export const BOTTOM_TERMINAL_CONTENT_HEIGHT = `calc(${BOTTOM_TERMINAL_HEIGHT} - 0.3125rem)`;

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
