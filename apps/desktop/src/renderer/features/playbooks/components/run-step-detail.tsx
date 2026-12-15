import { useId, useState } from "react";
import { matePromptText, type PlaybookAttempt, type PlaybookRun, type PlaybookStep } from "@mains/contracts/playbooks";
import { CopyButton, getSegmentedTabId, HorizontalFadeScroller, SegmentedTabs } from "@/components/ui";
import { AssistantCardReport } from "@/features/assistants/components/assistant-card-section";
import { errorText } from "@/features/assistants/lib/assistant-ui";
import { describeStep, timeLabel } from "../lib/steps";
import { PlaybookStatusBadge } from "./playbook-status-badge";

interface Props {
  run: PlaybookRun;
  step: PlaybookStep;
  attempt: PlaybookAttempt;
  reviewing: boolean;
}

interface Detail {
  value: "result" | "input" | "prompts" | "sources";
  label: string;
  text: string;
  evidence?: string[];
}

function stepSections({ run, step, attempt }: Props) {
  const sections: Detail[] = [];
  // Entry's generated timestamp is already shown as the run time.
  const result = step.kind === "approval" ? attempt.input
    : step.kind === "entry" && !attempt.input ? null : attempt.result;
  if (result) sections.push({ value: "result", label: "Result", text: result });
  if (attempt.input && attempt.input !== result) sections.push({ value: "input", label: "Input", text: attempt.input });
  if (step.kind === "mate") {
    const prompts = matePromptText(run.snapshot.steps, step.id);
    if (prompts) sections.push({ value: "prompts", label: "Prompts", text: prompts });
  }

  // Output and Approval forward the Mate's report unchanged. Keep its sources alongside it.
  let evidence = attempt.evidence;
  if (!evidence.length && attempt.input && (step.kind === "output" || step.kind === "approval")) {
    const previous = run.attempts.slice(0, run.attempts.indexOf(attempt)).reverse()
      .find(item => item.status === "completed" && item.evidence.length);
    if (previous?.result === attempt.input) evidence = previous.evidence;
  }
  if (evidence.length) sections.push({ value: "sources", label: `Sources (${evidence.length})`, text: evidence.join("\n"), evidence });
  return sections;
}

function DetailContent({ detail, step }: { detail: Detail; step: PlaybookStep }) {
  if (detail.evidence) return <AssistantCardReport result={null} evidence={detail.evidence} />;
  if (detail.value === "result" && step.kind !== "entry" && step.kind !== "prompt") {
    return <AssistantCardReport result={detail.text} evidence={[]} />;
  }
  return <p className="whitespace-pre-wrap">{detail.text}</p>;
}

export function RunStepDetail(props: Props) {
  const { run, step, attempt, reviewing } = props;
  const groupId = useId();
  const panelId = useId();
  const [selected, setSelected] = useState<Detail["value"]>();
  const sections = stepSections(props);
  const current = sections.find(item => item.value === selected) ?? sections[0];
  const tabs = sections.length > 1;
  const output = step.kind === "approval" ? run.snapshot.steps.find(item => item.kind === "output") : null;

  return <section aria-label={reviewing ? "Review result" : "Step details"}
    className="flex min-h-32 flex-auto flex-col gap-2 rounded-2xl bg-primary-100 p-3.5 dark:bg-primary-950/65">
    <div className="flex shrink-0 items-center justify-between gap-2">
      {tabs ? <HorizontalFadeScroller className="min-w-0" contentClassName="w-max">
        <SegmentedTabs id={groupId} panelId={panelId} variant="plain" aria-label="Step details"
          value={current.value} onChange={setSelected} options={sections} indicatorClassName="dark:bg-primary/10"
          className="[&>button]:px-2 [&>button]:text-xs" />
      </HorizontalFadeScroller> : <h3 className="text-xs font-medium text-primary-600 dark:text-primary-400">
        {current?.label ?? <PlaybookStatusBadge status={attempt.status} stepKind={step.kind} />}
      </h3>}
      {current && <CopyButton key={current.value} text={current.text} tooltip={`Copy ${current.value}`} />}
    </div>
    <div key={current?.value} id={panelId} role={tabs ? "tabpanel" : undefined}
      aria-labelledby={tabs ? getSegmentedTabId(groupId, current.value) : undefined} tabIndex={0}
      className="noscrollbar min-h-0 overflow-y-auto overscroll-contain space-y-2 leading-relaxed wrap-anywhere select-text">
      {step.kind === "output" && <h3 className="text-sm font-medium">{step.title.trim() || run.snapshot.title}</h3>}
      {step.kind === "approval" && <h3 className="text-sm font-medium">{step.question}</h3>}
      {output?.kind === "output" && <p className="text-xs text-primary-500">
        {output.destination === "atlas" ? "Atlas page" : "Notification"} · {output.title || run.snapshot.title}
      </p>}
      {run.source === "test" && <p className="text-xs text-primary-500">
        {step.kind === "output" ? "Output preview only. No delivery was made." : "Only the selected step ran."}
      </p>}
      {attempt.error && <p className="text-danger">{errorText(attempt.error)}</p>}
      {current ? <DetailContent detail={current} step={step} />
        : !attempt.error && step.kind !== "approval" && <p className="text-primary-600 dark:text-primary-400">
          {describeStep(step)}
          {step.kind === "entry" && <span className="block text-xs text-primary-500">{timeLabel(attempt.startedAt, true)}</span>}
        </p>}
    </div>
  </section>;
}
