import { lazy, Suspense } from "react";
import { Routes, Route, Navigate } from "react-router-dom";
import { PLAYBOOKS_PATH } from "@/features/playbooks/lib/navigation";
import Home from "@/routes/Home";
import { useSidebarConfig } from "@/hooks/use-sidebar-config";
import { useModeConfig } from "@/hooks/use-mode-config";
import { useActiveSpace } from "@/hooks/use-active-space";
import CodePage from "@/routes/Code";
import PluginsPage from "@/routes/Plugins";
import McpApp from "@/routes/McpApp";

// Off the boot path (`/` lands on the workspace page, so it stays eager).
// Loading these lazily keeps their feature graphs out of the startup script
// eval. Plugins keeps its page shell eager and loads its content inside it.
const Assistants = lazy(() => import("@/routes/Assistants"));
const Atlas = lazy(() => import("@/routes/Atlas"));
const Settings = lazy(() => import("@/routes/Settings"));
const Playbooks = lazy(() => import("@/routes/Playbooks"));
const Pulse = lazy(() => import("@/routes/Pulse"));
const Bridge = lazy(() => import("@/routes/Bridge"));
const Tasks = lazy(() => import("@/routes/Tasks"));

function DefaultRoute() {
  const { activeSpace } = useActiveSpace();
  const sidebarConfig = useSidebarConfig();

  if (!activeSpace) return <CodePage />;

  if (sidebarConfig.defaultRoute !== "/") {
    return <Navigate to={sidebarConfig.defaultRoute} replace />;
  }

  return <Home />;
}

/**
 * `/tasks` exists only in the modes whose sidebar offers it. Switching mode
 * while the page is open (mode picker, ⌘1/2/3, or a space switch) would leave
 * it mounted with no nav entry pointing back at it — hand the user the new
 * mode's default route instead.
 */
function TasksRoute() {
  const { activeSpace } = useActiveSpace();
  const { showTasksNav, sidebar } = useModeConfig();

  if (!activeSpace) return <CodePage />;
  if (!showTasksNav) return <Navigate to={sidebar.defaultRoute} replace />;

  return <Tasks />;
}

export function MainRoutes() {
  return (
    <Suspense fallback={null}>
      <Routes>
        <Route path="/" element={<DefaultRoute />} />
        <Route path="/code" element={<CodePage />} />
        <Route path="/code/runs/:runId" element={<CodePage />} />
        <Route path="/code/:workspaceId" element={<CodePage />} />
        <Route path="/settings" element={<Settings />} />
        <Route path="/atlas" element={<Atlas />} />
        <Route path="/atlas/images/new" element={<Atlas imageCreation />} />
        <Route path="/atlas/images/runs/:runId" element={<Atlas imageCreation />} />
        <Route path="/atlas/:itemId" element={<Atlas />} />
        <Route path="/plugins" element={<PluginsPage />} />
        <Route path="/apps/:appId" element={<McpApp />} />
        <Route path="/assistants" element={<Assistants />} />
        <Route path={`${PLAYBOOKS_PATH}/:playbookId?`} element={<Playbooks />} />
        <Route path="/pulse" element={<Pulse />} />
        <Route path="/bridge" element={<Bridge />} />
        <Route path="/relay" element={<Navigate to="/settings?section=backends" replace />} />
        <Route path="/tasks" element={<TasksRoute />} />
      </Routes>
    </Suspense>
  );
}
