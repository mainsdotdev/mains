import { lazy, Suspense, useEffect, useLayoutEffect, useState } from "react";
import { HashRouter as Router, useLocation } from "react-router-dom";
import Sidebar from "./components/layout/sidebar";
import RightPanel from "./components/layout/right-panel";
import { SplitWorkspace } from "./components/layout/split/split-workspace";
import { useSplitLayout } from "./components/layout/split/use-split-layout";
import { OpenSplitContext, OpenWorkspaceEditorPaneContext, OpenWorkspaceReviewPaneContext } from "./components/layout/split/context";
import { chatLabel } from "./components/layout/sidebar/chat-item";
import { WindowHeaderActions } from "./components/layout/window-header-actions";
import { SessionPanel, useRunningServerSessions, useSessionProject } from "@/features/workspace/components/session-panel";
import { SubagentPanel } from "@/features/workspace/components/subagent-panel/subagent-panel";
import { useHasSessionSubagents } from "./features/workspace/hooks/use-session-subagents";
import { selectSessionRunId } from "@/features/workspace/components/session-panel/select-session-run";
import { isNewRunTab, isRunTab } from "@/features/workspace/lib/repo-utils";
import {
  MainRoutes,
  MainLayout,
  MainContent,
} from "./components/layout/main";
import {
  shouldHideRightPanel,
  shouldHideWorkspacePanels,
  getChatPanelLayout,
  CONTENT_LEFT_VAR,
  CONTENT_RIGHT_VAR,
  hasSidebarPanel,
  isSettingsRoute,
  isWorkspaceRoute,
  isAtlasRoute,
  isPlaybooksRoute,
  isAssistantsRoute,
  isTasksRoute,
  NAV_RAIL_WIDTH,
} from "./lib/layout";
import { useBrowserPanel, BrowserPanelProvider } from "./hooks/use-browser-panel";
import { McpAppPanelProvider, useMcpAppPanel } from "./hooks/use-mcp-app-panel";
import { PreviewPanel } from "./features/workspace/components/preview-panel";
import { usePreviewPanel } from "./hooks/use-preview-panel";
import { PreviewTabLifecycleProvider } from "./hooks/use-preview-tab-lifecycle";
import { isTerminalOwnerReady, TerminalActionsContext, useTerminalActions, useTerminalPanes } from "./components/layout/split/terminal-actions";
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
  setOnboardingCompleted,
} from "./lib/redux/slices/appSettingsSlice";
import { SidebarControls } from "./components/layout/sidebar/sidebar-controls";
import { AppNavigationProvider } from "./hooks/use-app-navigation";
import { MainHeaderProvider } from "./hooks/use-main-header";
import { useLayoutWidthVars } from "./hooks/use-layout-width-vars";
import { useAppearanceFonts } from "./hooks/use-appearance-fonts";
import { useAppTheme } from "./hooks/use-app-theme";
import { getProviderVariant, getProviderVariantById } from "./lib/provider-variants";
import { RunProviderIcons } from "./features/workspace/components/run-provider-icons";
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
import { useAssistantOverviewQuery } from "./lib/redux/api/assistantsApi";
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
/** Content inset when no panel occupies that edge. */
const EDGE_GUTTER = "var(--shell-edge-inset)";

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
  const atlasRoute = isAtlasRoute(location.pathname);
  const playbooksRoute = isPlaybooksRoute(location.pathname);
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
  const showBrowserToggle = assistantsRoute || atlasRoute || playbooksRoute || variant !== "default";
  const dispatch = useAppDispatch();
  const sidebarCollapsed = useAppSelector(
    (state) => state.appSettings.sidebarCollapsed,
  );
  const isRightPanelOpen = useAppSelector((state) => state.appSettings.rightPanelOpen);
  const navRailAutoHide = useAppSelector((state) => state.appSettings.navRailAutoHide === true);
  const rightPaneReady = useAppSelector((state) => state.workspace.composerContextReady);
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
  const onboardingCompleted = useAppSelector(
    (state) => state.appSettings.onboardingCompleted,
  );
  const shellVisible = onboardingCompleted || isWeb;
  const isLocalBackend = useAppSelector((state) => state.backends.activeBackendId === null);
  useStartupWorkspaceDiffRefresh(!isWeb && shellVisible && !!currentWorkspaces?.length);
  const sessionPanelEnabled = modeConfig.showSessionPanel;
  const serverSessions = useRunningServerSessions(shellVisible && sessionPanelEnabled, workspaceRoute ? activeWorkspaceId : null);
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
  const splitEnabled = !isMobile && !hideRightPanel && shellVisible && !replicaView;
  const terminalOwnerReady = useAppSelector(({ workspace, backends }) =>
    isTerminalOwnerReady(workspace, backends.activeBackendId ?? "local"),
  );
  const terminalWorkspace = splitEnabled && workspaceRoute && operationalAccess && modeConfig.showTerminal &&
    variant !== "default" && preview.workspaceScoped && preview.canOpen && terminalOwnerReady ? workspaceAccess : undefined;
  const terminals = useTerminalPanes(terminalWorkspace?.id);
  const split = useSplitLayout(splitEnabled, preview, terminals.panes);
  const terminalActions = useTerminalActions(terminalWorkspace, terminals, split);
  useKeyboardShortcut("app.toggleTerminal", () => terminalActions?.toggle(), {
    enabled: !!terminalActions,
    allowInEditable: true,
  });
  const atlasId = split.mainPageId;
  const atlasTitle = useAppSelector(state => atlasId
    ? state.atlas.byOwner[split.owner]?.tabs.find(tab => tab.id === atlasId)?.title : undefined);
  const bookTitle = useAppSelector(state => split.mainBookId
    ? state.playbooks.byOwner[split.owner]?.tabs.find(tab => tab.id === split.mainBookId)?.title : undefined);
  const { currentData: mateOverview } = useAssistantOverviewQuery(split.accountId, { skip: !split.mainMateId || !split.accountId });
  const mateTitle = mateOverview?.assistants.find(mate => mate.id === split.mainMateId)?.name;
  const mainTitle = playbooksRoute ? bookTitle ?? "Playbooks" : atlasRoute ? atlasTitle ?? "Atlas" : assistantsRoute ? mateTitle ?? "Mates"
    : selectedRun ? chatLabel(selectedRun) : workspaceAccess?.name ?? "New chat";
  const chatProvider = split.mainIcon === "main" && variant !== "default"
    ? getProviderVariantById(selectedRun?.providerId ?? "") ?? getProviderVariant(variant) : undefined;

  // Atlas and Chat/Work hide workspace tools without changing the persisted
  // developer preference. Document and browser previews own a separate lane.
  const rightPanelVisible =
    operationalAccess && rightPaneReady && !hideWorkspacePanels && modeConfig.showRightPanel && isRightPanelOpen && !preview.isOpen;
  const rightLaneWidth = preview.isOpen && !split.active
    ? preview.isExpanded ? EDGE_GUTTER : BROWSER_PANEL_WIDTH
    : rightPanelVisible ? RIGHT_PANEL_WIDTH : EDGE_GUTTER;

  // Environment and sources are contextual. In Code the server list can also
  // open terminals from elsewhere in the app shell.
  const allowSessionDetails = operationalAccess && !hideWorkspacePanels;
  const showSessionPanel = sessionPanelEnabled && (allowSessionDetails || hasRunningServers);
  const sessionProject = useSessionProject(sessionPanelEnabled && allowSessionDetails && modeConfig.showGitActions ? workspaceAccess : undefined);

  const chatSessionOpen = useAppSelector(({ appSettings, workspace }) =>
    appSettings.sessionPanelOpen && (isRunTab(workspace.activeTab) || isNewRunTab(workspace.activeTab)),
  );
  const hasSessionContent = !!sessionProject || hasRunningServers ||
    (allowSessionDetails && modeConfig.showSources && !!sessionRunId);
  const hasSubagents = useHasSessionSubagents(sessionRunId);
  const subagentPanelCollapsed = useAppSelector(
    (state) => state.appSettings.subagentPanelCollapsed,
  );
  const { contentInsetRight, subagentPanelShown } = getChatPanelLayout({
    isMobile,
    splitActive: split.active,
    rightEdgeOccupied: preview.isOpen || rightPanelVisible,
    sessionPanelOpen: showSessionPanel && workspaceRoute && chatSessionOpen && hasSessionContent,
    hasSubagents: allowSessionDetails && !!sessionRunId && hasSubagents,
    subagentPanelCollapsed,
  });

  // The content column's live edges — the same values MainContent gets as
  // margins (plus the shared chat panel inset on the right). Published on `:root`
  // so viewport-fixed overlays (the Toaster) can center over the content
  // instead of the window. Onboarding renders without the shell,
  // so the edges collapse to zero there.
  const sidebarVisible = isMobile ? !sidebarCollapsed : sidebarPanelRoute && (settingsRoute || !sidebarCollapsed);
  const contentLeft = isMobile || (!sidebarVisible && navRailAutoHide)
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
  return (
    <TerminalActionsContext.Provider value={terminalActions}>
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
        <SplitWorkspace controller={split} mainTitle={mainTitle} left={contentLeft} right={contentRight}
          mainPaneIcon={chatProvider && <RunProviderIcons provider={chatProvider}
            previousProviderIds={modeConfig.showTabs ? undefined : selectedRun?.previousProviderIds} />}
          sidebarCollapsed={!sidebarVisible}
          previewPanel={<PreviewPanel reserveLayoutControls={showLayoutControls} />}>
          <MainContent
            transparentSurface={workspaceRoute}
            reserveEmptyHeaderSpace={!isTasksRoute(location.pathname)}
            contentInsetRight={contentInsetRight}
            contentOverlay={showSessionPanel && (
              <SessionPanel
                allowSessionDetails={allowSessionDetails}
                project={sessionProject}
                providerId={activeProviderId}
                runId={sessionRunId}
                serverSessions={serverSessions}
              />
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
        </SplitWorkspace>
        {operationalAccess && !hideWorkspacePanels && modeConfig.showRightPanel && (
          <OpenWorkspaceEditorPaneContext.Provider value={split.openFileEditor}>
            <OpenWorkspaceReviewPaneContext.Provider value={split.openReview}>
              <RightPanel isOpen={rightPanelVisible} width={RIGHT_PANEL_WIDTH} />
            </OpenWorkspaceReviewPaneContext.Provider>
          </OpenWorkspaceEditorPaneContext.Provider>
        )}
        {operationalAccess && !hideWorkspacePanels && (
          <SubagentPanel shown={subagentPanelShown} laneOffset={rightLaneWidth} />
        )}
        {showLayoutControls && <OpenSplitContext.Provider value={split.open}>
          <WindowHeaderActions showChatActions={operationalAccess && isMobile && !atlasRoute && !playbooksRoute && !assistantsRoute}
            browserEnabled={operationalAccess && preview.canOpen} previewOpen={preview.isOpen} />
        </OpenSplitContext.Provider>}
      </MainLayout>
    </TerminalActionsContext.Provider>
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
