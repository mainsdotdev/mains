import { nanoid } from "@reduxjs/toolkit";
import { useNavigate } from "react-router-dom";
import type { Assistant } from "@mains/contracts/assistants";
import { evaluateRule, isPlaybookFile, isPlaybookTask, PLAYBOOK_MAX_STEPS, ruleOperators, stepPorts, upstream, type PlaybookStep } from "@mains/contracts/playbooks";
import { Button, Input, Label, SegmentedTabs, Select, Textarea, Toggle } from "@/components/ui";
import { Close, Plus } from "@/components/ui/icons";
import { useGetAppSettingsQuery } from "@/lib/redux/api/appSettingsApi";
import { canConnect, connect, describeStep, operatorLabels, portLabel, stepTitle } from "../lib/steps";
import { Field } from "./step-fields";

type Props = { step: PlaybookStep; steps: PlaybookStep[]; onChange(step: PlaybookStep): void };
const help = "text-xs leading-5 text-primary-500";
const choices = (count: number, min = 1) => Array.from({ length: count - min + 1 }, (_, i) => ({ value: String(i + min), label: String(i + min) }));

function Switch({ label, description, checked, onChange }: {
  label: string; description?: string; checked: boolean; onChange(enabled: boolean): void;
}) {
  return <div className="flex items-center justify-between gap-2">
    <div className="flex min-w-0 flex-col gap-0.5">
      <Label as="span">{label}</Label>
      {description && <p className={help} role="status">{description}</p>}
    </div>
    <Toggle aria-label={label} enabled={checked} onChange={onChange} />
  </div>;
}

function ModelHint() {
  const { currentData } = useGetAppSettingsQuery();
  const navigate = useNavigate();
  return <p className={help}>
    {currentData?.playbookCondition?.model ? "Change the shared Agent Condition model in " : "Before running, choose an Agent Condition model in "}
    <button type="button" className="text-accent" onClick={() => navigate("/settings?section=playbooks")}>Settings → Playbooks</button>.
  </p>;
}

export function RulePreview({ step, input }: { step: Extract<PlaybookStep, { kind: "condition" }>; input: string }) {
  let exit;
  try {
    exit = step.exits[evaluateRule(step, input) ? 0 : 1];
  } catch (error) {
    return <p className="text-xs text-danger" role="alert">{(error as Error).message}</p>;
  }
  return <p className="text-s" role="status">Preview · {exit.label}{exit.end && " · End run"}</p>;
}

