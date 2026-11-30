import { SegmentedTabs } from "@/components/ui";

const TRIGGERS = [
  { value: "scheduled", label: "Scheduled" },
  { value: "webhook", label: "Webhook" },
] as const;

export function PulseTriggerPicker({ scheduleEnabled, disabled, onChange }: {
  scheduleEnabled: boolean;
  disabled?: boolean;
  onChange(scheduleEnabled: boolean): void;
}) {
  return <SegmentedTabs
    aria-label="Trigger"
    className="ml-auto w-fit"
    semantics="radiogroup"
    value={scheduleEnabled ? "scheduled" : "webhook"}
    options={TRIGGERS}
    disabled={disabled}
    onChange={(trigger) => onChange(trigger === "scheduled")}
  />;
}
