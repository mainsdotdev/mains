import { useState } from "react";
import { Button, Label, Modal, ModalHeader, SegmentedTabs } from "@/components/ui";
import { defaultParallelBranches, stepNames, type ParallelBranches } from "../lib/steps";
import { StepIcon } from "./step-icon";

const options = (["mate", "run"] as const).map(kind => ({
  value: kind,
  label: <span className="flex items-center gap-1.5"><StepIcon action={{ kind }} bare small />{stepNames[kind]}</span>,
}));

export function ParallelBranchesDialog({ onAdd, onClose }: {
  onAdd(branches: ParallelBranches): void;
  onClose(): void;
}) {
  const [branches, setBranches] = useState(defaultParallelBranches);
  return <Modal isOpen onClose={onClose} className="w-full max-w-sm text-primary-900 dark:text-primary-100">
    <ModalHeader onClose={onClose}>
      <StepIcon action={{ kind: "parallel" }} bare />
      <h2 className="text-sm font-medium">Parallel branches</h2>
    </ModalHeader>
    <div className="min-h-0 space-y-3 overflow-y-auto px-6">
      {branches.map((kind, index) => {
        const label = `Branch ${index + 1}`;
        return <div key={label} className="flex items-center justify-between gap-3">
          <Label as="span">{label}</Label>
          <SegmentedTabs aria-label={label} semantics="radiogroup" className="w-fit"
            options={options} value={kind}
            onChange={next => setBranches(index === 0 ? [next, branches[1]] : [branches[0], next])} />
        </div>;
      })}
    </div>
    <div className="flex justify-end gap-2 px-6 py-5">
      <Button variant="secondary" onClick={onClose}>Cancel</Button>
      <Button variant="primary" onClick={() => onAdd(branches)}>Add</Button>
    </div>
  </Modal>;
}
