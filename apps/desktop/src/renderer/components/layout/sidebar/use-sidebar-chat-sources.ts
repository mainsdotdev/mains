import { useGetBridgeAuthStatusQuery } from "@/lib/redux/api/bridgeApi";
import { useAppSelector } from "@/lib/redux/hooks";
import { normalizeWorkspaceListSources } from "@/lib/redux/slices/appSettingsSlice";

const LOCAL_SOURCES = { local: true, bridge: false };

export function useSidebarChatSources(preference: "workspaceListSources" | "chatListSources") {
  const { currentData: auth } = useGetBridgeAuthStatusQuery(undefined, { refetchOnMountOrArgChange: true });
  const savedSources = useAppSelector((state) => state.appSettings[preference]);
  const canFilterBySource = auth?.state === "ready" && !auth.logoutPending;
  return {
    canFilterBySource,
    sources: canFilterBySource ? normalizeWorkspaceListSources(savedSources) : LOCAL_SOURCES,
  };
}
