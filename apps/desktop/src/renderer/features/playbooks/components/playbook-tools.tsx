import type { KeyboardEvent } from "react";
import { useReactFlow, useViewport } from "@xyflow/react";
import { PLAYBOOK_MAX_STEPS, type PlaybookStep } from "@mains/contracts/playbooks";
import { Button } from "@/components/ui";
import { BrowserCursor, Hand, Layers, Maximize, Minus, Plus } from "@/components/ui/icons";
import { cn } from "@/lib/cn";
import { maxZoom, minZoom } from "../hooks/use-playbook-viewport";
import { stepKinds, stepNames, type NewStepKind } from "../lib/steps";
import type { FileSelection } from "../lib/files";
import { FilePicker } from "./file-card";
import { StepIcon } from "./step-icon";

const tool = "flex size-9 shrink-0 items-center justify-center rounded-xl text-primary-700 enabled:hover:bg-primary-100 dark:text-primary-200 dark:enabled:hover:bg-primary/10";
const active = "bg-accent text-accent-foreground enabled:hover:bg-accent dark:text-accent-foreground dark:enabled:hover:bg-accent";
const descriptions = {
  entry: "Start manually, on a schedule or from a webhook",
  prompt: "Add text to a Mate’s instructions",
  image: "Give an image to one or more Mates",
  document: "Give a PDF, DOC, DOCX or TXT file to one or more Mates",
  mate: "Assign a task to a Mate",
  condition: "Route the result by a rule or AI decision",
  parallel: "Start two Mate branches and combine them with Merge",
  approval: "Wait for your decision",
  output: "Notify you or save to Atlas",
};

function navigateTools(event: KeyboardEvent<HTMLDivElement>) {
  if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) return;
  const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("button:enabled"));
  const index = buttons.findIndex(button => button === event.target);
  if (index < 0) return;
  event.preventDefault();
  const offset = event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 1;
  const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1
    : (index + offset + buttons.length) % buttons.length;
  buttons[next].focus();
}

interface ToolsProps {
  steps: PlaybookStep[];
  pan: boolean;
  busy: boolean;
  onPan(pan: boolean): void;
  onAdd(kind: NewStepKind): void;
  onFiles(selection: FileSelection): void;
}

export function PlaybookTools({ steps, pan, busy, onPan, onAdd, onFiles }: ToolsProps) {
  return <div role="toolbar" aria-label="Playbook tools" onKeyDown={navigateTools}
    className="playbook-tools playbook-edit-tools">
    <Button aria-label="Select" aria-pressed={!pan} aria-keyshortcuts="V" tooltip="Select" tooltipShortcut="V"
      className={cn(tool, !pan && active)} onClick={() => onPan(false)}>
      <BrowserCursor aria-hidden className="size-5" />
    </Button>
    <Button aria-label="Pan" aria-pressed={pan} aria-keyshortcuts="H" tooltip="Pan" tooltipShortcut="H"
      className={cn(tool, pan && active)} onClick={() => onPan(true)}>
      <Hand aria-hidden className="size-5" />
    </Button>
    <span aria-hidden className="mx-1 h-5 w-px shrink-0 bg-primary-200/60 dark:bg-primary/5" />
    {stepKinds.map(kind => {
      const unavailable = steps.length + (kind === "parallel" ? 4 : 1) > PLAYBOOK_MAX_STEPS ? "Step limit reached" : null;
      const label = `Add ${stepNames[kind]}`;
      const props = {
        "aria-label": label, "aria-description": unavailable ?? descriptions[kind],
        className: cn(tool, "gap-1.5 text-s font-medium @min-[76rem]/playbook:w-auto @min-[76rem]/playbook:px-2.5"),
        disabled: busy || !!unavailable, tooltip: unavailable ? `${stepNames[kind]} · ${unavailable}` : label,
      };
      const content = <>
        <StepIcon action={{ kind }} bare />
        <span className="hidden @min-[76rem]/playbook:inline">{stepNames[kind]}</span>
      </>;
      return kind === "image" || kind === "document"
        ? <FilePicker key={kind} kind={kind} onFiles={onFiles} {...props}>{content}</FilePicker>
        : <Button key={kind} {...props} onClick={() => { onPan(false); onAdd(kind); }}>{content}</Button>;
    })}
  </div>;
}

interface ViewToolsProps {
  empty: boolean;
  onFit(): void;
  onArrange?: () => void;
}

export function PlaybookViewTools({ empty, onFit, onArrange }: ViewToolsProps) {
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
      disabled={empty} onClick={onArrange}><Layers className="size-5" /></Button>}
  </div>;
}
