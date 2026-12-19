import type { ReactNode } from "react";

export function PlaybookRunControls({ notice, children }: { notice: ReactNode; children: ReactNode }) {
  return <div className="playbook-top-controls">
    <div className="playbook-tools playbook-run-controls" role="group" aria-label="Run controls">
      {children}
    </div>
    {notice && <div className="playbook-notice">{notice}</div>}
  </div>;
}
