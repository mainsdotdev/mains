import { useCallback, useEffect, useEffectEvent, useRef, useState } from "react";
import type { PlaybookAnnotation, PlaybookGroup, PlaybookStep } from "@mains/contracts/playbooks";
import type { CanvasBounds } from "../lib/canvas-geometry";
import { snapMove, type CanvasMoves, type SnapGuide } from "../lib/canvas-snap";

export function useCanvasSnap(enabled: boolean, items: Map<string, PlaybookStep | PlaybookAnnotation>,
  groups: PlaybookGroup[], visibleBounds: () => (CanvasBounds & { zoom: number }) | undefined,
  commit: (moves: CanvasMoves) => void) {
  const drag = useRef<{ free: boolean; moves?: CanvasMoves } | undefined>(undefined);
  const [guides, setGuides] = useState<SnapGuide[]>();
  const start = (free: boolean) => { drag.current = { free }; };
  const stop = useCallback(() => {
    drag.current = undefined;
    setGuides(undefined);
  }, []);

  const move = (moves: CanvasMoves) => {
    if (!drag.current || !enabled) return commit(moves);
    // Keep React Flow's raw pointer positions so Alt can release a snap without
    // another mousemove, and so the next drag event never accumulates offsets.
    drag.current.moves = moves;
    const view = !drag.current.free && visibleBounds();
    const snap = view ? snapMove(items, groups, moves, view) : undefined;
    setGuides(snap?.guides);
    if (!snap) return commit(moves);
    const aligned: CanvasMoves = new Map();
    for (const [id, point] of moves) {
      if (point) aligned.set(id, { x: point.x + snap.dx, y: point.y + snap.dy });
    }
    commit(aligned);
  };

  const modifier = useEffectEvent((event: KeyboardEvent) => {
    const active = drag.current;
    if (!active || event.key !== "Alt" || active.free === event.altKey) return;
    active.free = event.altKey;
    if (active.moves) move(active.moves);
  });
  useEffect(() => {
    if (!enabled) return;
    window.addEventListener("keydown", modifier);
    window.addEventListener("keyup", modifier);
    window.addEventListener("blur", stop);
    return () => {
      window.removeEventListener("keydown", modifier);
      window.removeEventListener("keyup", modifier);
      window.removeEventListener("blur", stop);
      stop();
    };
  }, [enabled, stop]);

  return { start, stop, move, guides };
}
