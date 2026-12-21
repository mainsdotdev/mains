import { Fragment, useLayoutEffect } from "react";
import { Handle, Position, useUpdateNodeInternals, type Node, type NodeProps } from "@xyflow/react";
import type { Assistant } from "@mains/contracts/assistants";
import { acceptsPlaybookInput, isPlaybookFile, type Playbook, type PlaybookStatus, type PlaybookStep } from "@mains/contracts/playbooks";
import { Button } from "@/components/ui";
import { Maximize } from "@/components/ui/icons";
import { AssistantAvatar } from "@/features/assistants/components/assistant-avatar";
import { formatScheduleDate } from "@/features/pulse/lib/schedule-date";
import { cn } from "@/lib/cn";
import { describeStep, openPorts, portLabel, stepNames } from "../lib/steps";
import { PlaybookStatusBadge } from "./playbook-status-badge";
import { FileCard } from "./file-card";
import { StepFields } from "./step-fields";
import { StepIcon } from "./step-icon";
import { CanvasLockButton, LockBadge, type LockAction } from "./canvas-lock";

export interface CardEditor extends Pick<Playbook, "webhookEntryIds" | "liveWebhookEntryIds"> {
  mates: Assistant[];
  onCreateMate?(): void;
  published: boolean;
  onSelect(id: string): void;
  onEdit(step: PlaybookStep): void;
  onExpand(id: string, opener: HTMLButtonElement): void;
}

export type Card = Node<LockAction & {
  step: PlaybookStep;
  steps: PlaybookStep[];
  retryOutput?(id: string): void;
  mate?: Assistant;
  status?: PlaybookStatus;
  label: string;
  description: string;
  editor?: CardEditor;
}, "playbook">;

type Entry = Extract<PlaybookStep, { kind: "entry" }>;

function entryDetails(step: Entry, editor?: CardEditor) {
  if (step.webhook) {
    if (!editor) return "Incoming POST request";
    if (editor.liveWebhookEntryIds.includes(step.id)) return "Listening for events";
    return editor.webhookEntryIds.includes(step.id) ? "Registered · Not enabled" : "Expand to register a webhook";
  }
  if (!step.timing) return editor ? "Expand to change the trigger" : null;
  const { schedule } = step.timing;
  return schedule ? `From ${formatScheduleDate(schedule.startDate)}` : null;
}

function EntrySummary({ step, editor }: { step: Entry; editor?: CardEditor }) {
  const subtitle = entryDetails(step, editor);
  return <div className="flex min-h-0 flex-1 flex-col justify-center gap-1 px-1">
    <p className="line-clamp-2 text-s leading-[18px]">{describeStep(step)}</p>
    {subtitle && <p className="truncate text-xs text-primary-500" title={subtitle}>{subtitle}</p>}
  </div>;
}

