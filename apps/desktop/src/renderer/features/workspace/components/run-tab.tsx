import { Archive, Close, Option, Edit, OpenWith, Pin, PinFilled } from "@/components/ui/icons";
import type { Run } from "../types";
import { cn } from "@/lib/cn";
import { PROVIDER_VARIANTS, type ProviderVariant } from "@/lib/provider-variants";
import {
  AnimatedTitle,
  AsciiSpinner,
  DropdownMenu,
  DropdownMenuItem,
  Input,
} from "@/components/ui";
import { BaseTab } from "./base-tab";
import { lazy, Suspense, useState, useRef, useCallback, useEffect } from "react";

const RunHandoffDialog = lazy(() => import("./run-handoff-dialog").then((module) => ({ default: module.RunHandoffDialog })));

interface RunTabProps {
  run: Run;
  isActive: boolean;
  isFirst?: boolean;
  onClick: () => void;
  onClose: () => void;
  onTogglePin?: () => void;
  onArchive?: () => void;
  onRename: (newTitle: string) => void;
  title: string;
  variant?: ProviderVariant;
}

function VariantIcon({ variant }: { variant: string; isActive: boolean }) {


  const descriptor = PROVIDER_VARIANTS[variant as ProviderVariant];
  if (!descriptor) return null;
  const Icon = descriptor.accentIcon ?? descriptor.icon;
  return <Icon className={cn("size-4", descriptor.accentClassName)} />;
}

/** Shared with read-only replica tabs, which pass `live` from the source's presence. */
export function TabIcon({ run, variant, isActive, live }: { run: Pick<Run, "status">; variant: string; isActive: boolean; live?: boolean }) {
  const isRunning = live ?? (run.status === "running" || run.status === "queued");
  return (
    <span className="flex items-center justify-center size-4 shrink-0">
      {isRunning ? (
        <AsciiSpinner variant={variant as ProviderVariant} />
      ) : (
        <VariantIcon variant={variant} isActive={isActive} />
      )}
    </span>
  );
}

