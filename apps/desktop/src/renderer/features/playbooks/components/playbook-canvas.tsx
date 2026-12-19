import { PaneFocusContext } from "@/hooks/pane-context";
import { useContext, useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal, flushSync } from "react-dom";
import { Background, BaseEdge, getBezierPath, MarkerType, ReactFlow, SelectionMode, useViewportStore, type DimensionChange, type Edge, type EdgeProps } from "@xyflow/react";
import type { FileSelection } from "../lib/files";
import type { EditGroup } from "../lib/draft-edits";
import type { CanvasPoint } from "../lib/canvas-copy";
import { PLAYBOOK_MAX_ANNOTATIONS, type PlaybookAnnotation, type PlaybookGroup, type PlaybookStatus, type PlaybookStep } from "@mains/contracts/playbooks";
import type { Assistant } from "@mains/contracts/assistants";
import { Button } from "@/components/ui";
import { Close, Playbooks } from "@/components/ui/icons";
import { cn } from "@/lib/cn";
import type { PlaybookCamera, PlaybookTab } from "@/lib/redux/slices/playbooksSlice";
import { maxZoom, minZoom, usePlaybookViewport, type CanvasAddition } from "../hooks/use-playbook-viewport";
import { useCanvasSnap } from "../hooks/use-canvas-snap";
import type { CanvasMoves, SnapGuide } from "../lib/canvas-snap";
import { variableLabel } from "../lib/variables";
import { canConnect, connect, describeStep, cardHeight, portLabel, stepHeight, stepTitle, stepWidth, type NewStepKind } from "../lib/steps";
import { EditorToolbarHost } from "@/components/layout/split/editor-toolbar-host";
import { DrawingPalette, PlaybookEditHistory, SelectionTools, PlaybookTools, PlaybookViewTools } from "./playbook-tools";
import { PlaybookRunControls } from "./playbook-run-controls";
import { StepCard, type Card, type CardEditor } from "./step-card";
import { AnnotationCard, AnnotationPreview, type AnnotationNode } from "./annotation-card";
import { DrawingCard, DrawingLayer, type DrawingNode } from "./drawing-layer";
import { CanvasMenu, type MenuTarget } from "./canvas-menu";
import { GroupFrame, groupFrame, type GroupNode } from "./group-frame";
import { selectionAlignment } from "../lib/canvas-alignment";
import { toggleLocks, type CanvasLocks } from "../lib/canvas-locks";
import { expandSelection, groupAction, indexGroups, moveGroupMembers } from "../lib/canvas-groups";
import { defaultDrawingTools } from "../lib/drawing";
import { annotationTools, newAnnotation } from "../lib/annotations";
import "@xyflow/react/base.css";
import "./playbook-canvas.css";

type CanvasNode = Card | AnnotationNode | DrawingNode | GroupNode;
type CanvasPatch = { steps?: PlaybookStep[]; annotations?: PlaybookAnnotation[]; groups?: PlaybookGroup[]; lockedIds?: string[] };
const types = { playbook: StepCard, annotation: AnnotationCard, drawing: DrawingCard, frame: GroupFrame };
const edgeTypes = { playbook: EditableEdge };
const fitOptions = { padding: { top: 20, bottom: 80, x: 20 }, maxZoom: 1 };
const marker = { type: MarkerType.ArrowClosed, width: 16, height: 16, color: "var(--playbook-edge)" };

function shiftTarget(event: { shiftKey: boolean; target: EventTarget }) {
  const target = event.target;
  if (!event.shiftKey || !(target instanceof Element)) return;
  if (target === document.activeElement && target.matches("input, textarea, [contenteditable]")) return;
  return target.closest<HTMLElement>(".react-flow__node");
}

