import { useCallback, useEffect, useId, useMemo, type ReactNode } from "react";
import { Background, BaseEdge, getBezierPath, MarkerType, ReactFlow, useViewportStore, type Edge, type EdgeProps } from "@xyflow/react";
import type { FileSelection } from "../lib/files";
import type { PlaybookStatus, PlaybookStep } from "@mains/contracts/playbooks";
import type { Assistant } from "@mains/contracts/assistants";
import { Button } from "@/components/ui";
import { Close, Connect } from "@/components/ui/icons";
import type { PlaybookCamera, PlaybookTab } from "@/lib/redux/slices/playbooksSlice";
import { maxZoom, minZoom, usePlaybookViewport } from "../hooks/use-playbook-viewport";
import { variableLabel } from "../lib/variables";
import { canConnect, connect, describeStep, cardHeight, portLabel, stepHeight, stepTitle, stepWidth, type NewStepKind } from "../lib/steps";
import { PlaybookTools, PlaybookViewTools } from "./playbook-tools";
import { StepCard, type Card, type CardEditor } from "./step-card";
import "@xyflow/react/base.css";
import "./playbook-canvas.css";

const types = { playbook: StepCard };
const edgeTypes = { playbook: EditableEdge };
const fitOptions = { padding: { top: 20, bottom: 80, x: 20 }, maxZoom: 1 };
const marker = { type: MarkerType.ArrowClosed, width: 16, height: 16, color: "var(--playbook-edge)" };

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
  onTabChange(patch: Pick<PlaybookTab, "pan" | "camera">): void;
  steps: PlaybookStep[];
  mates: Assistant[];
  cardEditor?: CardEditor;
  retryOutput?(id: string): void;
  stepExpanded: boolean;
  routes: Map<string, string | undefined>;
  statuses: Map<string, PlaybookStatus>;
  selected?: string;
  history: boolean;
  busy: boolean;
  showGrid: boolean;
  titleBar: ReactNode;
  actions: ReactNode;
  notice: ReactNode;
  children?: ReactNode;
  onSelect(id?: string): void;
  onDismiss(): void;
  onAdd(kind: NewStepKind): void;
  onFiles(selection: FileSelection): void;
  onChange(steps: PlaybookStep[]): void;
  onArrange(): void;
  onRemove(id: string): void;
}

