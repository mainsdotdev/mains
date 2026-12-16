import type { PlaybookAction } from "@mains/contracts/playbooks";
import { Condition, Document, Picture, Fork, Merge, AssistantSteps, CheckCircle, DocumentSparkle, TextCursor, TimerReset } from "@/components/ui/icons";
import { cn } from "@/lib/cn";

const icons = {
  entry: { icon: TimerReset, tone: "text-[var(--viz-cat-1)]" },
  prompt: { icon: TextCursor, tone: "text-[var(--viz-cat-2)]" },
  image: { icon: Picture, tone: "text-[var(--viz-cat-3)]" },
  document: { icon: Document, tone: "text-[var(--viz-cat-1)]" },
  mate: { icon: AssistantSteps, tone: "text-[var(--viz-cat-3)]" },
  condition: { icon: Condition, tone: "text-violet-500" },
  parallel: { icon: Fork, tone: "text-[var(--viz-cat-1)]" },
  merge: { icon: Merge, tone: "text-[var(--viz-cat-1)]" },
  approval: { icon: CheckCircle, tone: "text-[var(--viz-cat-4)]" },
  output: { icon: DocumentSparkle, tone: "text-[var(--viz-cat-5)]" },
};

export function StepIcon({ action, small, bare }: { action: Pick<PlaybookAction, "kind">; small?: boolean; bare?: boolean }) {
  const { icon: Icon, tone } = icons[action.kind];
  if (bare) return <Icon aria-hidden className={cn("shrink-0", small ? "size-3.5" : "size-5", tone)} />;
  return <span aria-hidden className={cn("inline-flex shrink-0 items-center justify-center bg-current/10", tone,
    small ? "size-7 rounded-[10px]" : "size-9 rounded-xl")}>
    <Icon className={small ? "size-4" : "size-5"} />
  </span>;
}
