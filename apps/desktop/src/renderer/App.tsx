import { lazy, Suspense, useEffect, useLayoutEffect, useState } from "react";
import { HashRouter as Router, matchPath, useLocation } from "react-router-dom";
import Sidebar from "./components/layout/sidebar";
import RightPanel from "./components/layout/right-panel";
import { ToggleButton } from "./components/layout/right-panel/toggle-button";
import { SessionPanel, SessionPanelTrigger, useRunningServerSessions } from "@/features/workspace/components/session-panel";
import { TerminalPanelTrigger } from "@/features/workspace/components/terminal-panel-trigger";
import { SubagentPanel } from "@/features/workspace/components/subagent-panel/subagent-panel";
import { useHasSessionSubagents } from "./features/workspace/hooks/use-session-subagents";
import { selectSessionRunId } from "@/features/workspace/components/session-panel/select-session-run";
import {
  MainRoutes,
  MainLayout,
  MainContent,
} from "./components/layout/main";
import {
  shouldHideRightPanel,
  shouldHideWorkspacePanels,
  SESSION_PANEL_GUTTER,
  CONTENT_LEFT_VAR,
  CONTENT_RIGHT_VAR,
  hasSidebarPanel,
  isSettingsRoute,
  isWorkspaceRoute,
  isAtlasRoute,
  isAssistantsRoute,
  NAV_RAIL_WIDTH,
} from "./lib/layout";
import { useBrowserPanel, BrowserPanelProvider } from "./hooks/use-browser-panel";
import { McpAppPanelProvider, useMcpAppPanel } from "./hooks/use-mcp-app-panel";
import { PreviewPanel } from "./features/workspace/components/preview-panel";
import { usePreviewPanel } from "./hooks/use-preview-panel";
import { PreviewTabLifecycleProvider } from "./hooks/use-preview-tab-lifecycle";
import { PreviewNewTabButton } from "./features/workspace/components/preview-new-tab-button";
import { useDocumentViewer, DocumentViewerProvider } from "./hooks/use-document-viewer";
import { useWorkspaceVariant } from "./hooks/use-workspace-variant";
import { useModeConfig } from "./hooks/use-mode-config";
import { SpaceModeProvider } from "./hooks/use-active-space";
import { ReduxProvider } from "./providers/redux-provider";
import { ErrorBoundary, Toaster } from "@/components/ui";
import { useAppSelector, useAppDispatch } from "./lib/redux/hooks";
import { onAppReady, scheduleAppReady } from "./lib/app-ready";
import { isWeb, useIsMobile } from "./lib/platform";
import {
  setSidebarCollapsed,
  setRightPanelOpen,
  setSessionPanelOpen,
  setOnboardingCompleted,
} from "./lib/redux/slices/appSettingsSlice";
import { SidebarControls } from "./components/layout/sidebar/sidebar-controls";
import { AppNavigationProvider } from "./hooks/use-app-navigation";
import { MainHeaderProvider } from "./hooks/use-main-header";
import { useLayoutWidthVars } from "./hooks/use-layout-width-vars";
import { useAppearanceFonts } from "./hooks/use-appearance-fonts";
import { useAppTheme } from "./hooks/use-app-theme";
import { getProviderVariant } from "./lib/provider-variants";
import { CommandMenu } from "./features/command-menu/command-menu";
import { AtlasBookmarkModal } from "./features/atlas/components/atlas-bookmark-modal";
import { useAppshots } from "./hooks/use-appshots";
import { useRunMessageQueueController } from "./features/workspace/hooks/use-run-message-queue-controller";
import { useRunActivityLifecycle } from "./features/workspace/hooks/use-run-activity";
import { useRealtimeVoiceLifecycle } from "./features/workspace/hooks/use-realtime-voice";
import { RealtimeVoiceDock } from "./features/workspace/components/realtime-voice-dock";
import { useWindowRequests } from "./hooks/use-window-requests";
import { useAppSettingsEvents } from "./hooks/use-app-settings-events";
import { useOnboardingWindow } from "./features/onboarding/hooks/use-onboarding-window";
import { GitHubProfilePrompt } from "./features/onboarding/components/github-profile-prompt";
import { useBridgeStatus } from "./features/bridge/hooks/use-bridge";
import { useCreatedPullRequests } from "./features/pull-requests/hooks/use-created-pull-requests";
import { usePlaybookEvents } from "./features/playbooks/hooks/use-playbook-events";
import { usePullRequestNotifications } from "./features/pull-requests/hooks/use-pull-request-notifications";
import { useStartupWorkspaceDiffRefresh } from "./features/workspace/hooks/use-startup-workspace-diff-refresh";
import { useGetRunByIdQuery, useGetWorkspaceQuery, useListWorkspacesQuery } from "./lib/redux/api";
import {
  KeyboardShortcutsProvider,
  useKeyboardShortcut,
} from "./providers/keyboard-shortcuts-provider";

