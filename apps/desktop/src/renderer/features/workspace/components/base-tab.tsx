import { Button, Text, Tooltip } from "@/components/ui";
import { Close } from "@/components/ui/icons";
import { cn } from "@/lib/cn";

interface BaseTabProps {
  id?: string;
  ariaControls?: string;
  tabIndex?: number;
  isActive: boolean;
  isFirst?: boolean;
  /** Override the leading curve when a tab strip has its own panel edge. */
  showLeadingCorner?: boolean;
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

const COLORS = {
  light: "var(--color-primary, #ffffff)",
  dark: "var(--color-primary-950)",
};
const LIGHT_TAB_GRADIENT = "bg-linear-to-b from-primary-200/50 from-35% to-transparent";

export function BaseTab({
  id,
  ariaControls,
  tabIndex = 0,
  isActive,
  isFirst,
  showLeadingCorner,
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
      className={`group relative flex shrink items-center gap-1 pl-2.5 rectangular-tabs:pl-3 ${trailingAction ? "pr-1.5" : "pr-6 rectangular-tabs:pr-7"} py-1.5 cursor-pointer basis-(--shell-tab-width) min-w-(--shell-tab-min-width) min-h-(--shell-tab-height)`}
    >
      <TabBackground
        isActive={isActive}
        leadingCornerOpacity={showLeadingCorner === undefined
          ? isFirst ? "var(--tab-leading-corner-opacity, 0)" : 1
          : showLeadingCorner ? 1 : 0}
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
        <CloseOverlay isActive={isActive} onClose={onClose} closeIcon={closeIcon} closeLabel={closeLabel} closeShortcut={closeShortcut} />
      )}
    </div>
  );
}

export function TabBackground({ isActive, leadingCornerOpacity }: {
  isActive: boolean;
  leadingCornerOpacity?: string | number;
}) {
  return (
    <>
      <div
        aria-hidden="true"
        className={cn(
          "pointer-events-none absolute inset-0 rounded-t-2xl transition-opacity duration-150 ease-out",
          "rectangular-tabs:inset-x-1 rectangular-tabs:inset-y-0.5 rectangular-tabs:rounded-[10px]",
          isActive
            ? [
                "bg-primary opacity-100 dark:bg-primary-950",
                LIGHT_TAB_GRADIENT,
                "dark:from-primary/8 dark:to-primary-950 rectangular-tabs:bg-none",
                "dark:shadow-[inset_0_1px_0_color-mix(in_srgb,var(--color-primary)_15%,transparent)]",
                "rectangular-tabs:bg-shell-selection rectangular-tabs:dark:shadow-none",
              ]
            : "opacity-0 rectangular-tabs:bg-primary-200/20 rectangular-tabs:dark:bg-primary/6 rectangular-tabs:group-hover:opacity-100",
        )}
      />
      <div aria-hidden="true" className="contents rectangular-tabs:hidden">
        <InvertedCorner side="left" visible={isActive} opacity={leadingCornerOpacity} />
        <InvertedCorner side="right" visible={isActive} />
      </div>
    </>
  );
}

export function InvertedCorner({ side, visible, opacity }: { side: "left" | "right"; visible: boolean; opacity?: string | number }) {
  const isLeft = side === "left";

  return (
    <>
      <div
        className={`absolute bottom-0 ${isLeft ? "-left-3" : "-right-3"} size-3 block dark:hidden transition-opacity duration-150 ease-out ${visible ? "opacity-100" : "opacity-0"}`}
        style={{
          opacity: visible ? opacity : 0,
          background: `radial-gradient(circle at ${isLeft ? "top left" : "top right"}, transparent 12px, ${COLORS.light} 12px)`,
        }}
      />
      <div
        className={`absolute bottom-0 ${isLeft ? "-left-3" : "-right-3"} size-3 hidden dark:block transition-opacity duration-150 ease-out ${visible ? "opacity-100" : "opacity-0"}`}
        style={{
          opacity: visible ? opacity : 0,
          background: `radial-gradient(circle at ${isLeft ? "top left" : "top right"}, transparent 12px, ${COLORS.dark} 12px)`,
        }}
      />
    </>
  );
}

function CloseOverlay({
  isActive,
  onClose,
  closeIcon,
  closeLabel,
  closeShortcut,
}: {
  isActive: boolean;
  onClose: (e: React.MouseEvent) => void;
  closeIcon?: React.ReactNode;
  closeLabel?: string;
  closeShortcut?: string;
}) {
  return (
    <div
      className="absolute inset-y-0 right-0 flex items-center pr-1.5 pl-6.5 opacity-0 group-hover:opacity-100 rectangular-tabs:group-focus-within:opacity-100 transition-opacity pointer-events-none"
    >
      {isActive && (
        <div aria-hidden="true" className="contents rectangular-tabs:hidden">
          <div
            className={cn("absolute inset-x-0 top-0.5 bottom-0 block rounded-r-2xl bg-primary mask-l-from-60% mask-l-to-100% dark:hidden", LIGHT_TAB_GRADIENT)}
          />
          <div
            className="absolute inset-x-0 top-0.5 bottom-0 hidden dark:block rounded-r-2xl"
            style={{ background: `linear-gradient(to left, ${COLORS.dark} 60%, transparent)` }}
          />
        </div>
      )}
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
