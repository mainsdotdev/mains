import type { ReactNode, Ref } from "react";

export function PlaybookRunControls({ ref, children }: {
  ref?: Ref<HTMLDivElement>;
  children: ReactNode;
}) {
  return <div ref={ref} className="@container/playbook flex shrink-0 items-center justify-end gap-1 bg-primary-50 px-3 py-2 dark:bg-primary-950"
    role="group" aria-label="Run controls">
    {children}
  </div>;
}
