import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { useReactFlow, useViewport } from "@xyflow/react";
import { isTaskInput, PLAYBOOK_MAX_ANNOTATIONS, PLAYBOOK_MAX_STEPS, playbookAnnotationColors, playbookGroupColors, playbookStrokeSizes, type PlaybookAnnotation, type PlaybookStep } from "@mains/contracts/playbooks";
import { Button, DropdownMenu, DropdownMenuItem } from "@/components/ui";
import { ArrowUp, BrowserCursor, CanvasAlignLeft, CanvasArrange, CanvasFit, CanvasGroup, CanvasUngroup, Check, Clipboard, Duplicate, Hand, Minus, Plus, Trash, Undo } from "@/components/ui/icons";
import { cn } from "@/lib/cn";
import { keyboardShortcutLabel } from "../../../../shared/keyboard-shortcuts";
import { getRuntimeOS } from "../../../../shared/runtime-platform";
import { maxZoom, minZoom } from "../hooks/use-playbook-viewport";
import { stepKinds, stepNames, type NewStepKind } from "../lib/steps";
import type { FileSelection } from "../lib/files";
import type { DrawingTools } from "../lib/drawing";
import type { GroupAction } from "../lib/canvas-groups";
import type { SelectionAlignment } from "../lib/canvas-alignment";
import { AlignmentMenuItems } from "./canvas-menu";
import { CanvasLockButton, type LockAction } from "./canvas-lock";
import { FileInput } from "./file-card";
import { StepIcon } from "./step-icon";
import { ToolArtwork } from "./tool-artwork";

const tool = "flex size-8 shrink-0 items-center justify-center rounded-[10px] text-primary-700 enabled:hover:bg-primary-100 dark:text-primary-200 dark:enabled:hover:bg-primary/10";
const editTool = cn(tool, "size-9 text-primary-900 dark:text-primary-100");
const active = "bg-accent text-accent-foreground enabled:hover:bg-accent dark:text-accent-foreground dark:enabled:hover:bg-accent";
type ToolKind = typeof stepKinds[number];
const shortcuts = stepKinds.filter(kind => kind !== "prompt");
const inputs = shortcuts.filter(isTaskInput);
const flow = shortcuts.filter(kind => !isTaskInput(kind));
const descriptions = {
  entry: "Run manually or set a trigger",
  prompt: "Add instructions to a Mate or Run",
  image: "Attach an image to Mates or Runs",
  document: "Attach a PDF, DOC, DOCX or TXT file",
  run: "Start a new chat with a model",
  mate: "Assign a task to a Mate",
  condition: "Choose a path with a rule or an agent",
  parallel: "Run tasks together and merge results",
  approval: "Wait for your decision",
  output: "Notify you or save to Atlas",
};

