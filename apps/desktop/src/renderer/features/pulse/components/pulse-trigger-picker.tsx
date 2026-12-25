import { SegmentedTabs } from "@/components/ui";

const TRIGGERS = [
  { value: "scheduled", label: "Scheduled" },
  { value: "webhook", label: "Webhook" },
] as const;

export function PulseTriggerPicker({ scheduleEnabled, disabled, onChange, className = "ml-auto w-fit" }: {
  scheduleEnabled: boolean;
  disabled?: boolean;
  className?: string;
  onChange(scheduleEnabled: boolean): void;
}) {
  return <SegmentedTabs
    aria-label="Trigger"
    className={className}
    semantics="radiogroup"
    value={scheduleEnabled ? "scheduled" : "webhook"}
    options={TRIGGERS}
    disabled={disabled}
    onChange={(trigger) => onChange(trigger === "scheduled")}
  />;
}