export function PlaybookCanvas({ tab, onTabChange, steps, mates, cardEditor, retryOutput, stepExpanded, statuses, routes, selected, history, busy, showGrid, titleBar, actions, notice, children,
  onSelect, onDismiss, onAdd, onFiles, onChange, onArrange, onRemove }: Props) {
  const pan = !history && !!tab?.pan;
  const setPan = useCallback((value: boolean) => onTabChange({ pan: value }), [onTabChange]);
  const rememberCamera = useCallback((camera: PlaybookCamera) => onTabChange({ camera }), [onTabChange]);
  const editable = !history && !busy && !pan;
  const camera = history ? undefined : tab?.camera;
  const { board, onInit, fit, screenToFlow } = usePlaybookViewport<Card>(steps.map(step => step.id).join("."), selected,
    camera, history ? undefined : rememberCamera);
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
      data: { step, steps, mate, label, description, retryOutput: busy ? undefined : retryOutput, editor: cardEditor, status: statuses.get(step.id) }, selected: selected === step.id,
      className: history && statuses.has(step.id) ? "cursor-pointer" : undefined,
      ariaLabel: label + " · " + description.slice(0, 100),
    };
  }), [steps, mates, cardEditor, statuses, selected, history, busy, retryOutput]);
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

  useEffect(() => {
    const handleKey = (event: KeyboardEvent) => {
      if (busy || event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
      const target = event.target;
      if (!(target instanceof HTMLElement) || target !== document.body && !board.current?.contains(target)) return;
      if (target.closest('[aria-expanded="true"], [data-dropdown-portal]') || document.querySelector('[role="dialog"]')) return;
      if (event.key === "Escape") {
        if (selected || history) onDismiss();
        else setPan(false);
        return;
      }
      if (history || target.closest("input, textarea, select, [contenteditable], .playbook-history-panel")) return;
      if (event.key.toLowerCase() === "h") setPan(true);
      if (event.key.toLowerCase() === "v") setPan(false);
    };
    document.addEventListener("keydown", handleKey);
    return () => document.removeEventListener("keydown", handleKey);
  }, [board, busy, history, onDismiss, selected, setPan]);

  return <div ref={board} className="playbook-board relative isolate size-full overflow-hidden bg-primary-50 dark:bg-primary-950"
    data-history={history} data-pan={pan} inert={stepExpanded}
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
      if (!editable || !selected || event.defaultPrevented || event.nativeEvent.isComposing || !["Backspace", "Delete"].includes(event.key)) return;
      if (event.target instanceof HTMLElement && event.target.matches(".react-flow__node") && event.target.dataset.id === selected) {
        event.preventDefault();
        onRemove(selected);
      }
    }}>
    <div className="playbook-top-bar">
      {titleBar}
      <div className="playbook-tools playbook-actions" role="group" aria-label="Run controls">{actions}</div>
    </div>
    <ReactFlow<Card> nodes={nodes} edges={edges} nodeTypes={types} edgeTypes={edgeTypes} onInit={onInit}
      defaultViewport={camera?.viewport} fitView={!camera} fitViewOptions={fitOptions} minZoom={minZoom} maxZoom={maxZoom}
      deleteKeyCode={null} nodesConnectable={editable} nodesDraggable={editable}
      edgesReconnectable={false} elementsSelectable={editable} multiSelectionKeyCode={null}
      selectNodesOnDrag={false} selectionKeyCode={null} panOnScroll={pan}
      onPaneClick={history || busy ? undefined : () => onSelect()}
      onNodeClick={editable || (history && !busy) ? (_event, node) => onSelect(node.id) : undefined}
      onEdgeClick={editable ? (_event, edge) => onSelect(edge.source) : undefined}
      onNodesChange={changes => {
        if (!editable) return;
        const chosen = changes.getByType("select").find(change => change.selected);
        if (chosen && chosen.id !== selected) onSelect(chosen.id);
        const moves = changes.getByType("position");
        if (moves.some(move => move.position)) {
          onChange(steps.map(step => {
            const point = moves.find(move => move.id === step.id)?.position;
            return point ? { ...step, x: Math.round(point.x), y: Math.round(point.y) } : step;
          }));
        }
      }}
      isValidConnection={({ source, target, sourceHandle }) => canConnect(steps, source, target, sourceHandle ?? "next")}
      onConnect={({ source, target, sourceHandle }) => { if (editable) onChange(connect(steps, source, target, sourceHandle ?? "next")); }}
    >
      {showGrid && <Background color="var(--playbook-dots)" gap={20} size={1.5} />}
      <div className="playbook-dock">
        <PlaybookViewTools empty={!steps.length} onFit={fit} onArrange={history ? undefined : () => {
          if (busy) return;
          onArrange();
          requestAnimationFrame(fit);
        }} />
        {!history && <PlaybookTools steps={steps} pan={pan} busy={busy} onPan={setPan} onAdd={onAdd} onFiles={selection => { setPan(false); onFiles(selection); }} />}
      </div>
    </ReactFlow>
    {!steps.length && !history && <div className="pointer-events-none absolute inset-0 grid place-content-center justify-items-center gap-3 px-6 text-center">
      <Connect aria-hidden className="size-8 text-primary-400" />
      <span className="text-sm font-medium">Choose your first step</span>
      <span className="max-w-64 text-s text-primary-500">Start with Entry, Mate, or Parallel. Drag between the dots to connect steps.</span>
    </div>}
    {history && children && <div inert={busy}
      className="playbook-history-panel flex flex-col noscrollbar overscroll-contain overflow-y-auto">
      {children}
    </div>}
    {notice && <div className="playbook-notice">{notice}</div>}
  </div>;
}
