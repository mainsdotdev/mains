import { useEffect, useMemo, useRef, type PointerEvent } from "react";
import { NodeToolbar, Position, useReactFlow, useViewportStore, ViewportPortal, type Node, type NodeProps } from "@xyflow/react";
import { PLAYBOOK_MAX_ANNOTATIONS, type PlaybookAnnotation, type PlaybookDrawing } from "@mains/contracts/playbooks";
import { Button } from "@/components/ui";
import { Trash } from "@/components/ui/icons";
import { appendPoint, newDrawing, strokePath, type DrawingTools, type StrokePoint } from "../lib/drawing";
import { CanvasLockButton, LockBadge, type LockAction } from "./canvas-lock";

export type DrawingNode = Node<LockAction & {
  item: PlaybookDrawing;
  editable: boolean;
  onRemove(): void;
}, "drawing">;

export function DrawingCard({ data: { item, editable, onRemove, locked, onToggleLock }, selected, dragging }: NodeProps<DrawingNode>) {
  const d = useMemo(() => strokePath(item.points, item.brush, item.size), [item.points, item.brush, item.size]);
  const above = useViewportStore(state => state.transform[1] + item.y * state.transform[2] > 128);
  return <>
    <svg className="playbook-ink" data-brush={item.brush} data-color={item.color} aria-hidden>
      {/* Only the line catches clicks. Cards inside a hand-drawn circle remain usable. */}
      <path d={d} data-drawing-id={item.id} stroke="transparent" strokeWidth={10} vectorEffect="non-scaling-stroke" />
    </svg>
    {locked && <LockBadge className="absolute -top-5 right-0" />}
    {selected && editable && !dragging && <NodeToolbar isVisible position={above ? Position.Top : Position.Bottom} offset={10}>
      <div className="playbook-annotation-tools nodrag nopan">
        <CanvasLockButton name="drawing" locked={locked} onToggleLock={onToggleLock} />
        {!locked && <Button aria-label="Delete drawing" tooltip="Delete drawing" onClick={onRemove}><Trash className="size-4" aria-hidden /></Button>}
      </div>
    </NodeToolbar>}
  </>;
}

type Gesture = {
  pointerId: number;
  points: StrokePoint[];
  erased: Set<string>;
  lastX: number;
  lastY: number;
};

// Sample along the sweep, using the actual SVG hit areas at the current zoom.
function erase(gesture: Gesture, event: PointerEvent) {
  const dx = event.clientX - gesture.lastX;
  const dy = event.clientY - gesture.lastY;
  const count = Math.max(1, Math.ceil(Math.hypot(dx, dy) / 5));
  for (let i = 1; i <= count; i++) {
    const targets = document.elementsFromPoint(gesture.lastX + dx * i / count, gesture.lastY + dy * i / count);
    for (const el of targets) {
      const id = el.getAttribute("data-drawing-id");
      if (id) gesture.erased.add(id);
    }
  }
  gesture.lastX = event.clientX;
  gesture.lastY = event.clientY;
}

interface Props {
  tools: DrawingTools;
  annotations: PlaybookAnnotation[];
  locked: ReadonlySet<string>;
  onChange(items: PlaybookAnnotation[]): void;
}

export function DrawingLayer({ tools, annotations, locked, onChange }: Props) {
  const { tool } = tools;
  const { screenToFlowPosition, getZoom } = useReactFlow();
  const gesture = useRef<Gesture | null>(null);
  const preview = useRef<SVGPathElement>(null);
  const frame = useRef<number | null>(null);
  const full = annotations.length >= PLAYBOOK_MAX_ANNOTATIONS;
  useEffect(() => () => {
    if (frame.current !== null) cancelAnimationFrame(frame.current);
  }, []);

  const reset = () => {
    gesture.current = null;
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    frame.current = null;
    preview.current?.removeAttribute("d");
  };
  const sample = (event: PointerEvent<HTMLDivElement>) => {
    const current = gesture.current;
    if (!current || current.pointerId !== event.pointerId) return;
    if (tool === "eraser") {
      const before = current.erased.size;
      erase(current, event);
      if (before !== current.erased.size) {
        onChange(annotations.filter(item => item.kind !== "drawing" || locked.has(item.id) || !current.erased.has(item.id)));
      }
      return;
    }
    const zoom = getZoom();
    const events = event.nativeEvent.getCoalescedEvents?.();
    for (const input of events?.length ? events : [event.nativeEvent]) {
      const { x, y } = screenToFlowPosition({ x: input.clientX, y: input.clientY });
      const point: StrokePoint = input.pointerType === "pen" ? [x, y, input.pressure] : [x, y];
      appendPoint(current.points, point, zoom);
    }
    // Redraw only this path while moving. Commit the finished stroke to the draft once.
    if (frame.current === null) frame.current = requestAnimationFrame(() => {
      preview.current?.setAttribute("d", strokePath(current.points, tool, tools[tool].size));
      frame.current = null;
    });
  };
  return <>
    {tool !== "eraser" && <ViewportPortal>
      <svg className="playbook-ink playbook-ink-preview" data-brush={tool} data-color={tools[tool].color} aria-hidden>
        <path ref={preview} />
      </svg>
    </ViewportPortal>}
    <div className="playbook-drawing-layer nopan nodrag" data-tool={tool}
      onPointerDown={event => {
        if (event.button !== 0 || gesture.current || (full && tool !== "eraser")) return;
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        gesture.current = { pointerId: event.pointerId, points: [], erased: new Set(), lastX: event.clientX, lastY: event.clientY };
        sample(event);
      }}
      onPointerMove={sample}
      onPointerUp={event => {
        const current = gesture.current;
        if (current?.pointerId !== event.pointerId) return;
        sample(event);
        if (tool !== "eraser" && !full) onChange([...annotations, newDrawing(current.points, tool, tools[tool])]);
        reset();
      }}
      onLostPointerCapture={event => { if (gesture.current?.pointerId === event.pointerId) reset(); }}
      onPointerCancel={event => { if (gesture.current?.pointerId === event.pointerId) reset(); }}
    />
  </>;
}
