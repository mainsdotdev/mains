import { RefObject, useLayoutEffect, useRef, useState } from "react";
import { codexBuiltinSandboxMode } from "@mains/contracts/codex-permissions";
import { Plan, Lock, Edit, DontAsk, Danger, ArrowUp, Infinite } from "../icons";
import DropdownWrapper from "../dropdown-wrapper";
import { Button } from "../button";
import { FullAccessConfirmationModal } from "../full-access-confirmation-modal";
import Tooltip from "../tooltip";
import { Caption, Tiny } from "../text";
import { useIsMobile } from "@/lib/platform";
import {
  CURSOR_MODES as CURSOR_MODE_DEFS,
  OPENCODE_AGENTS as OPENCODE_AGENT_DEFS,
  ANTIGRAVITY_MODES,
  PI_PERMISSION_MODES,
  CODEX_SANDBOX_MODES as CODEX_SANDBOX_MODE_DEFS,
  CLAUDE_PERMISSION_MODES as CLAUDE_PERMISSION_MODE_DEFS,
  shortLabelMap,
} from "@/lib/provider-modes";

const PERMISSION_MODES = [
  {
    value: "default",
    label: "Ask permissions",
    description: "Ask before changes",
  },
  {
    value: "acceptEdits",
    label: "Auto accept edits",
    description: "Accept all edits",
  },
  {
    value: "plan",
    label: "Plan mode",
    description: "Plan before changes",
  },
  {
    value: "bypassPermissions",
    label: "Bypass permissions",
    description: "Bypass all permissions",
  },
] as const;

/** Claude also supports the CLI-specific auto and dontAsk modes. */
const CLAUDE_PERMISSION_MODES = CLAUDE_PERMISSION_MODE_DEFS;
const CLAUDE_PERMISSION_LABELS = shortLabelMap(CLAUDE_PERMISSION_MODE_DEFS);

/** Bypass trigger — sunburst (orange → amber → yellow), no filled background. */
const BYPASS_TRIGGER = {
  trigger:
    "font-medium bg-gradient-to-r from-orange-500 via-amber-500 to-yellow-500 bg-clip-text text-transparent dark:from-orange-400 dark:via-amber-400 dark:to-yellow-400",
  icon: "text-warning",
  chevron: "text-warning",
} as const;

function isBypassPermissionMode(mode: string): boolean {
  return mode === "full-access" || mode === "bypassPermissions" || codexBuiltinSandboxMode(mode) === "danger-full-access";
}

const PERMISSION_MODE_LABELS: Record<string, string> = {
  default: "Ask",
  acceptEdits: "Edit",
  plan: "Plan",
  auto: "Auto",
  bypassPermissions: "Bypass",
  dontAsk: "Don't Ask",
};

const CURSOR_MODES = CURSOR_MODE_DEFS;
const CURSOR_MODE_LABELS = shortLabelMap(CURSOR_MODE_DEFS);
const OPENCODE_AGENTS = OPENCODE_AGENT_DEFS;
const OPENCODE_AGENT_LABELS = shortLabelMap(OPENCODE_AGENT_DEFS);
const CODEX_SANDBOX_MODES = CODEX_SANDBOX_MODE_DEFS;
const CODEX_SANDBOX_LABELS = shortLabelMap(CODEX_SANDBOX_MODE_DEFS);

/** Variants whose mode list differs from the shared one; the rest fall through. */
const MODES_BY_VARIANT: Record<
  string,
  readonly { value: string; label: string; description?: string }[]
> = {
  cursor: CURSOR_MODES,
  opencode: OPENCODE_AGENTS,
  antigravity: [],
  pi: PI_PERMISSION_MODES,
  codex: CODEX_SANDBOX_MODES,
  claude: CLAUDE_PERMISSION_MODES,
};

const LABELS_BY_VARIANT: Record<string, Record<string, string>> = {
  cursor: CURSOR_MODE_LABELS,
  opencode: OPENCODE_AGENT_LABELS,
  antigravity: shortLabelMap(ANTIGRAVITY_MODES),
  pi: shortLabelMap(PI_PERMISSION_MODES),
  codex: CODEX_SANDBOX_LABELS,
  claude: CLAUDE_PERMISSION_LABELS,
};

function PermissionModeIcon({
  mode,
  className,
}: {
  mode: string;
  className?: string;
}) {
  switch (codexBuiltinSandboxMode(mode) ?? mode) {
    case "acceptEdits":
    case "accept-edits":
      return <Edit className={className} />;
    case "plan":
      return <Plan className={className} />;
    case "auto":
      return <Infinite className={className} />;
    case "bypassPermissions":
      return <Danger className={className} />;
    case "dontAsk":
      return <DontAsk className={className} />;
    case "agent":
    case "build":
      return <Infinite className={className} />;
    case "read-only":
      return <Lock className={className} />;
    case "workspace-write":
      return <Edit className={className} />;
    case "full-access":
    case "danger-full-access":
      return <Danger className={className} />;
    default:
      return <Lock className={className} />;
  }
}

