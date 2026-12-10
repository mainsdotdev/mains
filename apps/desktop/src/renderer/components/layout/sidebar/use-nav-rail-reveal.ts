import { useEffect, useMemo, useRef, useState, type FocusEvent } from "react";
import { NAV_RAIL_HIDE_DELAY_MS, NAV_RAIL_REVEAL_DELAY_MS } from "@/lib/layout";

/** Keyboard focus reveals the rail; a mouse click leaving focus on a button does not hold it. */
function hasVisibleFocus(element: Element): boolean {
  try {
    return element.matches(":focus-visible");
  } catch {
    return false;
  }
}

interface NavRailRevealOptions {
  enabled: boolean;
  /** Something anchored to the rail but rendered elsewhere (the help menu) is open. */
  keepOpen: boolean;
}

/**
 * Reveal state for the auto-hidden navigation rail. Resting the pointer on the
 * left window edge, or moving keyboard focus into the rail, slides it in. It
 * stays while the pointer is over it, while it holds keyboard focus, and while
 * one of its menus is open — those render in portals, so leaving the rail for
 * the menu must not pull the trigger out from under it. Otherwise it slides
 * away after a short grace period.
 */
export function useNavRailReveal({ enabled, keepOpen }: NavRailRevealOptions) {
  const railRef = useRef<HTMLElement>(null);
  const [revealed, setRevealed] = useState(false);
  const [wasEnabled, setWasEnabled] = useState(enabled);
  if (wasEnabled !== enabled) {
    // Turning the setting off and on again starts hidden.
    setWasEnabled(enabled);
    setRevealed(false);
  }
  const state = useRef({ edge: false, rail: false, focus: false, keepOpen, timer: 0 });

  const controller = useMemo(() => {
    const clearTimer = () => {
      window.clearTimeout(state.current.timer);
      state.current.timer = 0;
    };
    const isHeld = () => {
      const s = state.current;
      return s.edge || s.rail || s.focus || s.keepOpen ||
        !!railRef.current?.querySelector('[aria-expanded="true"]');
    };
    const settle = () => {
      if (isHeld()) return;
      clearTimer();
      state.current.timer = window.setTimeout(() => {
        state.current.timer = 0;
        if (!isHeld()) setRevealed(false);
      }, NAV_RAIL_HIDE_DELAY_MS);
    };
    const reveal = () => {
      clearTimer();
      setRevealed(true);
    };
    return {
      clearTimer,
      settle,
      edgeProps: {
        onPointerEnter: () => {
          state.current.edge = true;
          clearTimer();
          // A pointer crossing the edge on its way into the window must not
          // open the rail, so it has to rest there briefly.
          state.current.timer = window.setTimeout(reveal, NAV_RAIL_REVEAL_DELAY_MS);
        },
        onPointerLeave: () => {
          state.current.edge = false;
          clearTimer();
          settle();
        },
      },
      railProps: {
        onPointerEnter: () => {
          state.current.rail = true;
          clearTimer();
        },
        onPointerLeave: () => {
          state.current.rail = false;
          settle();
        },
        onFocus: (event: FocusEvent<HTMLElement>) => {
          if (!hasVisibleFocus(event.target)) return;
          state.current.focus = true;
          reveal();
        },
        onBlur: (event: FocusEvent<HTMLElement>) => {
          if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
          state.current.focus = false;
          settle();
        },
      },
    };
  }, []);

  useEffect(() => {
    state.current.keepOpen = keepOpen;
    if (!keepOpen) controller.settle();
  }, [keepOpen, controller]);

  // Menus inside the rail announce themselves through `aria-expanded`; closing
  // one away from the rail lets it slide away again.
  useEffect(() => {
    const rail = railRef.current;
    if (!enabled || !revealed || !rail) return;
    const observer = new MutationObserver(() => controller.settle());
    observer.observe(rail, { subtree: true, attributes: true, attributeFilter: ["aria-expanded"] });
    return () => observer.disconnect();
  }, [enabled, revealed, controller]);

  useEffect(() => {
    // The edge and rail handlers detach while disabled, so forget what they saw.
    Object.assign(state.current, { edge: false, rail: false, focus: false });
    return controller.clearTimer;
  }, [enabled, controller]);

  return {
    railRef,
    revealed: enabled && revealed,
    edgeProps: controller.edgeProps,
    railProps: enabled ? controller.railProps : undefined,
  };
}
