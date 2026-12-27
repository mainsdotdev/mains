import { lazy, Suspense, useCallback, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Button, ErrorBoundary, Muted } from "@/components/ui";
import { Drag, Minus } from "@/components/ui/icons";
import { PaneFocusContext, PaneVisibleContext } from "@/hooks/pane-context";
import { useSuppressBrowserView } from "@/hooks/use-suppress-browser-view";
import { useShellHeaderChrome } from "@/hooks/use-shell-header-chrome";
import { LAYOUT_PANEL_ANIM_MS } from "@/lib/layout";
import { cn } from "@/lib/cn";
import { PlaybookSessionProvider } from "@/features/playbooks/components/playbook-session";
import { ShellHeader } from "../shell-header";
import { ResizeHandle } from "../resize-handle";
import { AddChatQuoteContext, OpenSplitContext, OpenWorkspaceEditorPaneContext, OpenWorkspaceReviewPaneContext, PaneChromeContext, PreviewLayoutContext } from "./context";
import { CompanionPane, type EditorSuccessor } from "./companion-pane";
import { GAP, lastPreviewId, MIN_WIDTH, movePane, nextEditorKey, paneCapacity, paneTracks, previewKey, visiblePanes, type Entry } from "./layout";
import { MinimizedPanes, PaneGroup } from "./pane-group";
import { usePaneGenie } from "./use-pane-genie";
import { usePaneDrag } from "./use-pane-drag";
import type { SplitController } from "./use-split-layout";
import { ClosePaneButton } from "./close-pane-button";
import "./split-workspace.css";

// Load search with xterm. Waiting for another chunk after Cmd+F would send
// fast keystrokes to the shell while the find input is still mounting.
const WorkspaceTerminal = lazy(() => import("@/features/workspace/components/workspace-terminal")
  .then(module => ({ default: module.WorkspaceTerminal })));

interface Props {
  controller: SplitController;
  children: ReactNode;
  previewPanel: ReactNode;
  mainTitle: string;
  mainPaneIcon?: ReactNode;
  left: string;
  right: string;
  sidebarCollapsed: boolean;
}

