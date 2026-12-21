import type { ReactNode } from "react";
import type { Assistant } from "@mains/contracts/assistants";
import { acceptsPlaybookInput, isPlaybookFile, type Playbook, type PlaybookStep, type StartPlaybook } from "@mains/contracts/playbooks";
import { Button, ModalHeader, Textarea } from "@/components/ui";
import { Eye, Minimize, Play, Trash } from "@/components/ui/icons";
import type { PlaybookTab } from "@/lib/redux/slices/playbooksSlice";
import { Connections, FlowFields, RulePreview } from "./flow-fields";
import { stepTitle } from "../lib/steps";
import { EntrySettings } from "./entry-settings";
import { Field, StepFields } from "./step-fields";
import type { FileSelection } from "../lib/files";
import { FileSettings } from "./file-card";
import { StepIcon } from "./step-icon";

interface Props {
  steps: PlaybookStep[];
  step: PlaybookStep;
  mates: Assistant[];
  onCreateMate?(): void;
  sample?: string;
  stepTest?: PlaybookTab["stepTest"];
  onTestChange(value: NonNullable<PlaybookTab["stepTest"]>): void;
  busy: boolean;
  saved: Playbook;
  onOpenRun(id: string): void;
  notice?: ReactNode;
  onChange(step: PlaybookStep): void;
  onClose(): void;
  onRemove?(): void;
  onFiles(selection: FileSelection): void;
  onTest(test: NonNullable<StartPlaybook["test"]>): void;
}

export function StepSettings({ steps, step, mates, onCreateMate, sample, stepTest, busy, saved, notice, onChange, onClose, onRemove, onTest, onTestChange, onOpenRun, onFiles }: Props) {
  const acceptsInput = acceptsPlaybookInput(step.kind);
  const testing = acceptsInput && stepTest?.open;
  const setTesting = (open: boolean) => onTestChange({ ...stepTest, open });
  const input = acceptsInput ? stepTest?.input ?? sample ?? "" : "";
  const preview = step.kind === "output";
  const needsInput = preview || step.kind === "approval";
  return <>
    <ModalHeader onClose={onClose} closeLabel="Close step settings"
      closeIcon={<Minimize aria-hidden className="size-4 text-primary-500" />}>
      <StepIcon action={step} bare />
      <h2 className="flex-1 text-sm font-medium">{stepTitle(step, steps)}</h2>
    </ModalHeader>
    <div className="min-h-0 space-y-4 overflow-y-auto overscroll-contain px-6">
      {isPlaybookFile(step) ? <FileSettings file={step} onFiles={onFiles} />
        : step.kind === "entry" ? <EntrySettings key={step.id} saved={saved} step={step} onChange={onChange} onOpenRun={onOpenRun} />
        : <StepFields step={step} steps={steps} mates={mates} onCreateMate={onCreateMate} onChange={onChange} />}
      <FlowFields step={step} steps={steps} onChange={onChange} />
      <Connections steps={steps} step={step} mates={mates} onChange={onChange} />
      {testing && <Field label={needsInput ? "Sample input" : "Sample input (optional)"}>
        <Textarea autoFocus aria-label="Sample input" maxLength={12000} value={input}
          onChange={event => onTestChange({ open: true, input: event.target.value })} />
        {step.kind === "condition" && step.mode === "rule" && <RulePreview step={step} input={input} />}
        <p className="text-xs leading-5 text-primary-500">{preview ? "Preview only. No page or notification will be created."
          : step.kind === "run" ? "This test starts a new chat. No later step will run."
          : step.kind === "mate" ? "This test starts a real Mate task. No later step will run." : "Only this step will run."}</p>
      </Field>}
    </div>
    <div className="shrink-0 space-y-2 px-6 py-5">
      {notice && <div className="max-h-[22vh] overflow-y-auto">{notice}</div>}
      <div className="flex items-center gap-2">
        <Button variant="icon" tooltip={onRemove ? "Remove step" : "Unlock before removing"} aria-label="Remove step" disabled={!onRemove} onClick={onRemove}
          className="enabled:hover:bg-danger/10 enabled:hover:text-danger">
          <Trash aria-hidden="true" />
        </Button>
        {isPlaybookFile(step) || step.kind === "parallel" || step.kind === "merge" || step.kind === "entry" && step.webhook ? <Button variant="secondary" className="flex-1" onClick={onClose}>Done</Button> :
        <Button variant="secondary" className="flex-1 gap-2" disabled={busy || testing && needsInput && !input.trim()}
          onClick={() => {
            if (acceptsInput && !testing) { setTesting(true); return; }
            onTest({ stepId: step.id, input });
          }}>
          {preview ? <Eye className="size-4" /> : <Play className="size-4" />}
          {testing ? preview ? "Preview result" : "Run step" : preview ? "Preview output" : "Test step"}
        </Button>}
        {testing && <Button variant="ghost" onClick={() => setTesting(false)}>Cancel</Button>}
      </div>
    </div>
  </>;
}
