import { createContext, useContext, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import {
  LazyMotion,
  MotionConfig,
  animate,
  domAnimation,
  m,
  useMotionValue,
  useReducedMotion,
} from "motion/react";
import { AsciiSpinner, Button } from "@/components/ui";
import { Mains, Minus } from "@/components/ui/icons";
import { cn } from "@/lib/cn";
import type { FloatingChatMode } from "../../../../shared/floating-chat";

const CHAT_BAR_SIZE = 48;
const CHAT_WIDTH = 540;
const CHAT_HEIGHT_LIMIT = 672;
const CHAT_EDGE_INSET = 16;
const CHAT_BORDER =
  "before:pointer-events-none before:absolute before:inset-0 before:z-40 before:rounded-[inherit] before:inset-ring-[0.5px] before:inset-ring-primary-950/8 dark:before:inset-ring-primary/10";
const SURFACE_SPRING = {
  type: "spring" as const,
  stiffness: 500,
  damping: 45,
  mass: 1,
};
const VERTICAL_TRANSITION = {
  type: "tween" as const,
  duration: 0.28,
  ease: "linear" as const,
};

export function floatingChatTransition(
  from: FloatingChatMode,
  to: FloatingChatMode,
  reduceMotion: boolean,
) {
  if (reduceMotion) return { duration: 0 };
  if (
    (from === "input" && to === "details") ||
    (from === "details" && to === "input")
  ) {
    return VERTICAL_TRANSITION;
  }
  return SURFACE_SPRING;
}

/** All non-icon states share a width so the composer grows straight upward. */
export function floatingChatSize(
  mode: FloatingChatMode,
  stage: { width: number; height: number },
  composerHeight = CHAT_BAR_SIZE,
): { width: number; height: number } {
  if (mode === "icon") return { width: CHAT_BAR_SIZE, height: CHAT_BAR_SIZE };
  const width = Math.min(
    CHAT_WIDTH,
    Math.max(CHAT_BAR_SIZE, stage.width - CHAT_EDGE_INSET * 2),
  );
  if (mode === "input") {
    return {
      width,
      height: Math.min(
        Math.max(CHAT_BAR_SIZE, stage.height - CHAT_EDGE_INSET * 2),
        Math.max(CHAT_BAR_SIZE, composerHeight),
      ),
    };
  }
  const transcriptHeight = Math.min(
      CHAT_HEIGHT_LIMIT,
      Math.max(CHAT_BAR_SIZE, stage.height * 0.6),
      Math.max(CHAT_BAR_SIZE, stage.height - CHAT_EDGE_INSET * 2),
    );
  return {
    width,
    height: Math.min(
      Math.max(CHAT_BAR_SIZE, stage.height - CHAT_EDGE_INSET * 2),
      transcriptHeight + Math.max(0, composerHeight - CHAT_BAR_SIZE),
    ),
  };
}

const ComposerDockCoverContext = createContext<((covered: boolean) => void) | null>(null);

/** The approval card reports when it replaces the composer, so the dock can drop its divider. */
export function useComposerDockCover(covered: boolean) {
  const report = useContext(ComposerDockCoverContext);
  useLayoutEffect(() => {
    if (!report) return;
    report(covered);
    return () => report(false);
  }, [covered, report]);
}

interface FloatingChatOverlayProps {
  /** The host owns chat/run selection; this surface only displays its title and activity. */
  title?: string;
  titleControl?: ReactNode;
  iconTooltip?: string;
  activity?: "running" | "queued" | null;
  mode: FloatingChatMode;
  onShowDetails: () => void;
  onMinimize: () => void;
  onComposerHeightChange?: (height: number) => void;
  /** Cards above the composer, included in the dock's measured height. */
  beforeComposer?: ReactNode;
  composer?: ReactNode;
  children?: ReactNode;
  actions?: ReactNode;
}

/** Host supplies chat content and controls; this surface owns its layout and transitions. */
export function FloatingChatOverlay({
  title = "New chat",
  titleControl,
  iconTooltip,
  activity = null,
  mode,
  onShowDetails,
  onMinimize,
  onComposerHeightChange,
  beforeComposer,
  composer,
  children,
  actions,
}: FloatingChatOverlayProps) {
  const surfaceRef = useRef<HTMLDivElement>(null);
  const composerRef = useRef<HTMLDivElement>(null);
  const [composerHeight, setComposerHeight] = useState(CHAT_BAR_SIZE);
  const [composerCovered, setComposerCovered] = useState(false);
  const [stageSize, setStageSize] = useState(() => ({
    width:
      typeof window === "undefined"
        ? CHAT_WIDTH + CHAT_EDGE_INSET * 2
        : window.innerWidth,
    height:
      typeof window === "undefined"
        ? CHAT_HEIGHT_LIMIT * 2
        : window.innerHeight,
  }));
  const reduceMotion = useReducedMotion();
  const initialSize = floatingChatSize(mode, stageSize, composerHeight);
  const surfaceWidth = useMotionValue(initialSize.width);
  const surfaceHeight = useMotionValue(initialSize.height);
  const surfaceRadius = useMotionValue(mode === "icon" ? 24 : 28);
  const composerOpacity = useMotionValue(mode === "icon" ? 0 : 1);
  const detailsOpacity = useMotionValue(mode === "details" ? 1 : 0);
  const iconOpacity = useMotionValue(mode === "icon" ? 1 : 0);
  const animatedComposerHeight = useMotionValue(composerHeight);
  const [modeChange, setModeChange] = useState(() => ({ to: mode, active: false }));
  const lastVisualTarget = useRef({ mode, ...stageSize, composerHeight, reduceMotion });
  if (modeChange.to !== mode) {
    setModeChange({ to: mode, active: true });
  }

  useLayoutEffect(() => {
    const previous = lastVisualTarget.current;
    if (
      previous.mode === mode && previous.width === stageSize.width &&
      previous.height === stageSize.height &&
      previous.composerHeight === composerHeight && previous.reduceMotion === reduceMotion
    ) return;
    lastVisualTarget.current = { mode, ...stageSize, composerHeight, reduceMotion };

    const size = floatingChatSize(mode, stageSize, composerHeight);
    const from = {
      width: surfaceWidth.get(),
      height: surfaceHeight.get(),
      radius: surfaceRadius.get(),
      composerOpacity: composerOpacity.get(),
      detailsOpacity: detailsOpacity.get(),
      iconOpacity: iconOpacity.get(),
      composerHeight: animatedComposerHeight.get(),
    };
    const to = {
      width: size.width,
      height: size.height,
      radius: mode === "icon" ? 24 : 28,
      composerOpacity: mode === "icon" ? 0 : 1,
      detailsOpacity: mode === "details" ? 1 : 0,
      iconOpacity: mode === "icon" ? 1 : 0,
      composerHeight,
    };
    const fromIcon = previous.mode === "icon" && mode !== "icon";
    const toIcon = mode === "icon" && previous.mode !== "icon";
    const clamp = (value: number) => Math.min(1, Math.max(0, value));
    const mix = (start: number, end: number, progress: number) =>
      start + (end - start) * progress;
    const frame = (progress: number) => {
      const geometryProgress = clamp(progress);
      // One clock grows the card in both directions. Reveal its contents only
      // after there is room for them, then reverse that order on collapse.
      const contentProgress = fromIcon
        ? clamp((progress - 0.35) / 0.5)
        : toIcon ? clamp(progress / 0.6) : progress;
      const iconProgress = fromIcon
        ? clamp(progress / 0.5)
        : toIcon ? clamp((progress - 0.45) / 0.45) : progress;
      surfaceWidth.set(mix(from.width, to.width, geometryProgress));
      surfaceHeight.set(mix(from.height, to.height, geometryProgress));
      surfaceRadius.set(mix(from.radius, to.radius, geometryProgress));
      composerOpacity.set(mix(from.composerOpacity, to.composerOpacity, contentProgress));
      detailsOpacity.set(mix(from.detailsOpacity, to.detailsOpacity, contentProgress));
      iconOpacity.set(mix(from.iconOpacity, to.iconOpacity, iconProgress));
      animatedComposerHeight.set(mix(from.composerHeight, to.composerHeight, geometryProgress));
    };
    let cancelled = false;
    const finish = () => {
      if (cancelled) return;
      frame(1);
      setModeChange((current) =>
        current.to === mode && current.active ? { ...current, active: false } : current,
      );
    };
    if (reduceMotion) {
      finish();
      return;
    }
    const transition = previous.mode === mode
      ? { type: "tween" as const, duration: 0.18, ease: [0.22, 1, 0.36, 1] as const }
      : floatingChatTransition(previous.mode, mode, false);
    const animation = animate(0, 1, { ...transition, onUpdate: frame });
    void animation.then(() => {
      finish();
    });
    return () => {
      cancelled = true;
      animation.stop();
    };
  }, [mode, stageSize, composerHeight, reduceMotion, surfaceWidth, surfaceHeight,
    surfaceRadius, composerOpacity, detailsOpacity, iconOpacity, animatedComposerHeight]);

  useLayoutEffect(() => {
    const stage = surfaceRef.current?.parentElement;
    if (!stage) return;
    const measure = () => {
      const rect = stage.getBoundingClientRect();
      const width = rect.width || stage.clientWidth || window.innerWidth;
      const height = rect.height || stage.clientHeight || window.innerHeight;
      setStageSize((current) =>
        current?.width === width && current.height === height
          ? current
          : { width, height },
      );
    };
    measure();
    const observer =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(measure);
    observer?.observe(stage);
    window.addEventListener("resize", measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, []);

  useLayoutEffect(() => {
    const node = composerRef.current;
    if (!node) return;
    const measure = () => {
      const height = Math.max(
        CHAT_BAR_SIZE,
        Math.ceil(node.getBoundingClientRect().height || node.offsetHeight),
      );
      setComposerHeight((current) => current === height ? current : height);
    };
    measure();
    const observer = typeof ResizeObserver === "undefined"
      ? null
      : new ResizeObserver(measure);
    observer?.observe(node);
    return () => observer?.disconnect();
  }, []);

  useLayoutEffect(() => {
    if (mode !== "icon") onComposerHeightChange?.(composerHeight);
  }, [composerHeight, mode, onComposerHeightChange]);

  const fullWidth = floatingChatSize("details", stageSize, composerHeight).width;
  const outlineComposer = mode === "input" && !modeChange.active;

  return (
    <LazyMotion features={domAnimation}>
      <MotionConfig reducedMotion="user">
        <m.div
          ref={surfaceRef}
          data-testid="floating-chat-surface"
          data-floating-chat-surface=""
          data-state={mode}
          role={mode === "details" ? "region" : undefined}
          aria-label={mode === "details" ? "Selected chat" : undefined}
          onClick={mode === "icon" ? onShowDetails : undefined}
          initial={false}
          style={{
            width: surfaceWidth,
            height: surfaceHeight,
            borderRadius: surfaceRadius,
            transformOrigin: "bottom right",
            contain: "layout",
          }}
          className={cn(
            "pointer-events-auto absolute bottom-4 right-4 text-primary-950 transition-[background-color] duration-200 motion-reduce:transition-none dark:text-primary-50",
            (mode === "icon" || modeChange.active) && "overflow-hidden",
            mode === "icon" && "cursor-pointer",
            mode === "input" ? "bg-transparent" : "bg-primary-50 dark:bg-primary-900",
            !outlineComposer && CHAT_BORDER,
          )}
        >
          <m.div
            className="absolute inset-y-0 right-0 flex min-h-0 flex-col"
            aria-hidden={mode !== "details"}
            inert={mode !== "details"}
            style={{
              width: fullWidth,
              opacity: detailsOpacity,
              pointerEvents: mode === "details" ? "auto" : "none",
            }}
          >
            <div className="flex min-h-12 shrink-0 items-center gap-1 border-b border-primary-200/60 px-3.5 dark:border-primary/5">
              <Button
                variant="icon"
                onClick={onMinimize}
                aria-label="Minimize chat"
                tooltip="Minimize chat"
              >
                <Minus className="size-3.5" />
              </Button>
              {titleControl ?? <span className="min-w-0 flex-1 truncate text-s font-medium" title={title}>
                {title}
              </span>}
              {actions}
            </div>
            <m.div
              className="flex min-h-0 flex-1 flex-col"
              style={{ paddingBottom: animatedComposerHeight }}
            >
              {children}
            </m.div>
          </m.div>
          <m.div
            className="absolute bottom-0 right-0"
            aria-hidden={mode === "icon"}
            inert={mode === "icon"}
            style={{
              width: fullWidth,
              borderRadius: surfaceRadius,
              pointerEvents: mode === "icon" ? "none" : "auto",
            }}
          >
            <m.div ref={composerRef} style={{ opacity: composerOpacity }}>
              {beforeComposer}
              <m.div
                data-floating-chat-composer=""
                className={cn(
                  "relative bg-primary-50 dark:bg-primary-900",
                  mode === "details" && "rounded-t-none!",
                  outlineComposer && CHAT_BORDER,
                )}
                style={{ borderRadius: surfaceRadius }}
              >
                <m.div
                  className="pointer-events-none absolute inset-x-0 top-0 h-px bg-primary-200/60 dark:bg-primary/5"
                  style={{ opacity: composerCovered ? 0 : detailsOpacity }}
                />
                <ComposerDockCoverContext.Provider value={setComposerCovered}>
                  {composer}
                </ComposerDockCoverContext.Provider>
              </m.div>
            </m.div>
          </m.div>
          <m.div
            className="absolute bottom-0 right-0 z-30 size-12"
            aria-hidden={mode !== "icon"}
            inert={mode !== "icon"}
            style={{
              opacity: iconOpacity,
              pointerEvents: mode === "icon" ? "auto" : "none",
            }}
            initial={false}
          >
            <Button
              onClick={(event) => {
                event.stopPropagation();
                onShowDetails();
              }}
              aria-label="Show chat"
              tooltipPosition="top-left"
              tooltip={iconTooltip || title}
              tabIndex={mode === "icon" ? 0 : -1}
              className="flex size-full items-center justify-center rounded-full text-primary-800 hover:bg-primary-100 dark:text-primary-100 dark:hover:bg-primary-800"
            >
              {activity ? (
                <AsciiSpinner
                  variant="inherit"
                  kind={activity === "queued" ? "circle" : "square"}
                  className="size-4"
                />
              ) : (
                <Mains className="size-5" />
              )}
            </Button>
          </m.div>
        </m.div>
      </MotionConfig>
    </LazyMotion>
  );
}