function SnapGuides({ guides }: { guides: SnapGuide[] }) {
  const [x, y, zoom] = useViewportStore(state => state.transform);
  return <svg aria-hidden className="playbook-snap-guides pointer-events-none absolute inset-0 z-5 size-full text-accent/80"
    fill="none" stroke="currentColor" strokeWidth={0.75}>
    {guides.map(({ axis, at, start, end }) => {
      const vertical = axis === "x";
      const pixel = (origin: number, value: number) => Math.floor(origin + value * zoom) + 0.5;
      const line = pixel(vertical ? x : y, at);
      const from = pixel(vertical ? y : x, start) - 8;
      const to = pixel(vertical ? y : x, end) + 8;
      return <path key={axis} d={vertical
        ? `M${line} ${from}V${to} M${line - 3} ${from}h6 M${line - 3} ${to}h6`
        : `M${from} ${line}H${to} M${from} ${line - 3}v6 M${to} ${line - 3}v6`} />;
    })}
  </svg>;
}

function EditableEdge(props: EdgeProps<Edge<{ label: string; disconnect(): void }>>) {
  const [path, x, y] = getBezierPath(props);
  const zoom = useViewportStore(state => state.transform[2]);
  const clip = useId();
  const center = `translate(${x} ${y}) scale(${1 / zoom})`;
  const span = Math.hypot(props.targetX - props.sourceX, props.targetY - props.sourceY) * zoom + 32;
  const { data } = props;
  // Leave a transparent gap behind the icon without interrupting the edge's hit area.
  return <g className="playbook-link">
    <clipPath id={clip}>
      <path transform={center} clipRule="evenodd"
        d={`M-${span} -${span} H${span} V${span} H-${span} Z M-10 -10 H10 V10 H-10 Z`} />
    </clipPath>
    <BaseEdge path={path} markerEnd={props.markerEnd} clipPath={`url(#${clip})`} />
    {data && <foreignObject className="playbook-disconnect" x={-13} y={-13} width={26} height={26} transform={center}>
      <Button className="nodrag nopan grid size-full place-items-center" aria-label={`Disconnect ${data.label}`}
        onClick={event => { event.stopPropagation(); data.disconnect(); }}>
        <Close className="size-5" aria-hidden />
      </Button>
    </foreignObject>}
  </g>;
}

interface Props {
  tab?: PlaybookTab;
  onTabChange(patch: Pick<PlaybookTab, "pan" | "camera" | "selectedIds">): void;
  steps: PlaybookStep[];
  annotations: PlaybookAnnotation[];
  groups: PlaybookGroup[];
  locks: CanvasLocks;
  onUndo?: () => void;
  onRedo?: () => void;
  onCopy(ids: string[]): void;
  onPaste?(point?: CanvasPoint): void;
  onDuplicate(ids: string[]): void;
  mates: Assistant[];
  cardEditor?: CardEditor;
  retryOutput?(id: string): void;
  stepExpanded: boolean;
  routes: Map<string, string | undefined>;
  statuses: Map<string, PlaybookStatus>;
  selectedIds: string[];
  selectionCopied: boolean;
  addition?: CanvasAddition;
  history: boolean;
  busy: boolean;
  showGrid: boolean;
  titleBar: ReactNode;
  controls: ReactNode;
  notice: ReactNode;
  children?: ReactNode;
  onSelect(ids: string[]): void;
  onDismiss(): void;
  onAdd(kind: NewStepKind): void;
  onFiles(selection: FileSelection): void;
  onChange(patch: CanvasPatch, group?: EditGroup): void;
  onArrange(): void;
  onRemove(ids: string[]): void;
}

