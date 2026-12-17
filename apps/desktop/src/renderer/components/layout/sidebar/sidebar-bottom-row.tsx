import type { ReactNode } from "react";

export function SidebarBottomRow({ children }: { children?: ReactNode }) {
  return <div className="flex h-(--sidebar-bottom-row-height) shrink-0 items-center px-2">{children}</div>;
}
