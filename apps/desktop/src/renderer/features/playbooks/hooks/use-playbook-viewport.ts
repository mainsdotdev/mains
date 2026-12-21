import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { getViewportForBounds, type Node, type ReactFlowInstance, type Viewport } from "@xyflow/react";
import type { PlaybookCamera } from "@/lib/redux/slices/playbooksSlice";

export const minZoom = 0.1;
export const maxZoom = 1.8;
export type CanvasAddition = { ids: string[]; atPointer?: boolean };

// The board always fills the surface. Only the camera accounts for floating controls.
function insets(board: HTMLElement) {
  const dock = board.querySelector<HTMLElement>(".playbook-dock");
  const panel = board.querySelector<HTMLElement>(".playbook-history-panel");
  const controls = board.querySelector<HTMLElement>(".playbook-top-controls");
  const space = { top: 20, right: 20, bottom: 20, left: 20 };
  // Fit cards past the pinned rail only where it overlaps this canvas.
  const rail = board.ownerDocument.querySelector("[data-pinned-nav-rail]");
  if (rail) space.left += Math.max(0, rail.getBoundingClientRect().right - board.getBoundingClientRect().left);
  if (dock) space.bottom = board.clientHeight - dock.offsetTop + 14;
  if (panel) {
    if (panel.offsetLeft > 20) space.right = board.clientWidth - panel.offsetLeft + 16;
    else space.bottom = board.clientHeight - panel.offsetTop + 12;
  }
  if (controls) space.top = Math.max(space.top, controls.offsetTop + controls.offsetHeight + 12);
  return space;
}

function reveal(start: number, size: number, min: number, max: number) {
  return Math.max(min - start, Math.min(0, max - start - size));
}

function sameView(a: Viewport, b: Viewport) {
  return Math.abs(a.x - b.x) < 1 && Math.abs(a.y - b.y) < 1 && a.zoom === b.zoom;
}

export function usePlaybookViewport<T extends Node>(structure: string, selected?: string,
  camera?: PlaybookCamera, onLeave?: (camera: PlaybookCamera) => void, addition?: CanvasAddition) {
  const board = useRef<HTMLDivElement>(null);
  const flow = useRef<ReactFlowInstance<T> | null>(null);
  const shift = useRef<{ before: Viewport; after: Viewport } | null>(null);
  const [initial] = useState(camera);
  const lastAddition = useRef(addition);
  const layout = useRef<Pick<PlaybookCamera, "width" | "height" | "structure"> | null>(null);

  const focusStep = useCallback((id?: string, framed?: Viewport) => {
    const el = board.current;
    const instance = flow.current;
    if (!el || !instance) return;
    const current = instance.getViewport();
    // Keep a manual zoom or pan made after a card was brought into view.
    const restore = shift.current && sameView(current, shift.current.after) ? shift.current.before : current;
    const before = framed ?? restore;
    shift.current = null;
    if (!id || !instance.getNode(id)) {
      if (before !== current) void instance.setViewport(before);
      return;
    }
    const node = instance.getNodesBounds([id]);
    const space = insets(el);
    const { left, right, top, bottom } = space;
    const { x, y, zoom } = framed ?? current;
    // On small screens even one card may be larger than the remaining space.
    const width = el.clientWidth - left - right;
    const height = el.clientHeight - top - bottom;
    const dx = reveal(x + node.x * zoom, node.width * zoom, left, el.clientWidth - right);
    const dy = reveal(y + node.y * zoom, node.height * zoom, top, el.clientHeight - bottom);
    const after = node.width * zoom > width || node.height * zoom > height
      ? getViewportForBounds(node, el.clientWidth, el.clientHeight, minZoom, zoom, space)
      : { x: x + dx, y: y + dy, zoom };
    if (!sameView(before, after)) shift.current = { before, after };
    if (!sameView(current, after)) void instance.setViewport(after);
  }, []);

  const fit = useCallback((auto = false) => {
    const el = board.current;
    const instance = flow.current;
    if (!el || !instance) return;
    const nodes = instance.getNodes();
    if (!nodes.length) return;
    const focus = auto && el.dataset.history !== "true" ? nodes.find(node => node.selected) : undefined;
    const viewport = getViewportForBounds(instance.getNodesBounds(nodes), el.clientWidth, el.clientHeight,
      minZoom, 1, insets(el));
    focusStep(focus?.id, viewport);
  }, [focusStep]);
  const reframe = useCallback(() => {
    const el = board.current;
    const instance = flow.current;
    if (!el || !instance || !el.clientWidth || !el.clientHeight) return;
    const width = el.clientWidth;
    const height = el.clientHeight;
    const previous = layout.current ?? initial;
    const sameLayout = previous?.width === width && previous.height === height && previous.structure === structure;
    // A paste at the pointer is already in view. Keep the canvas still under the cursor.
    if (addition && addition !== lastAddition.current && addition.ids.every(id => instance.getNode(id))) {
      shift.current = null;
      // Enter and arrow keys act on the focused node. Don't leave focus on the original.
      const node = el.querySelector<HTMLElement>(".react-flow__node.selected");
      if (node?.dataset.id && addition.ids.includes(node.dataset.id) && !node.contains(document.activeElement)) {
        node.focus({ preventScroll: true });
      }
      if (!addition.atPointer) {
        const viewport = getViewportForBounds(instance.getNodesBounds(addition.ids), width, height,
          minZoom, instance.getViewport().zoom, insets(el));
        const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
        void instance.setViewport(viewport, { duration: reduced ? 0 : 240, interpolate: "linear" });
      }
    } else if (sameLayout && !layout.current && initial) {
      shift.current = initial.shift;
      void instance.setViewport(initial.viewport);
    } else if (!sameLayout) {
      fit(true);
    }
    lastAddition.current = addition;
    layout.current = { width, height, structure };
  }, [addition, fit, initial, structure]);
  const onInit = useCallback((instance: ReactFlowInstance<T>) => {
    flow.current = instance;
    reframe();
  }, [reframe]);

  // Capture once on leaving the draft, without dispatching on every pan or zoom.
  useLayoutEffect(() => () => {
    if (flow.current && layout.current) {
      onLeave?.({ ...layout.current, viewport: flow.current.getViewport(), shift: shift.current });
    }
  }, [onLeave]);

  useEffect(() => {
    let frame = requestAnimationFrame(reframe);
    const resize = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(reframe);
    });
    if (board.current) resize.observe(board.current);
    return () => {
      resize.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [reframe]);

  useLayoutEffect(() => {
    if (addition === lastAddition.current) focusStep(selected);
  }, [addition, focusStep, selected]);

  const visibleBounds = () => {
    if (!flow.current || !layout.current) return;
    const { x, y, zoom } = flow.current.getViewport();
    const { width, height } = layout.current;
    return { zoom, left: -x / zoom, top: -y / zoom, right: (width - x) / zoom, bottom: (height - y) / zoom };
  };

  return { board, onInit, fit: () => fit(), visibleBounds, screenToFlow: (x: number, y: number) => flow.current?.screenToFlowPosition({ x, y }) };
}
