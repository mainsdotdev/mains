import { useEffect, useRef, useState } from "react";
import { useNavigate, useLocation } from "react-router-dom";
import { AnimatePresence } from "motion/react";
import { SidebarHeader } from "./sidebar-header";
import { SidebarTopRows } from "./sidebar-top-rows";
import { SidebarFooter } from "./sidebar-footer";
import { SidebarBottomRow } from "./sidebar-bottom-row";
import { SidebarProfileMenu } from "./sidebar-profile-menu";
import { SidebarContent } from "./sidebar-content";
import { NavigationRail } from "./navigation-rail";
import { AssistantsSidebar } from "@/features/assistants/components/assistants-sidebar";
import { AtlasSidebar } from "@/features/atlas/components/atlas-sidebar";
import { TasksSidebar } from "@/features/tasks/components/tasks-sidebar";
import type { SettingsRouteId } from "@/features/settings/settings-sections";
import DeleteConfirmationModal from "./delete-confirmation-modal";
import NewButton from "./new-button";
import SettingsView from "./settings-view";
import HelpMenu from "./help-menu";
import { useCapabilities, useIsMobile } from "@/lib/platform";
import {
  Project,
  Bridge,
  Plugin,
  Box,
  New,
} from "@/components/ui/icons";
import AddProjectModal from "./add-project-modal";
import CollectionModal from "./collection-modal";
import { useDeleteWorkspace } from "@/features/workspace/hooks";
import { useArchiveWorkspace } from "@/features/workspace/hooks";
import { useSidebarSearch } from "@/hooks/use-sidebar-search";
import { useSettingsNavigation } from "@/hooks/use-settings-navigation";
import { useSidebarData } from "@/hooks/use-sidebar-data";
import { useSidebarActions } from "@/hooks/use-sidebar-actions";
import { useSidebarConfig } from "@/hooks/use-sidebar-config";
import { useModeConfig } from "@/hooks/use-mode-config";
import { useActiveSpace, useRememberMode } from "@/hooks/use-active-space";
import { usePluginProviders } from "@/hooks/use-plugin-providers";
import { useScriptNotifications } from "@/hooks/use-script-notifications";
import { UpdateBanner } from "./update-banner";
import { BackgroundRunsDock } from "@/features/workspace/components/background-runs";
import { Button, Text } from "@/components/ui";
import { ResizeHandle } from "@/components/layout/resize-handle";
import { useAppSelector, useAppDispatch } from "@/lib/redux/hooks";
import { setSidebarCollapsed, setSidebarWidth } from "@/lib/redux/slices/appSettingsSlice";
import { setLayoutWidthVar } from "@/hooks/use-layout-width-vars";
import { WORKSPACE_BASE_PATH } from "@/lib/route-utils";
import {
  LAYOUT_PANEL_ANIM_MS,
  SIDEBAR_WIDTH_VAR,
  SIDEBAR_WIDTH_MIN,
  SIDEBAR_WIDTH_MAX,
  SIDEBAR_WIDTH_DEFAULT,
  hasSidebarPanel,
  isAtlasRoute,
  isAssistantsRoute,
  isSettingsRoute,
  isTasksRoute,
  isWorkspaceRoute,
} from "@/lib/layout";
import { Clock } from "@/components/ui/icons/space";
import type { ModeId } from "../../../../shared/modes";
import { listenForCommandMenuQuickActions } from "@/features/command-menu/command-menu-bridge";
import {
  useKeyboardShortcut,
  useKeyboardShortcutBinding,
} from "@/providers/keyboard-shortcuts-provider";
import { keyboardShortcutLabel } from "../../../../shared/keyboard-shortcuts";

interface SidebarProps {
  collapsed?: boolean;
}