export function FlowFields({ step, steps, onChange }: Props) {
  if (isPlaybookTask(step)) {
    const parents = upstream(steps, step.id);
    if (parents.some(parent => parent.kind === "parallel" && !parents.some(s => s.id === parent.mergeId))) {
      return <p className={help}>Merge manages retries for this branch. Fallback is unavailable inside Parallel.</p>;
    }
    return <>
      <Switch label="Retry" checked={!!step.retries} onChange={enabled => onChange({ ...step, retries: enabled ? 1 : 0 })} />
      {!!step.retries && <Field label="Extra attempts">
        <Select aria-label="Extra attempts" value={String(step.retries)} options={choices(2)}
          onChange={value => onChange({ ...step, retries: Number(value) })} />
        <p className={help}>Retry after 5 seconds{step.retries === 2 && " and again after 15 seconds"} only if the task safely failed to start.</p>
      </Field>}
      <Switch label="Fallback" checked={!!step.fallback} onChange={enabled => onChange({ ...step, fallback: enabled,
        links: step.links.filter(edge => enabled || edge.port !== "fallback") })} />
      {step.fallback && <p className={help}>Send the original input and error to the fallback after a confirmed failure.</p>}
    </>;
  }
  if (step.kind === "condition") return <>
    <div className="flex items-center justify-between gap-2">
      <Label as="span">Decision</Label>
      <SegmentedTabs aria-label="Decision" semantics="radiogroup" className="w-fit" disabled={step.exits.length > 2}
        options={[{ value: "rule", label: "Rule" }, { value: "ai", label: "Agent" }] as const} value={step.mode}
        onChange={mode => {
          if (mode === "ai") { onChange({ ...step, mode }); return; }
          const exits = step.exits.slice(0, 2).map((exit, i) => ({ ...exit, label: i ? "No" : "Yes" }));
          onChange({ ...step, mode, exits, links: step.links.filter(e => exits.some(exit => exit.id === e.port)) });
        }} />
    </div>
    {step.exits.length > 2 && <p className={help}>Keep two exits to switch back to Rule.</p>}
    {step.mode === "rule" ? <>
      <Field label="Field">
        <Input aria-label="Field" placeholder="Entire input or a field like data.priority" value={step.field} maxLength={200}
          onChange={event => onChange({ ...step, field: event.target.value })} />
      </Field>
      <div className="grid grid-cols-2 gap-2">
        <Field label="Comparison">
          <Select aria-label="Comparison" value={step.operator} options={ruleOperators.map(value => ({ value, label: operatorLabels[value] }))}
            onChange={operator => onChange({ ...step, operator })} />
        </Field>
        {step.operator !== "exists" && <Field label="Value">
          <Input aria-label="Value" value={step.value} maxLength={1000} onChange={event => onChange({ ...step, value: event.target.value })} />
        </Field>}
      </div>
    </> : <Field label="How should the agent choose an exit?">
      <Textarea aria-label="Decision instructions" placeholder="Describe when to choose each exit" value={step.criteria}
        maxLength={6000} onChange={event => onChange({ ...step, criteria: event.target.value })} />
      <ModelHint />
    </Field>}
  </>;
  if (step.kind === "parallel") return <>
    {step.links.length >= 3 && <Field label="Concurrent tasks">
      <Select aria-label="Concurrent tasks" value={String(step.limit)} options={[...choices(step.links.length, 2), { value: "all", label: "All" }]}
        onChange={limit => onChange({ ...step, limit: limit === "all" ? limit : Number(limit) })} />
    </Field>}
    <p className={help}>Connect each branch through one or more Mates or Runs to this group’s Merge. Tasks sharing a Mate or workspace run in order.</p>
  </>;
  if (step.kind !== "merge") return null;
  const fork = steps.find(s => s.kind === "parallel" && s.mergeId === step.id);
  const count = fork?.kind === "parallel" ? fork.branches.length : 2;
  const description = step.threshold === null ? "Wait for all branches."
    : step.threshold === 1 ? "Continue as soon as one branch succeeds."
    : `Continue as soon as ${step.threshold} branches succeed.`;
  return <>
    <Switch label="Continue early" description={description} checked={step.threshold !== null}
      onChange={enabled => onChange({ ...step, threshold: enabled ? 1 : null })} />
    {step.threshold !== null &&
      <Field label="Successful results needed">
        <Select aria-label="Successful results needed" value={String(step.threshold)}
          options={[{ value: "1", label: "First successful result" }, ...choices(count, 2)]}
          onChange={value => onChange({ ...step, threshold: Number(value) })} />
        <p className={help}>Remaining tasks already running finish in Run history. Later results won’t change the report.</p>
      </Field>}
    <Field label="Combine results">
      <Select aria-label="Combine results" value={step.format} options={[
        { value: "sections", label: "Sections by task" }, { value: "text", label: "Plain text" }, { value: "json", label: "JSON" },
      ]} onChange={format => onChange({ ...step, format })} />
    </Field>
    <Field label="On failure">
      <Select aria-label="On failure" value={step.failure} options={[
        { value: "stop", label: "Stop" }, { value: "continue", label: "Continue with successful results" },
        { value: "retry", label: "Retry failed tasks" },
      ]} onChange={failure => onChange({ ...step, failure })} />
      {step.failure === "retry" && <p className={help}>Retry safe, temporary failures twice, after 5 and 15 seconds. Only Merge controls retries here.</p>}
      {step.failure === "continue" && <p className={help}>Stop if no branch succeeds.</p>}
    </Field>
  </>;
}

