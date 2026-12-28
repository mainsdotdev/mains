import { useId } from "react";
import { cn } from "../../lib/cn";
import { Button } from "./button";
import Text from "./text";

/** Compact indicator for a menu row that owns the click and checked state. */
export function MenuToggleMark({ checked }: { checked: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "inline-flex h-4 w-7 shrink-0 items-center rounded-full transition-colors motion-reduce:transition-none",
        checked ? "bg-primary-500 dark:bg-primary-400" : "bg-primary-300/60 dark:bg-primary-700",
      )}
    >
      <span
        className={cn(
          "size-3 rounded-full bg-primary shadow-sm transition-transform motion-reduce:transition-none",
          checked ? "translate-x-3.5" : "translate-x-0.5",
        )}
      />
    </span>
  );
}

interface ToggleBaseProps {
  id?: string;
  enabled: boolean;
  onChange: (enabled: boolean) => void;
  className?: string;
  disabled?: boolean;
}

export type ToggleProps = ToggleBaseProps &
  (
    | { label: string; "aria-label"?: string }
    | { label?: undefined; "aria-label": string }
  );

export function Toggle({
  id,
  enabled,
  onChange,
  label,
  className,
  disabled = false,
  "aria-label": ariaLabel,
}: ToggleProps) {
  const generatedId = useId();
  const controlId = id ?? generatedId;
  const labelId = label ? `${controlId}-label` : undefined;
  return (
    <div className={cn("flex items-center justify-between py-2", className)}>
      {label && (
        <div className="flex flex-col">
          <Text as="span" id={labelId}>
            {label}
          </Text>
        </div>
      )}
      <Button
        id={controlId}
        variant="bare"
        role="switch"
        aria-checked={enabled}
        aria-label={ariaLabel}
        aria-labelledby={ariaLabel ? undefined : labelId}
        disabled={disabled}
        onClick={() => onChange(!enabled)}
        className={cn(
          "relative inline-flex h-5 w-12 shrink-0 items-center rounded-full transition-all motion-reduce:transition-none",
          "focus:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2",
          "disabled:cursor-not-allowed disabled:opacity-40",
          enabled ? "bg-accent" : "glass-toggle",
        )}
      >
        <span
          aria-hidden="true"
          className={cn(
            "inline-block h-4.5 w-6.5 transform rounded-full bg-primary-100 shadow-sm transition-transform motion-reduce:transition-none",
            enabled ? "translate-x-5.25" : "translate-x-px",
          )}
        />
      </Button>
    </div>
  );
}
