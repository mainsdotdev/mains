import * as React from "react";
import { cn } from "../../lib/cn";
import { Check } from "./icons";

export interface CheckboxProps
  extends Omit<
    React.InputHTMLAttributes<HTMLInputElement>,
    "type" | "checked" | "defaultChecked" | "onChange" | "className"
  > {
  checked?: boolean;
  onChange?: (checked: boolean) => void;
  className?: string;
}

/**
 * The checkbox's box alone, for rows that own the click themselves — a menu
 * item can't hold a real input. `Checkbox` draws the same box.
 */
export function CheckboxMark({ checked, className }: { checked: boolean; className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "pointer-events-none flex size-4 shrink-0 items-center justify-center rounded-md transition-[color,background-color,box-shadow] duration-200",
        checked
          ? "glass-outline bg-primary-800 dark:bg-primary-200"
          : "border border-primary-500 bg-primary-100 dark:border-primary-600 dark:bg-primary-800",
        className,
      )}
    >
      {checked && <Check className="size-3 text-primary dark:text-primary-900" />}
    </span>
  );
}

export const Checkbox = React.forwardRef<HTMLInputElement, CheckboxProps>(
  (
    {
      checked = false,
      onChange,
      disabled = false,
      className,
      ...inputProps
    },
    ref,
  ) => {
    return (
      <span
        className={cn(
          "relative inline-flex size-4 min-h-4 min-w-4 items-center justify-center",
          disabled ? "cursor-not-allowed" : "cursor-pointer",
          className,
        )}
      >
        <input
          ref={ref}
          type="checkbox"
          checked={checked}
          onChange={(event) => onChange?.(event.target.checked)}
          disabled={disabled}
          className="peer absolute inset-0 z-10 size-full cursor-pointer opacity-0 disabled:cursor-not-allowed"
          {...inputProps}
        />
        <CheckboxMark
          checked={checked}
          className={cn(
            "peer-focus-visible:ring-2 peer-focus-visible:ring-accent peer-focus-visible:ring-offset-2",
            disabled && (checked ? "opacity-50" : "border-dashed bg-transparent dark:bg-transparent"),
          )}
        />
      </span>
    );
  },
);

Checkbox.displayName = "Checkbox";