function navigateTools(event: KeyboardEvent<HTMLDivElement>) {
  if (event.defaultPrevented || !["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) return;
  const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("button:enabled"))
    .filter(button => getComputedStyle(button).display !== "none");
  const index = buttons.findIndex(button => button === event.target);
  if (index < 0) return;
  event.preventDefault();
  const offset = event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 1;
  const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1
    : (index + offset + buttons.length) % buttons.length;
  buttons[next].focus();
}

function atLimit(count: number, kind: ToolKind) {
  return count + (kind === "parallel" ? 4 : 1) > PLAYBOOK_MAX_STEPS;
}

function AllSteps({ count, busy, onAdd }: { count: number; busy: boolean; onAdd(kind: ToolKind): void }) {
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const id = useId();
  const full = count >= PLAYBOOK_MAX_STEPS;
  return <>
    <Button ref={triggerRef} aria-label="All steps" aria-haspopup="menu" aria-expanded={!!anchor} aria-controls={anchor ? id : undefined}
      className={cn(editTool, "group")} disabled={busy || full} tooltip={full ? "Step limit reached" : "All steps"}
      onKeyDown={event => {
        if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
        event.preventDefault();
        setAnchor(event.currentTarget.getBoundingClientRect());
      }}
      onClick={event => setAnchor(anchor ? null : event.currentTarget.getBoundingClientRect())}>
      <span className="grid size-6.5 place-items-center rounded-full bg-primary-950/5 group-aria-expanded:bg-accent group-aria-expanded:text-accent-foreground dark:bg-primary/10">
        <Plus aria-hidden className="size-4.5 rotate-0 group-aria-expanded:rotate-45 motion-safe:transition-transform motion-safe:duration-200 motion-safe:ease-out" />
      </span>
    </Button>
    {anchor && <DropdownMenu id={id} triggerRef={triggerRef} isOpen aria-label="All steps" openUpward scrollable origin="right"
      className="w-76" maxHeight={Math.max(120, anchor.top - 28)}
      position={{ x: anchor.right - 304, y: anchor.top - 14 }} onClose={() => setAnchor(null)}>
      {stepKinds.map(kind => {
        const limited = atLimit(count, kind);
        return <DropdownMenuItem key={kind} disabled={busy || limited}
          className="text-left focus-visible:bg-primary-200/40 dark:focus-visible:bg-primary/10"
          onClick={() => { setAnchor(null); onAdd(kind); }}>
          <StepIcon action={{ kind }} small background={false} />
          <span className="flex flex-col">
            <span className="font-medium text-primary-900 dark:text-primary-100">{stepNames[kind]}</span>
            <span className="text-xs text-primary-600 dark:text-primary-400">{limited ? "Step limit reached" : descriptions[kind]}</span>
          </span>
        </DropdownMenuItem>;
      })}
    </DropdownMenu>}
  </>;
}

interface ToolsProps {
  steps: PlaybookStep[];
  annotationCount: number;
  placing?: PlaybookAnnotation["kind"];
  onPlace(kind: PlaybookAnnotation["kind"]): void;
  pan: boolean;
  busy: boolean;
  onPan(pan: boolean): void;
  onAdd(kind: NewStepKind): void;
  onFiles(selection: FileSelection): void;
}

const brushes = [
  { tool: "pen", label: "Pen" },
  { tool: "highlighter", label: "Highlighter" },
  { tool: "eraser", label: "Eraser" },
] as const;

export function DrawingPalette({ tools, onChange, full }: { tools: DrawingTools; onChange(tools: DrawingTools): void; full: boolean }) {
  const { tool } = tools;
  return <div role="toolbar" aria-label="Drawing tools" onKeyDown={navigateTools}
    className="playbook-tools playbook-drawing-tools">
    {brushes.map(brush => <Button key={brush.tool} tooltip={brush.label} aria-label={brush.label}
      className="playbook-brush" aria-pressed={tool === brush.tool} onClick={() => onChange({ ...tools, tool: brush.tool })}>
      <ToolArtwork kind={brush.tool} />
    </Button>)}
    <span aria-hidden className="playbook-tool-divider" />
    {full || tool === "eraser" ? <span role="status" className="px-2 text-xs text-primary-600 dark:text-primary-300">
      {tool === "eraser" ? "Drag to erase whole strokes" : "Remove a note or drawing to add more."}
    </span> : <>
      {playbookStrokeSizes.map(size => <Button key={size} tooltip={size + " stroke"} aria-label={size + " stroke"}
        aria-pressed={tools[tool].size === size} onClick={() => onChange({ ...tools, [tool]: { ...tools[tool], size } })}>
        <svg aria-hidden viewBox="0 0 24 24" className="size-5" fill="none">
          <path d="M2 16Q8 3 12 12T22 8" stroke="currentColor" strokeLinecap="round"
            strokeWidth={size === "thin" ? 1.5 : size === "medium" ? 3 : 5} />
        </svg>
      </Button>)}
      <span aria-hidden className="playbook-tool-divider" />
      {playbookAnnotationColors.map(color => <Button key={color} className="playbook-ink-color"
        tooltip={color} aria-label={color + " ink"} aria-pressed={tools[tool].color === color}
        onClick={() => onChange({ ...tools, [tool]: { ...tools[tool], color } })}>
        <span className="playbook-swatch" data-color={color} />
      </Button>)}
    </>}
  </div>;
}

export function PlaybookTools({ steps, annotationCount, placing, onPlace, pan, busy, onPan, onAdd, onFiles }: ToolsProps) {
  const full = annotationCount >= PLAYBOOK_MAX_ANNOTATIONS;
  const imageInput = useRef<HTMLInputElement>(null);
  const documentInput = useRef<HTMLInputElement>(null);
  const add = (kind: ToolKind) => {
    if (kind === "image") return imageInput.current?.click();
    if (kind === "document") return documentInput.current?.click();
    onPan(false);
    onAdd(kind);
  };
  const stepButton = (kind: typeof shortcuts[number]) => {
    const limited = atLimit(steps.length, kind);
    const label = `Add ${stepNames[kind]}`;
    return <Button key={kind} aria-label={label} data-step={kind} disabled={busy || limited}
      aria-description={limited ? "Step limit reached" : descriptions[kind]}
      tooltip={limited ? `${stepNames[kind]} · Step limit reached` : label}
      className={cn(editTool, isTaskInput(kind) ? "playbook-art-tool" : "[&>svg]:text-inherit")}
      onClick={() => add(kind)}>
      {isTaskInput(kind) ? <ToolArtwork kind={kind} /> : <StepIcon action={{ kind }} bare />}
    </Button>;
  };
  return <div role="toolbar" aria-label="Playbook tools" onKeyDown={navigateTools}
    className="playbook-tools playbook-edit-tools">
    <Button aria-label="Select" aria-pressed={!pan && !placing} aria-keyshortcuts="V" tooltip="Drag to select or Shift-click items" tooltipShortcut="V"
      className={cn(editTool, !pan && !placing && active)} onClick={() => onPan(false)}>
      <BrowserCursor aria-hidden className="size-5" />
    </Button>
    <Button aria-label="Pan" aria-pressed={pan} aria-keyshortcuts="H" tooltip="Pan" tooltipShortcut="H"
      className={cn(editTool, pan && active)} onClick={() => onPan(true)}>
      <Hand aria-hidden className="size-5" />
    </Button>
    <span aria-hidden className="playbook-tool-divider" />
    <Button aria-label="Draw" aria-pressed={placing === "drawing"} aria-keyshortcuts="P" disabled={busy}
      tooltip="Draw" tooltipShortcut="P" className={cn(editTool, "playbook-art-tool")} onClick={() => onPlace("drawing")}>
      <ToolArtwork kind="pen" />
    </Button>
    <FileInput ref={imageInput} kind="image" onFiles={onFiles} />
    <FileInput ref={documentInput} kind="document" onFiles={onFiles} />
    {inputs.map(stepButton)}
    <Button aria-label="Add Text" aria-pressed={placing === "text"} aria-keyshortcuts="T" disabled={busy || full}
      tooltip={full ? "Annotation limit reached" : "Text"} tooltipShortcut="T"
      className={cn(editTool, "playbook-art-tool")} onClick={() => onPlace("text")}>
      <ToolArtwork kind="text" />
    </Button>
    <Button aria-label="Add Sticky Note" aria-pressed={placing === "sticky"} aria-keyshortcuts="N" disabled={busy || full}
      tooltip={full ? "Annotation limit reached" : "Sticky Note"} tooltipShortcut="N"
      className={cn(editTool, "playbook-art-tool")} onClick={() => onPlace("sticky")}>
      <ToolArtwork kind="sticky" />
    </Button>
    <span aria-hidden className="playbook-tool-divider" />
    {flow.map(stepButton)}
    <AllSteps count={steps.length} busy={busy} onAdd={add} />
  </div>;
}

const modifier = getRuntimeOS() === "darwin" ? "Command" : "Control";

function SelectionMenu({ label, description, icon, width, children }: {
  label: string;
  description?: string;
  icon: ReactNode;
  width: number;
  children(close: () => void): ReactNode;
}) {
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const id = useId();
  const close = () => setAnchor(null);
  return <>
    <Button ref={triggerRef} aria-label={label} aria-description={description} tooltip={label}
      aria-haspopup="menu" aria-expanded={!!anchor} aria-controls={anchor ? id : undefined}
      className={cn(tool, "w-12 gap-1 aria-expanded:bg-primary-100 dark:aria-expanded:bg-primary/10")}
      onKeyDown={event => {
        if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
        event.preventDefault();
        setAnchor(event.currentTarget.getBoundingClientRect());
      }}
      onClick={event => setAnchor(anchor ? null : event.currentTarget.getBoundingClientRect())}>
      {icon}
      <ArrowUp className="size-3.5 rotate-180" aria-hidden />
    </Button>
    {anchor && <DropdownMenu id={id} triggerRef={triggerRef} isOpen aria-label={label} initialFocus="selected"
      minWidth={width} openUpward scrollable maxHeight={Math.max(120, anchor.top - 24)}
      position={{ x: Math.round(anchor.left + (anchor.width - width) / 2), y: anchor.top - 14 }} onClose={close}>
      {children(close)}
    </DropdownMenu>}
  </>;
}

interface SelectionToolsProps extends LockAction {
  canRemove: boolean;
  count: number;
  copied: boolean;
  grouping?: GroupAction;
  alignment?: SelectionAlignment;
  onCopy(): void;
  onDuplicate(): void;
  onRemove(): void;
}

export function SelectionTools({ count, copied, grouping, alignment, locked, onToggleLock, canRemove, onCopy, onDuplicate, onRemove }: SelectionToolsProps) {
  const CopyIcon = copied ? Check : Clipboard;
  const GroupIcon = grouping?.label === "Ungroup" ? CanvasUngroup : CanvasGroup;
  const palette = grouping?.palette;
  return <div role="toolbar" aria-label="Selection actions" className="playbook-tools p-1" onKeyDown={navigateTools}>
    <span aria-live="polite" className="px-2 text-xs font-medium tabular-nums">
      {count} selected{copied && <span className="sr-only">. Copied</span>}
    </span>
    <span aria-hidden className="mx-1 h-4 w-px bg-primary-500/25" />
    {alignment && <SelectionMenu label="Align & distribute" width={224} icon={<CanvasAlignLeft aria-hidden className="size-4.5" />}>
      {close => <AlignmentMenuItems alignment={alignment} onClose={close} />}
    </SelectionMenu>}
    {palette && <SelectionMenu key={palette.id} label="Group color" description={palette.color} width={160}
      icon={<span className="playbook-swatch" data-kind="group" data-color={palette.color} />}>
      {close => playbookGroupColors.map(choice =>
        <DropdownMenuItem key={choice} selected={choice === palette.color} className="capitalize"
          onClick={() => {
            close();
            if (choice !== palette.color) palette.onChange(choice);
          }}>
          <span className="playbook-swatch" data-kind="group" data-color={choice} />{choice}
        </DropdownMenuItem>)}
    </SelectionMenu>}
    {grouping && <Button className={tool} tooltip={grouping.label} tooltipShortcut={keyboardShortcutLabel(modifier + "+" + grouping.shortcut)}
      aria-label={grouping.label + " selection"} onClick={grouping.run}><GroupIcon aria-hidden className="size-4.5" /></Button>}
    <CanvasLockButton name="selection" className={cn(tool, "[&>svg]:size-4.5")} locked={locked} onToggleLock={onToggleLock} />
    <Button className={tool} tooltip={copied ? "Copied" : "Copy"} tooltipShortcut={copied ? undefined : keyboardShortcutLabel(modifier + "+C")}
      aria-label="Copy selection" onClick={onCopy}><CopyIcon aria-hidden className="size-4.5" /></Button>
    <Button className={tool} tooltip="Duplicate" tooltipShortcut={keyboardShortcutLabel(modifier + "+D")}
      aria-label="Duplicate selection" onClick={onDuplicate}><Duplicate aria-hidden className="size-4.5" /></Button>
    <Button className={cn(tool, "enabled:hover:text-danger disabled:opacity-40")} disabled={!canRemove} tooltip={canRemove ? "Remove" : "Unlock before removing"}
      aria-label="Remove selection" onClick={onRemove}><Trash aria-hidden className="size-4.5" /></Button>
  </div>;
}

export function PlaybookEditHistory({ onUndo, onRedo }: { onUndo?: () => void; onRedo?: () => void }) {
  return <div role="toolbar" aria-label="Undo and redo" className="playbook-tools playbook-undo-tools" onKeyDown={navigateTools}>
    <Button className={tool} tooltip="Undo" aria-label="Undo" aria-keyshortcuts="Meta+Z Control+Z"
      tooltipShortcut={keyboardShortcutLabel(modifier + "+Z")} disabled={!onUndo} onClick={onUndo}>
      <Undo className="size-4.5" aria-hidden />
    </Button>
    <Button className={tool} tooltip="Redo" aria-label="Redo" aria-keyshortcuts="Meta+Shift+Z Control+Shift+Z Control+Y"
      tooltipShortcut={keyboardShortcutLabel(modifier + "+Shift+Z")} disabled={!onRedo} onClick={onRedo}>
      <Undo className="size-4.5 -scale-x-100" aria-hidden />
    </Button>
  </div>;
}

interface ViewToolsProps {
  empty: boolean;
  hasSteps: boolean;
  onFit(): void;
  onArrange?: () => void;
}

export function PlaybookViewTools({ empty, hasSteps, onFit, onArrange }: ViewToolsProps) {
  const { zoomIn, zoomOut, zoomTo } = useReactFlow();
  const { zoom } = useViewport();
  return <div role="toolbar" aria-label="Canvas view" aria-orientation="horizontal"
    className="playbook-tools playbook-view-tools" onKeyDown={navigateTools}>
    <Button className={tool} tooltip="Zoom out" aria-label="Zoom out"
      disabled={zoom <= minZoom} onClick={() => void zoomOut()}><Minus className="size-4" /></Button>
    <Button className={cn(tool, "h-7 w-9 text-[11px] font-medium tabular-nums")} aria-label="Reset zoom"
      tooltip="Reset zoom" onClick={() => void zoomTo(1)}>{Math.round(zoom * 100)}%</Button>
    <Button className={tool} tooltip="Zoom in" aria-label="Zoom in"
      disabled={zoom >= maxZoom} onClick={() => void zoomIn()}><Plus className="size-4" /></Button>
    <span aria-hidden className="mx-0.5 h-4 w-px shrink-0 bg-primary-200/60 dark:bg-primary/5" />
    <Button className={tool} tooltip="Fit to view" aria-label="Fit to view"
      disabled={empty} onClick={onFit}><CanvasFit className="size-4.5" aria-hidden /></Button>
    {onArrange && <Button className={tool} tooltip="Arrange steps" aria-label="Arrange steps"
      disabled={!hasSteps} onClick={onArrange}><CanvasArrange className="size-4.5" aria-hidden /></Button>}
  </div>;
}
