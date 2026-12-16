import { Button } from "@/components/ui";
import { Lock, Unlock } from "@/components/ui/icons";
import { cn } from "@/lib/cn";

export type LockAction = {
  locked: boolean;
  onToggleLock(): void;
};

export function CanvasLockButton({ locked, onToggleLock, name, className }: LockAction & { name: string; className?: string }) {
  const action = locked ? "Unlock" : "Lock";
  const Icon = locked ? Unlock : Lock;
  return <Button className={className} aria-label={action + " " + name} tooltip={action}
    onClick={event => { event.stopPropagation(); onToggleLock(); }}>
    <Icon aria-hidden className="size-4" />
  </Button>;
}

export function LockBadge({ className }: { className?: string }) {
  return <Lock aria-label="Locked" role="img" className={cn("pointer-events-none size-3.5 shrink-0 text-primary-600 dark:text-primary-300", className)} />;
}
