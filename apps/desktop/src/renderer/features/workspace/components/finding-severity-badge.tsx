import { StatusBadge, type StatusTone } from "@/components/ui";

/** Colors findings in previously recorded tool calls. */
const tones: Record<string, StatusTone> = {
  critical: "danger",
  warning: "warning",
  info: "info",
};

export function FindingSeverityBadge({ severity }: { severity: string }) {
  const tone = Object.prototype.hasOwnProperty.call(tones, severity) ? tones[severity] : "neutral";
  return <StatusBadge tone={tone} className="capitalize">{severity}</StatusBadge>;
}
