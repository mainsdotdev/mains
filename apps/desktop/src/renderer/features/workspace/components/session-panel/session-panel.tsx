import { useCallback, useEffect, useRef, useState } from "react";
import { useReducedMotion } from "motion/react";
import type { TerminalSession } from "@mains/contracts/terminal";
import { useModeConfig } from "@/hooks/use-mode-config";
import { useOverlayAnimation } from "@/hooks/use-overlay-lifecycle";
import { SESSION_PANEL_GUTTER } from "@/lib/layout";
import { useIsMobile } from "@/lib/platform";
import { useAppDispatch, useAppSelector } from "@/lib/redux/hooks";
import { setSessionPanelOpen } from "@/lib/redux/slices/appSettingsSlice";
import type { SessionProject } from "./use-session-project";
import { SessionPanelTrigger } from "./session-panel-trigger";
import { GitActionsSection } from "./git-actions";
import { SessionResourcesSection } from "./session-resources-section";
import { SessionServersSection } from "./session-servers-section";

const EXPAND_MS = 240;
const RESIZE = `${EXPAND_MS}ms cubic-bezier(0.25, 0.85, 0.25, 1)`;

interface SessionPanelProps {
  allowSessionDetails: boolean;
  providerId?: string;
  /** The run whose sources and deliverables the panel describes. */
  runId: string | null;
  serverSessions: TerminalSession[];
  project: SessionProject | null;
  inCompanionPane?: boolean;
}

/**
 * This overlay belongs to the chat pane. Keep it mounted while the PR editor
 * is open to preserve the draft until the editor returns or creates the PR.
 */
export function SessionPanel({
  allowSessionDetails,
  providerId,
  runId,
  serverSessions,
  project,
  inCompanionPane = false,
}: SessionPanelProps) {
  const dispatch = useAppDispatch();
  const mainOpen = useAppSelector((state) => !inCompanionPane && state.appSettings.sessionPanelOpen);
  const [paneOpen, setPaneOpen] = useState(false);
  const isOpen = inCompanionPane ? paneOpen : mainOpen;
  const setOpen = useCallback((open: boolean) => {
    if (inCompanionPane) setPaneOpen(open);
    else dispatch(setSessionPanelOpen(open));
  }, [inCompanionPane, dispatch]);
  const [prEditorOpen, setPrEditorOpen] = useState(false);
  const [prTransitioning, setPrTransitioning] = useState(false);
  const isMobile = useIsMobile();
  const reducedMotion = useReducedMotion();
  const { showGitActions, showSources, showDeliverables, showTerminal } = useModeConfig();
  const showEnvironment = allowSessionDetails && showGitActions && !!project;
  const showServers = serverSessions.length > 0;
  const showRunResources = allowSessionDetails && showSources && !!runId;
  const hasContent = showEnvironment || showServers || showRunResources;

  const expanded = isOpen || prEditorOpen;
  const resize = reducedMotion || prTransitioning ? null : RESIZE;
  const { isVisible, isAnimatedIn } = useOverlayAnimation(expanded && hasContent, {
    exitMs: reducedMotion ? 0 : EXPAND_MS,
    immediate: !!reducedMotion,
  });

  const close = useCallback(
    () => {
      setPrEditorOpen(false);
      setPrTransitioning(false);
      setOpen(false);
    },
    [setOpen],
  );

  // React capture follows the panel into portaled selects, previews and
  // confirmation dialogs. A DOM containment check would dismiss their owner.
  const insidePress = useRef<PointerEvent | null>(null);
  useEffect(() => {
    if (!isOpen || !hasContent || prEditorOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (event !== insidePress.current) close();
      insidePress.current = null;
    };
    document.addEventListener("pointerdown", onPointerDown);
    // A live browser pane receives its clicks in another WebContentsView.
    const unsubscribe = window.api?.browserChat?.onAction?.((action) => {
      if (action.type === "pagePointerDown") close();
    });
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      unsubscribe?.();
      insidePress.current = null;
    };
  }, [isOpen, hasContent, prEditorOpen, close]);

  const onPrEditorOpenChange = useCallback(
    (open: boolean, transitioning: boolean) => {
      setPrEditorOpen(open);
      setPrTransitioning(transitioning);
      setOpen(!open);
    },
    [setOpen],
  );
  const onPrEditorTransitionEnd = useCallback(() => setPrTransitioning(false), []);

  if (!hasContent || (isMobile && !showServers && !isVisible)) return null;

  // The button sets the intrinsic width. The surface grows into the available
  // space to its left while the rows unfold below it at their final width.
  return (
    <div
      className="@container absolute z-(--z-panel-toggle) flex w-(--session-panel-width) justify-end"
      style={{
        top: SESSION_PANEL_GUTTER,
        right: SESSION_PANEL_GUTTER,
        maxWidth: `calc(100% - 2 * ${SESSION_PANEL_GUTTER})`,
        maxHeight: `calc(100% - 2 * ${SESSION_PANEL_GUTTER})`,
      }}
    >
      <div
        onPointerDownCapture={event => { insidePress.current = event.nativeEvent; }}
        className="pointer-events-auto flex min-w-0 flex-col overflow-hidden rounded-2xl border-[0.5px] border-primary-200/35 bg-primary-100 dark:border-primary-700/30 dark:bg-primary-900"
        style={{
          flexGrow: isAnimatedIn ? 1 : 0,
          opacity: prEditorOpen ? 0 : 1,
          transition: resize ? `flex-grow ${resize}, opacity 120ms ease-out` : "none",
        }}
        role={expanded ? "complementary" : undefined}
        aria-label={expanded ? "Session panel" : undefined}
        aria-hidden={prEditorOpen || undefined}
        inert={prEditorOpen}
      >
        <SessionPanelTrigger
          open={expanded}
          inset={isAnimatedIn}
          resize={resize}
          onOpenChange={setOpen}
          project={showEnvironment ? project : null}
          hasRunningServers={showServers}
          showSessionDetails={showEnvironment || showRunResources}
        />
        <div
          className="grid min-h-0 overflow-hidden [contain:inline-size]"
          style={{
            gridTemplateRows: isAnimatedIn ? "1fr" : "0fr",
            opacity: isAnimatedIn ? 1 : 0,
            transition: reducedMotion ? "none" : `grid-template-rows ${RESIZE}, opacity 150ms ease-out`,
          }}
          inert={!isOpen}
        >
          {isVisible && (
            <div className="min-h-0 w-[100cqi] overflow-y-auto overscroll-contain noscrollbar">
              <div className="px-1.5 pb-1.5">
                {showEnvironment && (
                  <section aria-label={project.name}>
                    <GitActionsSection
                      providerId={providerId}
                      onClose={close}
                      onPrEditorOpenChange={onPrEditorOpenChange}
                      onPrEditorTransitionEnd={onPrEditorTransitionEnd}
                    />
                  </section>
                )}
                {showServers && (
                  <SessionServersSection
                    sessions={serverSessions}
                    separated={showEnvironment}
                    allowStop={allowSessionDetails && showTerminal}
                  />
                )}
                {showRunResources && runId && (
                  <SessionResourcesSection
                    key={runId}
                    runId={runId}
                    showDeliverables={showDeliverables}
                    hideWhenEmpty={showGitActions}
                    separated={showEnvironment || showServers}
                  />
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
