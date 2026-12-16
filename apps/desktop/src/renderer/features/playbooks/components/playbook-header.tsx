import { useId, useState } from "react";
import { isPlaybookTask, taskPromptText, missingPlaybookSourceMessage, playbookSources, type PlaybookStep } from "@mains/contracts/playbooks";
import type { Assistant } from "@mains/contracts/assistants";
import { Button, DropdownMenu, DropdownMenuItem } from "@/components/ui";
import { Calendar, ChevronLeft, Clock, Edit, Eye, Play, Stop, Webhook } from "@/components/ui/icons";
import { describeStep, stepTitle } from "../lib/steps";
import { StepIcon } from "./step-icon";

const actionButton = "h-8 gap-1 rounded-[10px] px-2 text-xs @min-[32rem]/playbook:px-2.5";

interface ActionsProps {
  busy: boolean;
  active: boolean;
  steps: PlaybookStep[];
  mates: Assistant[];
  hasHistory: boolean;
  scheduled: boolean;
  hasLiveWebhook: boolean;
  canSchedule: boolean;
  needsReview: boolean;
  onHistory(): void;
  onSchedule(enabled: boolean): void;
  onRun(entryId: string): void;
  onError(message: string): void;
}

export function PlaybookActions({ busy, active, steps, mates, hasHistory, scheduled, hasLiveWebhook, canSchedule, needsReview,
  onHistory, onSchedule, onRun, onError }: ActionsProps) {
  const sources = playbookSources(steps);
  const chooseSource = !active && sources.length > 1;
  const startError = !active && !sources.length ? missingPlaybookSourceMessage(steps) : undefined;
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const id = useId();
  const webhooks = steps.filter(step => step.kind === "entry" && step.webhook).length;
  const hasTiming = steps.some(step => step.kind === "entry" && step.timing);
  const trigger = !webhooks ? "schedule" : hasTiming ? "triggers" : webhooks === 1 ? "webhook" : "webhooks";
  const actions = [
    ...(scheduled ? [{ label: hasLiveWebhook ? "Pause triggers" : "Pause schedule", Icon: Stop, disabled: busy, invoke: () => onSchedule(false), showLabel: !canSchedule }] : []),
    ...(canSchedule ? [{ label: `${scheduled ? "Update" : "Enable"} ${trigger}`, Icon: webhooks ? Webhook : Calendar, disabled: busy, invoke: () => onSchedule(true), showLabel: true }] : []),
    { label: "History", Icon: Clock, disabled: !hasHistory || busy, invoke: onHistory },
  ];
  const runLabel = active ? needsReview ? "Review" : "View run" : "Run";
  return <>
    <div className="flex items-center gap-0.5">
      {actions.map(({ label, Icon, disabled, invoke, showLabel }) =>
        <Button key={label} variant="icon" aria-label={label} tooltip={label} tooltipPosition="bottom"
          disabled={disabled} onClick={invoke} className={showLabel ? "@min-[64rem]/playbook:w-auto @min-[64rem]/playbook:gap-1 @min-[64rem]/playbook:px-1.5" : undefined}>
          <Icon aria-hidden />
          {showLabel && <span className="hidden text-xs font-medium @min-[64rem]/playbook:inline">{label}</span>}
        </Button>)}
    </div>
    <Button variant="primary" aria-label={runLabel} className={actionButton}
      disabled={busy} isLoading={!active && busy}
      aria-description={startError} tooltip={startError} tooltipPosition="bottom-left"
      aria-haspopup={chooseSource ? "menu" : undefined} aria-expanded={chooseSource ? !!anchor : undefined}
      aria-controls={chooseSource && anchor ? id : undefined}
      onMouseDown={event => { if (anchor) event.stopPropagation(); }}
      onKeyDown={event => {
        if (!chooseSource || event.key !== "ArrowDown") return;
        event.preventDefault();
        setAnchor(event.currentTarget.getBoundingClientRect());
      }}
      onClick={event => {
        if (active) onHistory();
        else if (startError) onError(startError);
        else if (chooseSource) setAnchor(anchor ? null : event.currentTarget.getBoundingClientRect());
        else onRun(sources[0].id);
      }}>
      {active ? <Eye className="size-3.5" /> : <Play className="size-3.5" />}
      <span className="hidden @min-[32rem]/playbook:inline">{runLabel}</span>
      {chooseSource && <ChevronLeft aria-hidden className="size-3 -rotate-90" />}
    </Button>
    {chooseSource && anchor && <DropdownMenu id={id} isOpen aria-label="Run from" scrollable
      minWidth={248} className="w-[248px]" position={{ x: anchor.right - 248, y: anchor.bottom + 12, anchorTop: anchor.top }}
      onClose={() => setAnchor(null)}>
      {sources.map(source => {
        const next = steps.find(step => step.id === source.links[0]?.to);
        const name = source.kind === "mate" ? mates.find(mate => mate.id === source.assistantId)?.name : undefined;
        const prompt = isPlaybookTask(source) && !source.instructions.trim() ? taskPromptText(steps, source.id) : "";
        return <DropdownMenuItem key={source.id} disabled={!next || busy}
          onClick={() => { setAnchor(null); onRun(source.id); }}>
          <StepIcon action={source} small />
          <span className="flex min-w-0 flex-col text-left">
            <span className="truncate">{name ?? stepTitle(source, steps)} · {prompt || describeStep(source)}</span>
            <span className="truncate text-xs text-primary-500">{next ? describeStep(next) : "Connect a step first"}</span>
          </span>
        </DropdownMenuItem>;
      })}
    </DropdownMenu>}
  </>;
}

export function EditPlaybookButton({ onClick }: { onClick(): void }) {
  return <Button variant="secondary" aria-label="Edit playbook" onClick={onClick} className={actionButton}>
    <Edit className="size-3.5" /><span className="hidden @min-[32rem]/playbook:inline">Edit playbook</span>
  </Button>;
}
