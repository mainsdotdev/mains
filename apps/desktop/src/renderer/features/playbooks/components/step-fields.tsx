import { VariableText } from "./variable-text";
import type { ReactNode } from "react";
import type { Assistant } from "@mains/contracts/assistants";
import type { PlaybookFile, PlaybookStep } from "@mains/contracts/playbooks";
import { providerSupportsMode } from "@mains/contracts/modes";
import { LEGACY_COPILOT_PROVIDER_ID, PROVIDER_IDS } from "@mains/contracts/provider-ids";
import { Input, Label, ModelSelectField, Select, Textarea } from "@/components/ui";
import { Plus } from "@/components/ui/icons";
import { AssistantAvatar } from "@/features/assistants/components/assistant-avatar";
import { useRoutineWorkspaces, WORK_LOCATION } from "@/features/assistants/components/routine-workspaces";
import { useProviderModelCatalog } from "@/features/workspace/hooks/use-provider-model-catalog";
import { cn } from "@/lib/cn";
import { formatModelDisplayName, getModelPrettyName, resolveModelDisplayName } from "@/lib/model-display";
import { getProviderVariantById, pickDefaultEffort } from "@/lib/provider-variants";
import { useGetAccountQuery } from "@/lib/redux/api/accountApi";
import { useGetProviderModelsQuery, useGetProvidersQuery } from "@/lib/redux/api/providersApi";

type Change = (step: PlaybookStep) => void;
type StepOf<K extends PlaybookStep["kind"]> = Extract<PlaybookStep, { kind: K }>;

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return <div className="flex flex-col gap-1.5"><Label as="span">{label}</Label>{children}</div>;
}

function WorkspaceField({ step, onChange }: { step: StepOf<"mate" | "run">; onChange: Change }) {
  const { currentData: account } = useGetAccountQuery();
  const { options, isError } = useRoutineWorkspaces(account?.id ?? "");
  return <Field label="Work in">
    <Select aria-label="Work in" animationDirection="down" value={step.workspaceId ?? ""}
      placeholder="Choose a workspace" options={[WORK_LOCATION, ...options]}
      onChange={workspaceId => {
        const next = { ...step, workspaceId: workspaceId || null };
        if (next.kind === "run" && next.providerId && !providerSupportsMode(next.providerId, workspaceId ? "developer" : "work")) {
          onChange({ ...next, providerId: null, model: null, effortLevel: null });
        } else onChange(next);
      }} />
    {isError && <p className="text-xs text-danger">Could not load workspaces</p>}
  </Field>;
}

interface Props {
  steps: PlaybookStep[];
  step: Exclude<PlaybookStep, { kind: "entry" } | PlaybookFile>;
  mates: Assistant[];
  onCreateMate?(): void;
  onChange: Change;
  compact?: boolean;
}

const compactInput = "w-full min-h-0 resize-none rounded-xl bg-primary-50 px-2.5 py-1.5 text-s leading-[18px] dark:bg-primary/5";
const compactSelect = "focus-visible:ring-0 focus-visible:ring-offset-0 focus-visible:bg-primary-100 dark:focus-visible:bg-primary/10";

function MatePicker({ step, mates, onCreateMate, onChange, compact }: Omit<Props, "steps"> & { step: StepOf<"mate"> }) {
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
  return <Select aria-label="Assigned Mate" size="sm" searchable={mates.length > 0} value={onCreateMate ? "" : step.assistantId ?? ""}
    className={compact ? compactSelect + " h-8 px-2.5 py-1" : undefined}
    placeholder={step.assistantId ? "Choose a different Mate" : "Choose a Mate"}
    options={onCreateMate ? [{ value: "create", label: "Create Mate", icon: <Plus aria-hidden className="mr-1 size-4" /> }] : options}
    emptyMessage={mates.length ? "No matching Mates" : "No available Mates"}
    onChange={onCreateMate ?? (assistantId => onChange({ ...step, assistantId }))} />;
}

