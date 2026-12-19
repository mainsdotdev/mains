import { PaneFocusContext } from "@/hooks/pane-context";
import { PreviewLayoutContext } from "@/components/layout/split/context";
import { useContext, useState } from "react";
import { ShellHeader } from "@/components/layout/shell-header";
import { ResizeHandle } from "@/components/layout/resize-handle";
import { PreviewPanelControls } from "@/components/layout/preview-panel-controls";
import { Button, TabStrip, toast } from "@/components/ui";
import { Download, Refresh } from "@/components/ui/icons";
import { usePreviewPanel } from "@/hooks/use-preview-panel";
import { usePanelAnimation } from "@/hooks/use-panel-animation";
import { usePreviewTabLifecycle } from "@/hooks/use-preview-tab-lifecycle";
import { useAppDispatch, useAppSelector } from "@/lib/redux/hooks";
import { setBrowserPanelWidth } from "@/lib/redux/slices/appSettingsSlice";
import { closePreviewTab, syncBrowserPreviewTabs, type PreviewTab } from "@/lib/redux/slices/previewSlice";
import { setLayoutWidthVar } from "@/hooks/use-layout-width-vars";
import { useShellHeaderChrome } from "@/hooks/use-shell-header-chrome";
import { useIsMobile } from "@/lib/platform";
import { useMcpAppInstances } from "@/hooks/use-mcp-app-panel";
import { useKeyboardShortcut } from "@/providers/keyboard-shortcuts-provider";
import { useBrowserPanel } from "@/hooks/use-browser-panel";
import { BROWSER_PANEL_WIDTH_VAR, BROWSER_PANEL_WIDTH_DEFAULT, BROWSER_PANEL_WIDTH_MIN, BROWSER_PANEL_WIDTH_MAX } from "@/lib/layout";
import { appApi } from "@/lib/transport";
import { documentOwnerMatchesBackend } from "../lib/document-lifecycle";
import { browserPreviewTab } from "../lib/preview-tabs";
import { BaseTab } from "./base-tab";
import { PreviewTabIcon } from "./preview-tab-icon";
import { PreviewControlsContext } from "./preview-surface";
import { BrowserPanel } from "./browser-panel";
import { McpAppPanel } from "./mcp-app-panel";
import { DocumentViewerPanel } from "./document-viewer-panel";
import { PreviewNewTabButton } from "./preview-new-tab-button";
import { PullRequestPreviewPanel } from "@/features/pull-requests/components/pull-request-preview-panel";

