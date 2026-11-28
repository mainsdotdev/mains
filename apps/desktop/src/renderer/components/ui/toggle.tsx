import { useId } from "react";
import { cn } from "../../lib/cn";
import { Button } from "./button";
import Text from "./text";

interface ToggleBaseProps {
  id?: string;
  enabled: boolean;
  onChange: (enabled: boolean) => void;
  className?: string;
  disabled?: boolean;
  size?: "sm" | "md";
}

const sizes = {
  sm: { track: "h-5 w-8", thumb: "size-4", on: "translate-x-3.5", off: "translate-x-0.5" },
  md: { track: "h-5 w-12", thumb: "h-4.5 w-6.5", on: "translate-x-5.25", off: "translate-x-px" },
};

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
  size = "md",
  "aria-label": ariaLabel,
}: ToggleProps) {
  const generatedId = useId();
  const controlId = id ?? generatedId;
  const labelId = label ? `${controlId}-label` : undefined;
  const dimensions = sizes[size];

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
          "relative inline-flex shrink-0 items-center rounded-full transition-all motion-reduce:transition-none",
          dimensions.track,
          "focus:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2",
          "disabled:cursor-not-allowed disabled:opacity-40",
          enabled ? "bg-accent" : "glass-toggle",
        )}
      >
        <span
          aria-hidden="true"
          className={cn(
            "inline-block transform rounded-full bg-primary-100 shadow-sm transition-transform motion-reduce:transition-none",
            dimensions.thumb,
            enabled ? dimensions.on : dimensions.off,
          )}
        />
      </Button>
    </div>
  );
}