function RunPicker({ step, onChange, compact }: { step: StepOf<"run">; onChange: Change; compact: boolean }) {
  const mode = step.workspaceId ? "developer" : "work";
  const { data = [] } = useGetProvidersQuery();
  const providers = data.filter(p => p.kind === "agent_runtime" && p.isEnabled &&
    p.id !== LEGACY_COPILOT_PROVIDER_ID && providerSupportsMode(p.id, mode))
    .map(p => {
      const descriptor = getProviderVariantById(p.id);
      const Icon = descriptor?.accentIcon ?? descriptor?.icon;
      const label = descriptor?.label ?? p.displayName;
      return {
        value: p.id, label,
        icon: Icon && <span aria-hidden title={label} className="shrink-0"><Icon className={cn("size-3.5", descriptor?.accentClassName)} /></span>,
      };
    });
  const providerId = providers.find(p => p.value === step.providerId)?.value ?? "";
  const descriptor = getProviderVariantById(providerId);
  const variant = descriptor?.variant;
  const { providerModels, selectableModels, modelDisplayNames, modelEffortLevelsByDisplayName, isFetchingModels } =
    useProviderModelCatalog(providerId, variant, !providerId);
  const selected = providerModels?.find(item => item.id === step.model);
  // The two output labels take up the right side of a card with a fallback.
  const narrow = compact && step.fallback && !!descriptor;
  const className = compact ? cn(compactSelect, "h-8 gap-1 px-1.5 py-1 text-xxs [&>svg]:size-3", narrow && "[&>svg]:hidden") : undefined;
  const provider = <Select aria-label="Run provider" size="sm" value={providerId} options={providers}
    className={cn(className, compact && "[&>div]:gap-1.5", narrow && "justify-center [&_.truncate]:sr-only")} dropdownClassName="min-w-36"
    placeholder={compact ? "Provider" : "Choose a provider"} emptyMessage="No enabled providers for this mode"
    onChange={id => { if (id !== step.providerId) onChange({ ...step, providerId: id, model: null, effortLevel: null }); }} />;
  const model = <ModelSelectField key={providerId} aria-label="Run model" variant={variant}
    model={selected ? getModelPrettyName(selected, variant) : ""} models={modelDisplayNames}
    effortLevel={selected ? step.effortLevel ?? "" : ""} modelEffortLevelsByModel={modelEffortLevelsByDisplayName}
    triggerClassName={className}
    placeholder={compact ? "Model" : "Choose a model"} disabled={!providerId || (!providerModels && isFetchingModels)}
    onModelChange={(name, effort) => {
      const item = selectableModels.find(candidate => getModelPrettyName(candidate, variant) === name);
      if (!item) return;
      const preferred = item.id === step.model && step.effortLevel ? step.effortLevel : descriptor?.effortDefault ?? "medium";
      const level = effort ?? pickDefaultEffort(item.supportedEffortLevels, preferred);
      onChange({ ...step, model: item.id, effortLevel: level || null });
    }} />;
  if (compact) return <div className={cn("grid gap-1.5", narrow ? "grid-cols-[2rem_minmax(0,1fr)]" : "grid-cols-[5.5rem_minmax(0,1fr)]")}>
    {provider}{model}
  </div>;
  return <>
    <Field label="Provider">{provider}</Field>
    <Field label="Model">{model}</Field>
  </>;
}

export function StepFields({ step, steps, mates, onCreateMate, onChange, compact = false }: Props) {
  const textClass = compact ? compactInput + " flex-1" : "min-h-32 leading-5";
  switch (step.kind) {
    case "condition": case "parallel": case "merge": return null;
    case "prompt": {
      const text = <VariableText step={step} steps={steps} mates={mates} compact={compact} className={textClass} onChange={onChange} />;
      return compact ? text : <Field label="Prompt text">
        {text}
        <p className="text-xs leading-5 text-primary-500">The connected Mate or Run receives prompts in the order you added them.</p>
      </Field>;
    }
    case "run":
    case "mate": {
      const picker = step.kind === "run" ? <RunPicker step={step} onChange={onChange} compact={compact} />
        : <MatePicker step={step} mates={mates} onCreateMate={onCreateMate} onChange={onChange} compact={compact} />;
      const instructions = <VariableText step={step} steps={steps} mates={mates} compact={compact} className={textClass} onChange={onChange} />;
      if (compact) return <>{instructions}{picker}</>;
      return <>
        {step.kind === "run" ? <>
          <WorkspaceField step={step} onChange={onChange} />
          {picker}
        </> : <>
          <Field label="Assigned Mate">
            {picker}
            {onCreateMate && <p className="text-xs text-primary-500">Mates appear here after setup.</p>}
          </Field>
          <WorkspaceField step={step} onChange={onChange} />
        </>}
        <Field label="Instructions">
          {instructions}
          <p className="text-xs leading-4.5 text-primary-500">Connected prompts and the previous result are included automatically. {step.kind === "run"
            ? "Each Run starts a new chat and passes its final reply to the next step."
            : "The Mate uses its own tools and permissions."}</p>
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