export function PlaybookCanvas({ tab, onTabChange, steps, mates, cardEditor, retryOutput, stepExpanded, statuses, routes, selectedIds, addition, history, busy, showGrid, titleBar, controls, notice, children,
  annotations, groups, locks, onUndo, onRedo, selectionCopied, onCopy, onPaste, onDuplicate, onSelect, onDismiss, onAdd, onFiles, onChange, onArrange, onRemove }: Props) {
  // React Flow emits a stream of position/dimension events for one drag.
  const gesture = useRef<symbol | undefined>(undefined);
  const [placing, setPlacing] = useState<PlaybookAnnotation["kind"]>();
  const [drawingTools, setDrawingTools] = useState(defaultDrawingTools);
  const drawing = placing === "drawing";
  const [editing, setEditing] = useState<string>();
  const [menu, setMenu] = useState<MenuTarget>();
  const addedIds = addition?.ids;
  const multiple = selectedIds.length > 1;
  const [boxSelecting, setBoxSelecting] = useState(false);
  const preview = useRef<HTMLDivElement>(null);
  const pan = !history && !!tab?.pan;
  const setPan = useCallback((value: boolean) => {
    setPlacing(undefined);
    setEditing(undefined);
    onTabChange({ pan: value });
  }, [onTabChange]);
  const chooseTool = useCallback((kind: PlaybookAnnotation["kind"]) => {
    if (kind !== "drawing" && annotations.length >= PLAYBOOK_MAX_ANNOTATIONS) return;
    onTabChange({ pan: false, selectedIds: [] });
    setEditing(undefined);
    setPlacing(current => current === kind ? undefined : kind);
  }, [annotations.length, onTabChange]);
  const rememberCamera = useCallback((camera: PlaybookCamera) => onTabChange({ camera }), [onTabChange]);
  const editable = !history && !busy && !pan;
  const selectMode = editable && !placing;
  const groupIndex = useMemo(() => indexGroups(groups), [groups]);
  const { locked, protectedIds } = locks;
  const movable = selectedIds.filter(id => !locked.has(id));
  const toggleLock = useCallback((ids: string[]) => {
    setEditing(undefined);
    onChange({ lockedIds: toggleLocks(locked, expandSelection(groupIndex, ids)) }, Symbol());
  }, [groupIndex, locked, onChange]);
  const selectionLock = {
    locked: !movable.length, canRemove: selectedIds.some(id => !protectedIds.has(id)),
    onToggleLock: () => toggleLock(selectedIds),
  };
  const grouping = selectMode && !boxSelecting && movable.length === selectedIds.length
    ? groupAction(groups, selectedIds, next => onChange({ groups: next })) : undefined;
  const annotationEditable = editable && !multiple && !boxSelecting;
  const camera = history ? undefined : tab?.camera;
  // On a blank board React Flow would defer the initial fit until the first pen stroke.
  const [fitOnLoad] = useState(() => !camera && !!(steps.length || annotations.length));
  const { board, onInit, fit, screenToFlow, visibleBounds } = usePlaybookViewport<CanvasNode>(steps.map(step => step.id).join("."), !boxSelecting && !multiple ? selectedIds[0] : undefined,
    camera, history ? undefined : rememberCamera, addition);
  const place = useCallback((x: number, y: number) => {
    if (!placing || placing === "drawing" || !editable || annotations.length >= PLAYBOOK_MAX_ANNOTATIONS) return;
    const item = newAnnotation(placing, screenToFlow(x, y) ?? { x, y });
    onChange({ annotations: [...annotations, item] });
    setPlacing(undefined);
    setEditing(item.id);
    onSelect([item.id]);
  }, [annotations, editable, onChange, onSelect, placing, screenToFlow]);
  const removeItems = useCallback((ids: string[]) => {
    setEditing(undefined);
    onRemove(ids);
  }, [onRemove]);
  const toggle = (id: string) => {
    const members = groupIndex.get(id)?.itemIds ?? [id];
    const rest = selectedIds.filter(other => !members.includes(other));
    onSelect(members.every(member => selectedIds.includes(member)) ? rest : [...rest, ...members]);
  };
  const items = new Map([...steps, ...annotations].map(item => [item.id, item]));
  // A move can affect cards and annotations together. Commit both in one history entry.
  const commitMove = (moves: CanvasMoves, group?: EditGroup, sizes: DimensionChange[] = []) => {
    const patch: CanvasPatch = {};
    if (sizes.length || annotations.some(item => moves.has(item.id))) {
      patch.annotations = annotations.map(item => {
        const point = moves.get(item.id);
        const size = sizes.find(change => change.id === item.id)?.dimensions;
        return !point && !size ? item : { ...item,
          ...(point && { x: Math.round(point.x), y: Math.round(point.y) }),
          ...(size && { width: Math.round(size.width), height: Math.round(size.height) }),
        };
      });
    }
    if (steps.some(step => moves.has(step.id))) {
      patch.steps = steps.map(step => {
        const point = moves.get(step.id);
        return point ? { ...step, x: Math.round(point.x), y: Math.round(point.y) } : step;
      });
    }
    // Publish the controlled dimensions before React Flow's ResizeObserver measures this frame.
    if (sizes.length) flushSync(() => onChange(patch, group));
    else onChange(patch, group);
  };
  const alignment = selectMode && !boxSelecting
    ? selectionAlignment(items, groups, movable, moves => commitMove(moves, Symbol())) : undefined;
  const snap = useCanvasSnap(selectMode && !stepExpanded, items, groups, visibleBounds, moves => commitMove(moves, gesture.current));
  const frames = groups.map(group => groupFrame(group, items, group.itemIds.every(id => selectedIds.includes(id)), selectMode,
    group.itemIds.some(id => locked.has(id)),
    name => onChange({ groups: groups.map(item => item === group ? { ...item, name } : item) })));
  const notes = annotations.map((item): AnnotationNode | DrawingNode => {
    const pinned = locked.has(item.id);
    const base = {
      id: item.id, position: { x: item.x, y: item.y }, width: item.width, height: item.height,
      measured: { width: item.width, height: item.height }, connectable: false, selected: selectedIds.includes(item.id),
      draggable: editable && !pinned,
    };
    const actions = { editable: annotationEditable, locked: pinned, onToggleLock: () => toggleLock([item.id]),
      onRemove: () => removeItems([item.id]) };
    if (item.kind === "drawing") return {
      ...base, type: "drawing", zIndex: 1, style: { pointerEvents: "none" },
      ariaLabel: item.brush === "pen" ? "Pen drawing" : "Highlighter drawing",
      data: { item, ...actions },
    };
    return {
      ...base, type: "annotation", ariaLabel: annotationTools[item.kind].label + " · " + item.text.slice(0, 100),
      data: { item, ...actions, editing: editing === item.id,
        onEdit: edit => {
          if (edit) onSelect([item.id]);
          setEditing(edit ? item.id : undefined);
        },
        onChange: (next, group) => onChange({ annotations: annotations.map(note => note.id === item.id ? next : note) }, group),
      },
    };
  });
  const nodes = useMemo<Card[]>(() => steps.map(step => {
    const mate = step.kind === "mate" ? mates.find(item => item.id === step.assistantId) : undefined;
    const label = mate?.name ?? (step.kind === "mate" && step.assistantId ? "Unavailable Mate" : stepTitle(step, steps));
    const height = cardHeight(step, !!cardEditor);
    const description = variableLabel(describeStep(step), step, steps, mates);
    return {
      id: step.id, type: "playbook", position: { x: step.x, y: step.y }, width: stepWidth, height,
      // The cards have fixed dimensions. Keep existing handle measurements
      // when an upload or autosave replaces the controlled nodes.
      measured: { width: stepWidth, height },
      // Grow equally above and below the connection points so links stay level.
      origin: [0, (height - stepHeight) / (2 * height)],
      draggable: editable && !locked.has(step.id), selected: selectedIds.includes(step.id),
      data: { step, steps, mate, label, description, retryOutput: busy ? undefined : retryOutput, editor: cardEditor,
        status: statuses.get(step.id), locked: locked.has(step.id), onToggleLock: () => toggleLock([step.id]) },
      className: history && statuses.has(step.id) ? "cursor-pointer" : cn(
        addedIds?.includes(step.id) && "playbook-added", groupIndex.has(step.id) && "playbook-group-member",
      ),
      ariaLabel: label + " · " + description.slice(0, 100),
    };
  }), [steps, mates, cardEditor, statuses, selectedIds, addedIds, history, busy, retryOutput, groupIndex, editable, locked, toggleLock]);
  const canvasNodes = [...frames, ...nodes, ...notes];
  const edges = useMemo<Edge[]>(() => nodes.flatMap(({ data: { step, label } }) => step.links.map(({ port, to }) => {
    const used = routes.has(step.id) && (!routes.get(step.id) || routes.get(step.id) === port) &&
      statuses.has(to) && statuses.get(to) !== "skipped" && statuses.get(step.id) !== "skipped";
    const target = nodes.find(node => node.id === to)?.data;
    const name = `${label} · ${portLabel(step, port)} → ${target?.step.kind === "output" ? target.description : target?.label ?? "step"}`;
    return {
      id: `${step.id}:${port}:${to}`, source: step.id, sourceHandle: port, target: to, markerEnd: marker, selectable: false,
      className: used ? "playbook-link-used" : undefined, ariaLabel: `Connection ${name}`,
      ...(editable && cardEditor && {
        type: "playbook", focusable: false, ariaRole: "group" as const,
        data: {
          label: name,
          disconnect: () => cardEditor.onEdit(connect(steps, step.id, null, port, to).find(s => s.id === step.id)!),
        },
      }),
    };
  })), [nodes, steps, statuses, routes, editable, cardEditor]);

  const focusedPane = useContext(PaneFocusContext);
  const toolbar = useContext(EditorToolbarHost);
  useEffect(() => {
    if (!focusedPane) return;
    const handleKey = (event: KeyboardEvent | ClipboardEvent) => {
      if (busy || stepExpanded || menu || event.defaultPrevented) return;
      const target = event.target;
      if (!(target instanceof HTMLElement)) return;
      const inBoard = target === document.body || board.current?.contains(target);
      if (!inBoard && !toolbar?.contains(target)) return;
      if (target.closest('[aria-expanded="true"], [data-dropdown-portal]') || document.querySelector('[role="dialog"]')) return;
      const field = target.closest("input, textarea, select, [contenteditable], .playbook-history-panel");
      // Electron's Edit menu can send copy/paste without a renderer keydown.
      const keyboard = "key" in event;
      if (keyboard && (event.isComposing || event.altKey)) return;
      const key = keyboard ? event.key.toLowerCase() : event.type === "copy" ? "c" : "v";
      if (!keyboard || event.ctrlKey || event.metaKey) {
        if (history || field || (keyboard && event.ctrlKey === event.metaKey)) return;
        const shift = keyboard && event.shiftKey;
        if (key === "z" || (keyboard && event.ctrlKey && !shift && key === "y")) {
          event.preventDefault();
          if (shift || key === "y") onRedo?.();
          else onUndo?.();
          return;
        }
        if (keyboard && key === "g" && grouping && shift === (grouping.label === "Ungroup")) {
          event.preventDefault();
          if (!event.repeat) grouping.run();
          return;
        }
        if (shift || (keyboard && event.repeat)) return;
        if (key === "a" && selectMode) {
          event.preventDefault();
          onSelect([...steps, ...annotations].map(item => item.id));
        } else if (key === "v" && onPaste) {
          event.preventDefault();
          setPlacing(undefined);
          setEditing(undefined);
          onPaste();
        } else if (selectedIds.length && key === "c" && !window.getSelection()?.toString()) {
          event.preventDefault();
          onCopy(selectedIds);
        } else if (selectedIds.length && key === "d") {
          event.preventDefault();
          onDuplicate(selectedIds);
        }
        return;
      }
      if (!inBoard || target.closest(".playbook-run-controls")) return;
      if (event.key === "Escape") {
        if (placing) setPlacing(undefined);
        else if (selectedIds.length || history) onDismiss();
        else setPan(false);
        return;
      }
      if (history || field) return;
      if (editable && selectedIds.length && !event.repeat && (event.key === "Backspace" || event.key === "Delete")) {
        event.preventDefault();
        removeItems(selectedIds);
        return;
      }
      if (event.key === "Enter" && placing && placing !== "drawing" && board.current &&
        (target === document.body || target === board.current || target.matches('.playbook-edit-tools [aria-pressed="true"]'))) {
        event.preventDefault();
        const rect = board.current.getBoundingClientRect();
        place(rect.left + rect.width / 2, rect.top + rect.height / 2);
        return;
      }
      if (event.repeat) return;
      if (key === "h") setPan(true);
      if (key === "v") setPan(false);
      if (key === "t" || key === "n" || key === "p") {
        // Enter should place the new item even if a different node had focus.
        const tool = board.current?.querySelector<HTMLButtonElement>(`.playbook-edit-tools [aria-keyshortcuts="${key.toUpperCase()}"]`);
        tool?.focus({ preventScroll: true });
        chooseTool(key === "p" ? "drawing" : key === "t" ? "text" : "sticky");
      }
    };
    document.addEventListener("keydown", handleKey);
    document.addEventListener("copy", handleKey);
    document.addEventListener("paste", handleKey);
    return () => {
      document.removeEventListener("keydown", handleKey);
      document.removeEventListener("copy", handleKey);
      document.removeEventListener("paste", handleKey);
    };
  }, [focusedPane, toolbar, board, busy, history, editable, stepExpanded, menu, onUndo, onRedo, onCopy, onPaste, onDuplicate, removeItems, onDismiss, selectedIds, onSelect, selectMode, steps, annotations, setPan, placing, chooseTool, place, grouping]);

  return <div ref={board} className="playbook-board relative isolate min-h-0 w-full flex-1 overflow-hidden bg-primary-50 dark:bg-primary-950"
    data-multiple={multiple} data-history={history} data-pan={pan} data-placing={placing} inert={stepExpanded}
    onPointerDownCapture={event => {
      gesture.current = Symbol();
      if (menu && event.currentTarget.contains(event.target as Node)) setMenu(undefined);
      // Shift-click also works over the inline editor, without putting the caret in it.
      if (selectMode && event.button === 0 && shiftTarget(event)) {
        event.preventDefault();
        event.stopPropagation();
      }
    }}
    onPointerCancelCapture={() => { setBoxSelecting(false); snap.stop(); }}
    onClickCapture={event => {
      const node = selectMode && shiftTarget(event);
      if (!node || !node.dataset.id) return;
      event.preventDefault();
      event.stopPropagation();
      node.focus({ preventScroll: true });
      toggle(node.dataset.id);
    }}
    onDoubleClickCapture={event => {
      if (!selectMode || !(event.target instanceof Element)) return;
      const node = event.target.closest<HTMLElement>(".react-flow__node");
      const id = node?.dataset.id;
      if (!id || !groupIndex.has(id) || node.classList.contains("react-flow__node-frame")) return;
      onSelect([id]);
      if (node.classList.contains("react-flow__node-annotation") && !locked.has(id)) setEditing(id);
    }}
    onMouseDownCapture={event => {
      // Right-clicking an idle card field should not start editing before contextmenu fires.
      if (!history && !busy && event.button === 2 && event.target instanceof Element &&
        event.target !== document.activeElement && event.target.matches(".playbook-step :is(input, textarea)")) event.preventDefault();
    }}
    onKeyDownCapture={event => {
      if (!event.repeat && event.key !== "Alt") gesture.current = Symbol();
      const node = selectMode && shiftTarget(event);
      if (node && node === event.target && node.dataset.id && (event.key === "Enter" || event.key === " ")) {
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) toggle(node.dataset.id);
      }
    }}
    onContextMenu={event => {
      if (history || busy || stepExpanded || event.defaultPrevented || !(event.target instanceof Element)) return;
      const target = event.target;
      if (target.closest("select, [contenteditable], [data-dropdown-portal]")) return;
      if (target.matches("input, textarea") && (target === document.activeElement || !target.closest(".playbook-step"))) return;
      const { clientX: x, clientY: y } = event;
      const layer = target.matches(".playbook-drawing-layer");
      // The active pen covers the canvas. Hit-test beneath it, just as the eraser does.
      const node = layer ? document.elementsFromPoint(x, y).find(el => el.closest(".react-flow__node"))?.closest<HTMLElement>(".react-flow__node")
        : target.closest<HTMLElement>(".react-flow__node");
      if (!node && !layer && !target.matches(".react-flow__pane")) return;
      event.preventDefault();
      event.stopPropagation();
      setPan(false);
      if (node?.dataset.id) {
        node.focus({ preventScroll: true });
        const targetIds = expandSelection(groupIndex, [node.dataset.id]);
        const ids = selectedIds.includes(node.dataset.id) || targetIds.every(id => selectedIds.includes(id)) ? selectedIds : targetIds;
        onSelect(ids);
        setMenu({ position: { x, y }, ids });
      } else {
        setMenu({ position: { x, y }, point: screenToFlow(x, y) ?? { x, y } });
      }
    }}
    onDragOver={event => {
      if (!event.dataTransfer.types.includes("Files")) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = history || busy ? "none" : "copy";
    }}
    onDrop={event => {
      if (!event.dataTransfer.files.length) return;
      event.preventDefault();
      event.stopPropagation();
      if (history || busy) return;
      const point = screenToFlow(event.clientX, event.clientY);
      const position = point && { x: Math.round(point.x - stepWidth / 2), y: Math.round(point.y - stepHeight / 2) };
      const targetId = (event.target as Element).closest<HTMLElement>(".react-flow__node")?.dataset.id;
      setPan(false);
      onFiles({ files: Array.from(event.dataTransfer.files), targetId, position });
    }}
    role="region" aria-label="Playbook canvas" onKeyDown={event => {
      if (editable && !placing && event.key === "Enter" && event.target instanceof HTMLElement && event.target.matches(".react-flow__node-annotation")) {
        event.preventDefault();
        const id = event.target.dataset.id;
        if (!id || locked.has(id)) return;
        onSelect([id]);
        setEditing(id);
        return;
      }
    }}>
    {toolbar && createPortal(
      <div className="flex min-w-0 flex-1 items-center pl-1 text-primary-900 dark:text-primary-100">{titleBar}</div>,
      toolbar,
    )}
    <PlaybookRunControls notice={notice}>{controls}</PlaybookRunControls>
    <ReactFlow<CanvasNode> nodes={canvasNodes} edges={edges} nodeTypes={types} edgeTypes={edgeTypes} onInit={onInit}
      defaultViewport={camera?.viewport} fitView={fitOnLoad} fitViewOptions={fitOptions} minZoom={minZoom} maxZoom={maxZoom}
      deleteKeyCode={null} nodesConnectable={editable} nodesDraggable={editable}
      edgesReconnectable={false} elementsSelectable={editable} multiSelectionKeyCode={null}
      selectNodesOnDrag={false} selectionKeyCode={null} selectionOnDrag={selectMode} selectionMode={SelectionMode.Partial}
      onSelectionStart={() => setBoxSelecting(true)} onSelectionEnd={() => setBoxSelecting(false)}
      panOnScroll={pan} panOnDrag={selectMode ? [1] : !drawing}
      onMoveStart={event => { if (event && menu) setMenu(undefined); }}
      onPaneClick={history || busy ? undefined : event => placing ? place(event.clientX, event.clientY) : onSelect([])}
      onPaneMouseMove={placing ? event => {
        const el = preview.current;
        const rect = board.current?.getBoundingClientRect();
        if (!el || !rect) return;
        el.style.transform = `translate(${event.clientX - rect.left}px, ${event.clientY - rect.top}px)`;
        el.style.visibility = "visible";
      } : undefined}
      onPaneMouseLeave={() => { if (preview.current) preview.current.style.visibility = "hidden"; }}
      onNodeClick={editable || (history && !busy) ? (event, node) => {
        setPlacing(undefined);
        const field = event.target instanceof Element && event.target.closest(".nodrag");
        onSelect(field ? [node.id] : expandSelection(groupIndex, [node.id]));
      } : undefined}
      onNodeDragStart={(event, node) => {
        snap.start(event.altKey);
        const group = groupIndex.get(node.id);
        if (group && !selectedIds.includes(node.id)) onSelect(group.itemIds);
      }}
      onNodeDragStop={snap.stop}
      onEdgeClick={editable ? (_event, edge) => { setPlacing(undefined); onSelect([edge.source]); } : undefined}
      onNodesChange={changes => {
        if (!editable) return;
        const selection = changes.getByType("select");
        if (selection.length) {
          const ids = new Set(selectedIds);
          for (const change of selection) {
            if (change.selected) ids.add(change.id);
            else ids.delete(change.id);
          }
          onSelect(expandSelection(groupIndex, [...ids]));
        }
        const positions = changes.getByType("position");
        const moves = new Map(positions.filter(change => !locked.has(change.id)).map(change => [change.id, change.position]));
        const sizes = changes.getByType("dimensions").filter(change => !locked.has(change.id) && change.resizing && change.dimensions);
        if (sizes.length) return commitMove(moves, gesture.current, sizes);
        if (!moves.size) return;
        moveGroupMembers(moves, groupIndex, canvasNodes, selectedIds);
        // React Flow sends the raw pointer positions once more on release.
        snap.move(moves);
        if (positions.some(change => change.dragging === false)) snap.stop();
      }}
      isValidConnection={({ source, target, sourceHandle }) => canConnect(steps, source, target, sourceHandle ?? "next")}
      onConnect={({ source, target, sourceHandle }) => { if (editable) onChange({ steps: connect(steps, source, target, sourceHandle ?? "next") }); }}
    >
      {showGrid && <Background color="var(--playbook-dots)" gap={20} size={1.5} />}
      {snap.guides && <SnapGuides guides={snap.guides} />}
      {placing && placing !== "drawing" && <AnnotationPreview ref={preview} kind={placing} />}
      {drawing && editable && <DrawingLayer key={drawingTools.tool} tools={drawingTools} annotations={annotations} locked={locked}
        onChange={items => onChange({ annotations: items }, gesture.current)} />}
      <div className="playbook-dock">
        <div className="playbook-view-controls">
          <PlaybookViewTools empty={!steps.length && !annotations.length} hasSteps={!!steps.length} onFit={fit} onArrange={history ? undefined : () => {
            if (busy) return;
            onArrange();
            requestAnimationFrame(fit);
          }} />
          {!history && (onUndo || onRedo) && <PlaybookEditHistory onUndo={busy ? undefined : onUndo} onRedo={busy ? undefined : onRedo} />}
        </div>
        {!history && <div className="playbook-edit-stack">
          {multiple && selectMode && !boxSelecting && <SelectionTools count={selectedIds.length} grouping={grouping} alignment={alignment} {...selectionLock}
            copied={selectionCopied} onCopy={() => onCopy(selectedIds)}
            onDuplicate={() => onDuplicate(selectedIds)} onRemove={() => removeItems(selectedIds)} />}
          {drawing && editable && <DrawingPalette tools={drawingTools} onChange={setDrawingTools}
            full={annotations.length >= PLAYBOOK_MAX_ANNOTATIONS} />}
          <PlaybookTools steps={steps} pan={pan} busy={busy} onPan={setPan} onAdd={onAdd}
            placing={placing} annotationCount={annotations.length} onPlace={chooseTool}
            onFiles={selection => { setPan(false); onFiles(selection); }} />
        </div>}
      </div>
    </ReactFlow>
    {menu && !history && !busy && !stepExpanded && <CanvasMenu target={menu} grouping={grouping} alignment={alignment} {...selectionLock} empty={!steps.length && !annotations.length}
      onClose={() => setMenu(undefined)} onCopy={onCopy} onDuplicate={onDuplicate} onRemove={removeItems} onPaste={onPaste} onFit={fit} />}
    {!steps.length && !annotations.length && !placing && !history && <div className="pointer-events-none absolute inset-0 grid place-content-center justify-items-center gap-3 px-6 text-center">
      <Playbooks aria-hidden className="size-8 text-primary-400" />
      <span className="text-sm font-medium">Choose your first step</span>
      <span className="max-w-64 text-s text-primary-500">Start with Entry, Run, Mate, or Parallel. Drag between the dots to connect steps.</span>
    </div>}
    {history && children && <div inert={busy}
      className="playbook-history-panel flex flex-col noscrollbar overscroll-contain overflow-y-auto">
      {children}
    </div>}
  </div>;
}
