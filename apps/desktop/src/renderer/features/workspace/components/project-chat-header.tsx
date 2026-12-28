import type { ReactNode } from "react";
import { Button, Text } from "@/components/ui";
import { useBrowserPanel } from "@/hooks/use-browser-panel";
import { cn } from "@/lib/cn";
import { getProviderVariant, type ProviderVariant } from "@/lib/provider-variants";
import type { Run } from "../types";
import { ChatActionsMenu } from "./chat-actions-menu";
import { RunProviderIcons } from "./run-provider-icons";

export function ProjectChatHeader({ title, run, variant, previousProviderIds, isActive, onSelect, onArchive, className, children }: {
  title: string;
  run?: Pick<Run, "id" | "isReplica">;
  variant: ProviderVariant;
  previousProviderIds?: readonly string[];
  isActive: boolean;
  onSelect?: () => void;
  onArchive?: () => void;
  className?: string;
  children?: ReactNode;
}) {
  const { isOpen, isExpanded, toggleExpanded } = useBrowserPanel();
  const selected = isActive && !isExpanded;
  const label = <>
    <RunProviderIcons provider={getProviderVariant(variant)} previousProviderIds={previousProviderIds} />
    <Text as="span" size="s" weight="medium" className="truncate tracking-tight">{title}</Text>
  </>;

  return (
    <div className={cn("flex min-h-(--shell-tab-height) min-w-0 max-w-64 items-center gap-1 pl-2.5", className)}>
      {onSelect || run ? <Button variant="bare" aria-current={selected || undefined} title={title}
        className="flex min-h-7 min-w-0 items-center gap-2 rounded-lg text-left"
        onClick={() => { onSelect?.(); if (isExpanded) toggleExpanded(); }}>
        {label}
      </Button> : <span className="flex min-w-0 items-center gap-2" title={title}>{label}</span>}
      {run && !run.isReplica && <ChatActionsMenu compact projectRunId={run.id} aboveBrowser={isOpen} onArchive={onArchive} />}
      {children}
    </div>
  );
}
