import { useId, useRef, useState, type KeyboardEvent } from "react";
import { useReactFlow, useViewport } from "@xyflow/react";
import { isMateInput, PLAYBOOK_MAX_ANNOTATIONS, PLAYBOOK_MAX_STEPS, type PlaybookAnnotation, type PlaybookStep } from "@mains/contracts/playbooks";
import { Button, DropdownMenu, DropdownMenuItem } from "@/components/ui";
import { BrowserCursor, Hand, Layers, Maximize, Minus, Plus } from "@/components/ui/icons";
import { cn } from "@/lib/cn";
import { maxZoom, minZoom } from "../hooks/use-playbook-viewport";
import { stepKinds, stepNames, type NewStepKind } from "../lib/steps";
import type { FileSelection } from "../lib/files";
import { FileInput } from "./file-card";
import { StepIcon } from "./step-icon";
import { ToolArtwork } from "./tool-artwork";

const tool = "flex size-9 shrink-0 items-center justify-center rounded-xl text-primary-700 enabled:hover:bg-primary-100 dark:text-primary-200 dark:enabled:hover:bg-primary/10";
const editTool = cn(tool, "rounded-[10px] text-primary-900 dark:text-primary-100");
const active = "bg-accent text-accent-foreground enabled:hover:bg-accent dark:text-accent-foreground dark:enabled:hover:bg-accent";
type ToolKind = typeof stepKinds[number];
const shortcuts = stepKinds.filter(kind => kind !== "prompt");
const inputs = shortcuts.filter(isMateInput);
const flow = shortcuts.filter(kind => !isMateInput(kind));
const descriptions = {
  entry: "Run manually or set a trigger",
  prompt: "Add text to a Mate’s instructions",
  image: "Give an image to one or more Mates",
  document: "Attach a PDF, DOC, DOCX or TXT file",
  mate: "Assign a task to a Mate",
  condition: "Choose a path with a rule or AI",
  parallel: "Run Mates together and merge results",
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
          <StepIcon action={{ kind }} small />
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
      className={cn(editTool, isMateInput(kind) ? "playbook-art-tool" : "[&>svg]:text-inherit")}
      onClick={() => add(kind)}>
      {isMateInput(kind) ? <ToolArtwork kind={kind} /> : <StepIcon action={{ kind }} bare />}
    </Button>;
  };
  return <div role="toolbar" aria-label="Playbook tools" onKeyDown={navigateTools}
    className="playbook-tools playbook-edit-tools">
    <Button aria-label="Select" aria-pressed={!pan && !placing} aria-keyshortcuts="V" tooltip="Select" tooltipShortcut="V"
      className={cn(editTool, !pan && !placing && active)} onClick={() => onPan(false)}>
      <BrowserCursor aria-hidden className="size-5" />
    </Button>
    <Button aria-label="Pan" aria-pressed={pan} aria-keyshortcuts="H" tooltip="Pan" tooltipShortcut="H"
      className={cn(editTool, pan && active)} onClick={() => onPan(true)}>
      <Hand aria-hidden className="size-5" />
    </Button>
    <span aria-hidden className="playbook-tool-divider" />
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
      disabled={zoom <= minZoom} onClick={() => void zoomOut()}><Minus className="size-4.5" /></Button>
    <Button className={cn(tool, "h-7 w-10 text-[11px] font-medium tabular-nums")} aria-label="Reset zoom"
      tooltip="Reset zoom" onClick={() => void zoomTo(1)}>{Math.round(zoom * 100)}%</Button>
    <Button className={tool} tooltip="Zoom in" aria-label="Zoom in"
      disabled={zoom >= maxZoom} onClick={() => void zoomIn()}><Plus className="size-4.5" /></Button>
    <span aria-hidden className="mx-0.5 h-5 w-px shrink-0 bg-primary-200/60 dark:bg-primary/5" />
    <Button className={tool} tooltip="Fit to view" aria-label="Fit to view"
      disabled={empty} onClick={onFit}><Maximize className="size-5" /></Button>
    {onArrange && <Button className={tool} tooltip="Arrange steps" aria-label="Arrange steps"
      disabled={!hasSteps} onClick={onArrange}><Layers className="size-5" /></Button>}
  </div>;
}
