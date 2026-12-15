import { Handle, Position, type Node, type NodeProps } from "@xyflow/react";
import type { Assistant } from "@mains/contracts/assistants";
import { acceptsPlaybookInput, type Playbook, type PlaybookStatus, type PlaybookStep } from "@mains/contracts/playbooks";
import { Button } from "@/components/ui";
import { Maximize } from "@/components/ui/icons";
import { AssistantAvatar } from "@/features/assistants/components/assistant-avatar";
import { formatScheduleDate } from "@/features/pulse/lib/schedule-date";
import { cn } from "@/lib/cn";
import { describeStep, stepNames } from "../lib/steps";
import { PlaybookStatusBadge } from "./playbook-status-badge";
import { StepFields } from "./step-fields";
import { StepIcon } from "./step-icon";

export interface CardEditor extends Pick<Playbook, "webhookEntryIds" | "liveWebhookEntryIds"> {
  mates: Assistant[];
  published: boolean;
  onSelect(id: string): void;
  onEdit(step: PlaybookStep): void;
  onExpand(id: string, opener: HTMLButtonElement): void;
}

export type Card = Node<{
  step: PlaybookStep;
  mate?: Assistant;
  status?: PlaybookStatus;
  label: string;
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

export function StepCard({ data: { step, mate, status, label, editor }, selected, isConnectable }: NodeProps<Card>) {
  const title = step.kind === "entry" ? label : stepNames[step.kind];
  const editable = !!editor && isConnectable;
  return <div className="playbook-step group/step flex h-full flex-col gap-0.5 text-left"
    onFocus={() => { if (editable && !selected) editor.onSelect(step.id); }}
    onKeyDown={event => {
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
    <div className={cn("relative flex min-h-0 flex-1 flex-col rounded-2xl border bg-primary p-2 shadow-sm dark:bg-primary-900",
      selected ? "border-accent ring-2 ring-accent/10" : "border-primary-950/5 dark:border-primary/8")}>
      {acceptsPlaybookInput(step.kind) && <Handle type="target" position={Position.Left} isConnectable={isConnectable} />}
      {step.kind === "entry" ? <EntrySummary step={step} editor={editor} /> : editor ? <div inert={!editable} className="nodrag nopan nowheel flex min-h-0 flex-1 flex-col gap-1.5"
        onDoubleClick={event => event.stopPropagation()}>
        <StepFields compact step={step} mates={editor.mates} onChange={editor.onEdit} />
      </div> : <p className="line-clamp-4 text-s leading-[18px] wrap-anywhere text-primary-600 dark:text-primary-300">{describeStep(step)}</p>}
      {step.kind !== "output" && <Handle type="source" position={Position.Right} isConnectable={isConnectable} />}
    </div>
  </div>;
}