function PlanToggleSwitch({ checked }: { checked: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={`relative inline-flex h-4 w-7 shrink-0 items-center rounded-full transition-colors ${
        checked
          ? "bg-primary-500 dark:bg-primary-400"
          : "bg-primary-300/60 dark:bg-primary-700"
      }`}
    >
      <span
        className={`inline-block size-3 rounded-full bg-primary shadow-sm transition-transform ${
          checked ? "translate-x-3.5" : "translate-x-0.5"
        }`}
      />
    </span>
  );
}

interface PermissionModeDropdownProps {
  permissionMode: string;
  onPermissionModeChange: (mode: string) => void;
  isOpen: boolean;
  onToggle: () => void;
  dropdownRef: RefObject<HTMLDivElement | null>;
  variant?: string;
  modes?: readonly { value: string; label: string; description?: string; disabledReason?: string }[];
  modeLabels?: Record<string, string>;
  statusMessage?: string;
  /** Codex-only: plan mode runs alongside the sandbox mode. */
  planMode?: boolean;
  onPlanModeToggle?: () => void;
  /** Codex-only: when goal mode is on, plan mode is mutually exclusive and shown disabled. */
  goalMode?: boolean;
  iconOnly?: boolean;
}

export function PermissionModeDropdown({
  permissionMode,
  onPermissionModeChange,
  isOpen,
  onToggle,
  dropdownRef,
  variant,
  modes: modesProp,
  modeLabels: modeLabelsProp,
  statusMessage,
  planMode = false,
  onPlanModeToggle,
  goalMode = false,
  iconOnly = false,
}: PermissionModeDropdownProps) {
  const isCodex = variant === "codex";
  const [confirmPermission, setConfirmPermission] = useState<string | null>(null);
  const showPlanRow = isCodex && !!onPlanModeToggle;
  // Goal mode and plan mode are mutually exclusive — when goal is on, the plan
  // row is shown disabled with a tooltip pointing the user at the goal toggle.
  const planDisabled = goalMode;
  const modes = modesProp ?? MODES_BY_VARIANT[variant ?? ""] ?? PERMISSION_MODES;
  const modeLabels =
    modeLabelsProp ?? LABELS_BY_VARIANT[variant ?? ""] ?? PERMISSION_MODE_LABELS;
  const showPlanSuffix = showPlanRow && planMode && !planDisabled;
  const isBypass = isBypassPermissionMode(permissionMode);
  const isMobile = useIsMobile();
  const menuRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    if (!isOpen) return;
    const trigger = dropdownRef.current;
    const pane = trigger?.closest("[data-split-pane]");
    const menu = menuRef.current;
    if (!trigger || !pane || !menu) return;

    // Keep the menu within the clipped chat surface, including next to a native browser view.
    const fit = () => {
      const inset = 8;
      const bounds = pane.getBoundingClientRect();
      if (bounds.width <= inset * 2) return;
      menu.style.setProperty("--permission-menu-available-width", `${bounds.width - inset * 2}px`);
      const anchor = trigger.getBoundingClientRect();
      const width = menu.offsetWidth;
      const left = iconOnly ? anchor.right - width : anchor.left;
      const fittedLeft = Math.max(bounds.left + inset, Math.min(left, bounds.right - inset - width));
      menu.style.translate = `${fittedLeft - left}px 0`;
    };
    fit();
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(fit);
    observer?.observe(pane);
    observer?.observe(trigger);
    observer?.observe(menu);
    window.addEventListener("resize", fit);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", fit);
      menu.style.removeProperty("translate");
      menu.style.removeProperty("--permission-menu-available-width");
    };
  }, [dropdownRef, iconOnly, isOpen]);

  const triggerIconClass = isBypass ? BYPASS_TRIGGER.icon : "";
  const triggerChevronClass = isBypass
    ? BYPASS_TRIGGER.chevron
    : "text-primary-600 dark:text-primary-400";
  return (
    <div className={iconOnly ? "relative" : "relative mx-0.5"} ref={dropdownRef}>
      <Button
        tooltip={`Permission: ${modeLabels[permissionMode] ?? permissionMode}`}
        type="button"
        onClick={onToggle}
        aria-haspopup="menu"
        aria-expanded={isOpen}
        className={`flex items-center gap-1 rounded-full text-s transition-all cursor-pointer hover:bg-primary-200/30 animate-blur-reveal dark:hover:bg-primary-800 text-primary-950 dark:text-primary ${iconOnly ? "size-8 justify-center p-0" : "px-2 py-1.5"}`}
        aria-label="Permission mode"
      >
        <PermissionModeIcon
          mode={permissionMode}
          className={`${iconOnly ? "size-4" : "size-3.5"} ${triggerIconClass}`}
        />
        {!iconOnly && !isMobile && (
          <span className={`@max-[480px]/composer:hidden ${isBypass ? BYPASS_TRIGGER.trigger : ""}`}>
            {modeLabels[permissionMode] ?? permissionMode}
            {showPlanSuffix ? " + Plan" : ""}
          </span>
        )}
        {!iconOnly && (
          <ArrowUp
            className={`size-3.5 rotate-180 ${triggerChevronClass}`}
          />
        )}
      </Button>
      <DropdownWrapper
        isOpen={isOpen}
        aria-label="Permission mode"
        openUpward={true}
        position={iconOnly ? "right" : "left"}
        dropdownRef={menuRef}
        minWidth={isMobile ? "min-w-[min(13rem,var(--permission-menu-available-width,100vw))]"
          : "min-w-[min(16rem,var(--permission-menu-available-width,100vw))]"}
        className="max-w-(--permission-menu-available-width)"
      >
        <div className="p-1.5 space-y-0.5">
        {statusMessage && <div role="status" className="px-2 py-1.5"><Caption>{statusMessage}</Caption></div>}
        {modes.map((mode) => (
          <Button
            key={mode.value}
            type="button"
            role="menuitemradio"
            aria-checked={permissionMode === mode.value}
            disabled={!!("disabledReason" in mode && mode.disabledReason)}
            onClick={() => {
              if ("disabledReason" in mode && mode.disabledReason) return;
              if (isCodex && isBypassPermissionMode(mode.value)) {
                setConfirmPermission(mode.value);
              } else {
                onPermissionModeChange(mode.value);
              }
              onToggle();
            }}
            className={`w-full text-left px-2 py-1.5 cursor-pointer rounded-xl transition-colors flex items-center gap-2
              ${
              permissionMode === mode.value
                ? "bg-primary-200/60 dark:bg-primary-200/10 text-primary-950 dark:text-primary"
                : "hover:bg-primary-200/30 dark:hover:bg-primary-800 text-primary-700 dark:text-primary-300"
            }`}
          >
            <PermissionModeIcon
              mode={mode.value}
              className="size-3.5 shrink-0"
            />
            <div className="flex flex-col flex-1 min-w-0">
              <Tiny className="mb-px">{mode.label}</Tiny>
              <Caption>
                {"disabledReason" in mode && mode.disabledReason ? String(mode.disabledReason) : mode.description}
              </Caption>
            </div>
          </Button>
        ))}
        </div>
        <div className="px-1.5 ">
        {showPlanRow && (
          <Tooltip
            content="Disable goal mode to use plan mode"
            position="top"
            disabled={!planDisabled}
          >
            <div className=" border-t pt-1.5 border-primary-200/40 dark:border-primary/5" />
            {/* `aria-disabled` rather than `disabled` — a truly disabled button
                swallows the hover events the Tooltip above needs to explain
                *why* the row is unavailable. */}
            <Button
              role="menuitemcheckbox"
              aria-checked={planMode && !planDisabled}
              tabIndex={planDisabled ? -1 : 0}
              aria-disabled={planDisabled}
              onClick={() => {
                if (!planDisabled) onPlanModeToggle?.();
              }}
              className={`w-full text-left px-2.5 p-1.5 mb-1.5 rounded-xl transition-colors flex items-center gap-2.5 ${
                planDisabled
                  ? "cursor-not-allowed opacity-50 text-primary-600 dark:text-primary-400"
                  : planMode
                    ? "cursor-pointer bg-primary-200/60 dark:bg-primary-200/10 text-primary-950 dark:text-primary"
                    : "cursor-pointer hover:bg-primary-200/30 dark:hover:bg-primary-800 text-primary-700 dark:text-primary-300"
              }`}
            >
              <Plan className="size-3.5 shrink-0" />
              <div className="flex flex-col flex-1 min-w-0">
                <Tiny className="mb-0.5">Plan Mode</Tiny>
                <Caption>
                  Plan before changes
                </Caption>
              </div>
              <PlanToggleSwitch checked={planMode && !planDisabled} />
            </Button>
          </Tooltip>
        )}
        </div>
      </DropdownWrapper>
      <FullAccessConfirmationModal
        isOpen={confirmPermission !== null}
        onCancel={() => setConfirmPermission(null)}
        onConfirm={() => {
          const mode = modes.find((mode) => mode.value === confirmPermission);
          setConfirmPermission(null);
          if (mode && !("disabledReason" in mode && mode.disabledReason)) onPermissionModeChange(mode.value);
        }}
      />
    </div>
  );
}