export function PreviewPanel({ reserveLayoutControls = false, skipCloseAnimation = false }: {
  reserveLayoutControls?: boolean;
  skipCloseAnimation?: boolean;
}) {
  const preview = usePreviewPanel();
  const layout = useContext(PreviewLayoutContext);
  const split = !!layout?.active;
  const focused = useContext(PaneFocusContext);
  const dispatch = useAppDispatch();
  const backendId = useAppSelector((state) => state.backends.activeBackendId);
  const width = useAppSelector((state) => state.appSettings.browserPanelWidth);
  const sidebarCollapsed = useAppSelector((state) => state.appSettings.sidebarCollapsed);
  const { headerInsetLeft } = useShellHeaderChrome(sidebarCollapsed);
  const reserveHeaderInset = preview.isExpanded && !!headerInsetLeft;
  const { isVisible, isAnimatedIn } = usePanelAnimation(preview.isOpen);
  const isMobile = useIsMobile();
  const { prepareClose } = usePreviewTabLifecycle();
  const [closing, setClosing] = useState<Set<string>>(new Set());
  const [savingCopies, setSavingCopies] = useState<Set<string>>(new Set());
  const [appActionsHost, setAppActionsHost] = useState<HTMLDivElement | null>(null);
  const instances = useMcpAppInstances();

  const saveCopy = async ({ id, doc }: Extract<PreviewTab, { kind: "document" }>) => {
    if (savingCopies.has(id)) return;
    setSavingCopies((ids) => new Set(ids).add(id));
    try {
      const result = await appApi.fileExplorer.saveFileAs(doc.path, doc.fileName);
      if (!result.success) toast.error(result.error ?? "Failed to save file");
      else if (result.data) toast.success(`Saved to ${result.data}`);
    } catch {
      toast.error("Failed to save file");
    } finally {
      setSavingCopies((ids) => { const next = new Set(ids); next.delete(id); return next; });
    }
  };
  const tabActions = (tab: PreviewTab | null) => {
    if (tab?.kind !== "document" || !documentOwnerMatchesBackend(preview.ownerKey, backendId)
      || tab.doc.runTextFile || tab.doc.path.startsWith("blob:")) return null;
    return <Button variant="icon" tooltip="Save a copy…" tooltipPosition="bottom-left"
      aria-label="Save a copy of this document" disabled={savingCopies.has(tab.id)} onClick={() => void saveCopy(tab)}>
      <Download aria-hidden className="size-3.5" />
    </Button>;
  };

  const closeTab = async (tab: PreviewTab) => {
    const ownerKey = preview.ownerKey;
    if (closing.has(tab.id)) return;
    setClosing((ids) => new Set(ids).add(tab.id));
    try {
      if (tab.kind === "browser") {
        const response = await window.api.browser.closeTab(tab.id);
        if (!response.success) throw new Error(response.error);
        // Native beforeunload can veto the close. Its returned catalog is authoritative.
        if (response.data.ownerKey === ownerKey) dispatch(syncBrowserPreviewTabs({ ownerKey,
          tabs: response.data.tabs.map(browserPreviewTab), activeTabId: response.data.activeTabId }));
      } else {
        const app = tab.kind === "app" ? instances.find((instance) => instance.document?.id === tab.id) : undefined;
        if (app) await app.closeTab();
        else {
          await prepareClose(tab.id);
          dispatch(closePreviewTab({ ownerKey, id: tab.id }));
        }
      }
    } catch (error) { toast.error(error instanceof Error ? error.message : String(error)); }
    finally { setClosing((ids) => { const next = new Set(ids); next.delete(tab.id); return next; }); }
  };

  const browser = useBrowserPanel();
  const nextTab = (direction: number) => {
    const tabs = preview.group.tabs;
    if (!tabs.length) return;
    const index = tabs.findIndex((tab) => tab.id === preview.group.activeTabId);
    const next = tabs[(index + direction + tabs.length) % tabs.length];
    preview.select(next.id);
    document.getElementById(`preview-tab-${next.id}`)?.focus();
  };
  useKeyboardShortcut("browser.nextTab", () => nextTab(1), { enabled: preview.isOpen && focused, allowInEditable: true });
  useKeyboardShortcut("browser.previousTab", () => nextTab(-1), { enabled: preview.isOpen && focused, allowInEditable: true });
  useKeyboardShortcut("browser.closeTab", () => { if (preview.activeTab) void closeTab(preview.activeTab); }, { enabled: preview.isOpen && focused, allowInEditable: true });
  useKeyboardShortcut("browser.newTab", () => { void browser.newTab().catch((error) => toast.error(String(error))); }, { enabled: preview.isOpen && focused, allowInEditable: true });

  const browserId = layout?.browserId;
  return <div id="preview-panel" data-preview-panel="" role={split ? undefined : "complementary"}
    aria-label={split ? undefined : "Preview panel"} aria-hidden={!split && !preview.isOpen}
    inert={!split && !preview.isOpen} className={split ? "contents" : "fixed inset-y-0 right-0 z-(--z-overlay) overflow-hidden overscroll-none transition-[width,transform,opacity] duration-150 ease-out motion-reduce:transition-none"}
    style={split ? undefined : { display: isVisible && (preview.isOpen || !skipCloseAnimation) ? undefined : "none", width: isMobile ? "100vw" : preview.isExpanded
      ? "calc(100% - var(--content-left) + var(--spacing) * 1.25)" : `var(${BROWSER_PANEL_WIDTH_VAR})`,
      transform: isAnimatedIn ? "translateX(0)" : "translateX(100%)", opacity: isAnimatedIn ? 1 : 0 }}>
    {!split && !preview.isExpanded && !isMobile && <ResizeHandle edge="left" value={width} min={BROWSER_PANEL_WIDTH_MIN} max={BROWSER_PANEL_WIDTH_MAX}
      computeWidth={(clientX) => window.innerWidth - clientX}
      onPreview={(next) => setLayoutWidthVar(BROWSER_PANEL_WIDTH_VAR, next)}
      onCommit={(next) => dispatch(setBrowserPanelWidth(next))} onReset={() => dispatch(setBrowserPanelWidth(BROWSER_PANEL_WIDTH_DEFAULT))}
      onDragStart={() => { void window.api?.browser?.setVisible(false); }}
      onDragEnd={() => { if (preview.activeTab?.kind === "browser") void window.api?.browser?.setVisible(true); }}
      ariaLabel="Resize preview panel" />}
    <div className={split ? "contents" : "absolute inset-1.25 flex min-h-0 flex-col overflow-hidden rounded-2xl bg-primary dark:bg-primary-950"}>
      {!split && <ShellHeader reserveWindowControls={reserveLayoutControls} paddingLeft={reserveHeaderInset ? headerInsetLeft : undefined}
        onKeyDown={(event) => {
          if (!(event.target as Element).closest('[role="tab"]')) return;
          if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
            event.preventDefault(); nextTab(event.key === "ArrowRight" ? 1 : -1);
          }
        }}
        actions={<>
          {preview.activeTab?.kind === "app" && <div ref={setAppActionsHost} className="contents" />}
          {tabActions(preview.activeTab)}
          <PreviewPanelControls label="preview" isExpanded={preview.isExpanded}
            onToggleExpanded={preview.canExpand ? preview.toggleExpanded : undefined}
            onClose={preview.hide} />
        </>}>
        <TabStrip activeKey={preview.group.activeTabId ?? undefined} role="tablist" aria-label="Preview tabs"
          createAction={<PreviewNewTabButton />}>
          {preview.group.tabs.map((tab) => {
            const label = tab.kind === "document" ? tab.doc.fileName : tab.title;
            return <BaseTab key={tab.id} id={`preview-tab-${tab.id}`} ariaControls="preview-content" role="tab"
              ariaLabel={label} label={label} tooltip={label} icon={<PreviewTabIcon tab={tab} />}
              isActive={tab.id === preview.group.activeTabId} tabIndex={tab.id === preview.group.activeTabId ? 0 : -1}
              onClick={() => preview.select(tab.id)} onClose={() => { void closeTab(tab); }} closeLabel={`Close ${label}`}
              closeIcon={closing.has(tab.id) ? <Refresh className="size-3.25 animate-spin" /> : undefined} />;
          })}
        </TabStrip>
      </ShellHeader>}
      <div id="preview-content" role={split ? undefined : "tabpanel"}
        aria-labelledby={!split && preview.activeTab ? `preview-tab-${preview.activeTab.id}` : undefined}
        className={split ? "contents" : "relative min-h-0 flex-1 overflow-hidden overscroll-none"}>
        <PreviewControlsContext.Provider value={{ tabs: preview.group.tabs, tabActions, close: closeTab, appActionsHost }}>
          <BrowserPanel embedded splitTabId={split ? browserId ?? null : undefined}
            previewAnimatedIn={split ? !!browserId : isAnimatedIn} />
          <DocumentViewerPanel />
          <McpAppPanel />
          <PullRequestPreviewPanel />
        </PreviewControlsContext.Provider>
      </div>
    </div>
  </div>;
}
