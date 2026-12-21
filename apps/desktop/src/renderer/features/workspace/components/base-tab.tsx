import { Button, Text, Tooltip } from "@/components/ui";
import { Close } from "@/components/ui/icons";
import { cn } from "@/lib/cn";

interface BaseTabProps {
  id?: string;
  ariaControls?: string;
  tabIndex?: number;
  isActive: boolean;
  onClick: () => void;
  icon: React.ReactNode;
  label: React.ReactNode;
  onClose?: (e: React.MouseEvent) => void;
  closeIcon?: React.ReactNode;
  closeLabel?: string;
  closeShortcut?: string;
  /** Persistent action inside the tab, such as the current chat's menu. */
  trailingAction?: React.ReactNode;
  role?: "button" | "tab";
  ariaLabel?: string;
  /** Full title shown in a tooltip below the tab on hover */
  tooltip?: string;
}

export function BaseTab({
  id,
  ariaControls,
  tabIndex = 0,
  isActive,
  onClick,
  icon,
  label,
  onClose,
  closeIcon,
  closeLabel,
  closeShortcut,
  trailingAction,
  role = "button",
  ariaLabel,
  tooltip,
}: BaseTabProps) {
  const title = (
    <Text
      as="span"
      size="s"
      className="relative min-w-0 flex-1 mb-0.5 truncate leading-4 transition-colors duration-150"
    >
      {typeof label === "string" ? (
        <Text as="span" size="inherit" tone="inherit" weight="medium" className="tracking-tight">{label}</Text>
      ) : label}
    </Text>
  );

  return (
    <div
      id={id}
      role={role}
      aria-controls={ariaControls}
      aria-label={ariaLabel}
      aria-selected={role === "tab" ? isActive : undefined}
      data-tab-active={isActive ? "true" : undefined}
      tabIndex={tabIndex}
      onClick={onClick}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onClick();
        }
      }}
      // A shared basis makes every tab shrink equally, including the active one.
      className={`group relative flex shrink items-center gap-1 pl-3 ${trailingAction ? "pr-1.5" : "pr-7"} py-1.5 cursor-pointer basis-(--shell-tab-width) min-w-(--shell-tab-min-width) min-h-(--shell-tab-height)`}
    >
      <div
        aria-hidden="true"
        className={cn(
          "pointer-events-none absolute inset-x-1 inset-y-0.5 rounded-[10px] transition-opacity duration-150 ease-out",
          isActive ? "bg-shell-selection" : "bg-primary-200/20 opacity-0 group-hover:opacity-100 dark:bg-primary/6",
        )}
      />

      {/* Content */}
      <span className={`relative me-[3px] flex items-center justify-center h-4 min-w-4 shrink-0 transition-colors duration-150 ${
        isActive ? "text-primary-900 dark:text-primary-100" : "text-primary-900 dark:text-primary-100 hover:text-primary-900 dark:hover:text-primary-100"
      }`}>
        {icon}
      </span>
      {/* Active and idle resolved to the same colour, so the label just takes
          the default tone. */}
      {tooltip ? (
        <Tooltip
          content={tooltip}
          position="bottom"
          delay={400}
          className="max-w-xs whitespace-normal wrap-break-word"
        >
          {title}
        </Tooltip>
      ) : title}
      {trailingAction && (
        <div
          className="relative shrink-0"
          onClick={(event) => event.stopPropagation()}
          onKeyDown={(event) => event.stopPropagation()}
        >
          {trailingAction}
        </div>
      )}
      {onClose && (
        <CloseOverlay onClose={onClose} closeIcon={closeIcon} closeLabel={closeLabel} closeShortcut={closeShortcut} />
      )}
    </div>
  );
}

function CloseOverlay({
  onClose,
  closeIcon,
  closeLabel,
  closeShortcut,
}: {
  onClose: (e: React.MouseEvent) => void;
  closeIcon?: React.ReactNode;
  closeLabel?: string;
  closeShortcut?: string;
}) {
  return (
    <div
      className="absolute inset-y-0 right-0 flex items-center pr-1.5 pl-6.5 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity pointer-events-none"
    >
      <Button
        onClick={onClose}
        aria-label={closeLabel}
        tooltip={closeLabel}
        tooltipShortcut={closeShortcut}
        tooltipPosition="bottom"
        className="relative z-(--z-base) p-1 hover:bg-primary/5 cursor-pointer rounded-full transition-all pointer-events-auto"
      >
        {closeIcon || <Close className="size-3.25 text-primary-900 dark:text-primary hover:text-primary-900 dark:hover:text-primary-100" />}
      </Button>
    </div>
  );
}
