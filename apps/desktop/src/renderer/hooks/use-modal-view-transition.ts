import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { usePrefersReducedMotion } from "./use-prefers-reduced-motion";
import { useSuppressBrowserView } from "./use-suppress-browser-view";

interface ModalViewTransitionOptions {
  canOpen?: boolean;
  onOpenChange?: (open: boolean, transitioning: boolean) => void;
  onTransitionEnd?: () => void;
}

/** Moves a compact surface into a Modal once Electron has prepared the browser frame. */
export function useModalViewTransition({
  canOpen = true,
  onOpenChange,
  onTransitionEnd,
}: ModalViewTransitionOptions = {}) {
  const [phase, setPhase] = useState<"closed" | "preparing" | "open" | "closing">("closed");
  const browserReady = useSuppressBrowserView(phase !== "closed", true);
  const reducedMotion = usePrefersReducedMotion();
  const animate = !reducedMotion && typeof document.startViewTransition === "function";
  const transitionRef = useRef<ViewTransition | null>(null);
  const mounted = useRef(false);

  const cancelTransition = useCallback(() => {
    const transition = transitionRef.current;
    transitionRef.current = null;
    transition?.skipTransition();
  }, []);

  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      cancelTransition();
    };
  }, [cancelTransition]);

  const move = useCallback((open: boolean, onCommit?: () => void) => {
    if (!mounted.current) return;
    cancelTransition();
    const update = (transitioning: boolean) => {
      onCommit?.();
      setPhase(open ? "open" : transitioning ? "closing" : "closed");
      onOpenChange?.(open, transitioning);
    };
    if (!animate) {
      update(false);
      return;
    }

    const transition = document.startViewTransition(() => {
      if (transitionRef.current === transition) flushSync(() => update(true));
    });
    transitionRef.current = transition;
    const finish = () => {
      if (transitionRef.current !== transition) return;
      transitionRef.current = null;
      if (!open) setPhase("closed");
      onTransitionEnd?.();
    };
    void transition.finished.then(finish, finish);
  }, [animate, cancelTransition, onOpenChange, onTransitionEnd]);

  useLayoutEffect(() => {
    if (canOpen && phase === "preparing" && browserReady && !transitionRef.current) {
      // The modal must be available in the same commit as the destination snapshot.
      move(true);
    }
  }, [canOpen, phase, browserReady, move]);

  const dismiss = useCallback(() => {
    cancelTransition();
    setPhase("closed");
  }, [cancelTransition]);

  const expand = () => {
    if (!canOpen) return;
    if (phase === "closed") setPhase("preparing");
    else if (phase === "closing") move(true);
  };
  const motion = animate || reducedMotion ? "none" : "command";

  return {
    phase,
    expand,
    collapse: (onCommit?: () => void) => move(false, onCommit),
    dismiss,
    modalProps: { isOpen: phase === "open" && canOpen, motion, suppressBrowserView: false } as const,
  };
}
