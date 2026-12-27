import type { ChatWorktreeSource } from "@mains/contracts/workspace-intake";
import { Button, DropdownMenu, DropdownMenuItem, Text, type DropdownMenuProps } from "@/components/ui";
import { ArrowUp, Diff, ProjectFolderOpen, Worktree } from "@/components/ui/icons";

interface ChatWorktreeSelectProps {
  position: DropdownMenuProps["position"] | null;
  onOpen: (trigger: HTMLButtonElement) => void;
  onClose: () => void;
  workspaceId: string;
  projectId: string;
  branch: string | null;
  value?: ChatWorktreeSource;
  onChange: (source: ChatWorktreeSource | null) => void;
  disabled: boolean;
  waitForSetup: boolean;
}

export function ChatWorktreeSelect({
  position, onOpen, onClose, workspaceId, projectId, branch, value, onChange, disabled, waitForSetup,
}: ChatWorktreeSelectProps) {
  const canCreate = !!branch && branch !== "HEAD";
  const changed = !!value && value.expectedBranch !== branch;
  const worktreeSelected = !!value && !changed;
  const includesChanges = worktreeSelected && value.includeChanges;
  const Icon = value ? Worktree : ProjectFolderOpen;
  const progressLabel = waitForSetup ? "Preparing worktree and waiting for setup…" : "Preparing worktree…";
  const label = value ? "New worktree" : "Current workspace";
  const selectWorktree = (includeChanges: boolean) => {
    if (!branch || !canCreate || (worktreeSelected && value.includeChanges === includeChanges)) return;
    onChange({
      kind: "chat-worktree", projectId, workspaceId, expectedBranch: branch,
      includeChanges, operationId: crypto.randomUUID(),
    });
  };
  return (
    <>
      <Button
        variant="ghost"
        aria-label={`Run in: ${label}`}
        title={includesChanges ? "Includes uncommitted changes" : undefined}
        aria-haspopup="menu"
        aria-expanded={!!position}
        disabled={disabled}
        className="flex shrink-0 items-center gap-1.5 rounded-[14px] px-2.5 py-1 text-xs glass-card not-dark:[--glass-fill:var(--glass-fill-surface)]"
        onMouseDown={(event) => event.stopPropagation()}
        onClick={(event) => position ? onClose() : onOpen(event.currentTarget)}
        onKeyDown={(event) => {
          if (event.key === "ArrowUp" || event.key === "ArrowDown") {
            event.preventDefault();
            onOpen(event.currentTarget);
          }
        }}
      >
        <span aria-hidden="true" className="relative flex shrink-0">
          <Icon className="size-3.5 text-primary-500" />
          {includesChanges && (
            <span className="absolute -right-0.5 -top-0.5 size-1.5 rounded-full bg-accent ring-1 ring-primary-100 dark:ring-primary-900" />
          )}
        </span>
        {label}
        <ArrowUp aria-hidden="true" className="size-3.5 rotate-180 text-primary-500" />
      </Button>
      <DropdownMenu isOpen={!!position} onClose={onClose}
        position={position ?? { x: 0, y: 0 }} aria-label="Run in" openUpward origin="bottom-left"
        initialFocus="selected" minWidth={232} className="w-72 max-w-[calc(100vw-1rem)]">
        <DropdownMenuItem selected={!value} indicator="none" className="px-2.5 py-1.5 gap-2"
          onClick={() => { onClose(); onChange(null); }}>
          <ProjectFolderOpen aria-hidden="true" className="size-4 shrink-0" />
          <span className="min-w-0 text-left">Current workspace
            <Text as="span" tone="muted" size="xs" className="block">Use this checkout</Text>
          </span>
        </DropdownMenuItem>
        <DropdownMenuItem selected={worktreeSelected} indicator="none" className="px-2.5 py-1.5 gap-2"
          disabled={!canCreate}
          onClick={() => { onClose(); selectWorktree(value?.includeChanges ?? false); }}>
          <Worktree aria-hidden="true" className="size-4 shrink-0" />
          <span className="min-w-0 text-left">New worktree
            <Text as="span" tone="muted" size="xs" className="block truncate" title={branch ?? undefined}>
              {canCreate ? `From ${branch} on send` : "Check out a branch to continue"}
            </Text>
          </span>
        </DropdownMenuItem>
        <div className="mt-1 border-t border-primary-200 pt-1 dark:border-primary-800"
          title={worktreeSelected
            ? "Copy tracked edits and untracked files. Ignored files stay in the source checkout."
            : "Select New worktree to include changes."}>
          <DropdownMenuItem selection="multiple" indicator="toggle" selected={includesChanges}
            disabled={!worktreeSelected || !canCreate}
            className="gap-2 px-2.5 py-2 focus-visible:bg-primary-200/40 dark:focus-visible:bg-primary/5"
            onClick={() => selectWorktree(!includesChanges)}>
            <Diff aria-hidden="true" className="size-4 shrink-0" />
            <span className="flex-1 text-left">Include changes</span>
          </DropdownMenuItem>
        </div>
      </DropdownMenu>
      {value && (disabled || changed) && (
        <Text as="span" role="status" size="xs" tone="muted" className="min-w-0 truncate px-1">
          {disabled ? progressLabel : "Branch changed. Select New worktree again."}
        </Text>
      )}
    </>
  );
}