export function SplitWorkspace({ controller, mainTitle, mainPaneIcon, children, previewPanel, left, right, sidebarCollapsed }: Props) {
  const { active, layout, setLayout, owner, groupId, accountId, preview, setCapacity, select } = controller;
  const { headerInsetLeft } = useShellHeaderChrome(sidebarCollapsed);
  const row = useRef<HTMLDivElement>(null);
  const nextKey = controller.mainPageId ? nextEditorKey(layout, "page")
    : controller.mainBookId ? nextEditorKey(layout, "playbook") : undefined;
  const successor = useRef<EditorSuccessor>(null);
  const prepareNextEditor = useCallback(async () => {
    const candidate = successor.current;
    if (!candidate) return null;
    if (!await candidate.flush() || successor.current !== candidate) return false;
    return candidate.id;
  }, []);
  const [width, setWidth] = useState(0);
  const [resizePreview, setResizePreview] = useState<number[]>();
  const commitRatios = (ratios?: number[]) => {
    setResizePreview(undefined);
    setLayout(current => ({ ...current, ratios }));
  };
  const [animating, setAnimating] = useState(false);
  const [resizing, setResizing] = useState(false);
  const visible = visiblePanes(layout, width);
  const isWorkspaceChat = (pane: Entry) => pane.kind === "chat" || (pane.kind === "main" && controller.workspaceChats);
  const visibleChats = visible.filter(isWorkspaceChat);
  const multipleWorkspaceChats = controller.workspaceChats && layout.panes.some(pane => pane.kind === "chat");
  const tracks = paneTracks(width, visible.length, resizePreview ?? layout.ratios);
  const widths = tracks.map(track => track.size);
  const { minimize, snapshots, canvas, motion } = usePaneGenie(row, controller);
  const { moving, landing, handlers } = usePaneDrag(visible, widths, setLayout, preview.ownerKey);
  const order = moving ? visiblePanes(movePane(layout, moving.key, moving.target), width) : visible;
  const focused = layout.recent.at(-1);
  const visibleIds = visible.flatMap(pane => pane.kind === "preview" ? [pane.id] : []);
  const browsers = preview.group.tabs.filter(tab => tab.kind === "browser" && visibleIds.includes(tab.id));
  const browserId = lastPreviewId(layout, new Set(browsers.map(tab => tab.id)));
  const browserPosition = order.findIndex(pane => pane.kind === "preview" && pane.id === browserId);
  const browserFocused = !!browserId && focused === previewKey(browserId);
  useSuppressBrowserView(active && !!browserId && (resizing || !!moving || !!landing || animating));

  useLayoutEffect(() => {
    const node = row.current;
    if (!node) return;
    const measure = () => {
      const width = node.getBoundingClientRect().width;
      setWidth(width);
      setCapacity(paneCapacity(width));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [setCapacity]);

  // A native WebContentsView cannot be transformed with its DOM host. Keep
  // its overlay frame until the last transition (including a drop) settles.
  useLayoutEffect(() => {
    const node = row.current;
    if (!node) return;
    const running = new Set<Animation>();
    const trackMotion = (event: Event) => {
      if (!(event.target instanceof HTMLElement) || !event.target.hasAttribute("data-browser-pane")) return;
      for (const animation of event.target.getAnimations?.() ?? []) {
        if (running.has(animation)) continue;
        running.add(animation);
        setAnimating(true);
        // Removing a pane can cancel its transition without a DOM end event.
        const finish = () => {
          if (running.delete(animation) && running.size === 0) setAnimating(false);
        };
        void animation.finished.then(finish, finish);
      }
    };
    const events = ["animationstart", "transitionrun"];
    events.forEach(name => node.addEventListener(name, trackMotion));
    return () => {
      running.clear();
      events.forEach(name => node.removeEventListener(name, trackMotion));
    };
  }, []);

  function grip(key: string, position: number) {
    if (visible.length < 2) return null;
    return <Button variant="icon" aria-label="Move pane" aria-keyshortcuts="Alt+ArrowLeft Alt+ArrowRight"
      tooltip="Drag to move or use Alt + ← / →" tooltipPosition="bottom-right" className="ml-1 shrink-0 self-center touch-none cursor-grab active:cursor-grabbing"
      {...handlers(key)}
      onKeyDown={event => {
        if (!event.altKey || !["ArrowLeft", "ArrowRight"].includes(event.key)) return;
        event.preventDefault();
        const target = visible[position + (event.key === "ArrowLeft" ? -1 : 1)];
        if (target) setLayout(current => movePane(current, key, target.key));
      }}>
      <Drag aria-hidden className="size-3.5" />
    </Button>;
  }

  function divider(index: number) {
    const start = widths.slice(0, index).reduce((sum, size) => sum + size + GAP, 0);
    const pair = widths[index] + widths[index + 1];
    function resize(value: number, commit = false) {
      const slack = width - GAP * (widths.length - 1) - widths.length * MIN_WIDTH;
      if (slack <= 0) return;
      const next = [...widths];
      next[index] = value;
      next[index + 1] = pair - value;
      const ratios = next.map(size => (size - MIN_WIDTH) / slack);
      if (commit) commitRatios(ratios);
      else setResizePreview(ratios);
    }
    return <div key={index} className="absolute top-(--shell-header-height) bottom-0 z-(--z-panel-toggle) w-2" style={{ left: start + widths[index] + (GAP - 8) / 2 }}>
      <ResizeHandle ariaLabel={`Resize panes ${index + 1} and ${index + 2}`} edge="right"
        value={widths[index]} min={MIN_WIDTH} max={pair - MIN_WIDTH}
        computeWidth={clientX => clientX - row.current!.getBoundingClientRect().left - start - GAP / 2}
        onPreview={resize} onCommit={value => resize(value, true)} onReset={() => commitRatios()}
        onDragStart={() => setResizing(true)} onDragEnd={() => { setResizing(false); setResizePreview(undefined); }} />
    </div>;
  }

  function renderPane(pane: Entry, resource?: ReactNode, browser = false) {
    const { key } = pane;
    const dragging = moving?.key === key;
    const restoring = motion?.key === key && !motion.from;
    // Keep the lifted pane in its starting track so its pointer offset remains
    // stable while its neighbours slide into the provisional order.
    const position = (dragging ? visible : order).findIndex(item => item.key === key);
    const show = active ? position >= 0 : pane.kind === "main" || pane.kind === "preview";
    const entrance = position <= 0 ? "fade" : visible.length === 2 ? "corner" : "right";
    const canCloseChat = isWorkspaceChat(pane) && multipleWorkspaceChats &&
      (pane.kind !== "main" || layout.panes.some(item => item.kind === "chat" && !item.sideChatParentId));
    const chrome = active && show ? {
      position, grip: grip(key, position),
      closeMate: pane.kind === "main" ? controller.closeMate : undefined,
      closeChat: pane.kind === "main" && canCloseChat && <ClosePaneButton title={mainTitle}
        onClose={() => controller.closeWorkspaceChat(visibleChats.map(chat => chat.key))} />,
      canCloseChat,
      multipleWorkspaceChats,
      prepareNextEditor: pane.kind === "main" && (controller.mainPageId || controller.mainBookId) ? prepareNextEditor : undefined,
      minimize: visible.length > 1 && <Button variant="icon" aria-label="Minimize pane" tooltip="Minimize" tooltipPosition="bottom-left"
        onClick={event => minimize(key, event.currentTarget)}><Minus className="size-3.5" /></Button>,
    } : null;
    const native = pane.kind === "preview" && browsers.some(tab => tab.id === pane.id);
    // Adjacent pages activate on a toolbar command or native click. Activating
    // on pointer down would interrupt the grip, minimize and close controls.
    const focus = () => { if (active && show && key !== focused && (!native || pane.id === browserId)) select(key); };
    const reactKey = browser ? "browser" : pane.kind === "main" || pane.kind === "preview" ? key
      : (pane.kind === "editor" || pane.kind === "review" || pane.kind === "terminal" ? owner : groupId) + ":" + key;
    return <div key={reactKey} data-split-pane={active ? key : undefined}
      data-dragging={dragging || undefined}
      inert={restoring}
      data-enter={active && show && pane.kind !== "main" ? entrance : undefined}
      onPointerDownCapture={pane.kind === "terminal" && show ? () => select(key) : focus} onFocusCapture={focus}
      data-browser-pane={active && show && native ? "" : undefined}
      className={cn(!show ? "hidden" : !active && pane.kind === "preview" ? "contents"
        : "split-pane flex min-h-0 min-w-0 rounded-2xl", dragging && "shadow-2xl",
        restoring && "invisible",
        landing === key && "z-(--z-panel-toggle)")}
      style={active && show ? tracks[position].style : undefined}>
      <PaneChromeContext.Provider value={chrome}>
        <PaneVisibleContext.Provider value={show}>
          <PaneFocusContext.Provider value={active ? focused === key : show}>
            {pane.kind === "preview" ? resource :
              pane.kind === "terminal" ? show && <ErrorBoundary level="route" key={pane.instanceId}>
                <Suspense fallback={<Muted>Opening terminal…</Muted>}>
                  <WorkspaceTerminal pane={pane} focused={focused === key && !restoring} onAddSelection={controller.addTerminalSelection} />
                </Suspense>
              </ErrorBoundary> :
              <OpenSplitContext.Provider value={controller.open}>
                {pane.kind === "main" ? children : <CompanionPane pane={pane} owner={owner} groupId={groupId}
                  successorRef={key === nextKey ? successor : undefined} accountId={accountId} setLayout={setLayout} onChatBusy={controller.setChatBusy} closeWorkspaceChatPane={controller.closeWorkspaceChatPane} />}
              </OpenSplitContext.Provider>}
          </PaneFocusContext.Provider>
        </PaneVisibleContext.Provider>
      </PaneChromeContext.Provider>
    </div>;
  }

  // Keep DOM order independent of visual order. Reinserting a keyed node
  // would restart its entrance animation instead of letting the drop finish.
  const main = layout.panes.find(pane => pane.kind === "main")!;
  const wrap = (id: string, content: ReactNode, browser?: boolean) =>
    renderPane({ kind: "preview", id, key: previewKey(id) }, content, browser);
  const companions = layout.panes.filter(pane => pane.kind !== "main" && pane.kind !== "preview")
    .sort((a, b) => a.key.localeCompare(b.key));
  const editors = <AddChatQuoteContext.Provider value={controller.addChatQuote}>
    {renderPane(main)}{companions.map(pane => renderPane(pane))}
  </AddChatQuoteContext.Provider>;
  return <OpenWorkspaceEditorPaneContext.Provider value={controller.openFileEditor}>
    <OpenWorkspaceReviewPaneContext.Provider value={controller.openReview}>
      <div ref={row} className="split-stage relative my-(--shell-edge-inset) min-w-0 flex-1 transition-[margin-left,margin-right] ease-out motion-reduce:transition-none"
        style={{ marginLeft: left, marginRight: right, transitionDuration: `${LAYOUT_PANEL_ANIM_MS}ms` }}>
        {motion && <canvas ref={canvas} aria-hidden className="pointer-events-none fixed z-(--z-panel-toggle) text-primary-950 dark:text-primary" />}
        {active && <ShellHeader className="split-group [&>[data-shell-header-actions]]:max-w-[60%]" reserveWindowControls paddingLeft={headerInsetLeft}
          actions={<MinimizedPanes controller={controller} mainTitle={mainTitle} mainPaneIcon={mainPaneIcon} snapshots={snapshots}
            animating={motion?.key} onSelect={select} />}>
          <PaneGroup key={JSON.stringify([owner, preview.ownerKey])} controller={controller} mainTitle={mainTitle}
            mainPaneIcon={mainPaneIcon} visible={visible} onSelect={select} />
        </ShellHeader>}
        {controller.mainIcon === "playbook" ? (
          <PlaybookSessionProvider key={owner} ownerKey={owner} panes={layout.panes}>{editors}</PlaybookSessionProvider>
        ) : editors}
        <PaneFocusContext.Provider value={!active || !!focused?.startsWith("preview:")}>
          <PreviewLayoutContext.Provider value={{ active, visible: visibleIds, browserId, browserPosition, browserFocused, wrap }}>
            {previewPanel}
          </PreviewLayoutContext.Provider>
        </PaneFocusContext.Provider>
        {active && !moving && visible.slice(1).map((_, index) => divider(index))}
      </div>
    </OpenWorkspaceReviewPaneContext.Provider>
  </OpenWorkspaceEditorPaneContext.Provider>;
}