// First-run-only UI is a substantial graph (feature previews, provider cards,
// and settings controls). Completed users should not parse it on every launch.
const OnboardingScreen = lazy(() =>
  import("./features/onboarding/components/onboarding-screen").then((module) => ({
    default: module.OnboardingScreen,
  })),
);

/** Layout widths live in CSS (`--sidebar-width`, `--panel-width`, `--browser-panel-width`) — see index.css. */
const SIDEBAR_WIDTH = "var(--sidebar-width)";
const RIGHT_PANEL_WIDTH = "var(--panel-width)";
const BROWSER_PANEL_WIDTH = "var(--browser-panel-width)";
const SESSION_PANEL_WIDTH = "var(--session-panel-width)";
/** Content inset when no panel occupies that edge. */
const EDGE_GUTTER = "0.375rem";

function useDropdownAnimationPrewarm() {
  useEffect(() => {
    let el: HTMLDivElement | null = null;
    let timeoutId = 0;
    // Must run AFTER `.app-ready`: before it, the index.css gate forces
    // animation-duration to 0s, so the keyframe would "finish" instantly and
    // compile nothing. Runs in-viewport (offscreen layers can be culled from
    // raster) at an imperceptible opacity, on a realistically sized replica of
    // the menu surface, so the compositor rasterizes the gradient/border/shadow
    // and runs the scale+opacity keyframe before a real dropdown first opens.
    const unsubscribe = onAppReady(() => {
      el = document.createElement("div");
      el.style.cssText =
        "position:fixed;bottom:0;right:0;opacity:0.001;pointer-events:none;";
      el.innerHTML =
        '<div class="animate-dropdown-in glass-menu rounded-2xl shadow-lg" style="width:240px;height:280px;padding:12px;font-size:13px;">prewarm</div>';
      document.body.appendChild(el);
      timeoutId = window.setTimeout(() => el?.remove(), 600);
    });
    return () => {
      unsubscribe();
      window.clearTimeout(timeoutId);
      el?.remove();
    };
  }, []);
}

// Mount inside the active screen so a suspended first-run import cannot
// signal readiness while its fallback is still blank.
function StartupReady() {
  useEffect(scheduleAppReady, []);
  return null;
}