export function StepCard({ data: { step, steps, retryOutput, mate, status, label, description, editor, locked, onToggleLock }, selected, isConnectable }: NodeProps<Card>) {
  const title = step.kind === "entry" || step.kind === "parallel" || step.kind === "run" ? label : stepNames[step.kind];
  const ports = openPorts(step);
  const showLabels = ports.length > 1 || (step.kind === "condition" && ports.length === 1);
  const portKey = ports.join(".");
  const updateNodes = useUpdateNodeInternals();
  useLayoutEffect(() => { updateNodes(step.id); }, [updateNodes, step.id, portKey]);
  const editable = !!editor && isConnectable;
  return <div className="playbook-step group/step flex h-full flex-col gap-0.5 text-left"
    onFocus={() => { if (editable && !selected) editor.onSelect(step.id); }}
    onKeyDown={event => {
      // Closing settings returns focus to Expand. Let canvas shortcuts reach it here.
      if ((event.metaKey || event.ctrlKey) && event.target instanceof HTMLButtonElement) return;
      // Text selection, arrow keys and Space belong to the focused field, not the graph.
      event.stopPropagation();
      if (event.key === "Escape" && !event.defaultPrevented && !event.nativeEvent.isComposing &&
        event.target instanceof HTMLElement && event.currentTarget.contains(event.target)) {
        event.currentTarget.closest<HTMLElement>(".react-flow__node")?.focus({ preventScroll: true });
      }
    }}>
    <div className="flex h-6 shrink-0 items-center gap-1 pl-0.5 text-xs">
      {!editor && mate ? <AssistantAvatar avatar={mate.avatar} className="size-4" seed={mate.id} animated={false} />
        : <StepIcon action={step} bare small />}
      <span className="min-w-0 flex-1 truncate font-medium">{editor ? title : label}</span>
      {status && <PlaybookStatusBadge status={status} stepKind={step.kind} />}
      {step.kind === "entry" && step.timing && editor && !status &&
        <span className="text-primary-500">{editor.published ? "Scheduled" : "Draft schedule"}</span>}
      {editor && <div inert={!editable} className="nodrag nopan flex">
        <div className="relative grid size-6 place-items-center">
          {locked && <LockBadge className="absolute group-hover/step:hidden group-focus-within/step:hidden pointer-coarse:hidden" />}
          <CanvasLockButton name={title + " step"} locked={locked} onToggleLock={onToggleLock}
            className="grid size-6 place-items-center rounded-lg text-primary-500 opacity-0 hover:bg-primary-500/10 group-hover/step:opacity-100 group-focus-within/step:opacity-100 pointer-coarse:opacity-100" />
        </div>
        <Button variant="icon" iconSize="sm" aria-label={`Expand ${title} step`} aria-haspopup="dialog" tooltip="Expand step"
          className="opacity-0 group-hover/step:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100"
          onClick={event => {
            event.stopPropagation();
            if (editable) editor.onExpand(step.id, event.currentTarget);
          }}>
          <Maximize aria-hidden />
        </Button>
      </div>}
    </div>
    <div className={cn("playbook-step-body relative flex min-h-0 flex-1 flex-col rounded-2xl border bg-primary p-2 shadow-sm dark:bg-primary-900",
      showLabels && "pr-20",
      selected ? "border-accent ring-2 ring-accent/10" : "border-primary-950/5 dark:border-primary/8")}>
      {acceptsPlaybookInput(step.kind) && <Handle type="target" position={Position.Left} isConnectable={isConnectable} />}
      {isPlaybookFile(step) ? <FileCard file={step} /> : step.kind === "entry" ? <EntrySummary step={step} editor={editor} /> : ["condition", "parallel", "merge"].includes(step.kind)
        ? <div className="flex min-h-0 flex-1 flex-col justify-center gap-1 px-2 text-s">
          <p className="text-xs text-primary-500">{step.kind === "condition" ? step.mode === "ai" ? "Agent decision" : "Rule" :
            step.kind === "merge" ? "Combine results" : "Run together"}</p>
          <p className="line-clamp-3 wrap-anywhere">{describeStep(step)}</p>
        </div> : editor ? <div inert={!editable} className="nodrag nopan nowheel flex min-h-0 flex-1 flex-col gap-1.5"
        onDoubleClick={event => event.stopPropagation()}>
        <StepFields compact steps={steps} step={step} mates={editor.mates} onCreateMate={editor.onCreateMate} onChange={editor.onEdit} />
      </div> : <p className="line-clamp-4 text-s leading-[18px] wrap-anywhere text-primary-600 dark:text-primary-300">{description}</p>}
      {step.kind === "output" && status === "failed" && retryOutput && <Button variant="secondary"
        className="nodrag nopan mt-auto" aria-label={`Retry ${step.title || describeStep(step)}`}
        onClick={event => { event.stopPropagation(); retryOutput(step.id); }}>Retry</Button>}
      {ports.map((port, i) => {
        const top = `${(i + 0.5) * 100 / ports.length}%`;
        const name = portLabel(step, port);
        return <Fragment key={port}>
          {showLabels && <span className={cn("absolute right-3 max-w-16 -translate-y-1/2 truncate text-[11px]",
            port === "fallback" ? "text-danger" : "text-primary-500")} style={{ top }} title={name}>{name}</span>}
          <Handle id={port} type="source" position={Position.Right} isConnectable={isConnectable} title={name}
            style={{ top, ...(port === "fallback" && { background: "var(--color-danger)" }) }} />
        </Fragment>;
      })}
    </div>
  </div>;
}