export function Connections({ step, steps, mates, onChange }: Props & { mates: Assistant[] }) {
  const ports = stepPorts(step);
  const editable = step.kind === "condition" && step.mode === "ai";
  const parallel = step.kind === "parallel";
  const file = isPlaybookFile(step);
  return <>
    {ports.map((port, index) => {
      const name = portLabel(step, port);
      const targets = step.links.filter(e => e.port === port).map(e => e.to);
      const multiple = targets.length && targets.every(id => steps.some(s => s.kind === "output" && s.id === id));
      const candidates = step.kind === "condition" && step.exits[index].end
        ? steps.map(s => s.id === step.id ? { ...step, exits: step.exits.map(e => e.id === port ? { ...e, end: false } : e) } : s)
        : steps;
      const options = (replace?: string) => steps.filter(s => canConnect(candidates, step.id, s.id, port, replace)).map(item => ({
        value: item.id, label: item.kind === "mate" ? mates.find(m => m.id === item.assistantId)?.name ?? "Mate" : stepTitle(item, steps),
        description: (item.kind === "output" && item.title || describeStep(item)).slice(0, 60),
      }));
      const linkTo = (to: string, previous?: string) => {
        const updated = connect(steps, step.id, to || null, port, previous).find(s => s.id === step.id)!;
        onChange(updated);
      };
      const more = file && targets.length ? options() : multiple ? options().filter(o => steps.some(s => s.id === o.value && s.kind === "output")) : [];
      const exit = step.kind === "condition" ? step.exits[index] : null;
      return <div className="space-y-1.5" key={port}>
        <div className="flex items-center gap-2">
          {editable ? <Input aria-label={`Exit ${index + 1} name`} value={step.exits[index].label} maxLength={64} placeholder="Exit name"
            onChange={event => onChange({ ...step, exits: step.exits.map(e => e.id === port ? { ...e, label: event.target.value } : e) })} />
            : <Label as="span" className="flex-1">{name}</Label>}
          {(editable || parallel) && ports.length > 2 && <Button variant="icon" aria-label={`Remove ${name}`} onClick={() => {
            const links = step.links.filter(e => e.port !== port);
            if (parallel) onChange({ ...step, branches: ports.filter(p => p !== port), links });
            else onChange({ ...step, exits: step.exits.filter(e => e.id !== port), links });
          }}><Close /></Button>}
        </div>
        {(targets.length ? targets : [""]).map((target, i) =>
          <Select key={target} aria-label={i ? `${name} ${i + 1}` : name} size="sm" value={exit?.end ? "end-run:" : target}
            options={[{ value: "", label: "No connection" }, ...(exit && targets.length < 2 ? [{ value: "end-run:", label: "End run" }] : []),
              ...options(target).filter(o => !targets.includes(o.value) || o.value === target)]}
            onChange={id => {
              if (step.kind !== "condition" || (!exit?.end && id !== "end-run:")) { linkTo(id, target); return; }
              const end = id === "end-run:";
              onChange({ ...step, exits: step.exits.map(e => e.id === port ? { ...e, end } : e),
                links: [...step.links.filter(e => e.port !== port), ...(id && !end ? [{ port, to: id }] : [])] });
            }} />)}
        {more.length > 0 && <Select aria-label={file ? "Add another Mate or Run" : `Add Output to ${name}`} value="" size="sm"
          placeholder={file ? "Add another Mate or Run" : "Add another Output"} options={more} onChange={id => linkTo(id)} />}
      </div>;
    })}
    {(editable || parallel) && ports.length < PLAYBOOK_MAX_STEPS && <Button variant="secondary" className="w-full gap-1" onClick={() => {
      if (parallel) onChange({ ...step, branches: [...step.branches, nanoid()] });
      else onChange({ ...step, exits: [...step.exits, { id: nanoid(), label: `Exit ${ports.length + 1}` }] });
    }}><Plus className="size-4" />{parallel ? "Add branch" : "Add exit"}</Button>}
  </>;
}
