import { VariableText } from "./variable-text";
import type { ReactNode } from "react";
import type { Assistant } from "@mains/contracts/assistants";
import type { PlaybookFile, PlaybookStep } from "@mains/contracts/playbooks";
import { PROVIDER_IDS } from "@mains/contracts/provider-ids";
import { Input, Label, Select, Textarea } from "@/components/ui";
import { AssistantAvatar } from "@/features/assistants/components/assistant-avatar";
import { useRoutineWorkspaces, WORK_LOCATION } from "@/features/assistants/components/routine-workspaces";
import { formatModelDisplayName, resolveModelDisplayName } from "@/lib/model-display";
import { getProviderVariantById } from "@/lib/provider-variants";
import { useGetAccountQuery } from "@/lib/redux/api/accountApi";
import { useGetProviderModelsQuery } from "@/lib/redux/api/providersApi";

type Change = (step: PlaybookStep) => void;
type StepOf<K extends PlaybookStep["kind"]> = Extract<PlaybookStep, { kind: K }>;

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return <div className="flex flex-col gap-1.5"><Label as="span">{label}</Label>{children}</div>;
}

function WorkspaceField({ step, onChange }: { step: StepOf<"mate">; onChange: Change }) {
  const { currentData: account } = useGetAccountQuery();
  const { options, isError } = useRoutineWorkspaces(account?.id ?? "");
  return <Field label="Work in">
    <Select aria-label="Work in" animationDirection="down" value={step.workspaceId ?? ""}
      placeholder="Choose a workspace" options={[WORK_LOCATION, ...options]}
      onChange={workspaceId => onChange({ ...step, workspaceId: workspaceId || null })} />
    {isError && <p className="text-xs text-danger">Could not load workspaces</p>}
  </Field>;
}

interface Props {
  steps: PlaybookStep[];
  step: Exclude<PlaybookStep, { kind: "entry" } | PlaybookFile>;
  mates: Assistant[];
  onChange: Change;
  compact?: boolean;
}

const compactInput = "w-full min-h-0 resize-none rounded-xl bg-primary-50 px-2.5 py-1.5 text-s leading-[18px] dark:bg-primary/5";
const compactSelect = "focus-visible:ring-0 focus-visible:ring-offset-0 focus-visible:bg-primary-100 dark:focus-visible:bg-primary/10";

function MatePicker({ step, mates, onChange, compact }: Omit<Props, "steps"> & { step: StepOf<"mate"> }) {
  const { currentData: claude = [] } = useGetProviderModelsQuery(PROVIDER_IDS.claude, {
    skip: !mates.some(mate => mate.providerId === PROVIDER_IDS.claude),
  });
  const { currentData: codex = [] } = useGetProviderModelsQuery(PROVIDER_IDS.codex, {
    skip: !mates.some(mate => mate.providerId === PROVIDER_IDS.codex),
  });
  const options = mates.map(mate => {
    const variant = getProviderVariantById(mate.providerId)?.variant;
    const models = variant === "claude" ? claude : variant === "codex" ? codex : [];
    const name = resolveModelDisplayName(mate.model, models, variant);
    const model = formatModelDisplayName(name, variant);
    const label = model ? `${mate.name} (${model})` : mate.name;
    return {
      value: mate.id, label,
      labelContent: <span title={label}>{mate.name}{model && <span className="text-primary-600 dark:text-primary-400"> ({model})</span>}</span>,
      icon: <AssistantAvatar avatar={mate.avatar} seed={mate.id} className="size-5" animated={false} />,
    };
  });
  return <Select aria-label="Assigned Mate" size="sm" searchable value={step.assistantId ?? ""}
    className={compact ? compactSelect + " h-8 px-2.5 py-1" : undefined}
    placeholder={step.assistantId ? "Choose a different Mate" : "Choose a Mate"}
    options={options} emptyMessage="No available Mates"
    onChange={assistantId => onChange({ ...step, assistantId })} />;
}

export function StepFields({ step, steps, mates, onChange, compact = false }: Props) {
  const textClass = compact ? compactInput + " flex-1" : "min-h-32 leading-5";
  switch (step.kind) {
    case "condition": case "parallel": case "merge": return null;
    case "prompt": {
      const text = <VariableText step={step} steps={steps} mates={mates} compact={compact} className={textClass} onChange={onChange} />;
      return compact ? text : <Field label="Prompt text">
        {text}
        <p className="text-xs leading-5 text-primary-500">The Mate receives all connected prompts together in the order you added them.</p>
      </Field>;
    }
    case "mate": {
      const picker = <MatePicker step={step} mates={mates} onChange={onChange} compact={compact} />;
      const instructions = <VariableText step={step} steps={steps} mates={mates} compact={compact} className={textClass} onChange={onChange} />;
      if (compact) return <>{instructions}{picker}</>;
      return <>
        <Field label="Assigned Mate">
          {picker}
          {!mates.length && <p className="text-xs text-primary-500">Create a Mate in the sidebar or finish setting up an existing one.</p>}
        </Field>
        <WorkspaceField step={step} onChange={onChange} />
        <Field label="Instructions">
          {instructions}
          <p className="text-xs leading-4.5 text-primary-500">Connected prompts and the previous result are included automatically. The Mate uses its own tools and permissions.</p>
        </Field>
      </>;
    }
    case "approval": {
      const question = <Textarea aria-label="Approval question" className={textClass} value={step.question} maxLength={500}
        placeholder="What should I ask before continuing?" onChange={event => onChange({ ...step, question: event.target.value })} />;
      return compact ? question : <Field label="Approval question">
        {question}
        <p className="text-xs leading-5 text-primary-500">Review the previous result before continuing. Reject sends the result and your optional note to the connected branch. Without a Reject connection the run ends.</p>
      </Field>;
    }
    case "output": {
      const destination = <Select aria-label="Destination" size="sm" value={step.destination}
        className={compact ? compactSelect : undefined}
        options={[{ value: "notification", label: "In-app notification" }, { value: "atlas", label: "Atlas page" }]}
        onChange={destination => onChange({ ...step, destination })} />;
      const title = <Input aria-label="Output title" maxLength={120} placeholder="Use playbook name" value={step.title}
        className={compact ? compactInput + " flex-1" : undefined}
        onChange={event => onChange({ ...step, title: event.target.value })} />;
      if (compact) return <>
        {destination}
        <label className="flex min-h-0 flex-1 items-center gap-2 pl-2 text-xs text-primary-500">
          Title
          {title}
        </label>
      </>;
      return <>
        <Field label="Destination">{destination}</Field>
        <Field label="Title">{title}</Field>
        <p className="text-xs leading-5 text-primary-500">{step.destination === "notification"
          ? "A notification opens the full result in run history." : "Each completed run saves its result as a new page in Atlas."}</p>
      </>;
    }
  }
}