function AppContent() {
  useBridgeStatus();
  useDropdownAnimationPrewarm();
  useLayoutWidthVars();
  useAppearanceFonts();
  useAppTheme();
  useAppshots();
  useRunMessageQueueController();
  useRunActivityLifecycle();
  useCreatedPullRequests();
  usePullRequestNotifications();
  usePlaybookEvents();
  useWindowRequests();
  useAppSettingsEvents();
  const location = useLocation();
  const sidebarPanelRoute = hasSidebarPanel(location.pathname);
  const settingsRoute = isSettingsRoute(location.pathname);
  const workspaceRoute = isWorkspaceRoute(location.pathname);
  const assistantsRoute = isAssistantsRoute(location.pathname);
  const assistantChatRoute = !!matchPath("/assistants", location.pathname);
  const assistantParams = assistantsRoute ? new URLSearchParams(location.search) : null;
  const assistantDetailsRequested = !!assistantParams?.get("assistant") && !!assistantParams.get("tab") && assistantParams.get("new") !== "1";
  const atlasRoute = isAtlasRoute(location.pathname);
  useRealtimeVoiceLifecycle();
  const hideRightPanel = shouldHideRightPanel(location.pathname);
  const hideWorkspacePanels = shouldHideWorkspacePanels(location.pathname);
  const variant = useWorkspaceVariant();
  const activeProviderId =
    variant === "default" ? undefined : getProviderVariant(variant).providerId;
  const browserPanel = useBrowserPanel();
  const mcpAppPanel = useMcpAppPanel();
  const preview = usePreviewPanel();
  const docViewer = useDocumentViewer();
  const modeConfig = useModeConfig();
  const showBrowserToggle = assistantsRoute || atlasRoute || variant !== "default";
  const dispatch = useAppDispatch();
  const sidebarCollapsed = useAppSelector(
    (state) => state.appSettings.sidebarCollapsed,
  );
  const isRightPanelOpen = useAppSelector((state) => state.appSettings.rightPanelOpen);
  const navRailAutoHide = useAppSelector((state) => state.appSettings.navRailAutoHide === true);
  const rightPaneReady = useAppSelector((state) => state.workspace.composerContextReady);
  const isSessionPanelOpen = useAppSelector(
    (state) => state.appSettings.sessionPanelOpen,
  );
  const activeWorkspaceId = useAppSelector(
    (state) => state.workspace.activeWorkspaceId,
  );
  const sessionRunId = useAppSelector((state) =>
    selectSessionRunId(state.workspace),
  );
  const { data: knownWorkspaces = [], currentData: currentWorkspaces } = useListWorkspacesQuery();
  const { currentData: selectedWorkspace } = useGetWorkspaceQuery(activeWorkspaceId ?? "", { skip: !activeWorkspaceId });
  const { currentData: selectedRun } = useGetRunByIdQuery(sessionRunId ?? "", { skip: !sessionRunId });
  const workspaceAccess = selectedWorkspace ?? knownWorkspaces.find((workspace) => workspace.id === activeWorkspaceId);
  const replicaView = workspaceAccess?.isReplica === true || selectedRun?.isReplica === true;
  const operationalAccess = !replicaView && (!activeWorkspaceId || !!workspaceAccess) && (!sessionRunId || !!selectedRun);
  const showTerminalToggle = operationalAccess && !hideWorkspacePanels && variant !== "default" && modeConfig.showTerminal;
  const onboardingCompleted = useAppSelector(
    (state) => state.appSettings.onboardingCompleted,
  );
  const shellVisible = onboardingCompleted || isWeb;
  const isLocalBackend = useAppSelector((state) => state.backends.activeBackendId === null);
  useStartupWorkspaceDiffRefresh(!isWeb && shellVisible && !!currentWorkspaces?.length);
  const serverSessions = useRunningServerSessions(shellVisible, workspaceRoute ? activeWorkspaceId : null);
  const hasRunningServers = serverSessions.length > 0;
  // The onboarding screen announces its native mode only once its lazy chunk
  // has mounted, so the first visible window already contains the welcome UI.
  useOnboardingWindow(false, onboardingCompleted);
  const [animateWorkspaceEntry] = useState(
    () => !onboardingCompleted && !isWeb && !("startViewTransition" in document),
  );
  const isMobile = useIsMobile();
  const canToggleSidebar = isMobile || (sidebarPanelRoute && !settingsRoute);
  const browserTabsInHeader = false;

  // Atlas and Chat/Work hide workspace tools without changing the persisted
  // developer preference. Document and browser previews own a separate lane.
  const rightPanelVisible =
    operationalAccess && rightPaneReady && !hideWorkspacePanels && modeConfig.showRightPanel && isRightPanelOpen && !preview.isOpen;
  // Whatever currently owns the right edge — the content stops there, and the
  // session box aligns to the same edge just inside it.
  const rightLaneWidth = preview.isOpen
    ? preview.isExpanded ? EDGE_GUTTER : BROWSER_PANEL_WIDTH
    : rightPanelVisible ? RIGHT_PANEL_WIDTH : EDGE_GUTTER;

  // Environment and sources are contextual. Running terminals belong to the
  // connected backend and are reachable from the entire app shell.
  const allowSessionDetails = operationalAccess && !hideWorkspacePanels;
  const diffWorkspaceId = allowSessionDetails && modeConfig.showGitActions ? activeWorkspaceId : null;
  const hasSessionDetails = !!diffWorkspaceId || (allowSessionDetails && modeConfig.showSources && !!sessionRunId);
  const showSessionTrigger = hasRunningServers || (hasSessionDetails && (!isMobile || isSessionPanelOpen));
  const sessionPanelShown = isSessionPanelOpen && (hasSessionDetails || hasRunningServers);
  // The box floats — overlays the content instead of taking a column — when
  // there is no room to share (another panel already holds the right edge), or
  // nothing to share *with*: the empty state and the other non-run tabs centre
  // a prompt, and insetting the content would slide that column off-centre for
  // a panel it has no relationship to. Both are derived, so closing that panel
  // or opening a run drops the box back into the layout on its own.
  const sessionPanelFloating =
    rightLaneWidth !== EDGE_GUTTER || !hasSessionDetails || sessionRunId === null;
  // The subagent box shares the session box's layout contract: it appears when
  // the open run has agents, hides while the right panel owns the edge, floats
  // over the content when the browser/doc panels do, and — in its normal list
  // state — insets the content like the session box. Collapsed to its pill it
  // stops asking for room, and its expanded state grows OVER the chat from the
  // docked slot rather than widening the inset.
  const hasSubagents = useHasSessionSubagents(sessionRunId);
  const subagentPanelCollapsed = useAppSelector(
    (state) => state.appSettings.subagentPanelCollapsed,
  );
  // Hidden whenever ANY panel owns the right edge (right panel, browser, doc
  // viewer) — the corner it lives in belongs to that panel then.
  const subagentPanelShown =
    hasSubagents &&
    !!sessionRunId &&
    !hideWorkspacePanels &&
    !preview.isOpen &&
    rightLaneWidth === EDGE_GUTTER;
  const subagentPanelDocked =
    subagentPanelShown && !isMobile && !subagentPanelCollapsed;

  // Sharing the layout means insetting the content, not shrinking it: a smaller
  // content box would cut a hole in its opaque surface and expose the
  // translucent window behind it. The inset keeps the surface whole and still
  // slides the centered chat column left, exactly as far as the box is wide.
  // Both corner boxes live in the same right lane at the same width, so either
  // one docking asks for the same inset.
  const contentInsetRight =
    (sessionPanelShown && !isMobile && !sessionPanelFloating) ||
    subagentPanelDocked
      ? `calc(${SESSION_PANEL_WIDTH} + ${SESSION_PANEL_GUTTER})`
      : undefined;

  // The content column's live edges — the same values MainContent gets as
  // margins (plus the docked session box on the right). Published on `:root`
  // so viewport-fixed overlays (the Toaster) can center over the content
  // instead of the window. Onboarding renders without the shell,
  // so the edges collapse to zero there.
  const sidebarVisible = isMobile ? !sidebarCollapsed : sidebarPanelRoute && (settingsRoute || !sidebarCollapsed);
  const contentLeft = isMobile
    ? EDGE_GUTTER
    : sidebarVisible
      ? `calc(${NAV_RAIL_WIDTH} + ${SIDEBAR_WIDTH})`
      : `calc(${NAV_RAIL_WIDTH} + 0.5rem)`;
  const contentRight = isMobile ? EDGE_GUTTER : rightLaneWidth;
  useKeyboardShortcut("app.toggleSidebar", () => {
    dispatch(setSidebarCollapsed(!sidebarCollapsed));
  }, { enabled: canToggleSidebar, allowInEditable: true });
  useKeyboardShortcut("app.toggleBrowser", browserPanel.toggle, {
    enabled: showBrowserToggle && !hideRightPanel,
    allowInEditable: true,
  });
  useLayoutEffect(() => {
    const root = document.documentElement.style;
    if (!shellVisible) {
      root.setProperty(CONTENT_LEFT_VAR, "0px");
      root.setProperty(CONTENT_RIGHT_VAR, "0px");
      return;
    }
    root.setProperty(CONTENT_LEFT_VAR, contentLeft);
    root.setProperty(
      CONTENT_RIGHT_VAR,
      contentInsetRight
        ? `calc(${contentRight} + ${contentInsetRight})`
        : contentRight,
    );
  }, [shellVisible, contentLeft, contentRight, contentInsetRight]);

  // Mobile: the sidebar is an overlay drawer — auto-close on navigation (and on
  // entering mobile) so the selected content is visible. Local UI state only.
  useEffect(() => {
    if (isMobile) dispatch(setSidebarCollapsed(true));
  }, [isMobile, location.pathname, dispatch]);

  // Web skips onboarding (CLI setup is a backend concern), but onboardingCompleted
  // is a per-browser persisted flag that gates the space selector + composer.
  // Mark it complete so those render. Local-only; no backend write.
  useEffect(() => {
    if (isWeb && !onboardingCompleted) dispatch(setOnboardingCompleted(true));
  }, [onboardingCompleted, dispatch]);

  // Onboarding sets up local CLIs; in web those live on the backend, so skip
  // it. First run shows only the onboarding screen — the app shell mounts
  // after completion.
  if (!onboardingCompleted && !isWeb) {
    return (
      <>
        <Toaster />
        <Suspense fallback={null}>
          <OnboardingScreen />
          <StartupReady />
        </Suspense>
      </>
    );
  }

  const showLayoutControls = !hideRightPanel && !(isMobile && !sidebarCollapsed);
  const layoutControls = showLayoutControls ? (
    <ToggleButton
      showChatActions={operationalAccess && isMobile && !atlasRoute}
      showRightPanelToggle={operationalAccess && !hideWorkspacePanels && modeConfig.showRightPanel}
      isOpen={rightPanelVisible}
      onClick={() => {
        const open = !rightPanelVisible;
        if (open) {
          preview.hide();
          // The right panel takes the edge the session box sits against.
          dispatch(setSessionPanelOpen(false));
        }
        dispatch(setRightPanelOpen(open));
      }}
      browserOpen={preview.isOpen}
      newTabAction={showBrowserToggle ? <PreviewNewTabButton togglePanel /> : undefined}
    />
  ) : undefined;

  return (
    <>
      <StartupReady />
      <Toaster />
      <CommandMenu />
      <AtlasBookmarkModal />
      {!isWeb && isLocalBackend && <GitHubProfilePrompt />}
      {/* Without a visible rail (mobile, or auto-hidden), a live call floats instead. */}
      {(isMobile || navRailAutoHide) && (
        <div className={`fixed bottom-5 z-(--z-overlay) ${
          isMobile ? "left-5" : "left-[calc(max(var(--content-left),var(--nav-rail-size))_+_1.25rem)]"
        }`}>
          <RealtimeVoiceDock />
        </div>
      )}
      <MainLayout className={animateWorkspaceEntry ? "onboarding-workspace-enter" : undefined}>
        {/* Mobile drawer scrims — tap to dismiss. Each sits just below its panel
            (sidebar z-30, right panel z-50) and above the full-width content. */}
        {isMobile && !sidebarCollapsed && (
          <div
            className="fixed inset-0 bg-primary-950/40"
            style={{ zIndex: 20 }}
            onClick={() => dispatch(setSidebarCollapsed(true))}
            aria-hidden
          />
        )}
        {isMobile && rightPanelVisible && (
          <div
            className="fixed inset-0 bg-primary-950/40"
            style={{ zIndex: 45 }}
            onClick={() => dispatch(setRightPanelOpen(false))}
            aria-hidden
          />
        )}
        {!(
          isMobile &&
          (rightPanelVisible || browserPanel.isOpen || docViewer.isOpen || mcpAppPanel?.isOpen)
        ) && (
          <SidebarControls
            canToggle={canToggleSidebar}
            showHistory={!isMobile}
            isOpen={sidebarVisible}
            browserExpanded={preview.isExpanded}
            onClick={() => dispatch(setSidebarCollapsed(!sidebarCollapsed))}
          />
        )}
        <Sidebar collapsed={sidebarCollapsed} />
        <MainContent
          marginLeft={contentLeft}
          marginRight={contentRight}
          transparentSurface={workspaceRoute || assistantChatRoute}
          contentInsetRight={contentInsetRight}
          headerActions={(showTerminalToggle || (showSessionTrigger && !preview.isExpanded)) && (
            <div className="flex items-center gap-0.5 empty:hidden">
              {showSessionTrigger && !preview.isExpanded && (
                <SessionPanelTrigger
                  showSessionDetails={hasSessionDetails}
                  hasRunningServers={hasRunningServers}
                  diffWorkspaceId={diffWorkspaceId}
                />
              )}
              {showTerminalToggle && <TerminalPanelTrigger />}
            </div>
          )}
          reserveWindowControls={showLayoutControls && rightLaneWidth === EDGE_GUTTER}
          headerHidden={preview.isExpanded}
          browserTabsInHeader={browserTabsInHeader}
          sidebarCollapsed={!sidebarVisible}
        >
          <ErrorBoundary level="route">
            <MainRoutes />
          </ErrorBoundary>
        </MainContent>
        {operationalAccess && !hideWorkspacePanels && modeConfig.showRightPanel && (
          <RightPanel isOpen={rightPanelVisible} width={RIGHT_PANEL_WIDTH} />
        )}
        {(allowSessionDetails || hasRunningServers) && (
          <SessionPanel
            allowSessionDetails={allowSessionDetails}
            providerId={activeProviderId}
            runId={sessionRunId}
            serverSessions={serverSessions}
            laneOffset={rightLaneWidth}
            floating={sessionPanelFloating}
          />
        )}
        {operationalAccess && !hideWorkspacePanels && (
          <SubagentPanel shown={subagentPanelShown} laneOffset={rightLaneWidth} />
        )}
        <PreviewPanel reserveLayoutControls={showLayoutControls} skipCloseAnimation={assistantDetailsRequested} />
        {layoutControls}
      </MainLayout>
    </>
  );
}

export default function App() {
  return (
    <ErrorBoundary level="app">
      <ReduxProvider>
        <Router>
          <SpaceModeProvider>
            <KeyboardShortcutsProvider>
              <MainHeaderProvider>
                <BrowserPanelProvider>
                  <DocumentViewerProvider>
                    <PreviewTabLifecycleProvider>
                      <AppNavigationProvider>
                        <McpAppPanelProvider>
                          <AppContent />
                        </McpAppPanelProvider>
                      </AppNavigationProvider>
                    </PreviewTabLifecycleProvider>
                  </DocumentViewerProvider>
                </BrowserPanelProvider>
              </MainHeaderProvider>
            </KeyboardShortcutsProvider>
          </SpaceModeProvider>
        </Router>
      </ReduxProvider>
    </ErrorBoundary>
  );
}