export function RunTab({ run, isActive, isFirst, onClick, onClose, onTogglePin, onArchive, onRename, title, variant = "copilot" }: RunTabProps) {
  const [isDropdownOpen, setIsDropdownOpen] = useState(false);
  const [isHandoffOpen, setIsHandoffOpen] = useState(false);
  const closeHandoff = useCallback(() => setIsHandoffOpen(false), []);
  const canHandoff = run.mode === "developer" && !!run.workspaceId && !run.isReplica;
  const isPinned = run.pinnedAt != null;
  const isLive = run.status === "running" || run.status === "queued";
  const menuWidth = 140;
  const [isRenaming, setIsRenaming] = useState(false);
  const [renameValue, setRenameValue] = useState("");
  const [dropdownPosition, setDropdownPosition] = useState({ x: 0, y: 0 });
  const [dropdownOrigin, setDropdownOrigin] = useState<"top-left" | "top-right">("top-left");
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (isRenaming && inputRef.current) {
      inputRef.current.focus();
      inputRef.current.select();
    }
  }, [isRenaming]);

  const handleOptionsClick = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();

    const el = (e.target as HTMLElement).closest("button") ?? (e.currentTarget as HTMLElement);
    const rect = el.getBoundingClientRect();
    const isRight = rect.right + menuWidth > window.innerWidth - 8;
    setDropdownOrigin(isRight ? "top-right" : "top-left");
    setDropdownPosition({
      x: isRight ? rect.right - menuWidth : rect.left,
      y: rect.bottom + 4,
    });
    setIsDropdownOpen((prev) => !prev);
  }, [menuWidth]);

  const handleRenameStart = useCallback(() => {
    setRenameValue(title);
    setIsRenaming(true);
    setIsDropdownOpen(false);
  }, [title]);

  const handleRenameConfirm = useCallback(() => {
    const trimmed = renameValue.trim();
    if (trimmed && trimmed !== title) {
      onRename(trimmed);
    }
    setIsRenaming(false);
  }, [renameValue, title, onRename]);

  const handleRenameKeyDown = useCallback((e: React.KeyboardEvent) => {
    e.stopPropagation();
    if (e.key === "Enter") {
      handleRenameConfirm();
    } else if (e.key === "Escape") {
      setIsRenaming(false);
    }
  }, [handleRenameConfirm]);

  const handleArchive = useCallback(() => {
    setIsDropdownOpen(false);
    (onArchive ?? onClose)();
  }, [onArchive, onClose]);

  const label = isRenaming ? (
    <Input
      variant="bare"
      ref={inputRef}
      value={renameValue}
      onChange={(e) => setRenameValue(e.target.value)}
      onBlur={handleRenameConfirm}
      onKeyDown={handleRenameKeyDown}
      onClick={(e) => e.stopPropagation()}
      aria-label="Run title"
      className="text-xs font-medium text-primary-900 dark:text-primary-100 bg-transparent outline-none border-b border-primary-400 dark:border-primary-600 w-full"
      maxLength={50}
    />
  ) : (
    <AnimatedTitle title={title} className="text-xs font-medium tracking-tight text-primary-900 dark:text-primary-100 hover:text-primary-900 dark:hover:text-primary-100 truncate flex-1" />
  );

  return (
    <>
      <BaseTab
        isActive={isActive}
        isFirst={isFirst}
        onClick={onClick}
        onClose={handleOptionsClick}
        closeLabel="Chat options"
        icon={isPinned ? (
          <span className="relative" role="img" aria-label={isLive ? "Pinned chat in progress" : "Pinned chat"}>
            <PinFilled className="size-3.5" aria-hidden="true" />
            {isLive && <span className="absolute -right-0.5 -top-0.5 size-1.5 rounded-full bg-accent motion-safe:animate-pulse" aria-hidden="true" />}
          </span>
        ) : <TabIcon run={run} variant={variant} isActive={isActive} />}
        label={label}
        tooltip={isRenaming ? undefined : run.title || run.goal || title}
        closeIcon={<Option className="size-3.5 text-primary-900 dark:text-primary-100 hover:text-primary-900 dark:hover:text-primary-100" />}
      />
      <DropdownMenu
        isOpen={isDropdownOpen}
        aria-label="Run actions"
        position={dropdownPosition}
        onClose={() => setIsDropdownOpen(false)}
        minWidth={menuWidth}
        origin={dropdownOrigin}
      >
        {onArchive && <DropdownMenuItem onClick={() => { setIsDropdownOpen(false); onClose(); }}>
          <Close className="size-3.5" />
          <span>Close tab</span>
        </DropdownMenuItem>}
        <DropdownMenuItem onClick={handleRenameStart}>
          <Edit className="size-3.5" />
          <span>Rename</span>
        </DropdownMenuItem>
        {onTogglePin && <DropdownMenuItem onClick={() => {
          setIsDropdownOpen(false);
          onTogglePin();
        }}>
          {isPinned ? <PinFilled className="size-3.5" /> : <Pin className="size-3.5" />}
          <span>{isPinned ? "Unpin" : "Pin"}</span>
        </DropdownMenuItem>}
        {canHandoff && <DropdownMenuItem disabled={isLive} onClick={() => {
          setIsDropdownOpen(false);
          setIsHandoffOpen(true);
        }}>
          <OpenWith className="size-3.5" />
          <span>Handoff</span>
        </DropdownMenuItem>}
        <DropdownMenuItem onClick={handleArchive}>
          <Archive className="size-3.5" />
          <span>Archive</span>
        </DropdownMenuItem>
      </DropdownMenu>
      {isHandoffOpen && <Suspense fallback={null}>
        <RunHandoffDialog sourceRunId={run.id} onClose={closeHandoff} />
      </Suspense>}
    </>
  );
}

export function getTabTitle(run: Run): string {
  if (run.title) return run.title;
  if (run.goal) {
    const truncated = run.goal.length > 25 ? run.goal.substring(0, 25) + "..." : run.goal;
    return truncated;
  }
  return `Run ${run.id.substring(0, 8)}`;
}
