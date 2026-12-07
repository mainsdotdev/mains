import { createContext, createElement, useCallback, useContext, useMemo, type ReactNode } from "react";
import { matchPath, useLocation } from "react-router-dom";
import { isModeId, providerSupportsMode, type ModeId } from "@mains/contracts/modes";
import { useGetAppSettingsQuery, useGetRunByIdQuery, useGetSpacesQuery } from "@/lib/redux/api";
import type { Space } from "@/lib/redux/api/spaceApi";
import { useAppDispatch, useAppSelector } from "@/lib/redux/hooks";
import { setPreferredSpaceMode } from "@/lib/redux/slices/appSettingsSlice";
import { getRouteRunId, WORKSPACE_BASE_PATH } from "@/lib/route-utils";

const ActiveSpaceOverrideContext = createContext<Space | null>(null);
const SpaceModeContext = createContext<{
  backendId: string | null;
  preferences: Record<string, ModeId>;
  routeMode?: ModeId;
  routeProviderId?: string;
} | null>(null);

const spaceModeKey = (backendId: string | null, spaceId: string) => JSON.stringify([backendId, spaceId]);

export function SpaceModeProvider({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  const runId = getRouteRunId(pathname);
  const { currentData: run } = useGetRunByIdQuery(runId ?? "", { skip: !runId });
  const backendId = useAppSelector((state) => state.backends.activeBackendId);
  const preferences = useAppSelector((state) => state.appSettings.preferredSpaceModes);
  // A concrete workspace or conversation supplies its own mode only while open.
  const routeMode = run?.mode ?? (matchPath(`${WORKSPACE_BASE_PATH}/:workspaceId`, pathname) ? "developer" : undefined);
  const routeProviderId = run?.providerId;
  const value = useMemo(() => ({ backendId, preferences, routeMode, routeProviderId }),
    [backendId, preferences, routeMode, routeProviderId]);
  return createElement(SpaceModeContext.Provider, { value }, children);
}

export function useRememberSpaceMode() {
  const dispatch = useAppDispatch();
  const backendId = useAppSelector((state) => state.backends.activeBackendId);
  return useCallback((space: Space, mode: ModeId) => {
    if (!providerSupportsMode(space.providerId, mode)) return false;
    dispatch(setPreferredSpaceMode({ key: spaceModeKey(backendId, space.id), mode }));
    return true;
  }, [backendId, dispatch]);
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
  const { backendId = null, preferences, routeMode, routeProviderId } = useContext(SpaceModeContext) ?? {};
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

  const activeSpaceId = override?.id ?? appSettings?.activeSpaceId ?? "";

  /** False until both queries have data — gate provider-keyed mounts on this. */
  const isLoaded = !!override || (!isLoadingSettings && !isLoadingSpaces);

  const spaces = useMemo(() => {
    return allSpaces.filter((space) => !space.isArchived).map((space) => {
      const mode = preferences?.[spaceModeKey(backendId, space.id)];
      return isModeId(mode) && mode !== space.mode && providerSupportsMode(space.providerId, mode)
        ? { ...space, mode }
        : space;
    });
  }, [allSpaces, backendId, preferences]);

  const activeSpace = useMemo(() => {
    if (override) return override;
    const space = spaces.find((item) => item.id === activeSpaceId) ?? allSpaces.find((item) => item.id === activeSpaceId);
    if (space && isModeId(routeMode) && space.mode !== routeMode &&
      (!routeProviderId || routeProviderId === space.providerId) && providerSupportsMode(space.providerId, routeMode)) {
      return { ...space, mode: routeMode };
    }
    return space;
  }, [override, spaces, allSpaces, activeSpaceId, routeMode, routeProviderId]);

  return {
    activeSpaceId,
    activeSpace,
    isLoaded,
    spaces,
    allSpaces,
  };
}
