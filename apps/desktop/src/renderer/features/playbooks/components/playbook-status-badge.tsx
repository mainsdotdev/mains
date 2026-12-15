import type { PlaybookStatus, PlaybookStep } from "@mains/contracts/playbooks";
import { StatusBadge, type StatusTone } from "@/components/ui";
import { Check, Clock, Close, Play, Stop, Warning } from "@/components/ui/icons";
import { statusName } from "../lib/steps";

const statuses = {
  running: { tone: "progress", icon: Play },
  waiting: { tone: "warning", icon: Clock },
  blocked: { tone: "warning", icon: Warning },
  completed: { tone: "success", icon: Check },
  failed: { tone: "danger", icon: Warning },
  canceled: { tone: "neutral", icon: Stop },
  partial: { tone: "warning", icon: Warning },
  skipped: { tone: "neutral", icon: Stop },
  rejected: { tone: "danger", icon: Close },
} satisfies Record<PlaybookStatus, { tone: StatusTone; icon: typeof Check }>;

export function PlaybookStatusBadge({ status, stepKind, iconOnly }: {
  status: PlaybookStatus;
  stepKind?: PlaybookStep["kind"];
  iconOnly?: boolean;
}) {
  return <StatusBadge {...statuses[status]} iconOnly={iconOnly}>{statusName(status, stepKind)}</StatusBadge>;
}
