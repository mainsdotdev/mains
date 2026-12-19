import { useCallback } from "react";
import { useLocation } from "react-router-dom";
import { useAppDispatch, useAppSelector } from "@/lib/redux/hooks";
import { mateChatKey } from "@/features/assistants/lib/assistant-navigation";
import { useModeConfig } from "./use-mode-config";
import { isAssistantsRoute, isAtlasRoute, isPlaybooksRoute, shouldHideRightPanel } from "@/lib/layout";
import { EMPTY_PREVIEW_GROUP, selectPreviewTab, setPreviewOpen, setPreviewExpanded } from "@/lib/redux/slices/previewSlice";
import { setRightPanelOpen, setSessionPanelOpen } from "@/lib/redux/slices/appSettingsSlice";

export function usePreviewPanel() {
  const dispatch = useAppDispatch();
  const { pathname, search } = useLocation();
  const { mode } = useModeConfig();
  const backendId = useAppSelector((state) => state.backends.activeBackendId);
  const workspaceId = useAppSelector((state) => state.workspace.activeWorkspaceId);
  const composerKey = useAppSelector((state) => state.workspace.composerContextKey);
  const ready = useAppSelector((state) => state.workspace.composerContextReady);
  const assistants = isAssistantsRoute(pathname);
  const params = assistants ? new URLSearchParams(search) : null;
  const mate = params?.get("assistant");
  const run = params?.get("run");
  const library = isAtlasRoute(pathname) ? "atlas-preview"
    : isPlaybooksRoute(pathname) ? "playbooks-preview"
    : assistants && !mate ? "mates-preview" : null;
  // During a Mate switch the previous composer can still own the store
  // until the new chat mounts. Use the explicit destination immediately.
  const ownerKey = library ? JSON.stringify([backendId ?? "local", library])
    : mate && run ? mateChatKey(backendId, mate, run) : composerKey;
  const group = useAppSelector((state) => state.preview.byOwner[ownerKey] ?? EMPTY_PREVIEW_GROUP);
  const activeTab = group.tabs.find((tab) => tab.id === group.activeTabId) ?? null;
  const canOpen = (!!library || ready) && !shouldHideRightPanel(pathname);
  const isOpen = group.open && !!activeTab && canOpen;
  const reveal = useCallback(() => {
    dispatch(setRightPanelOpen(false));
    dispatch(setSessionPanelOpen(false));
  }, [dispatch]);
  const select = useCallback((id: string) => {
    reveal();
    dispatch(selectPreviewTab({ ownerKey, id }));
  }, [dispatch, ownerKey, reveal]);
  const hide = useCallback(() => { dispatch(setPreviewOpen({ ownerKey, open: false })); }, [dispatch, ownerKey]);
  const toggleExpanded = useCallback(() => {
    if (!library) dispatch(setPreviewExpanded({ ownerKey, expanded: !group.expanded }));
  }, [dispatch, ownerKey, group.expanded, library]);
  return { ownerKey, group, activeTab, isOpen, canOpen, isExpanded: isOpen && group.expanded && !library,
    workspaceScoped: !library && !assistants && mode === "developer" && !!workspaceId,
    canExpand: !library, select, hide, reveal, toggleExpanded };
}
