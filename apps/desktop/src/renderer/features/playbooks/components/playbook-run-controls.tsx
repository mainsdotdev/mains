import type { ReactNode, Ref } from "react";
import { ClosePaneButton } from "@/components/layout/split/close-pane-button";

export function PlaybookRunControls({ ref, title, onClose, children }: {
  ref?: Ref<HTMLDivElement>;
  title: string;
  onClose(): void;
  children?: ReactNode;
}) {
  return <div ref={ref} className="@container/playbook flex shrink-0 items-center justify-end gap-1 bg-primary-50 px-3 py-2 dark:bg-primary-950"
    role="group" aria-label={children ? "Run controls" : "Playbook controls"}>
    {children}
    <ClosePaneButton title={title} onClose={onClose} />
  </div>;
}
