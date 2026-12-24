import {
  useCallback,
  useMemo,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { capabilities, isElectron } from "@/lib/platform";
import type { PreviewHtmlAppPayload } from "@mains/contracts/html-apps";
import type { BrowserChatContext } from "../../shared/browser-chat-window";
import type { FloatingChatMode } from "../../shared/floating-chat";
import { useAppDispatch, useAppSelector } from "@/lib/redux/hooks";
import { BrowserPanelContext, useBrowserPanel, type BrowserPanelContextValue } from "./browser-panel-context";
import { usePreviewPanel } from "./use-preview-panel";
import { syncBrowserPreviewTabs } from "@/lib/redux/slices/previewSlice";
import { browserPreviewTab } from "@/features/workspace/lib/preview-tabs";
import { isRunOwnerKey, isWorkspaceDraftOwnerKey, workspaceBrowserExpansionKey } from "../../shared/ui-state-keys";
import { toast } from "@/components/ui";
import { useKeyboardShortcut } from "@/providers/keyboard-shortcuts-provider";

export { useBrowserPanel } from "./browser-panel-context";

export function BrowserPanelProvider({ children }: { children: ReactNode }) {
  const dispatch = useAppDispatch();
  const preview = usePreviewPanel();
  const conversationOwnerKey = useAppSelector((state) => state.workspace.composerContextKey);
  const backendId = useAppSelector(state => state.backends.activeBackendId);
  const workspaceId = useAppSelector(state => state.workspace.activeWorkspaceId);
  const activeTab = useAppSelector(state => state.workspace.activeTab);
  const { ownerKey, reveal, select, hide, toggleExpanded, canExpand, workspaceScoped } = preview;
  const isOpen = preview.isOpen && preview.activeTab?.kind === "browser";
  const isExpanded = isOpen && preview.isExpanded;
  const [chatMode, setChatMode] = useState<FloatingChatMode>("input");
  const [chatVisible, setChatVisible] = useState(true);
  const [chatHost, setChatHost] = useState<HTMLDivElement | null>(null);
  const selectedBrowserId = preview.activeTab?.kind === "browser" ? preview.activeTab.id : null;
  const visibleOwner = useRef(ownerKey);
  const openingOwners = useRef(new Set<string>());
  useLayoutEffect(() => { visibleOwner.current = ownerKey; }, [ownerKey]);

  const migrated = useRef(new Set<string>());
  useEffect(() => {
    // Older versions had one native browser catalog per Code workspace.
    // The first ready chat inherits it. The main process moves each tab once.
    if (!workspaceScoped || !workspaceId || !preview.canOpen) return;
    const backend = backendId ?? "local";
    // Workspace navigation can render before its composer has switched.
    if (!isWorkspaceDraftOwnerKey(ownerKey, backend, workspaceId) && !isRunOwnerKey(ownerKey, backend, activeTab)) return;
    const legacy = workspaceBrowserExpansionKey(backend, workspaceId);
    const api = window.api?.browser;
    if (!api?.reassignTabs || migrated.current.has(legacy)) return;
    migrated.current.add(legacy);
    void api.reassignTabs(legacy, ownerKey).then((response) => {
      if (!response.success) migrated.current.delete(legacy);
      if (response.success && response.data.ownerKey === ownerKey) dispatch(syncBrowserPreviewTabs({
        ownerKey, tabs: response.data.tabs.map(browserPreviewTab), activeTabId: response.data.activeTabId,
      }));
    }).catch((error) => {
      migrated.current.delete(legacy);
      console.error("Failed to migrate browser tabs:", error);
    });
  }, [backendId, workspaceId, activeTab, ownerKey, workspaceScoped, preview.canOpen, dispatch]);

  const showTab = useCallback(async (
    createTab?: (api: Window["api"]["browser"], owner: string) => ReturnType<Window["api"]["browser"]["createTab"]>,
  ) => {
    const api = window.api?.browser;
    if (!api?.createTab) throw new Error("In-app browser is unavailable");
    reveal();
    const context = await api.setContext(ownerKey);
    if (!context.success) throw new Error(context.error);
    if (visibleOwner.current !== ownerKey) return;
    let response = context;
    if (createTab) response = await createTab(api, ownerKey);
    else if (!context.data.activeTabId) response = await api.createTab(undefined, ownerKey);
    if (!response.success) throw new Error(response.error);
    const state = response.data;
    if (state.ownerKey && state.ownerKey !== ownerKey) return;
    dispatch(syncBrowserPreviewTabs({ ownerKey, tabs: state.tabs.map(browserPreviewTab), activeTabId: state.activeTabId, activate: true }));
    if (visibleOwner.current !== ownerKey) await api.setContext(visibleOwner.current);
  }, [dispatch, ownerKey, reveal]);
  const newTab = useCallback(() => showTab((api, owner) => api.createTab(undefined, owner)), [showTab]);
  const open = useCallback(() => {
    if (selectedBrowserId) {
      select(selectedBrowserId);
      return;
    }
    if (openingOwners.current.has(ownerKey)) return;
    openingOwners.current.add(ownerKey);
    void showTab()
      .catch((error) => toast.error(error instanceof Error ? error.message : String(error)))
      .finally(() => openingOwners.current.delete(ownerKey));
  }, [selectedBrowserId, select, ownerKey, showTab]);
  const openUrl = useCallback((url: string) => showTab((api, owner) => api.createTab(url, owner)), [showTab]);
  const openHtmlFile = useCallback((filePath: string) => showTab((api, owner) => api.createHtmlPreviewTab(filePath, owner)), [showTab]);
  const openHtmlAppPreview = useCallback((app: PreviewHtmlAppPayload) =>
    showTab((api, owner) => api.createHtmlAppPreviewTab(app, owner)), [showTab]);
  const close = hide;
  const toggle = useCallback(() => { if (isOpen) hide(); else open(); }, [isOpen, hide, open]);

  const value = useMemo(
    () => ({
      isOpen,
      isExpanded,
      canExpand,
      chatMode,
      chatVisible,
      chatHost,
      nativeOverlay: isElectron,
      ownerKey: conversationOwnerKey,
      tabOwnerKey: ownerKey,
      open,
      newTab,
      openUrl,
      openHtmlFile,
      openHtmlAppPreview,
      close,
      toggle,
      toggleExpanded,
      setChatMode,
      setChatVisible,
      setChatHost,
    }),
    [isOpen, isExpanded, canExpand, chatMode, chatVisible, chatHost, ownerKey, conversationOwnerKey, open, newTab, openUrl, openHtmlFile, openHtmlAppPreview, close, toggle, toggleExpanded],
  );

  return (
    <BrowserPanelContext.Provider value={value}>
      {children}
    </BrowserPanelContext.Provider>
  );
}

/** On web there is no in-app browser to toggle, so the key stays with the host browser. */
export function useBrowserToggleShortcut(enabled: boolean): void {
  const { toggle } = useBrowserPanel();
  useKeyboardShortcut("app.toggleBrowser", toggle, {
    enabled: enabled && capabilities.embeddedBrowser,
    allowInEditable: true,
  });
}

/** The floating native window reuses the selected conversation in its own renderer. */
export function BrowserChatWindowProvider({
  context,
  children,
}: {
  context: BrowserChatContext;
  children: ReactNode;
}) {
  const [chatHost, setChatHost] = useState<HTMLDivElement | null>(null);
  const setChatMode = useCallback((next: FloatingChatMode) => {
    void window.api.browserChat.postAction({ type: "mode", mode: next });
  }, []);
  const openHtmlAppPreview = useCallback(async (app: PreviewHtmlAppPayload) => {
    const result = await window.api.browserChat.postAction({ type: "openHtmlApp", ownerKey: context.ownerKey, app });
    if (!result.success) throw new Error(result.error);
  }, [context.ownerKey]);
  const directories = context.assistant ? undefined : context.additionalDirectories;
  const providerSpaceIds = context.assistant ? undefined : context.providerSpaceIds;
  const value = useMemo<BrowserPanelContextValue>(() => ({
    isOpen: true,
    isExpanded: true,
    canExpand: true,
    chatMode: context.mode,
    chatVisible: true,
    chatHost,
    nativeOverlay: true,
    ownerKey: context.ownerKey,
    tabOwnerKey: context.ownerKey,
    composerDirectories: directories,
    providerSpaceIds,
    open: () => {},
    newTab: async () => {},
    openUrl: async () => {},
    openHtmlFile: async () => {},
    openHtmlAppPreview,
    close: () => {},
    toggle: () => {},
    toggleExpanded: () => {},
    setChatMode,
    setChatVisible: () => {},
    setChatHost,
  }), [chatHost, context.ownerKey, context.mode, directories, providerSpaceIds, setChatMode, openHtmlAppPreview]);
  return <BrowserPanelContext.Provider value={value}>{children}</BrowserPanelContext.Provider>;
}