export default function Sidebar({ collapsed }: SidebarProps) {
  const navigate = useNavigate();
  const location = useLocation();
  const dispatch = useAppDispatch();
  const sidebarRef = useRef<HTMLElement>(null);
  const sidebarWidth = useAppSelector((s) => s.appSettings.sidebarWidth);
  const sidebarConfig = useSidebarConfig();
  const modeConfig = useModeConfig();
  const isChatShell = sidebarConfig.itemType === "chat";
  const showProjectChats = useAppSelector((state) => state.appSettings.developerSidebarView === "chats");
  const sidebarPanelRoute = hasSidebarPanel(location.pathname);
  const isHomeRoute = isWorkspaceRoute(location.pathname);
  const settingsRoute = isSettingsRoute(location.pathname);
  const { spaces, activeSpace } = useActiveSpace();
  const rememberMode = useRememberMode();
  const { disabledReason: pluginsDisabledReason } = usePluginProviders();
  const assistantsRoute = isAssistantsRoute(location.pathname);
  const atlasRoute = isAtlasRoute(location.pathname);

  const { searchQuery } = useSidebarSearch();

  const { isSettingsOpen, handleOpenSettings, handleCloseSettings } =
    useSettingsNavigation();

  const backendId = useAppSelector((state) => state.backends.activeBackendId);
  const lastHomePath = useRef<{ backendId: string | null; path: string } | null>(null);
  useEffect(() => {
    if (isHomeRoute) lastHomePath.current = { backendId, path: location.pathname + location.search };
  }, [isHomeRoute, backendId, location.pathname, location.search]);

  const openSettings = (section?: SettingsRouteId) => {
    dispatch(setSidebarCollapsed(false));
    if (!isSettingsOpen || section) handleOpenSettings(section);
  };
  const handleHomeClick = () => {
    dispatch(setSidebarCollapsed(false));
    if (isHomeRoute) return;
    const previous = lastHomePath.current;
    navigate(previous?.backendId === backendId ? previous.path : sidebarConfig.defaultRoute);
  };
  useKeyboardShortcut("app.openSettings", openSettings, {
    allowInEditable: true,
  });

  // Global listeners
  useScriptNotifications();

  // Help menu state
  const [helpMenuState, setHelpMenuState] = useState<{
    isOpen: boolean;
    position: { x: number; y: number };
  }>({ isOpen: false, position: { x: 0, y: 0 } });

  const handleOpenHelpMenu = (event: React.MouseEvent) => {
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
    setHelpMenuState({
      isOpen: true,
      position: { x: rect.right + (isMobile ? 40 : 65), y: rect.bottom - 12 },
    });
  };

  const handleCloseHelpMenu = () => {
    setHelpMenuState({ isOpen: false, position: { x: 0, y: 0 } });
  };

  const {
    workspaces,
    gitStateByWorkspaceId,
    isLoadingWorkspaces,
    handleRefreshConnections,
  } = useSidebarData({ searchQuery: !isChatShell && showProjectChats ? "" : searchQuery });
  // Picking a local folder uses a native dialog, which can't run from the web
  // client (it would open on the headless backend). Hide the folder-picker entry.
  const { nativeDialogs } = useCapabilities();
  const isMobile = useIsMobile();

  const {
    handleOpenAddProjectModal,
    handleAddProjectViewChange,
    handleCloseAddProjectModal,
    addProjectDialog,
    handleNewChat,
    handleAddProject,
    isAddingLocal,
    handleCloneRepo,
    handleOpenCloneModal,
    handleOpenCloneFor,
    pendingClones,
    handleCancelClone,
    handleRetryClone,
    handleDismissClone,
    handleCreateProject,
    handleOpenCreateProjectModal,
    isCreatingProject,
    handleCreateCollection,
    handleOpenCreateCollectionModal,
    handleCloseCreateCollectionModal,
    isCreateCollectionModalOpen,
    isCreatingCollection,
  } = useSidebarActions();

  useKeyboardShortcut("projects.addLocal", () => void handleAddProject(), {
    enabled: !isChatShell && nativeDialogs,
    allowInEditable: true,
  });
  useKeyboardShortcut("projects.clone", handleOpenCloneModal, {
    enabled: !isChatShell,
    allowInEditable: true,
  });
  useKeyboardShortcut("projects.create", handleOpenCreateProjectModal, {
    enabled: !isChatShell,
    allowInEditable: true,
  });
  const newItemShortcut = keyboardShortcutLabel(
    useKeyboardShortcutBinding("app.newItem"),
  );
  const addLocalShortcut = keyboardShortcutLabel(
    useKeyboardShortcutBinding("projects.addLocal"),
  );

  useEffect(
    () =>
      listenForCommandMenuQuickActions((action) => {
        switch (action) {
          case "open-add-project":
            handleOpenAddProjectModal();
            break;
          case "add-project-from-local":
            void handleAddProject();
            break;
          case "clone-project-from-url":
            handleOpenCloneModal();
            break;
          case "create-code-project":
            handleOpenCreateProjectModal();
            break;
          case "create-collection-project":
            handleOpenCreateCollectionModal();
            break;
        }
      }),
    [
      handleAddProject,
      handleOpenAddProjectModal,
      handleOpenCloneModal,
      handleOpenCreateCollectionModal,
      handleOpenCreateProjectModal,
    ],
  );

  const deleteWorkspace = useDeleteWorkspace();
  const archiveWorkspace = useArchiveWorkspace();

  // The resize handle lives inside the <aside>, so it slides out with it. Drop
  // it only once the sidebar is fully off-screen — pulling it on the `collapsed`
  // flag alone would strip it (and its tab stop) on the first animation frame.
  const panelHidden =
    (collapsed && (isMobile || !settingsRoute)) ||
    (!isMobile && !sidebarPanelRoute);
  const [isAnimating, setIsAnimating] = useState(false);
  const isFirstRender = useRef(true);
  useEffect(() => {
    if (isFirstRender.current) {
      isFirstRender.current = false;
      return;
    }
    setIsAnimating(true);
    const timer = setTimeout(() => setIsAnimating(false), LAYOUT_PANEL_ANIM_MS);
    return () => clearTimeout(timer);
  }, [panelHidden]);
  const showResizeHandle = sidebarPanelRoute && (!panelHidden || isAnimating);

  // Suppress unused variable warning for handleRefreshConnections
  void handleRefreshConnections;

  const isPluginsRoute = !pluginsDisabledReason &&
    (location.pathname === "/plugins" || location.pathname.startsWith("/plugins/"));
  const isPulseRoute =
    location.pathname === "/pulse" || location.pathname.startsWith("/pulse/");
  const tasksRoute = isTasksRoute(location.pathname);
  const isBridgeRoute =
    location.pathname === "/bridge" || location.pathname.startsWith("/bridge/");
  // Mobile keeps the home list: its drawer is also where Pulse/Plugins/Bridge
  // are reached from, and the page's own filter menu covers the scope there.
  const showTasksSidebar = tasksRoute && !isMobile && modeConfig.showTasksNav;

  const handleModeChange = (mode: ModeId) => {
    if (!activeSpace || !rememberMode(mode)) return;
    if (mode !== activeSpace.mode && isHomeRoute && location.pathname !== WORKSPACE_BASE_PATH) {
      navigate(WORKSPACE_BASE_PATH, { replace: true });
    }
  };
  return (
    <>
      {!isMobile && (
        <NavigationRail
          showTasks={modeConfig.showTasksNav}
          pluginsDisabledReason={pluginsDisabledReason}
          onHomeClick={handleHomeClick}
          onAtlasClick={() => {
            dispatch(setSidebarCollapsed(false));
            navigate("/atlas");
          }}
        />
      )}
      {/* Clip at the rail's outer edge (its width plus the 5px inset) as the panel slides.
          An auto-hidden rail reserves no width, so the clip and the panel's left edge
          move with the same clock as the content margin when that setting changes. */}
      <div
        className="fixed inset-0 z-(--z-sidebar) pointer-events-none transition-[clip-path] duration-150 ease-out"
        style={{
          clipPath: isMobile
            ? undefined
            : "inset(0 0 0 calc(var(--nav-rail-width) + var(--nav-rail-inset)))",
        }}
      >
      <aside
        ref={sidebarRef}
        className={`absolute z-(--z-sidebar) grid grid-cols-1 grid-rows-[minmax(0,1fr)_auto] transition-[transform,opacity,left] duration-150 ease-out will-change-transform ${
          isMobile
            ? "bg-primary dark:bg-primary-950 shadow-2xl"
            : "rounded-l-xl "
        }`}
        style={{
          top: isMobile ? 0 : "var(--shell-content-top)",
          bottom: isMobile ? 0 : "var(--nav-rail-inset)",
          width: isMobile ? "100%" : "var(--sidebar-width)",
          left: isMobile ? 0 : "var(--nav-rail-width)",
          transform: panelHidden
            ? "translate3d(-100%,0,0)"
            : "translate3d(0,0,0)",
          opacity: panelHidden ? 0 : 1,
          pointerEvents: panelHidden ? "none" : "auto",
        }}
        role="complementary"
        aria-label={
          assistantsRoute ? "Mates sidebar" : atlasRoute ? "Atlas sidebar" : showTasksSidebar ? "Tasks sidebar" : "Workspace sidebar"
        }
        aria-hidden={panelHidden}
        inert={panelHidden}
      >
        {isSettingsOpen ? (
          <SettingsView onClose={handleCloseSettings} />
        ) : assistantsRoute ? (
          <AssistantsSidebar hidden={panelHidden} />
        ) : atlasRoute ? (
          <AtlasSidebar />
        ) : showTasksSidebar ? (
          <TasksSidebar />
        ) : (
          <div className="h-full overflow-hidden flex flex-col">
            <SidebarTopRows header={
              <SidebarHeader
                mode={activeSpace?.mode}
                providerIds={spaces.map((space) => space.providerId)}
                onModeChange={handleModeChange}
              />
            }>
              <NewButton
                onClick={isChatShell ? () => handleNewChat() : handleOpenAddProjectModal}
                shortcutLabel={newItemShortcut}
                opensDialog={!isChatShell}
                icon={
                  isChatShell ? (
                    <New className="size-3.5 text-primary-900 dark:text-primary-100" />
                  ) : (
                    <Project className="size-3.5 text-primary-900 dark:text-primary-100" />
                  )
                }
                title={sidebarConfig.title}
                actionPrefix={sidebarConfig.actionPrefix}
              />
            </SidebarTopRows>
            {isMobile && modeConfig.showTasksNav && (
              <div className="px-3 mb-px">
                <Button
                  variant="subtle"
                  tooltip="Issues and pull requests"
                  className={`justify-start flex items-center gap-2 w-full rounded-xl transition-colors ${
                    tasksRoute
                      ? "bg-primary/50 glass-outline dark:bg-primary/5 hover:bg-primary/90 dark:hover:bg-primary/10"
                      : ""
                  }`}
                  onClick={() => navigate("/tasks")}
                  aria-current={tasksRoute ? "page" : undefined}
                >
                  <Box
                    className={`w-4 h-4 -ml-1 ${
                      tasksRoute
                        ? "text-primary-950 dark:text-primary"
                        : "text-primary-900 dark:text-primary-100"
                    }`}
                  />
                  <Text
                    as="span"
                    size="s"
                    weight="normal"
                    tone={tasksRoute ? "contrast" : "default"}
                  >
                    Tasks
                  </Text>
                </Button>
              </div>
            )}
            {isMobile && (
              <div className="px-3 mb-px">
              <Button
                variant="subtle"
                tooltip="View your pulse"
                className={`justify-start flex items-center gap-2 w-full rounded-xl transition-colors ${
                  isPulseRoute
                    ? "bg-primary/50 glass-outline dark:bg-primary/5 hover:bg-primary/90 dark:hover:bg-primary/10"
                    : ""
                }`}
                onClick={() => navigate("/pulse")}
                aria-current={isPulseRoute ? "page" : undefined}
              >
                <Clock
                  className={`w-4 h-4 -ml-1 ${
                    isPulseRoute
                      ? "text-primary-950 dark:text-primary"
                      : "text-primary-900 dark:text-primary-100"
                  }`}
                />
                <Text
                  as="span"
                  size="s"
                  weight="normal"
                  tone={isPulseRoute ? "contrast" : "default"}
                >
                  Pulse
                </Text>
              </Button>
              </div>
            )}
            {isMobile && (
              <div className="px-3 mb-px">
                <Button
                  variant="subtle"
                  tooltip={pluginsDisabledReason ?? "View plugins"}
                  disabled={!!pluginsDisabledReason}
                  className={`justify-start flex items-center gap-2 w-full rounded-xl transition-colors ${
                    isPluginsRoute
                      ? " glass-outline bg-primary/50 dark:bg-primary/5 hover:bg-primary/90 dark:hover:bg-primary/10"
                      : ""
                  }`}
                  onClick={() => navigate("/plugins")}
                  aria-current={isPluginsRoute ? "page" : undefined}
                >
                  <Plugin
                    className={`w-4 h-4 -ml-1 shrink-0 -rotate-45 ${
                      isPluginsRoute
                        ? "text-primary-950 dark:text-primary"
                        : "text-primary-900 dark:text-primary-100"
                    }`}
                  />
                  <Text
                    as="span"
                    size="s"
                    weight="normal"
                    tone={isPluginsRoute ? "contrast" : "default"}
                    align="left"
                    className="flex-1"
                  >
                    Plugins
                  </Text>
                </Button>
              </div>
            )}

            {isMobile && (
              <div className="px-3 mb-2">
              <Button
                variant="subtle"
                tooltip="Bridge"
                className={`justify-start flex items-center gap-2 w-full rounded-xl transition-colors ${
                  isBridgeRoute
                    ? " glass-outline bg-primary/50 dark:bg-primary/5 hover:bg-primary/90 dark:hover:bg-primary/10"
                    : ""
                }`}
                onClick={() => navigate("/bridge")}
                aria-current={isBridgeRoute ? "page" : undefined}
              >
                <Bridge
                  className={`w-4 h-4 -ml-1 shrink-0 ${
                    isBridgeRoute
                      ? "text-primary-950 dark:text-primary"
                      : "text-primary-900 dark:text-primary-100"
                  }`}
                />
                <Text
                  as="span"
                  size="s"
                  weight="normal"
                  tone={isBridgeRoute ? "contrast" : "default"}
                  align="left"
                  className="flex-1"
                >
                  Bridge
                </Text>

              </Button>
              </div>
            )}
            <SidebarContent
              workspaces={workspaces}
              pendingClones={pendingClones}
              onCancelClone={handleCancelClone}
              onRetryClone={handleRetryClone}
              onDismissClone={handleDismissClone}
              gitStateByWorkspaceId={gitStateByWorkspaceId}
              isLoadingWorkspaces={isLoadingWorkspaces}
              onDeleteWorkspace={deleteWorkspace.handleDeleteClick}
              onArchiveWorkspace={archiveWorkspace.handleArchiveClick}
              searchQuery={searchQuery}
              onAddProject={handleOpenAddProjectModal}
              onNewChatInCollection={handleNewChat}
              onCreateCollection={handleOpenCreateCollectionModal}
              onCloneRepository={handleOpenCloneFor}
            />
            <BackgroundRunsDock />
            <UpdateBanner />
            {isMobile && (
              <SidebarFooter
                onSettingsClick={openSettings}
                onHelpClick={handleOpenHelpMenu}
                helpMenuOpen={helpMenuState.isOpen}
              />
            )}
          </div>
        )}
        {!isMobile && !assistantsRoute && !atlasRoute && !showTasksSidebar && <SidebarBottomRow />}
        {showResizeHandle && (
          <ResizeHandle
            edge="right"
            value={sidebarWidth}
            min={SIDEBAR_WIDTH_MIN}
            max={SIDEBAR_WIDTH_MAX}
            computeWidth={(clientX) =>
              clientX - (sidebarRef.current?.getBoundingClientRect().left ?? 0)
            }
            onPreview={(w) => setLayoutWidthVar(SIDEBAR_WIDTH_VAR, w)}
            onCommit={(w) => dispatch(setSidebarWidth(w))}
            onReset={() => dispatch(setSidebarWidth(SIDEBAR_WIDTH_DEFAULT))}
            ariaLabel="Resize sidebar"
          />
        )}
      </aside>
      </div>
      {!isMobile && <SidebarProfileMenu settingsActive={settingsRoute} onSettingsClick={openSettings} />}

      <DeleteConfirmationModal
        isOpen={!!deleteWorkspace.workspaceToDelete}
        isDeleting={deleteWorkspace.isDeleting}
        onConfirm={deleteWorkspace.handleConfirmDelete}
        onCancel={deleteWorkspace.handleCancelDelete}
        title="Delete Workspace?"
        description="This action cannot be undone. The workspace will be permanently deleted."
      />

      <HelpMenu
        isOpen={helpMenuState.isOpen}
        position={helpMenuState.position}
        onClose={handleCloseHelpMenu}
      />

      <AnimatePresence>
        {addProjectDialog && (
          <AddProjectModal
            key={addProjectDialog.id}
            view={addProjectDialog.view}
            onViewChange={handleAddProjectViewChange}
            isAddingLocal={isAddingLocal}
            isCreating={isCreatingProject}
            addLocalShortcut={addLocalShortcut}
            onAddLocal={() => void handleAddProject()}
            onClone={handleCloneRepo}
            cloneUrl={addProjectDialog.cloneUrl}
            onCreate={handleCreateProject}
            onClose={handleCloseAddProjectModal}
          />
        )}
      </AnimatePresence>

      <CollectionModal
        isOpen={isCreateCollectionModalOpen}
        isSaving={isCreatingCollection}
        onSave={handleCreateCollection}
        onClose={handleCloseCreateCollectionModal}
      />
    </>
  );
}
