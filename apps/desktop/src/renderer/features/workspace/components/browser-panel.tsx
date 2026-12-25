import { PaneFocusContext } from "@/hooks/pane-context";
import { usePreviewPanel } from "@/hooks/use-preview-panel";
import { syncBrowserPreviewTabs } from "@/lib/redux/slices/previewSlice";
import { browserPreviewTab } from "../lib/preview-tabs";
import {
  useCallback,
  useContext,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import type { HtmlAppSetupReview } from "@mains/contracts/html-apps";
import { addContextItemForKey } from "@/lib/redux/slices/workspaceSlice";
import type { ContextBrowserSelection } from "@/features/workspace/lib/composer-context";
import {
  Alert,
  Button,
  DropdownMenu,
  DropdownMenuItem,
  Input,
  Text,
  toast,
} from "@/components/ui";
import {
  Clock,
  Close,
  DeviceMobile,
  Document,
  Download,
  Minus,
  Picture,
  Plus,
  Refresh,
  Search,
  Trash,
  View,
} from "@/components/ui/icons";
import { useBrowserPanel } from "@/hooks/use-browser-panel";
import { useMainHeader } from "@/hooks/use-main-header";
import { usePanelAnimation } from "@/hooks/use-panel-animation";
import { cn } from "@/lib/cn";
import { capabilities, isElectron } from "@/lib/platform";
import { useAppDispatch, useAppSelector } from "@/lib/redux/hooks";
import { setBrowserPanelWidth } from "@/lib/redux/slices/appSettingsSlice";
import { setLayoutWidthVar } from "@/hooks/use-layout-width-vars";
import { ResizeHandle } from "@/components/layout/resize-handle";
import { PreviewLayoutContext } from "@/components/layout/split/context";
import { PreviewSurface, type BrowserHeader } from "./preview-surface";
import { BrowserToolbar, type BrowserToolbarCommand } from "./browser-toolbar";
import { SideBrowser } from "./side-browser";
import {
  BROWSER_PANEL_WIDTH_VAR,
  BROWSER_PANEL_WIDTH_MIN,
  BROWSER_PANEL_WIDTH_MAX,
  BROWSER_PANEL_WIDTH_DEFAULT,
} from "@/lib/layout";
import {
  BrowserTabStrip,
  type BrowserDeviceEmulationViewModel,
  type BrowserTabViewModel,
} from "./browser-tab-strip";
import { BrowserDeviceToolbar } from "./browser-device-toolbar";
import { BrowserDeviceStage } from "./browser-device-stage";
import { BrowserFindBar } from "./browser-find-bar";
import { BrowserNewTabPage } from "./browser-new-tab-page";
import { browserChatWindowGeometry } from "../lib/browser-chat-window-geometry";
import {
  BrowserDownloadsPanel,
  type BrowserDownloadViewModel,
} from "./browser-downloads-panel";
import {
  BrowserHistoryPanel,
  type BrowserHistoryEntryViewModel,
} from "./browser-history-panel";
import {
  BrowserAddressSuggestions,
  browserAddressRows,
  browserAddressSuggestions,
} from "./browser-address-suggestions";
import {
  BrowserClearDataPanel,
  type BrowserClearDataOptionsViewModel,
} from "./browser-clear-data-panel";
import { browserPanelBounds, followBrowserPanelOpening, mountAfterSplitMotion } from "../lib/browser-panel-bounds";
import type { BrowserOverlayFrame } from "../../../../shared/browser-overlay-frame";
import { browserAnnotationTheme } from "../lib/browser-annotation";
import { useKeyboardShortcutBinding } from "@/providers/keyboard-shortcuts-provider";
import {
  keyboardShortcutLabel,
  matchesKeyboardShortcut,
} from "../../../../shared/keyboard-shortcuts";

const BLANK_URL = "about:blank";
const ZOOM_STEP = 0.1;
const ZOOM_MIN = 0.25;
const ZOOM_MAX = 5;
const APP_SETUP_RESTART_MESSAGE = "Restart Mains to load the app installer.";
const APP_SETUP_ERROR_TOAST = { id: "html-app-setup", duration: 5000 };

interface BrowserState {
  ownerKey?: string;
  activeTabId: string;
  tabs: BrowserTabViewModel[];
}

interface FindState {
  activeMatchOrdinal: number;
  matches: number;
}

/** A DOM overlay that needs the native page view out of its way. */
type BrowserOverlayId = "device" | "scale" | "address";

const EMPTY_BROWSER_STATE: BrowserState = { activeTabId: "", tabs: [] };
const EMPTY_FIND_STATE: FindState = { activeMatchOrdinal: 0, matches: 0 };

/** Null on web, where `window.api.browser` is a stub that fails every call. */
function getBrowserApi(): Window["api"]["browser"] | null {
  if (!capabilities.embeddedBrowser) return null;
  return (window as any).api?.browser ?? null;
}

function reportAppSetupRequestError(error: unknown, fallback: string): void {
  const missingHandler = String(error).includes("No handler registered");
  if (!missingHandler) console.error("[browser] App setup request failed:", error);
  toast.error(missingHandler ? APP_SETUP_RESTART_MESSAGE : fallback, APP_SETUP_ERROR_TOAST);
}

function clampZoom(value: number): number {
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Math.round(value * 100) / 100));
}

function browserCaptureUrl(captureName: string): string {
  return `mains-capture://cap/${encodeURIComponent(captureName)}`;
}

function downloadToastName(fileName: string): string {
  if (fileName.length <= 52) return fileName;
  const extensionAt = fileName.lastIndexOf(".");
  const extension = extensionAt > 0 ? fileName.slice(extensionAt) : "";
  const visibleExtension = extension.length <= 12 ? extension : "";
  return `${fileName.slice(0, 51 - visibleExtension.length)}…${visibleExtension}`;
}

function preloadImage(src: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve();
    image.onerror = () => reject(new Error("Failed to load browser preview"));
    image.src = src;
  });
}

function waitForPaint(): Promise<void> {
  return new Promise((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
  });
}

