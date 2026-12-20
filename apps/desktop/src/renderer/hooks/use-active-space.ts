import { createContext, createElement, useCallback, useContext, useMemo, type ReactNode } from "react";
import { matchPath, useLocation } from "react-router-dom";
import { isProviderId } from "@mains/contracts/provider-ids";
import { DEFAULT_MODE_ID, providerSupportsMode, type ModeId } from "@mains/contracts/modes";
import { useGetAppSettingsQuery, useGetRunByIdQuery, useGetSpacesQuery } from "@/lib/redux/api";
import { resolveRunSpaceTarget } from "@/features/workspace/lib/background-runs";
import type { Space } from "@/lib/redux/api/spaceApi";
import { useAppDispatch, useAppSelector } from "@/lib/redux/hooks";
import { setActiveMode } from "@/lib/redux/slices/appSettingsSlice";
import { workspaceViewKey } from "@/features/workspace/lib/ui-context";
import { isNewRunTab } from "@/features/workspace/lib/repo-utils";
import { getRouteType, getRouteRunId, WORKSPACE_BASE_PATH } from "@/lib/route-utils";

const ActiveSpaceOverrideContext = createContext<Space | null>(null);
const SpaceModeContext = createContext<{
  mode: ModeId;
  onWorkspace: boolean;
  primaryDraftSpaceId?: string;
  conversation?: { providerId: string; spaceId?: string | null; mode: string } | null;
} | null>(null);

export function SpaceModeProvider({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  const runId = getRouteRunId(pathname);
  const { currentData: run } = useGetRunByIdQuery(runId ?? "", { skip: !runId });
  const backendId = useAppSelector((state) => state.backends.activeBackendId);
  const preferredMode = useAppSelector((state) => state.appSettings.activeModeByBackend[backendId ?? "local"]);
  // A concrete workspace or conversation supplies its own mode only while open.
  const routeMode = run?.mode ?? (matchPath(`${WORKSPACE_BASE_PATH}/:workspaceId`, pathname) ? "developer" : undefined);
  const onWorkspace = getRouteType(pathname) === "code";
  const mode = routeMode ?? preferredMode ?? DEFAULT_MODE_ID;
  const routeWorkspaceId = matchPath(`${WORKSPACE_BASE_PATH}/:workspaceId`, pathname)?.params.workspaceId;
  const primaryDraftSpaceId = useAppSelector(({ workspace }) => {
    if (!onWorkspace || mode !== "developer" || runId || !workspace || !isNewRunTab(workspace.activeTab)) return undefined;
    const view = workspaceViewKey({ backendId, mode, workspaceId: routeWorkspaceId ?? workspace.activeWorkspaceId ?? undefined });
    return workspace.workspaceViewKey === view ? workspace.primaryChatDraftByView?.[view]?.spaceId : undefined;
  });
  const selected = useAppSelector((state) => state.workspace?.composerRunSpace);
  const conversation = runId ? run : selected?.backendId === backendId ? selected : null;
  const value = useMemo(() => ({ mode, onWorkspace, conversation, primaryDraftSpaceId }),
    [mode, onWorkspace, conversation, primaryDraftSpaceId]);
  return createElement(SpaceModeContext.Provider, { value }, children);
}

export function useRememberMode() {
  const dispatch = useAppDispatch();
  const backendId = useAppSelector((state) => state.backends.activeBackendId);
  const { spaces } = useActiveSpace();
  return useCallback((mode: ModeId) => {
    if (!spaces.some((item) => isProviderId(item.providerId) && providerSupportsMode(item.providerId, mode))) return false;
    dispatch(setActiveMode({ backendId, mode }));
    return true;
  }, [backendId, spaces, dispatch]);
}

/** The floating chat reads the main window's current Space, not its own stale query cache. */
export function ActiveSpaceOverrideProvider({
  space,
  children,
}: {
  space: Space | null;
  children?: ReactNode;
}) {
  return createElement(ActiveSpaceOverrideContext.Provider, { value: space }, children);
}

export function useActiveSpace() {
  const override = useContext(ActiveSpaceOverrideContext);
  const { mode, onWorkspace, conversation, primaryDraftSpaceId } = useContext(SpaceModeContext) ?? {};
  // selectFromResult keeps subscribers from re-rendering on isFetching flips —
  // this hook feeds provider resolution app-wide (AppContent included), so a
  // default subscription would fan every spaces refetch out to the whole tree.
  const { data: appSettings, isLoading: isLoadingSettings } =
    useGetAppSettingsQuery(undefined, {
      selectFromResult: ({ data, isLoading }) => ({ data, isLoading }),
    });
  const { data: allSpaces = [], isLoading: isLoadingSpaces } =
    useGetSpacesQuery(undefined, {
      selectFromResult: ({ data, isLoading }) => ({ data, isLoading }),
    });

  const savedSpaceId = appSettings?.activeSpaceId ?? "";

  /** False until both queries have data — gate provider-keyed mounts on this. */
  const isLoaded = !!override || (!isLoadingSettings && !isLoadingSpaces);

  const spaces = useMemo(() => allSpaces.filter((space) => !space.isArchived), [allSpaces]);

  // Mode belongs to the window. A Code-only provider cannot take over Work or Chat.
  const draftSpace = useMemo(() => {
    if (override) return override;
    const primaryDraft = primaryDraftSpaceId && allSpaces.find((space) => space.id === primaryDraftSpaceId);
    if (primaryDraft) return primaryDraft.mode === "developer" ? primaryDraft : { ...primaryDraft, mode: "developer" as const };
    const home = spaces.find((item) => item.id === savedSpaceId);
    if (!mode) return home;
    const compatible = (space: Space) => isProviderId(space.providerId) && providerSupportsMode(space.providerId, mode);
    // Keep an existing Work or Chat route readable even if only Code agents
    // remain enabled. Archived profiles never become composer destinations.
    const space = home && compatible(home) ? home : spaces.find(compatible) ?? allSpaces.find(compatible);
    if (!space) return spaces.find((item) => isProviderId(item.providerId)) ?? home;
    return space.mode === mode ? space : { ...space, mode };
  }, [override, spaces, allSpaces, savedSpaceId, mode, primaryDraftSpaceId]);

  // The run's exact Space wins, even when several profiles use the same agent.
  // This projection is local to the conversation, including the shell and MCP apps.
  const activeSpace = useMemo(() => {
    if (override || !onWorkspace || !conversation || conversation.mode !== draftSpace?.mode) return draftSpace;
    const space = resolveRunSpaceTarget(conversation, spaces, draftSpace?.id ?? null, allSpaces);
    if (!space || !draftSpace) return draftSpace;
    return space.mode === draftSpace.mode ? space : { ...space, mode: draftSpace.mode };
  }, [override, onWorkspace, conversation, allSpaces, spaces, draftSpace]);

  return {
    activeSpaceId: activeSpace?.id ?? savedSpaceId,
    activeSpace,
    draftSpace,
    isLoaded,
    spaces,
    allSpaces,
  };
}
