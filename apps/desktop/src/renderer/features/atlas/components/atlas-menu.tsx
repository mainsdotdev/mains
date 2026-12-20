import { useRef, useState, type ReactNode } from "react";
import { ActionDropdown, Button, type ButtonProps, type DropdownAction } from "@/components/ui";

/** The same keyboard-accessible menu for library rows, tiles, Recents and the editor. */
export function AtlasMenu({ label, trigger, tooltip, actions, className = "", variant, menuClassName, scrollable = false, onOpen, loading, disabled = false, side = "bottom" }: {
  label: string;
  trigger: ReactNode;
  actions: () => DropdownAction[];
  tooltip?: string;
  className?: string | ((open: boolean) => string);
  variant?: ButtonProps["variant"];
  menuClassName?: string;
  scrollable?: boolean;
  onOpen?: () => void;
  loading?: boolean;
  disabled?: boolean;
  side?: "bottom" | "right";
}) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuWidth = scrollable ? 288 : 200;
  const [position, setPosition] = useState<{ x: number; y: number; anchorTop: number; alignRight?: boolean } | null>(null);
  const close = () => setPosition(null);
  return <>
    <Button ref={triggerRef} tooltip={tooltip} tooltipPosition="bottom" variant={variant} aria-label={label} aria-haspopup="menu" aria-expanded={!!position} aria-busy={!!position && loading || undefined} disabled={disabled}
      className={`inline-flex items-center justify-center focus-visible:ring-2 focus-visible:ring-accent/40 ${typeof className === "function" ? className(!!position) : className}`}
      onClick={(event) => {
        const rect = event.currentTarget.getBoundingClientRect();
        if (!position) onOpen?.();
        setPosition(position ? null : side === "right"
          ? { x: rect.right, y: rect.bottom, anchorTop: rect.top }
          : { x: rect.right, y: Math.min(window.innerHeight, rect.bottom + 6), anchorTop: rect.top - 6, alignRight: true });
      }}>{trigger}</Button>
    {position && <ActionDropdown label={label} position={position} triggerRef={triggerRef} onClose={close} minWidth={menuWidth}
      aboveBrowser loading={loading} className={menuClassName} scrollable={scrollable} items={actions()} />}
  </>;
}