export function BrowserPanel({
  embedded = false,
  previewAnimatedIn,
  splitTabId,
  tabsInMainHeader = false,
  reserveLayoutControls = false,
}: {
  embedded?: boolean;
  previewAnimatedIn?: boolean;
  splitTabId?: string | null;
  tabsInMainHeader?: boolean;
  reserveLayoutControls?: boolean;
}) {
  const { browserTabsHost } = useMainHeader();
  const layout = useContext(PreviewLayoutContext);
  const split = embedded && layout?.active;
  const splitPosition = split ? layout.browserPosition : undefined;
  const focused = useContext(PaneFocusContext);
  const paneFocused = split ? layout.browserFocused : focused;
  const {
    isOpen: panelOpen,
    isExpanded,
    canExpand,
    chatMode,
    setChatMode,
    chatVisible,
    setChatVisible,
    toggleExpanded,
    setChatHost,
    close,
    tabOwnerKey: ownerKey,
  } = useBrowserPanel();
  const dispatch = useAppDispatch();
  const preview = usePreviewPanel();
  const selectPreview = preview.select;
  const isOpen = splitTabId === undefined ? panelOpen : !!splitTabId;
  const selectedPreviewId = splitTabId === undefined
    ? preview.activeTab?.kind === "browser" ? preview.activeTab.id : null
    : splitTabId;
  const conversationOwnerKey = useAppSelector((state) => state.workspace.composerContextKey);
  const viewportRef = useRef<HTMLDivElement>(null);
  const lastBoundsRef = useRef<ReturnType<typeof browserPanelBounds> | null>(null);
  const chatStageRef = useRef<HTMLDivElement>(null);
  const locationInputRef = useRef<HTMLInputElement>(null);
  const browserMenuButtonRef = useRef<HTMLButtonElement>(null);
  const appSetupButtonRef = useRef<HTMLButtonElement>(null);
  const activeTabIdRef = useRef("");
  const browserStateOwnerRef = useRef(ownerKey);
  const browserMenuOperationRef = useRef(0);
  const browserMenuOpeningRef = useRef(false);
  const browserMenuPreviewNameRef = useRef<string | null>(null);
  const browserMenuPreviewRevisionRef = useRef(0);
  const chatPreviewNameRef = useRef<string | null>(null);
  const chatPreviewRevisionRef = useRef(0);
  // DOM overlays that sit over the page — the device toolbar's dropdowns and
  // the address suggestions. The page is a native view drawn above the DOM,
  // so while any is open it is swapped for a screenshot of itself.
  const overlayOperationRef = useRef(0);
  const overlaysOpenRef = useRef(new Set<BrowserOverlayId>());
  const overlayRestoreTimerRef = useRef<ReturnType<
    typeof setTimeout
  > | null>(null);
  const downloadStatesRef = useRef<
    Map<string, BrowserDownloadViewModel["state"]>
  >(new Map());
  const [storedBrowserState, setBrowserState] = useState<BrowserState>(
    EMPTY_BROWSER_STATE,
  );
  const browserState = storedBrowserState.ownerKey === ownerKey
    ? storedBrowserState
    : EMPTY_BROWSER_STATE;
  const [addressInput, setAddressInput] = useState({ ownerKey, value: "" });
  const urlInput = addressInput.ownerKey === ownerKey ? addressInput.value : "";
  const setUrlInput = useCallback((value: string) => {
    setAddressInput({ ownerKey, value });
  }, [ownerKey]);
  const [addressSuggestionsOpen, setAddressSuggestionsOpen] = useState(false);
  const [addressOverlayReady, setAddressOverlayReady] = useState(false);
  const [addressSuggestionIndex, setAddressSuggestionIndex] = useState(-1);
  const [selectMode, setSelectMode] = useState(false);
  const [attachment, setAttachment] = useState<{ ownerKey: string; tabId?: string | null } | null>(null);
  const attached = !!attachment && attachment.ownerKey === ownerKey && attachment.tabId === splitTabId;
  const pendingToolbar = useRef<{ ownerKey: string; tabId: string; command: BrowserToolbarCommand } | null>(null);
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [findState, setFindState] = useState<FindState>(EMPTY_FIND_STATE);
  const [browserMenuOpen, setBrowserMenuOpen] = useState(false);
  const [appSetup, setAppSetup] = useState<(HtmlAppSetupReview & { tabId: string }) | null>(null);
  const [appSetupBusy, setAppSetupBusy] = useState(false);
  const [downloadsOpen, setDownloadsOpen] = useState(false);
  const [downloads, setDownloads] = useState<BrowserDownloadViewModel[]>([]);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [clearDataOpen, setClearDataOpen] = useState(false);
  const [historyEntries, setHistoryEntries] = useState<
    BrowserHistoryEntryViewModel[]
  >([]);
  const [browserMenuPreviewName, setBrowserMenuPreviewName] = useState<
    string | null
  >(null);
  const [chatPreviewName, setChatPreviewName] = useState<string | null>(null);
  const [overlayFrame, setOverlayFrame] = useState<BrowserOverlayFrame | null>(null);
  const [chatViewportRevision, setChatViewportRevision] = useState(0);
  const [browserMenuPosition, setBrowserMenuPosition] = useState({
    x: 0,
    y: 0,
  });
  const focusLocationShortcut = useKeyboardShortcutBinding(
    "browser.focusLocation",
  );
  const findShortcut = useKeyboardShortcutBinding("browser.find");
  const newTabShortcut = useKeyboardShortcutBinding("browser.newTab");
  const closeTabShortcut = useKeyboardShortcutBinding("browser.closeTab");
  const printShortcut = useKeyboardShortcutBinding("browser.print");
  const backShortcut = useKeyboardShortcutBinding("browser.back");
  const forwardShortcut = useKeyboardShortcutBinding("browser.forward");
  const zoomInShortcut = useKeyboardShortcutBinding("browser.zoomIn");
  const zoomOutShortcut = useKeyboardShortcutBinding("browser.zoomOut");
  const resetZoomShortcut = useKeyboardShortcutBinding("browser.resetZoom");
  const nextTabShortcut = useKeyboardShortcutBinding("browser.nextTab");
  const previousTabShortcut = useKeyboardShortcutBinding(
    "browser.previousTab",
  );

  const { isVisible: panelVisible, isAnimatedIn } = usePanelAnimation(isOpen);
  // Genie measures the destination in the restore commit, before the panel
  // animation hook can publish its opening state. Mount the split host now.
  const isVisible = split ? isOpen : panelVisible;
  // A split can become visible before BrowserDeviceStage mounts and measures
  // its viewport. The outer preview must not bypass the browser's own opening frame.
  const readyToAttach = isOpen && isAnimatedIn && previewAnimatedIn !== false;

  const api = getBrowserApi();
  const browserPanelWidth = useAppSelector(
    (state) => state.appSettings.browserPanelWidth,
  );
  const sidebarCollapsed = useAppSelector(
    (state) => state.appSettings.sidebarCollapsed,
  );
  const [nativeComposerHeight, setNativeComposerHeight] = useState(48);
  const activeTab =
    browserState.tabs.find((tab) => tab.tabId === browserState.activeTabId) ??
    null;
  const isBlank = !activeTab?.url || activeTab.url === BLANK_URL;
  const visibleOverlayFrame = isOpen && attached && overlayFrame && overlayFrame.tabId === activeTab?.tabId &&
    overlayFrame.url === activeTab.url ? overlayFrame : null;
  const appSetupOpen = !!(isOpen && appSetup && activeTab?.isHtmlPreview && appSetup.tabId === activeTab.tabId);
  const appSetupAction = appSetup?.action === "update" ? "Update" : "Install";

  async function prepareHtmlAppSetup(tabId: string) {
    const button = appSetupButtonRef.current;
    if (!api || !button || appSetupOpen || appSetupBusy) return;
    if (typeof api.prepareHtmlAppSetup !== "function" || typeof api.confirmHtmlAppSetup !== "function") {
      toast.error(APP_SETUP_RESTART_MESSAGE, APP_SETUP_ERROR_TOAST);
      return;
    }
    setAppSetupBusy(true);
    try {
      const response = await api.prepareHtmlAppSetup(tabId);
      if (!response.success) toast.error(response.error, APP_SETUP_ERROR_TOAST);
      else if (appSetupButtonRef.current === button && activeTabIdRef.current === tabId) {
        setAppSetup({ ...response.data, tabId });
      }
    } catch (error) {
      reportAppSetupRequestError(error, "Could not review the app.");
    } finally {
      setAppSetupBusy(false);
    }
  }

  async function confirmHtmlAppSetup() {
    if (!api || !appSetup || !appSetupOpen || appSetupBusy) return;
    setAppSetupBusy(true);
    try {
      const response = await api.confirmHtmlAppSetup(appSetup.tabId, appSetup.revision);
      if (!response.success) toast.error(response.error, APP_SETUP_ERROR_TOAST);
    } catch (error) {
      reportAppSetupRequestError(error, appSetup.action === "update" ? "Could not update the app." : "Could not install the app.");
    } finally {
      setAppSetup(null);
      setAppSetupBusy(false);
    }
  }

  // New tabs can come from either the browser toolbar or the shared preview strip.
  useEffect(() => {
    if (!isOpen || !isVisible || !isBlank || !paneFocused || !activeTab?.tabId ||
      (selectedPreviewId && selectedPreviewId !== activeTab.tabId)) return;
    const frame = requestAnimationFrame(() => locationInputRef.current?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(frame);
  }, [isOpen, isVisible, isBlank, paneFocused, activeTab?.tabId, selectedPreviewId]);

  // The typed input leads the rows, so the default selection (0) is exactly
  // what was typed; history matches follow it.
  const addressRows = useMemo(
    () =>
      browserAddressRows(
        urlInput,
        browserAddressSuggestions(historyEntries, urlInput),
      ),
    [historyEntries, urlInput],
  );
  const selectedAddressSuggestionIndex =
    addressRows.length > 0
      ? Math.min(Math.max(addressSuggestionIndex, 0), addressRows.length - 1)
      : -1;

  const applyBrowserState = useCallback((state: BrowserState) => {
    if (state.ownerKey && state.ownerKey !== ownerKey) return;
    const activeChanged = browserStateOwnerRef.current !== ownerKey || activeTabIdRef.current !== state.activeTabId;
    const lastTabClosed = browserStateOwnerRef.current === ownerKey && !!activeTabIdRef.current && !state.tabs.length;
    const changedNativeSelection = browserStateOwnerRef.current === ownerKey &&
      !!activeTabIdRef.current && activeTabIdRef.current !== state.activeTabId && !!state.activeTabId &&
      state.tabs.some((tab) => tab.tabId === activeTabIdRef.current);
    dispatch(syncBrowserPreviewTabs({ ownerKey, tabs: state.tabs.map(browserPreviewTab),
      activeTabId: state.activeTabId, activate: changedNativeSelection }));
    if (
      activeTabIdRef.current &&
      activeTabIdRef.current !== state.activeTabId
    ) {
      setFindState(EMPTY_FIND_STATE);
    }
    activeTabIdRef.current = state.activeTabId;
    browserStateOwnerRef.current = ownerKey;
    setBrowserState(state);
    if (!embedded && lastTabClosed) close();

    const active = state.tabs.find((tab) => tab.tabId === state.activeTabId);
    if (activeChanged || !active?.isHtmlPreview) setAppSetup(null);
    if (
      active &&
      (activeChanged || document.activeElement !== locationInputRef.current)
    ) {
      setUrlInput(active.url === BLANK_URL ? "" : active.url);
    }
  }, [ownerKey, setUrlInput, dispatch, embedded, close]);

  const applyResponseState = useCallback(
    (response: any, fallbackError: string) => {
      if (response?.success && response.data) {
        applyBrowserState(response.data as BrowserState);
        return true;
      }
      if (response?.success === false) {
        toast.error(response.error || fallbackError);
      }
      return false;
    },
    [applyBrowserState],
  );

  useLayoutEffect(() => {
    if (!api?.setContext) return;
    let current = true;
    void api.setContext(ownerKey, false).then((response: any) => {
      if (current) applyResponseState(response, "Failed to restore browser tabs");
    });
    return () => { current = false; };
  }, [api, ownerKey, isOpen, applyResponseState]);

  useEffect(() => {
    if (!isOpen || !selectedPreviewId || !api || selectedPreviewId === activeTabIdRef.current) return;
    const requestedId = selectedPreviewId;
    let current = true;
    void api.activateTab(requestedId).then((response: any) => {
      // Close or a newer selection can retire this request before it returns.
      if (!current || requestedId === activeTabIdRef.current) return;
      applyResponseState(response, "Failed to activate browser tab");
    });
    return () => { current = false; };
  }, [api, isOpen, selectedPreviewId, applyResponseState]);

  const applyDownloads = useCallback(
    (nextDownloads: BrowserDownloadViewModel[], notify: boolean) => {
      const previousStates = downloadStatesRef.current;

      if (notify) {
        for (const download of nextDownloads) {
          const previousState = previousStates.get(download.id);
          if (previousState === download.state) continue;

          const toastId = `browser-download-${download.id}`;
          const name = downloadToastName(download.fileName);

          if (download.state === "progressing") {
            toast(`Downloading ${name}…`, {
              id: toastId,
              duration: 2500,
              icon: <Download className="size-4" />,
            });
          } else if (download.state === "paused") {
            toast(`Download paused: ${name}`, {
              id: toastId,
              duration: 2500,
            });
          } else if (download.state === "completed") {
            toast.success(`${name} downloaded`, {
              id: toastId,
              duration: 4000,
              action: api
                ? {
                    label: "Open",
                    onClick: () => {
                      void api.openDownload(download.id).then((response: any) => {
                        if (response?.success === false) {
                          toast.error(
                            response.error || "Failed to open download",
                          );
                        }
                      });
                    },
                  }
                : undefined,
            });
          } else if (download.state === "cancelled") {
            toast(`Download cancelled: ${name}`, { id: toastId });
          } else if (download.state === "interrupted") {
            toast.error(`Download failed: ${name}`, {
              id: toastId,
              duration: 5000,
            });
          }
        }
      }

      downloadStatesRef.current = new Map(
        nextDownloads.map((download) => [download.id, download.state]),
      );
      setDownloads(nextDownloads);
    },
    [api],
  );

  // A native child window draws the chat above the live WebContentsView. The
  // old screenshot path remains only for the standalone web renderer.
  const chatOverlayActive = isOpen && isExpanded && chatVisible && !isElectron;
  const nativeChatActive = isOpen && isExpanded && chatVisible && isElectron && !appSetupOpen;

  useEffect(() => api?.onOverlayFrame?.(frame => {
    if (!frame || frame.tabId === activeTabIdRef.current) setOverlayFrame(frame);
  }), [api]);

  useEffect(() => {
    if (!isElectron) return;
    return window.api.browserChat.onAction((action) => {
      if (action.type === "composerHeight") setNativeComposerHeight(action.height);
      // Clicks inside a WebContentsView bypass the surrounding DOM pane.
      if (action.type === "pagePointerDown" && splitTabId === action.tabId && !paneFocused) selectPreview(action.tabId);
    });
  }, [splitTabId, paneFocused, selectPreview]);

  const setChatStage = useCallback((node: HTMLDivElement | null) => {
    chatStageRef.current = node;
    setChatHost(node);
  }, [setChatHost]);

  const syncNativeChatWindow = useCallback(() => {
    if (!isElectron) return;
    const rect = chatStageRef.current?.getBoundingClientRect();
    const geometry = rect
      ? browserChatWindowGeometry(rect, chatMode, nativeComposerHeight)
      : {
          bounds: { x: 0, y: 0, width: 1, height: 1 },
          card: { x: 0, y: 0, width: 1, height: 1 },
        };
    void window.api.browserChat.updateWindow({
      visible: nativeChatActive && !!rect,
      ...geometry,
    });
  }, [chatMode, nativeChatActive, nativeComposerHeight]);

  useLayoutEffect(() => {
    if (!isElectron) return;
    syncNativeChatWindow();
    const stage = chatStageRef.current;
    const observer = stage ? new ResizeObserver(syncNativeChatWindow) : null;
    if (stage && observer) observer.observe(stage);
    window.addEventListener("resize", syncNativeChatWindow);
    const afterTransition = window.setTimeout(syncNativeChatWindow, 360);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", syncNativeChatWindow);
      window.clearTimeout(afterTransition);
    };
  }, [syncNativeChatWindow]);

  useEffect(() => () => {
    if (isElectron) void window.api.browserChat.updateWindow({
      visible: false,
      bounds: { x: 0, y: 0, width: 1, height: 1 },
      card: { x: 0, y: 0, width: 1, height: 1 },
    });
  }, []);

  const syncBounds = useCallback(() => {
    const node = viewportRef.current;
    const previous = lastBoundsRef.current;
    if (!node || !api || !previous || !readyToAttach) return;
    const bounds = browserPanelBounds(node.getBoundingClientRect());
    if (bounds.x === previous.x && bounds.y === previous.y &&
        bounds.width === previous.width && bounds.height === previous.height) return;
    lastBoundsRef.current = bounds;
    void api.setBounds(bounds);
  }, [api, readyToAttach]);

  useEffect(() => {
    if (!api) return;
    if (!isOpen) {
      void api.detach();
      queueMicrotask(() => {
        setAttachment(null);
        setAppSetup(null);
      });
      return;
    }

    // The same toolbar can take over a different split tab. Its previous
    // native bounds must be retired before activating the next page.
    const node = viewportRef.current;
    if (!readyToAttach || !node) return;
    return mountAfterSplitMotion(node, () => {
      const bounds = browserPanelBounds(node.getBoundingClientRect());
      lastBoundsRef.current = bounds;

      let cancelled = false;
      void api.attach(bounds).then((response: any) => {
        if (cancelled) return;
        if (response?.success === false) {
          toast.error(response.error || "Failed to open browser");
          return;
        }
        setAttachment({ ownerKey, tabId: splitTabId });
      }).catch((error: unknown) => {
        if (!cancelled) toast.error(error instanceof Error ? error.message : "Failed to open browser");
      });
      const stopOpeningFrames = followBrowserPanelOpening(node, syncBounds);

      return () => {
        cancelled = true;
        stopOpeningFrames?.();
        lastBoundsRef.current = null;
        void api.detach();
        queueMicrotask(() => setAttachment(null));
      };
    });
  }, [api, isOpen, readyToAttach, syncBounds, ownerKey, splitTabId]);

  useLayoutEffect(() => {
    if (!isOpen || !attached) return;
    // Reordering equal-width panes moves the native viewport without resizing it.
    syncBounds();
    const node = viewportRef.current;
    if (!node) return;
    const pane = node.closest("[data-split-pane]");
    const onSettled = (event: Event) => {
      if (event.target === pane) syncBounds();
    };
    const motionEvents = ["transitionend", "transitioncancel", "animationend", "animationcancel"];
    motionEvents.forEach(name => pane?.addEventListener(name, onSettled));
    const onResize = () => {
      syncBounds();
      if (chatOverlayActive) setChatViewportRevision((revision) => revision + 1);
    };
    const observer = new ResizeObserver(onResize);
    observer.observe(node);
    window.addEventListener("resize", onResize);
    return () => {
      motionEvents.forEach(name => pane?.removeEventListener(name, onSettled));
      observer.disconnect();
      window.removeEventListener("resize", onResize);
    };
  }, [attached, chatOverlayActive, isOpen, syncBounds, splitPosition]);

  // The standalone web renderer keeps its screenshot fallback. Desktop chat
  // uses a native child window and leaves the browser view live throughout.
  useEffect(() => {
    if (isElectron) return;
    if (!api) return;
    const revision = ++chatPreviewRevisionRef.current;
    if (!chatOverlayActive || !attached) {
      const previous = chatPreviewNameRef.current;
      chatPreviewNameRef.current = null;
      queueMicrotask(() => {
        if (revision === chatPreviewRevisionRef.current) setChatPreviewName(null);
      });
      if (previous) void api.deleteCapture(previous);
      if (
        !chatOverlayActive &&
        isOpen &&
        attached &&
        !browserMenuOpen &&
        overlaysOpenRef.current.size === 0
      ) {
        void api.setVisible(true);
        syncBounds();
      }
      return;
    }

    let timer: ReturnType<typeof setTimeout> | null = setTimeout(() => {
      timer = null;
      void (async () => {
        let pendingName: string | null = null;
        try {
          const viewport = viewportRef.current;
          if (viewport) {
            await api.setBounds(
              browserPanelBounds(viewport.getBoundingClientRect()),
            );
          }
          if (revision !== chatPreviewRevisionRef.current) return;
          if (!isBlank) {
            const response = await api.captureScreenshot("viewport");
            const captureName = response?.success
              ? (response.data as ContextBrowserSelection | undefined)?.screenshotCaptureName
              : undefined;
            if (captureName) {
              pendingName = captureName;
              await preloadImage(browserCaptureUrl(captureName));
              if (revision !== chatPreviewRevisionRef.current) return;
              const previous = chatPreviewNameRef.current;
              chatPreviewNameRef.current = captureName;
              setChatPreviewName(captureName);
              pendingName = null;
              await waitForPaint();
              if (previous && previous !== captureName) {
                await api.deleteCapture(previous);
              }
            }
          }
          if (revision === chatPreviewRevisionRef.current) {
            await api.setVisible(false);
          }
        } catch {
          // Preserve the last good frame when a hidden tab cannot be captured.
          if (revision === chatPreviewRevisionRef.current) await api.setVisible(false);
        } finally {
          if (pendingName) await api.deleteCapture(pendingName);
        }
      })();
    }, 380);
    return () => {
      if (timer) clearTimeout(timer);
      chatPreviewRevisionRef.current += 1;
    };
  }, [
    api,
    attached,
    browserMenuOpen,
    chatOverlayActive,
    isBlank,
    isOpen,
    browserState.activeTabId,
    activeTab?.isLoading,
    activeTab?.url,
    chatViewportRevision,
    syncBounds,
  ]);

  useEffect(() => {
    if (!api) return;
    const offState = api.onStateChanged((state) => applyBrowserState(state));
    const offMode = api.onSelectModeChanged(({ enabled }) =>
      setSelectMode(enabled),
    );
    const offSelection = api.onSelection((selection) => {
      const { ownerKey: selectionOwnerKey, ...contextSelection } = selection as ContextBrowserSelection & { ownerKey?: string };
      if (selectionOwnerKey && selectionOwnerKey !== ownerKey) return;
      dispatch(addContextItemForKey({
        key: conversationOwnerKey,
        item: { kind: "browser", ...contextSelection },
      }));
      toast.success(contextSelection.elements?.length
        ? "Added annotation to chat"
        : "Added browser selection to chat context");
    });
    const offFind = api.onFindResult((result) => {
      if (result.tabId !== activeTabIdRef.current) return;
      setFindState({
        activeMatchOrdinal: result.activeMatchOrdinal,
        matches: result.matches,
      });
    });
    const offShortcut = api.onShortcut(({ action }) => {
      if (action === "focus-location") {
        locationInputRef.current?.focus();
        locationInputRef.current?.select();
      } else if (action === "find") {
        setFindOpen(true);
      }
    });
    const offDownloads = api.onDownloadsChanged((nextDownloads) => {
      applyDownloads(nextDownloads as BrowserDownloadViewModel[], true);
    });
    const offHistory = api.onHistoryChanged((entries) => {
      setHistoryEntries(entries as BrowserHistoryEntryViewModel[]);
    });

    void api.getState().then((response: any) => {
      applyResponseState(response, "Failed to load browser tabs");
    });
    void api.getDownloads().then((response: any) => {
      if (response?.success && Array.isArray(response.data)) {
        applyDownloads(response.data as BrowserDownloadViewModel[], false);
      } else if (response?.success === false) {
        toast.error(response.error || "Failed to load downloads");
      }
    });
    void api.getHistory().then((response: any) => {
      if (response?.success && Array.isArray(response.data)) {
        setHistoryEntries(response.data as BrowserHistoryEntryViewModel[]);
      } else if (response?.success === false) {
        toast.error(response.error || "Failed to load history");
      }
    });

    return () => {
      offState();
      offMode();
      offSelection();
      offFind();
      offShortcut();
      offDownloads();
      offHistory();
    };
  }, [api, applyBrowserState, applyDownloads, applyResponseState, dispatch, ownerKey, conversationOwnerKey]);

  useEffect(() => {
    if (!api || !findOpen) return;
    if (!findQuery) {
      void api.stopFindInPage("clearSelection");
      return;
    }
    void api.findInPage({
      query: findQuery,
      forward: true,
      findNext: true,
    });
  }, [api, browserState.activeTabId, findOpen, findQuery]);

  const createTab = useCallback(() => {
    if (!api) return;
    void api.createTab(undefined, ownerKey).then((response: any) => {
      applyResponseState(response, "Failed to create tab");
    });
  }, [api, applyResponseState, ownerKey]);

  const closeTab = useCallback(
    (tabId: string) => {
      if (!api) return;
      void api.closeTab(tabId).then((response: any) => {
        applyResponseState(response, "Failed to close tab");
      });
    },
    [api, applyResponseState],
  );

  const activateTab = useCallback(
    (tabId: string) => {
      if (!api || tabId === browserState.activeTabId) return;
      setFindState(EMPTY_FIND_STATE);
      void api.activateTab(tabId).then((response: any) => {
        applyResponseState(response, "Failed to open tab");
      });
    },
    [api, applyResponseState, browserState.activeTabId],
  );

  const clearBrowserMenuPreview = useCallback(async () => {
    browserMenuPreviewRevisionRef.current += 1;
    const captureName = browserMenuPreviewNameRef.current;
    browserMenuPreviewNameRef.current = null;
    setBrowserMenuPreviewName(null);
    if (captureName && api) {
      await api.deleteCapture(captureName);
    }
  }, [api]);

  const refreshBrowserMenuPreview = useCallback(async () => {
    if (!api || !browserMenuOpen || chatOverlayActive) return;

    const operation = browserMenuOperationRef.current;
    const revision = browserMenuPreviewRevisionRef.current + 1;
    browserMenuPreviewRevisionRef.current = revision;
    let pendingCaptureName: string | null = null;

    try {
      const response = await api.captureScreenshot("viewport");
      const captureName = response?.success
        ? (response.data as ContextBrowserSelection | undefined)
            ?.screenshotCaptureName
        : undefined;
      if (!captureName) {
        toast.error(response?.error || "Failed to refresh browser preview");
        return;
      }
      pendingCaptureName = captureName;

      await preloadImage(browserCaptureUrl(captureName));
      if (
        revision !== browserMenuPreviewRevisionRef.current ||
        operation !== browserMenuOperationRef.current
      ) {
        return;
      }

      const previousCaptureName = browserMenuPreviewNameRef.current;
      browserMenuPreviewNameRef.current = captureName;
      setBrowserMenuPreviewName(captureName);
      pendingCaptureName = null;
      await waitForPaint();

      if (previousCaptureName && previousCaptureName !== captureName) {
        await api.deleteCapture(previousCaptureName);
      }
    } catch {
      toast.error("Failed to refresh browser preview");
    } finally {
      if (pendingCaptureName) {
        await api.deleteCapture(pendingCaptureName);
      }
    }
  }, [api, browserMenuOpen, chatOverlayActive]);

  const setZoom = useCallback(
    async (factor: number) => {
      if (!api) return;
      const response = await api.setZoomFactor(clampZoom(factor));
      if (response?.success === false) {
        toast.error(response.error || "Failed to change browser zoom");
        return;
      }
      await refreshBrowserMenuPreview();
    },
    [api, refreshBrowserMenuPreview],
  );

  const updateDeviceEmulation = useCallback(
    async (device: BrowserDeviceEmulationViewModel) => {
      if (!api) return;
      const response = await api.setDeviceEmulation(device);
      applyResponseState(response, "Failed to update device emulation");
    },
    [api, applyResponseState],
  );

  const restoreBrowserView = useCallback(async () => {
    if (api && isOpen && !chatOverlayActive) {
      await api.setVisible(true);
      syncBounds();
    }
    await clearBrowserMenuPreview();
  }, [api, chatOverlayActive, clearBrowserMenuPreview, isOpen, syncBounds]);

  const suspendBrowserViewForOverlay = useCallback(async () => {
    if (!api || !isOpen || overlaysOpenRef.current.size === 0) return;

    const operation = overlayOperationRef.current + 1;
    overlayOperationRef.current = operation;
    let pendingCaptureName: string | null = null;
    let previousCaptureName: string | null = null;

    try {
      if (!isBlank && !chatOverlayActive) {
        try {
          const response = await api.captureScreenshot("viewport");
          const captureName = response?.success
            ? (response.data as ContextBrowserSelection | undefined)
                ?.screenshotCaptureName
            : undefined;
          if (captureName) {
            pendingCaptureName = captureName;
            await preloadImage(browserCaptureUrl(captureName));
            if (
              operation !== overlayOperationRef.current ||
              overlaysOpenRef.current.size === 0 ||
              !isOpen
            ) {
              return;
            }

            previousCaptureName = browserMenuPreviewNameRef.current;
            browserMenuPreviewNameRef.current = captureName;
            setBrowserMenuPreviewName(captureName);
            pendingCaptureName = null;
            await waitForPaint();
          }
        } catch {
          // A failed preview still needs the native view hidden so the overlay
          // can receive pointer events.
        }
      }

      if (
        operation !== overlayOperationRef.current ||
        overlaysOpenRef.current.size === 0 ||
        !isOpen
      ) {
        return;
      }

      const visibilityResponse = await api.setVisible(false);
      if (visibilityResponse?.success === false) {
        await clearBrowserMenuPreview();
        return;
      }

      if (
        operation !== overlayOperationRef.current ||
        overlaysOpenRef.current.size === 0 ||
        !isOpen
      ) {
        if (overlaysOpenRef.current.size === 0 && isOpen) {
          await restoreBrowserView();
        }
        return;
      }

      if (overlaysOpenRef.current.has("address")) {
        setAddressOverlayReady(true);
      }

      if (
        previousCaptureName &&
        previousCaptureName !== browserMenuPreviewNameRef.current
      ) {
        await api.deleteCapture(previousCaptureName);
      }
    } finally {
      if (pendingCaptureName) {
        await api.deleteCapture(pendingCaptureName);
      }
    }
  }, [api, chatOverlayActive, clearBrowserMenuPreview, isBlank, isOpen, restoreBrowserView]);

  const handleOverlayOpenChange = useCallback(
    (id: BrowserOverlayId, open: boolean) => {
      if (overlayRestoreTimerRef.current !== null) {
        clearTimeout(overlayRestoreTimerRef.current);
        overlayRestoreTimerRef.current = null;
      }

      if (open) {
        const wasClosed = overlaysOpenRef.current.size === 0;
        overlaysOpenRef.current.add(id);
        if (id === "address") {
          void suspendBrowserViewForOverlay();
        } else if (wasClosed) {
          void suspendBrowserViewForOverlay();
        }
        return;
      }

      overlaysOpenRef.current.delete(id);
      if (overlaysOpenRef.current.size > 0) return;

      overlayRestoreTimerRef.current = setTimeout(() => {
        overlayRestoreTimerRef.current = null;
        if (overlaysOpenRef.current.size > 0) return;
        overlayOperationRef.current += 1;
        void restoreBrowserView();
      }, 50);
    },
    [restoreBrowserView, suspendBrowserViewForOverlay],
  );

  // The suggestions cover the top of the page instead of pushing it down.
  const addressOverlayOpen = addressSuggestionsOpen && addressRows.length > 0;
  const addressSuggestionsVisible = addressOverlayOpen && addressOverlayReady;
  useEffect(() => {
    if (!addressOverlayOpen) return;
    handleOverlayOpenChange("address", true);
    return () => handleOverlayOpenChange("address", false);
  }, [addressOverlayOpen, handleOverlayOpenChange]);

  const closeDeviceToolbar = useCallback(async () => {
    const device = activeTab?.deviceEmulation;
    if (!device) return;
    overlaysOpenRef.current.clear();
    overlayOperationRef.current += 1;
    if (overlayRestoreTimerRef.current !== null) {
      clearTimeout(overlayRestoreTimerRef.current);
      overlayRestoreTimerRef.current = null;
    }
    await restoreBrowserView();
    await updateDeviceEmulation({ ...device, enabled: false });
  }, [activeTab?.deviceEmulation, restoreBrowserView, updateDeviceEmulation]);

  const closeBrowserMenu = useCallback(() => {
    browserMenuOperationRef.current += 1;
    browserMenuPreviewRevisionRef.current += 1;
    browserMenuOpeningRef.current = false;
    setBrowserMenuOpen(false);
    setDownloadsOpen(false);
    setHistoryOpen(false);
    setClearDataOpen(false);
    void restoreBrowserView();
  }, [restoreBrowserView]);

  const toggleBrowserMenu = useCallback(async () => {
    if (browserMenuOpeningRef.current) {
      browserMenuOperationRef.current += 1;
      browserMenuOpeningRef.current = false;
      return;
    }
    if (browserMenuOpen) {
      closeBrowserMenu();
      return;
    }
    const rect = browserMenuButtonRef.current?.getBoundingClientRect();
    if (!rect || !api) return;
    setBrowserMenuPosition({
      x: rect.right - 260,
      y: rect.bottom + 6,
    });

    const operation = browserMenuOperationRef.current + 1;
    browserMenuOperationRef.current = operation;
    browserMenuOpeningRef.current = true;
    setDownloadsOpen(false);
    setHistoryOpen(false);
    setClearDataOpen(false);
    let pendingCaptureName: string | null = null;

    try {
      if (!isBlank && !chatOverlayActive) {
        const response = await api.captureScreenshot("viewport");
        const captureName = response?.success
          ? (response.data as ContextBrowserSelection | undefined)
              ?.screenshotCaptureName
          : undefined;
        if (!captureName) {
          toast.error(response?.error || "Failed to open browser menu");
          return;
        }
        pendingCaptureName = captureName;

        await preloadImage(browserCaptureUrl(captureName));
        if (operation !== browserMenuOperationRef.current || !isOpen) return;

        browserMenuPreviewNameRef.current = captureName;
        setBrowserMenuPreviewName(captureName);
        pendingCaptureName = null;
        await waitForPaint();
        if (operation !== browserMenuOperationRef.current || !isOpen) {
          await clearBrowserMenuPreview();
          return;
        }
      }

      const visibilityResponse = await api.setVisible(false);
      if (visibilityResponse?.success === false) {
        toast.error(visibilityResponse.error || "Failed to open browser menu");
        await clearBrowserMenuPreview();
        return;
      }
      if (operation !== browserMenuOperationRef.current || !isOpen) {
        await restoreBrowserView();
        return;
      }
      setBrowserMenuOpen(true);
    } catch {
      toast.error("Failed to open browser menu");
      await restoreBrowserView();
    } finally {
      if (pendingCaptureName) {
        await api.deleteCapture(pendingCaptureName);
      }
      if (operation === browserMenuOperationRef.current) {
        browserMenuOpeningRef.current = false;
      }
    }
  }, [
    api,
    browserMenuOpen,
    chatOverlayActive,
    clearBrowserMenuPreview,
    closeBrowserMenu,
    isBlank,
    isOpen,
    restoreBrowserView,
  ]);

  const prepareBrowserMenuAction = useCallback(async () => {
    browserMenuOperationRef.current += 1;
    browserMenuPreviewRevisionRef.current += 1;
    browserMenuOpeningRef.current = false;
    setBrowserMenuOpen(false);
    setDownloadsOpen(false);
    setHistoryOpen(false);
    setClearDataOpen(false);
    if (!api) return false;
    await restoreBrowserView();
    return true;
  }, [api, restoreBrowserView]);

  const toggleDeviceToolbarFromMenu = useCallback(async () => {
    const device = activeTab?.deviceEmulation;
    if (!device || !(await prepareBrowserMenuAction())) return;
    await updateDeviceEmulation({ ...device, enabled: !device.enabled });
  }, [
    activeTab?.deviceEmulation,
    prepareBrowserMenuAction,
    updateDeviceEmulation,
  ]);

  const openDownloadsFromMenu = useCallback(() => {
    const rect = browserMenuButtonRef.current?.getBoundingClientRect();
    if (rect) {
      setBrowserMenuPosition({
        x: rect.right - 360,
        y: rect.bottom + 6,
      });
    }
    setDownloadsOpen(true);
    setHistoryOpen(false);
    setClearDataOpen(false);
  }, []);

  const openHistoryFromMenu = useCallback(() => {
    const rect = browserMenuButtonRef.current?.getBoundingClientRect();
    if (rect) {
      setBrowserMenuPosition({
        x: rect.right - 360,
        y: rect.bottom + 6,
      });
    }
    setDownloadsOpen(false);
    setHistoryOpen(true);
    setClearDataOpen(false);
  }, []);

  const openClearDataFromMenu = useCallback(() => {
    const rect = browserMenuButtonRef.current?.getBoundingClientRect();
    if (rect) {
      setBrowserMenuPosition({
        x: rect.right - 360,
        y: rect.bottom + 6,
      });
    }
    setDownloadsOpen(false);
    setHistoryOpen(false);
    setClearDataOpen(true);
  }, []);

  const returnToBrowserMenu = useCallback(() => {
    const rect = browserMenuButtonRef.current?.getBoundingClientRect();
    if (rect) {
      setBrowserMenuPosition({
        x: rect.right - 260,
        y: rect.bottom + 6,
      });
    }
    setDownloadsOpen(false);
    setHistoryOpen(false);
    setClearDataOpen(false);
  }, []);

  const clearBrowsingData = useCallback(
    async (options: BrowserClearDataOptionsViewModel): Promise<boolean> => {
      if (!api) return false;
      const response = await api.clearBrowsingData(options);
      if (response?.success && response.data) {
        const result = response.data as {
          history: BrowserHistoryEntryViewModel[];
          downloads: BrowserDownloadViewModel[];
        };
        setHistoryEntries(result.history);
        setDownloads(result.downloads);
        toast.success("Browsing data cleared");
        await prepareBrowserMenuAction();
        return true;
      }
      toast.error(response?.error || "Failed to clear browsing data");
      return false;
    },
    [api, prepareBrowserMenuAction],
  );

  const cancelDownload = useCallback(
    async (downloadId: string) => {
      if (!api) return;
      const response = await api.cancelDownload(downloadId);
      if (response?.success && Array.isArray(response.data)) {
        setDownloads(response.data as BrowserDownloadViewModel[]);
      } else if (response?.success === false) {
        toast.error(response.error || "Failed to cancel download");
      }
    },
    [api],
  );

  const clearDownloads = useCallback(async () => {
    if (!api) return;
    const response = await api.clearDownloads();
    if (response?.success && Array.isArray(response.data)) {
      setDownloads(response.data as BrowserDownloadViewModel[]);
    } else if (response?.success === false) {
      toast.error(response.error || "Failed to clear downloads");
    }
  }, [api]);

  const openDownload = useCallback(
    async (downloadId: string) => {
      if (!api) return;
      const response = await api.openDownload(downloadId);
      if (response?.success === false) {
        toast.error(response.error || "Failed to open download");
      }
    },
    [api],
  );

  const showDownloadInFolder = useCallback(
    async (downloadId: string) => {
      if (!api) return;
      const response = await api.showDownloadInFolder(downloadId);
      if (response?.success === false) {
        toast.error(response.error || "Failed to show download in Finder");
      }
    },
    [api],
  );

  const clearHistory = useCallback(async () => {
    if (!api) return;
    const response = await api.clearHistory();
    if (response?.success && Array.isArray(response.data)) {
      setHistoryEntries(response.data as BrowserHistoryEntryViewModel[]);
    } else if (response?.success === false) {
      toast.error(response.error || "Failed to clear history");
    }
  }, [api]);

  const removeHistoryEntry = useCallback(
    async (historyEntryId: string) => {
      if (!api) return;
      const response = await api.removeHistoryEntry(historyEntryId);
      if (response?.success && Array.isArray(response.data)) {
        setHistoryEntries(response.data as BrowserHistoryEntryViewModel[]);
      } else if (response?.success === false) {
        toast.error(response.error || "Failed to remove history entry");
      }
    },
    [api],
  );

  const openHistoryEntry = useCallback(
    async (url: string) => {
      if (!(await prepareBrowserMenuAction()) || !api) return;
      const response = await api.navigate(url);
      if (response?.success === false) {
        toast.error(response.error || "Failed to open history entry");
      }
    },
    [api, prepareBrowserMenuAction],
  );

  const openHistoryEntryInNewTab = useCallback(
    async (url: string) => {
      if (!(await prepareBrowserMenuAction()) || !api) return;
      const response = await api.createTab(url, ownerKey);
      applyResponseState(response, "Failed to open history entry");
    },
    [api, applyResponseState, prepareBrowserMenuAction, ownerKey],
  );

  const openFindFromMenu = useCallback(async () => {
    if (!(await prepareBrowserMenuAction())) return;
    setFindOpen(true);
  }, [prepareBrowserMenuAction]);

  const printPage = useCallback(async () => {
    if (!(await prepareBrowserMenuAction()) || !api) return;
    const response = await api.printPage();
    if (response?.success === false) {
      toast.error(response.error || "Failed to print page");
      return;
    }
    const result = response?.data as
      | { printed: boolean; failureReason?: string }
      | undefined;
    if (result?.printed) {
      toast.success("Print job sent");
    } else if (result?.failureReason && !/cancel/i.test(result.failureReason)) {
      toast.error(result.failureReason);
    }
  }, [api, prepareBrowserMenuAction]);

  const takeScreenshot = useCallback(
    async (mode: "viewport" | "fullPage") => {
      if (!(await prepareBrowserMenuAction()) || !api) return;
      const response = await api.captureScreenshot(mode);
      if (response?.success && response.data) {
        const { ownerKey: _captureOwnerKey, ...contextSelection } = response.data as ContextBrowserSelection & { ownerKey?: string };
        dispatch(addContextItemForKey({
          key: conversationOwnerKey,
          item: { kind: "browser", ...contextSelection },
        }));
        toast.success(
          mode === "fullPage"
            ? "Full-page screenshot added to chat context"
            : "Screenshot added to chat context",
        );
      } else {
        toast.error(response?.error || "Failed to capture page");
      }
    },
    [api, dispatch, prepareBrowserMenuAction, conversationOwnerKey],
  );

  useEffect(() => {
    if (!isOpen || appSetupOpen || !paneFocused) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (embedded && (matchesKeyboardShortcut(event, closeTabShortcut) || matchesKeyboardShortcut(event, nextTabShortcut) ||
        matchesKeyboardShortcut(event, previousTabShortcut) || matchesKeyboardShortcut(event, newTabShortcut))) return;
      if (event.key === "Escape" && selectMode) {
        event.preventDefault();
        void api?.setSelectMode(false);
        return;
      }
      if (matchesKeyboardShortcut(event, focusLocationShortcut)) {
        event.preventDefault();
        locationInputRef.current?.focus();
        locationInputRef.current?.select();
      } else if (matchesKeyboardShortcut(event, findShortcut)) {
        event.preventDefault();
        setFindOpen(true);
      } else if (matchesKeyboardShortcut(event, printShortcut)) {
        event.preventDefault();
        void printPage();
      } else if (matchesKeyboardShortcut(event, newTabShortcut)) {
        event.preventDefault();
        createTab();
      } else if (matchesKeyboardShortcut(event, closeTabShortcut) && activeTab) {
        event.preventDefault();
        closeTab(activeTab.tabId);
      } else if (matchesKeyboardShortcut(event, backShortcut) && activeTab) {
        event.preventDefault();
        void api?.back();
      } else if (matchesKeyboardShortcut(event, forwardShortcut) && activeTab) {
        event.preventDefault();
        void api?.forward();
      } else if (matchesKeyboardShortcut(event, zoomInShortcut) && activeTab) {
        event.preventDefault();
        void setZoom(activeTab.zoomFactor + ZOOM_STEP);
      } else if (matchesKeyboardShortcut(event, zoomOutShortcut) && activeTab) {
        event.preventDefault();
        void setZoom(activeTab.zoomFactor - ZOOM_STEP);
      } else if (matchesKeyboardShortcut(event, resetZoomShortcut)) {
        event.preventDefault();
        void setZoom(1);
      } else if (
        (matchesKeyboardShortcut(event, nextTabShortcut) ||
          matchesKeyboardShortcut(event, previousTabShortcut)) &&
        browserState.tabs.length > 1
      ) {
        event.preventDefault();
        const current = browserState.tabs.findIndex(
          (tab) => tab.tabId === browserState.activeTabId,
        );
        const direction = matchesKeyboardShortcut(event, previousTabShortcut)
          ? -1
          : 1;
        const next =
          (current + direction + browserState.tabs.length) %
          browserState.tabs.length;
        const tab = browserState.tabs[next];
        if (tab) activateTab(tab.tabId);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [
    paneFocused,
    activeTab,
    appSetupOpen,
    embedded,
    activateTab,
    browserState.activeTabId,
    browserState.tabs,
    closeTabShortcut,
    closeTab,
    createTab,
    findShortcut,
    focusLocationShortcut,
    isOpen,
    newTabShortcut,
    nextTabShortcut,
    previousTabShortcut,
    printShortcut,
    printPage,
    resetZoomShortcut,
    selectMode,
    setZoom,
    backShortcut,
    forwardShortcut,
    zoomInShortcut,
    zoomOutShortcut,
    api,
  ]);

  const navigate = useCallback(
    (target = urlInput) => {
      const value = target.trim();
      if (!api || !value) return;
      setAddressSuggestionsOpen(false);
      setAddressSuggestionIndex(-1);
      locationInputRef.current?.blur();
      void api.navigate(value);
    },
    [api, urlInput],
  );

  const toggleSelect = useCallback(async () => {
    if (!api) return;
    const response = await api.setSelectMode(!selectMode, browserAnnotationTheme());
    if (response?.success === false) {
      toast.error(response.error || "Failed to start browser selection");
    }
  }, [api, selectMode]);

  const closeFind = useCallback(() => {
    setFindOpen(false);
    setFindState(EMPTY_FIND_STATE);
    void api?.stopFindInPage("clearSelection");
  }, [api]);

  const moveFind = useCallback(
    (forward: boolean) => {
      if (!api || !findQuery) return;
      void api.findInPage({ query: findQuery, forward, findNext: false });
    },
    [api, findQuery],
  );

  const updateFindQuery = useCallback((query: string) => {
    setFindState(EMPTY_FIND_STATE);
    setFindQuery(query);
  }, []);

  const closePanel = useCallback(async () => {
    browserMenuOperationRef.current += 1;
    browserMenuPreviewRevisionRef.current += 1;
    browserMenuOpeningRef.current = false;
    setBrowserMenuOpen(false);
    setDownloadsOpen(false);
    setHistoryOpen(false);
    setClearDataOpen(false);
    overlaysOpenRef.current.clear();
    overlayOperationRef.current += 1;
    if (overlayRestoreTimerRef.current !== null) {
      clearTimeout(overlayRestoreTimerRef.current);
      overlayRestoreTimerRef.current = null;
    }
    if (api) {
      if (selectMode) await api.setSelectMode(false);
      if (findOpen) await api.stopFindInPage("clearSelection");
      await api.detach();
    }
    await clearBrowserMenuPreview();
    close();
  }, [api, clearBrowserMenuPreview, close, findOpen, selectMode]);

  useEffect(() => {
    return () => {
      browserMenuOperationRef.current += 1;
      browserMenuPreviewRevisionRef.current += 1;
      overlayOperationRef.current += 1;
      if (overlayRestoreTimerRef.current !== null) {
        clearTimeout(overlayRestoreTimerRef.current);
      }
      const captureName = browserMenuPreviewNameRef.current;
      browserMenuPreviewNameRef.current = null;
      if (captureName) {
        void getBrowserApi()?.deleteCapture(captureName);
      }
      const chatCaptureName = chatPreviewNameRef.current;
      chatPreviewNameRef.current = null;
      if (chatCaptureName) void getBrowserApi()?.deleteCapture(chatCaptureName);
    };
  }, []);

  function runToolbarCommand(command: BrowserToolbarCommand, tabId = splitTabId) {
    if (!api) return;
    if (tabId && (tabId !== splitTabId || !attached || activeTabIdRef.current !== tabId)) {
      pendingToolbar.current = { ownerKey, tabId, command };
      if (tabId !== splitTabId) selectPreview(tabId);
      return;
    }
    switch (command) {
      case "address":
        locationInputRef.current?.focus({ preventScroll: true });
        locationInputRef.current?.select();
        break;
      case "menu": void toggleBrowserMenu(); break;
      case "annotate": void toggleSelect(); break;
      case "appSetup":
        if (activeTab) void prepareHtmlAppSetup(activeTab.tabId);
        break;
      default: void api[command]();
    }
  }

  // Navigation IPC operates on the native active page. A click on a neighbouring
  // toolbar must wait for both the matching tab and its new viewport.
  const finishToolbarCommand = useEffectEvent(runToolbarCommand);
  useEffect(() => {
    const pending = pendingToolbar.current;
    if (!pending) return;
    if (!paneFocused || pending.ownerKey !== ownerKey || pending.tabId !== splitTabId) {
      pendingToolbar.current = null;
      return;
    }
    if (!attached || activeTab?.tabId !== pending.tabId) return;
    pendingToolbar.current = null;
    finishToolbarCommand(pending.command);
  }, [ownerKey, splitTabId, paneFocused, attached, activeTab?.tabId]);

  if (!isVisible) return null;
  // Keep the DOM surface and native viewport on the same content edge.
  // Space for window controls belongs only to the tab strip above them.
  const panelWidth = isExpanded
    ? "calc(100% - var(--content-left) + var(--spacing) * 1.25)"
    : "var(--browser-panel-width)";

  if (!api) {
    return (
      <div
        className="fixed inset-y-0 right-0 z-(--z-overlay)"
        style={{ width: panelWidth }}
      >
        <div className="absolute inset-1.25 flex items-center justify-center rounded-2xl bg-primary dark:bg-primary-950">
          <Text as="div" size="sm" tone="secondary">
            Browser panel is unavailable in this build.
          </Text>
        </div>
      </div>
    );
  }

  const zoomFactor = activeTab?.zoomFactor ?? 1;
  const activeDownloadCount = downloads.filter(
    (download) =>
      download.state === "progressing" || download.state === "paused",
  ).length;
  const tabStrip = (
    <BrowserTabStrip
      tabs={browserState.tabs}
      activeTabId={browserState.activeTabId}
      onActivate={activateTab}
      onClose={closeTab}
      onCreate={createTab}
      onClosePanel={() => void closePanel()}
      isExpanded={isExpanded}
      sidebarCollapsed={sidebarCollapsed}
      onToggleExpanded={canExpand ? toggleExpanded : undefined}
      reserveLayoutControls={reserveLayoutControls}
      newTabShortcutLabel={keyboardShortcutLabel(newTabShortcut)}
      closeTabShortcutLabel={keyboardShortcutLabel(closeTabShortcut)}
      inMainHeader={tabsInMainHeader}
    />
  );

  const addressEditor = (
    <>
      <Input
        ref={locationInputRef}
        variant="bare"
        type="text"
        role="combobox"
        value={urlInput}
        onChange={(event) => {
          setUrlInput(event.target.value);
          if (!addressSuggestionsOpen) setAddressOverlayReady(false);
          setAddressSuggestionsOpen(true);
          setAddressSuggestionIndex(0);
        }}
        onKeyDown={(event) => {
          if (
            (event.key === "ArrowDown" || event.key === "ArrowUp") &&
            addressRows.length > 0
          ) {
            event.preventDefault();
            if (!addressSuggestionsOpen) setAddressOverlayReady(false);
            setAddressSuggestionsOpen(true);
            setAddressSuggestionIndex((current) => {
              if (current < 0) {
                return event.key === "ArrowDown"
                  ? 0
                  : addressRows.length - 1;
              }
              const direction = event.key === "ArrowDown" ? 1 : -1;
              const clampedCurrent = Math.min(
                current,
                addressRows.length - 1,
              );
              return (
                (clampedCurrent + direction + addressRows.length) %
                addressRows.length
              );
            });
          } else if (event.key === "Enter") {
            event.preventDefault();
            const row = addressSuggestionsOpen
              ? addressRows[selectedAddressSuggestionIndex]
              : undefined;
            navigate(
              row?.kind === "history" ? row.suggestion.url : urlInput,
            );
          } else if (event.key === "Escape") {
            event.preventDefault();
            setAddressSuggestionsOpen(false);
            setAddressSuggestionIndex(-1);
          }
        }}
        onFocus={(event) => {
          event.currentTarget.select();
          setAddressOverlayReady(false);
          setAddressSuggestionsOpen(true);
          setAddressSuggestionIndex(addressRows.length > 0 ? 0 : -1);
        }}
        onClick={() => {
          if (!addressSuggestionsOpen) setAddressOverlayReady(false);
          setAddressSuggestionsOpen(true);
        }}
        onBlur={() => {
          setAddressSuggestionsOpen(false);
          setAddressSuggestionIndex(-1);
        }}
        placeholder="Search or enter address"
        aria-label="Search or enter address"
        aria-autocomplete="list"
        aria-controls={
          addressSuggestionsVisible
            ? "browser-address-suggestions"
            : undefined
        }
        aria-expanded={addressSuggestionsVisible}
        aria-activedescendant={
          addressSuggestionsVisible && selectedAddressSuggestionIndex >= 0
            ? `browser-address-suggestion-${selectedAddressSuggestionIndex}`
            : undefined
        }
        autoCapitalize="none"
        autoComplete="off"
        autoCorrect="off"
        className={cn(
          "h-7.5 w-full rounded-md bg-transparent pl-1 transition-none @sm/browser:pl-2",
          urlInput ? "pr-8" : "pr-1 @sm/browser:pr-2",
          !isBlank && "opacity-0 group-focus-within/address:opacity-100",
        )}
        spellCheck={false}
      />
      {urlInput && (
        <Button
          variant="icon" iconSize="sm"
          aria-label="Clear address"
          tooltip="Clear address"
          tooltipPosition="bottom"
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            setUrlInput("");
            if (!addressSuggestionsOpen) setAddressOverlayReady(false);
            setAddressSuggestionsOpen(true);
            setAddressSuggestionIndex(0);
            locationInputRef.current?.focus();
          }}
          className="absolute right-1 hidden group-focus-within/address:inline-flex"
        >
          <Close aria-hidden className="size-3.5" />
        </Button>
      )}
      {addressSuggestionsVisible && (
        <div className="absolute inset-x-0 top-full z-(--z-dropdown)">
          <BrowserAddressSuggestions
            rows={addressRows}
            selectedIndex={selectedAddressSuggestionIndex}
            onHighlight={setAddressSuggestionIndex}
            onSelect={(row) => {
              if (row.kind === "input") {
                navigate(row.value);
                return;
              }
              setUrlInput(row.suggestion.url);
              navigate(row.suggestion.url);
            }}
            onRemove={(historyEntryId) => void removeHistoryEntry(historyEntryId)}
          />
        </div>
      )}
    </>
  );

  const renderPanel = (splitPane?: BrowserHeader, page = activeTab) => (
    <div
      data-browser-panel=""
      className={embedded ? "absolute inset-0 flex min-h-0 flex-col overflow-hidden" : "fixed inset-y-0 right-0 z-(--z-overlay) overflow-hidden transition-[width,transform,opacity] duration-150 ease-out motion-reduce:transition-none"}
      style={{
        width: embedded ? undefined : panelWidth,
        top: tabsInMainHeader ? "var(--shell-content-top)" : undefined,
        transform: embedded ? undefined : isAnimatedIn ? "translateX(0)" : "translateX(100%)",
        opacity: embedded ? 1 : isAnimatedIn ? 1 : 0,
        display: isOpen ? undefined : "none",
      }}
      role="complementary"
      aria-label="Embedded browser"
      onPointerDownCapture={(event) => {
        if (appSetupOpen || !isExpanded || chatMode !== "details") return;
        if ((event.target as Element).closest("[data-floating-chat-surface]")) return;
        setChatMode("input");
      }}
    >
      {appSetup && (
        <Alert
          isOpen={appSetupOpen}
          title={`${appSetupAction} ${appSetup.name}?`}
          description={appSetup.fileName}
          primaryButtonText={appSetupAction}
          secondaryButtonText="Cancel"
          onPrimary={() => void confirmHtmlAppSetup()}
          onSecondary={() => setAppSetup(null)}
          isPrimaryLoading={appSetupBusy}
          returnFocusRef={appSetupButtonRef}
        />
      )}

      {!embedded && !isExpanded && (
        <ResizeHandle
          edge="left"
          value={browserPanelWidth}
          min={BROWSER_PANEL_WIDTH_MIN}
          max={BROWSER_PANEL_WIDTH_MAX}
          computeWidth={(clientX) => window.innerWidth - clientX}
          onPreview={(width) => setLayoutWidthVar(BROWSER_PANEL_WIDTH_VAR, width)}
          onCommit={(width) => dispatch(setBrowserPanelWidth(width))}
          onReset={() => dispatch(setBrowserPanelWidth(BROWSER_PANEL_WIDTH_DEFAULT))}
          onDragStart={() => void api.setVisible(false)}
          onDragEnd={() => {
            void api.setVisible(true);
            syncBounds();
          }}
          ariaLabel="Resize browser panel"
        />
      )}

      {/* The tab strip shares the shell header surface. Browser content starts
          below it. Clip both at the inset content edge, keeping the outer gap clear. */}
      <div className={embedded
        ? "flex min-h-0 flex-1 flex-col overflow-hidden"
        : `absolute inset-x-1.25 bottom-1.25 flex min-h-0 flex-col overflow-hidden ${tabsInMainHeader ? "top-0" : "top-(--shell-header-top)"}`}>
      {!embedded && (tabsInMainHeader && browserTabsHost ? createPortal(tabStrip, browserTabsHost) : tabStrip)}

      <div data-browser-content="" className={`flex min-h-0 flex-1 flex-col overflow-hidden ${!embedded ? "rounded-2xl bg-primary dark:bg-primary-950" : ""}`}>
      <BrowserToolbar
        tab={page}
        splitPane={splitPane}
        onCommand={runToolbarCommand}
        selectMode={page === activeTab && selectMode}
        browserMenuOpen={page === activeTab && browserMenuOpen}
        browserMenuButtonRef={browserMenuButtonRef}
        appSetupBusy={appSetupOpen || appSetupBusy}
        appSetupButtonRef={appSetupButtonRef}
      >
        {page === activeTab ? addressEditor : null}
      </BrowserToolbar>

      {activeTab?.deviceEmulation.enabled && (
        <BrowserDeviceToolbar
          device={activeTab.deviceEmulation}
          onChange={(device) => void updateDeviceEmulation(device)}
          onClose={() => void closeDeviceToolbar()}
          onDropdownOpenChange={handleOverlayOpenChange}
        />
      )}

      <DropdownMenu
        isOpen={browserMenuOpen}
        aria-label="Browser menu"
        position={browserMenuPosition}
        onClose={closeBrowserMenu}
        minWidth={downloadsOpen || historyOpen || clearDataOpen ? 360 : 260}
        origin="top-right"
        className="z-10000 "
      >
        {downloadsOpen ? (
          <BrowserDownloadsPanel
            downloads={downloads}
            onBack={returnToBrowserMenu}
            onCancel={(downloadId) => void cancelDownload(downloadId)}
            onClear={() => void clearDownloads()}
            onOpen={(downloadId) => void openDownload(downloadId)}
            onShowInFolder={(downloadId) =>
              void showDownloadInFolder(downloadId)
            }
          />
        ) : historyOpen ? (
          <BrowserHistoryPanel
            entries={historyEntries}
            onBack={returnToBrowserMenu}
            onClear={() => void clearHistory()}
            onOpen={(url) => void openHistoryEntry(url)}
            onOpenNewTab={(url) => void openHistoryEntryInNewTab(url)}
            onRemove={(historyEntryId) =>
              void removeHistoryEntry(historyEntryId)
            }
          />
        ) : clearDataOpen ? (
          <BrowserClearDataPanel
            onBack={returnToBrowserMenu}
            onClear={clearBrowsingData}
          />
        ) : (
          <>
            <DropdownMenuItem
              onClick={() => void openFindFromMenu()}
              disabled={isBlank}
              className="text-xs"
            >
              <Search className="size-3.5" />
              <span>Find in page</span>
              <Text as="span" size="xxs" tone="subtle" className="ml-auto">
                {keyboardShortcutLabel(findShortcut)}
              </Text>
            </DropdownMenuItem>
            <DropdownMenuItem
              onClick={() => void printPage()}
              disabled={isBlank}
              className="text-xs"
            >
              <Document className="size-3.5" />
              <span>Print…</span>
              <Text as="span" size="xxs" tone="subtle" className="ml-auto">
                {keyboardShortcutLabel(printShortcut)}
              </Text>
            </DropdownMenuItem>
            <div
              role="group"
              aria-label="Zoom controls"
              className="flex items-center gap-2 py-0.5"
            >
              <Text
                as="span"
                size="xs"
                tone="subtle"
                className="mr-auto pl-8.5"
              >
                Zoom
              </Text>
              <div className="flex h-6 items-center overflow-hidden rounded-lg button-outline">
                <Button
                  role="menuitem"
                  tabIndex={-1}
                  onClick={() => void setZoom(zoomFactor - ZOOM_STEP)}
                  disabled={isBlank || zoomFactor <= ZOOM_MIN}
                  aria-label="Zoom out"
                  className="h-full rounded-none px-2 text-primary-600 hover:bg-primary-200/60 hover:text-primary-900 dark:text-primary-300 dark:hover:bg-primary-800/70 dark:hover:text-primary-100"
                >
                  <Minus className="size-3" />
                </Button>
                <Text
                  as="span"
                  size="xs"
                  className="flex h-full min-w-12 items-center justify-center border-x border-primary-200/80 px-2 tabular-nums dark:border-primary-700/70"
                >
                  {Math.round(zoomFactor * 100)}%
                </Text>
                <Button
                  role="menuitem"
                  tabIndex={-1}
                  onClick={() => void setZoom(zoomFactor + ZOOM_STEP)}
                  disabled={isBlank || zoomFactor >= ZOOM_MAX}
                  aria-label="Zoom in"
                  className="h-full rounded-none px-2 text-primary-600 hover:bg-primary-200/60 hover:text-primary-900 dark:text-primary-300 dark:hover:bg-primary-800/70 dark:hover:text-primary-100"
                >
                  <Plus className="size-3.5" />
                </Button>
              </div>
              <Button
                variant="icon"
                role="menuitem"
                tabIndex={-1}
                onClick={() => void setZoom(1)}
                disabled={isBlank}
                aria-label="Reset zoom"
                className="mr-1"
              >
                <Refresh className="size-3.5" />
              </Button>
            </div>
            <DropdownMenuItem
              className="text-xs"
              selected={activeTab?.deviceEmulation.enabled ?? false}
              indicator="none"
              onClick={() => void toggleDeviceToolbarFromMenu()}
              disabled={isBlank}
            >
              <DeviceMobile className="size-3.5" />
              <span>
                {activeTab?.deviceEmulation.enabled
                  ? "Hide device toolbar"
                  : "Show device toolbar"}
              </span>
            </DropdownMenuItem>
            <DropdownMenuItem
              className="text-xs"
              onClick={() => void takeScreenshot("viewport")}
              disabled={isBlank}
            >
              <Picture className="size-3.5" />
              <span>Take a screenshot</span>
            </DropdownMenuItem>
            <DropdownMenuItem
              className="text-xs"
              onClick={() => void takeScreenshot("fullPage")}
              disabled={isBlank}
            >
              <View className="size-3.5" />
              <span>Capture full page</span>
            </DropdownMenuItem>
            <DropdownMenuItem className="text-xs" onClick={openDownloadsFromMenu}>
              <Download className="size-3.5" />
              <span>Downloads</span>
              {activeDownloadCount > 0 && (
                <Text
                  as="span"
                  size="xxs"
                  tone="subtle"
                  className="ml-auto rounded-full bg-primary-200/60 px-2 py-.5 tabular-nums dark:bg-primary-800/60"
                >
                  {activeDownloadCount}
                </Text>
              )}
            </DropdownMenuItem>
            <DropdownMenuItem className="text-xs" onClick={openHistoryFromMenu}>
              <Clock className="size-3.5" />
              <span>History</span>
            </DropdownMenuItem>
            <DropdownMenuItem
              className="text-xs"
              onClick={openClearDataFromMenu}
            >
              <Trash className="size-3.5" />
              <span>Clear browsing data</span>
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenu>

      {findOpen && (
        <BrowserFindBar
          query={findQuery}
          activeMatchOrdinal={findState.activeMatchOrdinal}
          matches={findState.matches}
          onQueryChange={updateFindQuery}
          onPrevious={() => moveFind(false)}
          onNext={() => moveFind(true)}
          onClose={closeFind}
        />
      )}

      <div className="relative flex min-h-0 flex-1">
      <BrowserDeviceStage
        device={activeTab?.deviceEmulation ?? null}
        viewportRef={viewportRef}
        onResize={(device) => void updateDeviceEmulation(device)}
        onFrameChange={syncBounds}
      >
        {isBlank && (
          <BrowserNewTabPage entries={historyEntries} onNavigate={navigate} />
        )}
        {chatPreviewName && (
          <img
            src={browserCaptureUrl(chatPreviewName)}
            alt=""
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 z-1 size-full select-none object-fill"
          />
        )}
        {browserMenuPreviewName && (
          <img
            src={browserCaptureUrl(browserMenuPreviewName)}
            alt=""
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 z-1 size-full select-none object-fill"
          />
        )}
        {visibleOverlayFrame && (
          <img
            key={visibleOverlayFrame.id}
            src={visibleOverlayFrame.src}
            alt=""
            aria-hidden="true"
            data-browser-overlay-frame=""
            className="pointer-events-none absolute inset-0 z-1 size-full select-none object-fill"
            onLoad={() => { void waitForPaint().then(() => api?.overlayFrameReady?.(visibleOverlayFrame.id)); }}
            onError={() => { void api?.overlayFrameReady?.(visibleOverlayFrame.id); }}
          />
        )}
        {activeTab?.isCrashed && (
          <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 bg-primary-50 dark:bg-primary-950">
            <Text as="div" size="sm" tone="secondary">
              This tab stopped responding.
            </Text>
            <Button variant="secondary" onClick={() => void api.reload()}>
              Reload tab
            </Button>
          </div>
        )}
        {selectMode && (
          <div className="absolute left-1/2 top-2 z-10 -translate-x-1/2 rounded-full bg-primary-500/90 px-2 py-0.5 text-t font-medium text-primary-100 shadow pointer-events-none">
            Click elements to annotate · Esc to exit
          </div>
        )}
      </BrowserDeviceStage>
      {chatOverlayActive && (
        <button
          type="button"
          aria-label={chatMode === "details" ? "Collapse chat to input" : "Interact with browser page"}
          onClick={() => {
            if (chatMode === "details") setChatMode("input");
            else setChatVisible(false);
          }}
          className="absolute inset-0 z-2 cursor-default"
        />
      )}
      {isExpanded && chatVisible && (
        <div
          ref={setChatStage}
          className="pointer-events-none absolute inset-0 z-10"
          aria-label="Browser chat"
        />
      )}
      </div>
      </div>
      </div>
    </div>
  );

  if (!split) return renderPanel();

  // Keep the tracks keyed to pages when switching the active toolbar. Moving
  // focus alone should never replay the split entrance or move either pane.
  return preview.group.tabs.map(tab => {
    if (tab.kind !== "browser" || !layout.visible.includes(tab.id)) return null;
    const primary = tab.id === splitTabId;
    const page = browserState.tabs.find(item => item.tabId === tab.id) ?? null;
    const activate = (command: BrowserToolbarCommand) => runToolbarCommand(command, tab.id);
    return (
      <PreviewSurface key={tab.id} browser id={tab.id} selected={primary}>
        {(_, header) => primary ? renderPanel(header, page) : (
          <div className="absolute inset-0 flex min-h-0 flex-col overflow-hidden">
            <BrowserToolbar tab={page} splitPane={header} onCommand={activate} />
            <SideBrowser ownerKey={ownerKey} tabId={tab.id} onActivate={() => activate("address")} />
          </div>
        )}
      </PreviewSurface>
    );
  });
}
