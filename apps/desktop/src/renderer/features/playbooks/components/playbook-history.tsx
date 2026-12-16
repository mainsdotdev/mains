import { useLayoutEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import type { Assistant } from "@mains/contracts/assistants";
import { playbookInProgress, type Playbook, type PlaybookAttempt, type PlaybookRun } from "@mains/contracts/playbooks";
import { Button, HorizontalFadeScroller, Select, Textarea } from "@/components/ui";
import { Calendar, CheckCircle, ChevronLeft, Close, Refresh, Stop } from "@/components/ui/icons";
import { AssistantAvatar } from "@/features/assistants/components/assistant-avatar";
import { assistantHref } from "@/features/assistants/lib/assistant-navigation";
import { errorText } from "@/features/assistants/lib/assistant-ui";
import { useJumpToRun, type RunJumpTarget } from "@/features/workspace/hooks/use-jump-to-run";
import { cn } from "@/lib/cn";
import { formatDurationMs } from "@/lib/format";
import { useCancelPlaybookRunMutation, useDecidePlaybookMutation, useRetryPlaybookStepMutation } from "@/lib/redux/api/playbooksApi";
import { getTransport } from "@/lib/transport";
import { statusName, stepTitle, timeLabel } from "../lib/steps";
import { PlaybookStatusBadge } from "./playbook-status-badge";
import { RunStepDetail } from "./run-step-detail";
import { StepIcon } from "./step-icon";

const sources = { test: "Step test", manual: "Manual", schedule: "Scheduled", webhook: "Webhook" };

interface Props {
  book: Playbook;
  run: PlaybookRun;
  mates: Assistant[];
  inspected?: PlaybookAttempt;
  onInspect(id: string, followStep?: string): void;
  onChoose(id: string): void;
  onClose(): void;
}

export function PlaybookHistory({ book, run, mates, inspected, onInspect, onChoose, onClose }: Props) {
  const navigate = useNavigate();
  const jumpToRun = useJumpToRun();
  const [decide] = useDecidePlaybookMutation();
  const [retry] = useRetryPlaybookStepMutation();
  const [cancel] = useCancelPlaybookRunMutation();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const [reason, setReason] = useState({ id: "", text: "" });
  const latest = new Map(run.attempts.map(a => [a.stepId, a]));
  const steps = run.snapshot.steps;
  const selected = steps.find(step => step.id === inspected?.stepId);
  const mate = selected?.kind === "mate" && inspected?.assignmentId ? mates.find(m => m.id === selected.assistantId) : undefined;
  const chat: RunJumpTarget | undefined = selected?.kind === "run" && selected.providerId && inspected?.workerRunId ? {
    id: inspected.workerRunId, providerId: selected.providerId, workspaceId: selected.workspaceId,
    mode: selected.workspaceId ? "developer" : "work", spaceId: null, collectionId: null,
  } : undefined;
  const failed = [...latest.values()].filter(a => a.status === "failed" && !a.trace?.late && a.trace?.port !== "fallback"
    && !steps.some(s => s.id === a.stepId && (s.kind === "parallel" || s.kind === "merge"))
    && (!a.trace?.group || latest.get(a.trace.group)?.status === "failed"));
  const waiting = run.attempts.find(a => a.status === "waiting");
  const target = failed.find(a => a.stepId === inspected?.stepId);
  const attempt = waiting ?? target ?? failed.at(-1) ?? inspected;
  const delivery = selected?.kind === "output";
  const retryable = !!target && (run.status === "failed" || run.status === "partial");
  const pageId = selected?.kind === "output" && selected.destination === "atlas" && run.deliveries
    ? run.deliveries.find(item => item.stepId === selected.id)?.pageId : run.pageId;
  const note = reason.id === attempt?.id ? reason.text : "";
  const reviewing = run.status === "waiting" && inspected === attempt && selected?.kind === "approval";
  const elapsed = run.finishedAt != null ? run.finishedAt - run.startedAt : null;
  const history = book.history.some(item => item.id === run.id) ? book.history : [run, ...book.history];
  const decideStep = async (action: "approve" | "reject" | "cancel" | "retry") => {
    if (lock.current || !attempt) return;
    const owner = getTransport();
    const input = { runId: run.id, attemptId: attempt.id };
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      if (action === "cancel") await cancel(run.id).unwrap();
      else if (action === "retry") await retry(input).unwrap();
      else await decide({ ...input, approved: action === "approve", ...(action === "reject" && note.trim() && { note: note.trim() }) }).unwrap();
    } catch (cause) {
      if (owner === getTransport()) setError(errorText(cause));
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };

  return <section aria-label="Run history" className={cn("flex min-h-0 flex-col gap-3 p-4 text-s",
    run.attempts.length > 1 && "h-(--history-height)")}>
    <header className="flex flex-wrap items-center gap-2">
      <h2 className="text-sm font-medium">Run history</h2>
      <div role="status" className="flex"><PlaybookStatusBadge status={run.status} /></div>
      <div className="ml-auto flex items-center gap-2">
        {elapsed != null && <span className="text-xs text-primary-500 tabular-nums" title="Run duration">
          {elapsed < 1000 ? "<1s" : formatDurationMs(elapsed)}
        </span>}
        <Button variant="icon" aria-label="Close run history" onClick={onClose}><Close /></Button>
      </div>
    </header>
    <Select aria-label="Choose run" className="w-full min-w-0" value={run.id} onChange={onChoose}
      options={history.map(item => ({
        value: item.id, label: `${timeLabel(item.startedAt, true)} · ${sources[item.source]}`,
        selectedIcon: <Calendar aria-hidden className="size-4 text-primary-500" />,
        description: `${item.id === book.latest?.id ? "Latest · " : ""}${statusName(item.status)}`,
      }))} />
    {inspected && selected ? <>
      <RunSteps run={run} mates={mates} inspected={inspected} onInspect={onInspect} />
      <RunStepDetail key={inspected.id} run={run} step={selected} attempt={inspected} reviewing={reviewing} mates={mates} onInspect={onInspect} />
    </> : <p className="py-6 text-center text-primary-500">No steps recorded yet.</p>}
    {reviewing && attempt && <Textarea aria-label="Rejection reason" placeholder="Reason for rejecting (optional)"
      maxLength={2000} className="min-h-14 text-s" value={note} onChange={e => setReason({ id: attempt.id, text: e.target.value })} />}
    {(mate || chat || pageId || playbookInProgress(run.status) || retryable) &&
      <footer className="flex flex-wrap items-center justify-end gap-2">
        {chat && <Button variant="ghost" className="mr-auto" onClick={() => void jumpToRun(chat)}>Open run</Button>}
        {mate && inspected && <Button variant="ghost" className="mr-auto" onClick={() =>
          navigate(assistantHref(mate.id, inspected.workerRunId, inspected.workerRunId ? undefined : "tasks"))}>
          {inspected.workerRunId ? "Open Mate chat" : "Open assignments"}
        </Button>}
        {pageId && <Button variant="primary" onClick={() => navigate(`/atlas/${encodeURIComponent(pageId)}`)}>Open Atlas page</Button>}
        {retryable && <Button variant="secondary" className="gap-1.5" disabled={busy || !attempt}
          onClick={() => {
            if (attempt) onInspect(attempt.id, attempt.stepId);
            void decideStep("retry");
          }}>
          <Refresh aria-hidden className="size-4" />{delivery ? "Retry" : "Retry failed step"}
        </Button>}
        {playbookInProgress(run.status) && <Button variant="ghost" className="gap-1.5" disabled={busy || !attempt}
          onClick={() => void decideStep("cancel")}><Stop aria-hidden className="size-4" />Cancel run</Button>}
        {reviewing ? <>
          <Button variant="danger" disabled={busy} onClick={() => void decideStep("reject")}>Reject</Button>
          <Button variant="primary" className="gap-1.5" disabled={busy} onClick={() => void decideStep("approve")}>
            <CheckCircle aria-hidden className="size-4" />Approve
          </Button>
        </> : run.status === "waiting" && attempt &&
          <Button variant="primary" onClick={() => onInspect(attempt.id)}>Review result</Button>}
      </footer>}
    {error && <p role="alert" className="text-xs wrap-anywhere text-danger">{error}</p>}
  </section>;
}

function RunSteps({ run, mates, inspected, onInspect }: Pick<Props, "run" | "mates" | "inspected" | "onInspect">) {
  const rail = useRef<HTMLDivElement>(null);
  const current = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const row = rail.current;
    const selected = current.current;
    if (!row || !selected) return;
    // The observer runs on selection and when the panel or the selected step changes size.
    const observer = new ResizeObserver(() => {
      if (row.scrollWidth > row.clientWidth) selected.scrollIntoView({ block: "nearest", inline: "nearest" });
    });
    observer.observe(row);
    observer.observe(selected);
    return () => observer.disconnect();
  }, [inspected?.id]);

  // Keep absolute status labels and the space for the arrows inside the scrolling row.
  return <HorizontalFadeScroller ref={rail} arrows className="relative scroll-px-8 overscroll-x-contain" contentClassName="w-max">
    <ol aria-label="Steps in this run" className="flex items-center gap-1">
      {run.attempts.map((item, index) => {
        const step = run.snapshot.steps.find(step => step.id === item.stepId)!;
        const mate = step.kind === "mate" ? mates.find(m => m.id === step.assistantId) : undefined;
        const name = mate?.name ?? stepTitle(step, run.snapshot.steps);
        const label = item.attempt > 1 ? `${name} · Try ${item.attempt}` : name;
        const status = statusName(item.status, step.kind);
        const active = item === inspected;
        return <li key={item.id} className="flex items-center gap-1">
          {index > 0 && <ChevronLeft aria-hidden className="size-3 rotate-180 text-primary-400 dark:text-primary-600" />}
          <Button ref={active ? current : undefined} aria-pressed={active} aria-label={`${label} · ${status}`}
            tooltip={`${label} · ${status}`} onClick={() => onInspect(item.id)}
            className={cn("flex h-8 items-center gap-1.5 rounded-xl px-2.5 text-xs font-medium",
              active ? "bg-primary-100 dark:bg-primary/10" : "button-quiet text-primary-600 dark:text-primary-400")}>
            {mate ? <AssistantAvatar avatar={mate.avatar} seed={mate.id} className="size-4" animated={false} />
              : <StepIcon action={step} bare small />}
            <span className="max-w-32 truncate">{label}</span>
            {item.status !== "completed" && <PlaybookStatusBadge status={item.status} iconOnly />}
          </Button>
        </li>;
      })}
    </ol>
  </HorizontalFadeScroller>;
}
