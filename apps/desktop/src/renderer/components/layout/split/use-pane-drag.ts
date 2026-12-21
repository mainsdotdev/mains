import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from "react";
import { GAP, movePane, type Entry } from "./layout";
import type { SplitController } from "./use-split-layout";

interface Drag {
  key: string;
  pointer: number;
  pane: HTMLElement;
  x: number;
  y: number;
  target?: string;
}

export function usePaneDrag(visible: Entry[], widths: number[], setLayout: SplitController["setLayout"], ownerKey: string) {
  const drag = useRef<Drag | null>(null);
  const [moving, setMoving] = useState<{ key: string; target: string }>();

  // Keep the released pane above its neighbours while it lands. The browser
  // overlay also stays in place until the real CSS transitions finish.
  const [landing, setLanding] = useState<Drag>();
  const [previousOwner, setPreviousOwner] = useState(ownerKey);
  if (previousOwner !== ownerKey) {
    setPreviousOwner(ownerKey);
    setMoving(undefined);
    setLanding(undefined);
  }
  useLayoutEffect(() => { drag.current = null; }, [ownerKey]);
  useLayoutEffect(() => {
    if (!landing) return;
    const animations = landing.pane.getAnimations?.() ?? [];
    let current = true;
    void Promise.allSettled(animations.map(animation => animation.finished)).then(() => {
      if (current) setLanding(undefined);
    });
    return () => { current = false; };
  }, [landing]);

  function finish() {
    if (drag.current?.target) setLanding(drag.current);
    drag.current = null;
    setMoving(undefined);
  }

  useEffect(() => {
    if (!moving) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        finish();
      }
    };
    window.addEventListener("keydown", escape, true);
    window.addEventListener("blur", finish);
    return () => {
      window.removeEventListener("keydown", escape, true);
      window.removeEventListener("blur", finish);
    };
  }, [moving]);

  // Hit-test the fixed slots, never the moving panels. Sliding a neighbour
  // under the pointer must not swap it back on the next pointer event.
  function targetAt(pane: HTMLElement, x: number) {
    // Preview surfaces can be nested inside display:contents resource hosts.
    const stage = pane.closest(".split-stage")!;
    let edge = stage.getBoundingClientRect().left - GAP / 2;
    const index = widths.findIndex(size => {
      edge += size + GAP;
      return x < edge;
    });
    return (visible[index] ?? visible[visible.length - 1]).key;
  }

  function handlers(key: string) {
    return {
      onPointerDown(event: PointerEvent<HTMLButtonElement>) {
        if (event.button !== 0 || drag.current) return;
        const pane = event.currentTarget.closest<HTMLElement>("[data-split-pane]");
        if (!pane) return;
        const { clientX: x, clientY: y, pointerId: pointer } = event;
        const rect = pane.getBoundingClientRect();
        pane.style.transformOrigin = `${x - rect.left}px ${y - rect.top}px`;
        event.currentTarget.setPointerCapture(pointer);
        setLanding(undefined);
        drag.current = { key, pointer, pane, x, y };
      },
      onPointerMove(event: PointerEvent<HTMLButtonElement>) {
        const current = drag.current;
        if (!current || current.pointer !== event.pointerId || current.key !== key) return;
        const dx = event.clientX - current.x;
        const dy = event.clientY - current.y;
        if (!current.target && Math.hypot(dx, dy) < 4) return;
        // Follow the pointer without re-rendering editors at pointer frequency.
        current.pane.style.setProperty("--drag-x", dx + "px");
        current.pane.style.setProperty("--drag-y", dy + "px");
        const target = targetAt(current.pane, event.clientX);
        if (target !== current.target) {
          current.target = target;
          setMoving({ key, target });
        }
      },
      onPointerUp(event: PointerEvent<HTMLButtonElement>) {
        const current = drag.current;
        if (!current || current.pointer !== event.pointerId || current.key !== key) return;
        if (current.target) {
          const target = targetAt(current.pane, event.clientX);
          setLayout(layout => movePane(layout, key, target));
        }
        finish();
      },
      onPointerCancel: finish,
      onLostPointerCapture: finish,
    };
  }
  return { moving, landing: landing?.key, handlers };
}
