import type { ReactNode } from "react";
import { useCallback, useMemo, useRef, useState } from "react";
import { Button, DropdownWrapper, SegmentedTabs, Select, Text } from "@/components/ui";
import {
  ArrowUp,
  Bot,
  Brain,
  Clock,
  Project,
} from "@/components/ui/icons";
import { Earth } from "@/components/ui/icons/space";
import { formatEffortLevel } from "@/lib/format";
import {
  getProviderVariantById,
  type ProviderVariant,
} from "@/lib/provider-variants";
import { ProjectIcon } from "@/components/layout/sidebar/project-icon";
import { useClickOutside } from "@/hooks/use-click-outside";
import { cn } from "@/lib/cn";
import { getModelIcon } from "@/lib/model-icons";
import { dedupeModelsByPrettyName, getModelPrettyName } from "@/lib/model-display";
import { useListProjectsQuery } from "@/lib/redux/api/projectsApi";
import { useGetAccountQuery } from "@/lib/redux/api/accountApi";
import { useListCollectionsQuery } from "@/lib/redux/api/collectionsApi";
import {
  useListWorkspaceGitStatesQuery,
  useListWorkspacesQuery,
} from "@/lib/redux/api/workspaceApi";
import {
  useGetEnabledProvidersQuery,
  useGetProviderModelsQuery,
} from "@/lib/redux/api/providersApi";
import {
  formatSchedule,
  formatTime,
  FREQUENCY_OPTIONS,
  WEEK_DAYS,
} from "../lib/format-schedule";
import type { Pulse, PulseFrequency } from "@/lib/redux/api/pulseApi";
import { ScheduleDatePicker } from "./schedule-date-picker";
import type { Workspace } from "@/lib/redux/api/workspaceApi";
import {
  PROVIDER_IDS,
  type ProviderId,
} from "../../../../shared/provider-ids";
import {
  providerSupportsMode,
  type ModeId,
} from "../../../../shared/modes";

// Only providers supported by the scheduling form, in picker order.
const SUPPORTED_PROVIDER_IDS = [
  PROVIDER_IDS.claude,
  PROVIDER_IDS.codex,
  PROVIDER_IDS.cursor,
  PROVIDER_IDS.opencode,
] as const satisfies readonly ProviderId[];

function providerLabel(id: string, fallback: string): string {
  return getProviderVariantById(id)?.label ?? fallback;
}

function ProviderIcon({ id, className }: { id: string; className?: string }) {
  const Icon = getProviderVariantById(id)?.icon;
  if (!Icon) return null;
  return <Icon className={className ?? "size-4"} />;
}

// ── Shared picker primitives ────────────────────────────────────
// Every picker is the same shell: a trigger pill that toggles a
// DropdownWrapper, closed on outside click, with selected/hover option rows.

const triggerClass =
  "flex items-center gap-1.5 px-2 py-1.5 rounded-xl text-s transition-all cursor-pointer animate-blur-reveal text-primary-700 dark:text-primary-300 hover:bg-primary-200/30 dark:hover:bg-primary-800";

function usePickerState() {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setOpen(false), []);
  const toggle = useCallback(() => setOpen((v) => !v), []);
  useClickOutside(ref, close);
  return { open, ref, toggle, close };
}

function PickerTrigger({
  tooltip,
  onClick,
  expanded,
  popupRole = "menu",
  disabled = false,
  className = "",
  chevronClassName = "size-3.5 rotate-180",
  children,
}: {
  tooltip: string;
  onClick: () => void;
  expanded: boolean;
  popupRole?: "menu" | "dialog";
  disabled?: boolean;
  className?: string;
  chevronClassName?: string;
  children: ReactNode;
}) {
  return (
    <Button
      type="button"
      tooltip={tooltip}
      disabled={disabled}
      onClick={onClick}
      aria-haspopup={popupRole}
      aria-expanded={expanded}
      className={`${triggerClass} ${className}`}
    >
      {children}
      <ArrowUp className={chevronClassName} />
    </Button>
  );
}

/** Stand-in for an empty option list — every picker shows the same shape. */
function PickerEmpty({ children }: { children: ReactNode }) {
  return (
    <Text as="div" size="xs" tone="faint" className="px-3 py-2">
      {children}
    </Text>
  );
}

/** Caption over a field inside the schedule popover. */
function FieldLabel({ children }: { children: ReactNode }) {
  return (
    <Text as="div" size="xxs" tone="faint" className="tracking-wide mb-0.5">
      {children}
    </Text>
  );
}

function PickerOption({
  selected,
  onSelect,
  className = "",
  children,
}: {
  selected: boolean;
  onSelect: () => void;
  className?: string;
  children: ReactNode;
}) {
  return (
    <Button
      type="button"
      role="menuitemradio"
      aria-checked={selected}
      onClick={onSelect}
      className={`w-full flex items-center gap-2 text-left px-1.5 py-1.5 text-s cursor-pointer transition-colors rounded-xl ${
        selected
          ? "bg-primary-200/60 dark:bg-primary/5 text-primary-700 dark:text-primary-300"
          : "hover:bg-primary-200/30 dark:hover:bg-primary/5 text-primary-700 dark:text-primary-300"
      } ${className}`}
    >
      {children}
    </Button>
  );
}

// 24h × 4 (15-minute) = 96 entries, formatted as "1:15 PM"
const TIME_OPTIONS: { value: string; label: string }[] = (() => {
  const out: { value: string; label: string }[] = [];
  for (let h = 0; h < 24; h++) {
    for (const m of [0, 15, 30, 45]) {
      out.push({ value: `${h}:${m}`, label: formatTime(h, m) });
    }
  }
  return out;
})();

const DAY_OPTIONS: { value: string; label: string }[] = WEEK_DAYS.map((d) => ({
  value: String(d.value),
  label: d.label,
}));

const REPEAT_UNITS: Record<PulseFrequency, string> = {
  hourly: "hour",
  daily: "day",
  weekdays: "weekday",
  weekly: "week",
  monthly: "month",
};

const REPEAT_INTERVAL_OPTIONS = Array.from({ length: 12 }, (_, index) => {
  const interval = String(index + 1);
  return { value: interval, label: interval };
});

const DAY_SEGMENTS = WEEK_DAYS.map(day => ({
  value: String(day.value),
  label: <><span aria-hidden="true">{day.short}</span><span className="sr-only">{day.label}</span></>,
}));


// ── Workspace picker ────────────────────────────────────────────

function workspacePickTitle(
  w: Pick<Workspace, "name">,
  branch?: string | null,
) {
  const currentBranch = branch?.trim();
  return currentBranch ? `${w.name}\n${currentBranch}` : w.name;
}

function WorkspacePickRows({
  w,
  branch,
  title,
  textColumnClassName,
  projectIcon,
  showIcon = true,
}: {
  w: Pick<Workspace, "name">;
  branch?: string | null;
  title?: string;
  textColumnClassName?: string;
  /** Resolved from workspace project when available; falls back to generic Project glyph */
  projectIcon?: ReactNode;
  showIcon?: boolean;
}) {
  const currentBranch = branch?.trim();
  const textColumn = (
    <div
      className={`min-w-0 flex-1 text-left leading-tight ${textColumnClassName ?? ""}`}
    >
      <div
        className="truncate"
        title={title ?? workspacePickTitle(w, currentBranch)}
      >
        {w.name}
      </div>
      {currentBranch ? (
        <Text
          as="div"
          size="xxs"
          tone="subtle"
          className="truncate leading-tight"
          title={currentBranch}
        >
          {currentBranch}
        </Text>
      ) : null}
    </div>
  );
  if (!showIcon) return textColumn;
  return (
    <>
      <span className="shrink-0 self-center flex items-center justify-center">
        {projectIcon ?? (
          <Project className="size-3.5 text-primary-900 dark:text-primary-100" />
        )}
      </span>
      {textColumn}
    </>
  );
}

function workspaceProjectIcon(
  workspace: Pick<Workspace, "projectId">,
  projectDataMap: Map<string, { name: string; icon: string | null }>,
): ReactNode | undefined {
  if (!workspace.projectId) return undefined;
  const pd = projectDataMap.get(workspace.projectId);
  if (!pd) return undefined;
  return <ProjectIcon icon={pd.icon} projectName={pd.name} />;
}

// ── Collection picker (work/chat pulses) ────────────────────────

/**
 * Optional target for a work/chat pulse: a collection ("" = standalone).
 * The run inherits the collection's sources, exactly like a collection chat.
 */
export function CollectionPicker({
  value,
  onChange,
}: {
  value: string;
  onChange: (id: string) => void;
}) {
  const { open, ref, toggle, close } = usePickerState();
  const { data: account } = useGetAccountQuery();
  const { data: collections = [] } = useListCollectionsQuery(
    { accountId: account?.id ?? "" },
    { skip: !account },
  );
  const active = collections.filter((collection) => !collection.isArchived);
  const selected = active.find((collection) => collection.id === value);

  return (
    <div className="relative" ref={ref}>
      <PickerTrigger tooltip="Select project" onClick={toggle} expanded={open}>
        {selected ? (
          <div className="flex items-center gap-2">
            <ProjectIcon icon={selected.icon} projectName={selected.name} />
            <span className="truncate max-w-50">{selected.name}</span>
          </div>
        ) : (
          <>
            <Project className="size-3.5 shrink-0" />
            <span className="truncate max-w-50">Standalone</span>
          </>
        )}
      </PickerTrigger>
      <DropdownWrapper isOpen={open} aria-label="Project" minWidth="min-w-44">
        <div className="max-h-64 overflow-auto noscrollbar space-y-0.5 p-1.5">
          <PickerOption
            selected={!value}
            onSelect={() => {
              onChange("");
              close();
            }}
          >
            Standalone
          </PickerOption>
          {active.map((collection) => (
            <PickerOption
              key={collection.id}
              selected={value === collection.id}
              onSelect={() => {
                onChange(collection.id);
                close();
              }}
            >
              <span className="shrink-0 self-center flex items-center justify-center">
                <ProjectIcon
                  icon={collection.icon}
                  projectName={collection.name}
                />
              </span>
              <div className="min-w-0 flex-1 text-left leading-tight">
                <div className="truncate" title={collection.name}>
                  {collection.name}
                </div>
              </div>
            </PickerOption>
          ))}
        </div>
      </DropdownWrapper>
    </div>
  );
}

export function WorkspacePicker({
  value,
  onChange,
}: {
  value: string;
  onChange: (id: string) => void;
}) {
  const { open, ref, toggle, close } = usePickerState();
  const { data: workspaces = [] } = useListWorkspacesQuery();
  const { data: gitStates = [] } = useListWorkspaceGitStatesQuery();
  const { data: projects = [] } = useListProjectsQuery();
  const branchByWorkspaceId = useMemo(
    () =>
      new Map(
        gitStates.map((state) => [state.workspaceId, state.branch] as const),
      ),
    [gitStates],
  );
  const projectDataMap = useMemo(() => {
    const map = new Map<string, { name: string; icon: string | null }>();
    for (const project of projects) {
      map.set(project.id, { name: project.name, icon: project.icon });
    }
    return map;
  }, [projects]);
  const active = workspaces.filter((w) => !w.isArchived);
  const selected = active.find((w) => w.id === value);

  return (
    <div className="relative" ref={ref}>
      <PickerTrigger tooltip="Select workspace" onClick={toggle} expanded={open}>
        {selected ? (
          <div className="flex items-center gap-2">
            {workspaceProjectIcon(selected, projectDataMap)}
            <span className="truncate max-w-50">{selected.name}</span>
          </div>
        ) : (
          <>
            <Project className="size-3.5 shrink-0" />
            <span className="truncate max-w-50">Select workspace</span>
          </>
        )}
      </PickerTrigger>
      <DropdownWrapper
        isOpen={open}
        aria-label="Workspace"
        minWidth="min-w-44"
      >
        {active.length === 0 && (
          <PickerEmpty>
            No active workspaces
          </PickerEmpty>
        )}
        <div className="max-h-64 overflow-auto noscrollbar space-y-0.5 p-1.5">
          {active.map((w) => (
            <PickerOption
              key={w.id}
              selected={value === w.id}
              onSelect={() => {
                onChange(w.id);
                close();
              }}
            >
              <WorkspacePickRows
                w={w}
                branch={branchByWorkspaceId.get(w.id)}
                projectIcon={workspaceProjectIcon(w, projectDataMap)}
              />
            </PickerOption>
          ))}
        </div>
      </DropdownWrapper>
    </div>
  );
}

// ── Provider picker ────────────────────────────────────────────

export function ProviderPicker({
  value,
  mode,
  onChange,
}: {
  value: string;
  /** The pulse's mode — providers that don't drive it are not offered. */
  mode?: ModeId;
  onChange: (id: string) => void;
}) {
  const { open, ref, toggle, close } = usePickerState();
  const { data: providers = [] } = useGetEnabledProvidersQuery();
  const eligible = providers.filter(
    (p) =>
      (SUPPORTED_PROVIDER_IDS as readonly string[]).includes(p.id) &&
      (!mode || providerSupportsMode(p.id, mode)),
  );
  const selected = eligible.find((p) => p.id === value);

  return (
    <div className="relative" ref={ref}>
      <PickerTrigger tooltip="Select provider" onClick={toggle} expanded={open}>
        {selected ? (
          <ProviderIcon id={selected.id} className="size-4" />
        ) : (
          <Earth className="size-4" />
        )}
        <span>{selected ? providerLabel(selected.id, selected.displayName) : "Provider"}</span>
      </PickerTrigger>
      <DropdownWrapper
        isOpen={open}
        aria-label="Provider"
        minWidth="min-w-44"
      >
        {eligible.length === 0 && (
          <PickerEmpty>
            No enabled providers
          </PickerEmpty>
        )}
        <div className="p-1.5 space-y-0.5">
        {eligible.map((p) => (
          <PickerOption
            key={p.id}
            selected={value === p.id}
            onSelect={() => {
              onChange(p.id);
              close();
            }}
          >
            <ProviderIcon id={p.id} className="size-4 shrink-0" />
            <span>{providerLabel(p.id, p.displayName)}</span>
          </PickerOption>
        ))}
        </div>
      </DropdownWrapper>
    </div>
  );
}

// ── Model picker ────────────────────────────────────────────

export function ModelPicker({
  providerId,
  value,
  onChange,
}: {
  providerId: string;
  value: string;
  onChange: (id: string, supportedEffortLevels?: string[]) => void;
}) {
  const { open, ref, toggle, close } = usePickerState();
  const { data: models = [] } = useGetProviderModelsQuery(providerId, {
    skip: !providerId,
  });
  const variant: ProviderVariant | undefined =
    getProviderVariantById(providerId)?.variant;
  const selectableModels = dedupeModelsByPrettyName(models, variant);
  const selected = models.find((m) => m.id === value);
  const selectedDisplay = selected
    ? getModelPrettyName(selected, variant)
    : undefined;

  return (
    <div className="relative" ref={ref}>
      <PickerTrigger
        tooltip="Select model"
        expanded={open}
        disabled={!providerId}
        onClick={toggle}
        className={!providerId ? "opacity-40 cursor-not-allowed" : ""}
      >
        {selectedDisplay ? (
          getModelIcon(selectedDisplay, variant)
        ) : (
          <Bot className="size-4" />
        )}
        <span className="truncate max-w-35">
          {selectedDisplay ?? "Model"}
        </span>
      </PickerTrigger>
      <DropdownWrapper
        isOpen={open}
        aria-label="Model"
        minWidth="min-w-56"
      >
        {models.length === 0 && (
          <PickerEmpty>
            {providerId ? "Loading models…" : "Select a provider first"}
          </PickerEmpty>
        )}
        <div className="max-h-64 overflow-auto noscrollbar p-1.5 space-y-0.5">
          {selectableModels.map((m) => {
            const displayName = getModelPrettyName(m, variant);
            return (
              <PickerOption
                key={m.id}
                selected={value === m.id}
                onSelect={() => {
                  onChange(m.id, m.supportedEffortLevels);
                  close();
                }}
              >
                {getModelIcon(displayName, variant)}
                <span className="truncate">{displayName}</span>
              </PickerOption>
            );
          })}
        </div>
      </DropdownWrapper>
    </div>
  );
}

// ── Schedule picker ────────────────────────────────────────────

const SCHEDULE_BRANCH_CLASS = "pointer-events-none absolute left-0.5 top-1.5 h-3 w-2.5 rounded-bl-md border-b border-l border-primary-300 dark:border-primary/15";

type PulseSchedule = Pick<Pulse, "frequency" | "hour" | "minute" | "dayOfWeek">;
type SchedulePickerProps = PulseSchedule & { onChange(next: PulseSchedule): void };
type RecurrenceFields = {
  dateText: string;
  timezone: string;
  savedDate?: string;
  supportsMonthly: boolean;
  interval: string;
  daysOfWeek: readonly number[];
  onDateTextChange(value: string): void;
  onInterval(value: string): void;
  onDaysOfWeek(value: number[]): void;
};

export function SchedulePicker(props: SchedulePickerProps) {
  const { open, ref, toggle } = usePickerState();

  return (
    <div className="relative" ref={ref}>
      <PickerTrigger
        tooltip="Schedule"
        expanded={open}
        popupRole="dialog"
        onClick={toggle}
        chevronClassName="size-3.5 rotate-180 opacity-60"
      >
        <Clock className="size-4" />
        <span className="truncate max-w-55">
          {formatSchedule(props)}
        </span>
      </PickerTrigger>
      <DropdownWrapper
        isOpen={open}
        role="dialog"
        aria-label="Schedule settings"
        minWidth="min-w-44"
      >
        <ScheduleFields {...props} />
      </DropdownWrapper>
    </div>
  );
}

export function ScheduleFields({ frequency, hour, minute, dayOfWeek, onChange, inline = false, disabled = false, recurrence, keepWeekdays = false, showLeadingBranch = true }:
  SchedulePickerProps & { inline?: boolean; disabled?: boolean; recurrence?: RecurrenceFields; keepWeekdays?: boolean; showLeadingBranch?: boolean }) {
  function update(patch: Partial<PulseSchedule>) {
    const next = { frequency, hour, minute, dayOfWeek, ...patch };
    next.dayOfWeek = next.frequency === "weekly" ? next.dayOfWeek ?? 1 : null;
    if (next.frequency === "hourly" && !recurrence?.dateText && frequency !== "hourly") next.minute = 0;
    onChange(next);
  }

  const currentTime = `${hour}:${minute}`;
  // A routine created through the API can have a minute outside the picker grid.
  const nextQuarter = hour * 4 + Math.floor(minute / 15) + 1;
  const timeOptions = minute % 15 === 0 ? TIME_OPTIONS : [
    ...TIME_OPTIONS.slice(0, nextQuarter), { value: currentTime, label: formatTime(hour, minute) }, ...TIME_OPTIONS.slice(nextQuarter),
  ];
  const frequencyOptions = FREQUENCY_OPTIONS.map(({ value, label }) => ({
    value,
    label: recurrence ? REPEAT_UNITS[value] + (Number(recurrence.interval) === 1 ? "" : "s")
      : inline && value === "hourly" ? "Every hour" : label,
  }));
  const frequencyControl = <Select<PulseFrequency> size="sm" value={frequency} aria-label={recurrence ? "Repeat unit" : inline ? "Repeat" : "Frequency"}
    options={frequencyOptions.filter(({ value }) => (value !== "weekdays" || keepWeekdays) && (value !== "monthly" || recurrence?.supportsMonthly))}
    placeholder={frequencyOptions.find(option => option.value === frequency)?.label}
    disabled={disabled} className={inline ? "min-w-28" : undefined}
    onChange={value => update({ frequency: value })} />;
  const timeControl = (frequency !== "hourly" || !!recurrence?.dateText) && <Select size="sm" value={currentTime} aria-label="Time" options={timeOptions} disabled={disabled}
    onChange={value => {
      const [hour, minute] = value.split(":").map(Number);
      update({ hour, minute });
    }} />;
  const dayValue = String(dayOfWeek ?? 1);
  const changeDay = (value: string) => update({ dayOfWeek: Number(value) });

  if (inline) return <div className="space-y-2">
    <div className={cn("flex flex-wrap items-center gap-2", showLeadingBranch && "relative pl-4")}>
      {showLeadingBranch && <span aria-hidden="true" className={SCHEDULE_BRANCH_CLASS} />}
      {recurrence && <ScheduleDatePicker value={recurrence.dateText} timezone={recurrence.timezone}
        savedDate={recurrence.savedDate} disabled={disabled}
        required={frequency === "monthly" || Number(recurrence.interval) > 1 || frequency === "weekly" && recurrence.daysOfWeek.length > 1}
        onChange={recurrence.onDateTextChange} />}
      <div className="flex items-center gap-2">
        <Text as="span" size="s" tone="secondary">{recurrence ? "every" : "Repeat"}</Text>
        {recurrence && <Select size="sm" aria-label="Repeat interval" value={recurrence.interval}
          placeholder={recurrence.interval} options={REPEAT_INTERVAL_OPTIONS} disabled={disabled} onChange={recurrence.onInterval} />}
        {frequencyControl}
      </div>
      {timeControl && <div className="flex items-center gap-2">
        <Text as="span" size="s" tone="secondary">at</Text>
        {timeControl}
      </div>}
    </div>
    {frequency === "weekly" && <div className="relative ml-5 flex min-w-0 flex-wrap items-center gap-2 pl-4">
      <span aria-hidden="true" className={SCHEDULE_BRANCH_CLASS} />
      <Text as="span" size="s" tone="secondary" className="flex h-8 items-center">On</Text>
      {recurrence ? <div role="group" aria-label="Days of week" className="flex min-w-0 flex-wrap gap-1">
        {WEEK_DAYS.map(day => {
          const selected = recurrence.daysOfWeek.includes(day.value);
          return <Button key={day.value} aria-label={day.label} aria-pressed={selected} disabled={disabled}
            className="w-11 shrink-0 rounded-full px-0 text-xs" variant={selected ? "primary" : "secondary"}
            onClick={() => recurrence.onDaysOfWeek(selected
              ? recurrence.daysOfWeek.filter(value => value !== day.value)
              : [...recurrence.daysOfWeek, day.value])}>{day.short}</Button>;
        })}
      </div> : <SegmentedTabs variant="plain" semantics="radiogroup" aria-label="Day of week" value={dayValue}
        className="min-w-0 flex-wrap [&>button]:px-1.5" options={DAY_SEGMENTS} disabled={disabled} onChange={changeDay} />}
    </div>}
  </div>;

  return <div className="space-y-3 p-3">
    <div><FieldLabel>Frequency</FieldLabel>{frequencyControl}</div>
    {frequency === "weekly" && <div>
      <FieldLabel>Day</FieldLabel>
      <Select value={dayValue} aria-label="Day of week" options={DAY_OPTIONS} disabled={disabled} onChange={changeDay} />
    </div>}
    {timeControl && <div><FieldLabel>Time</FieldLabel>{timeControl}</div>}
  </div>;
}

// ── Effort picker (model-aware) ────────────────────────────────────────────

export function PulseEffortPicker({
  providerId,
  modelId,
  thinkingMode,
  effortLevel,
  onChange,
}: {
  providerId: string;
  modelId: string;
  thinkingMode: boolean;
  effortLevel: string;
  onChange: (next: { thinkingMode: boolean; effortLevel: string }) => void;
}) {
  const { open, ref, toggle, close } = usePickerState();
  const { data: models = [] } = useGetProviderModelsQuery(providerId, {
    skip: !providerId,
  });
  const model = models.find((m) => m.id === modelId);
  const supported = model?.supportedEffortLevels ?? [];
  const variant: ProviderVariant =
    getProviderVariantById(providerId)?.variant ?? "cursor";

  // No effort levels and not claude → render nothing
  if (supported.length === 0 && variant !== "claude") return null;

  // Claude with no effort levels → simple thinking toggle
  if (supported.length === 0 && variant === "claude") {
    return (
      <Button
        tooltip="Toggle Thinking Mode"
        type="button"
        onClick={() => onChange({ thinkingMode: !thinkingMode, effortLevel: "" })}
        className={`flex items-center gap-1 px-2 py-1 rounded-xl text-s transition-all cursor-pointer animate-blur-reveal ${
          thinkingMode
            ? "bg-primary-200/60 dark:bg-primary-200/10 text-primary-700 dark:text-primary-300"
            : "hover:bg-primary-200/30 dark:hover:bg-primary-800 text-primary-700 dark:text-primary-300"
        }`}
      >
        <Brain className="size-4" />
        <span>{thinkingMode ? "On" : "Off"}</span>
      </Button>
    );
  }

  return (
    <div className="relative" ref={ref}>
      <Button
        type="button"
        tooltip="Thinking & Effort"
        onClick={toggle}
        aria-haspopup="menu"
        aria-expanded={open}
        className={`flex items-center px-2 py-1 gap-1 rounded-xl text-s transition-all cursor-pointer animate-blur-reveal hover:bg-primary-200/30 dark:hover:bg-primary-800 ${
          thinkingMode
            ? "gap-1 text-primary-700 dark:text-primary-300"
            : "text-primary-600 dark:text-primary-400"
        }`}
      >
        <Brain className="size-4" />
        <span className={thinkingMode ? "capitalize tracking-tight" : ""}>
          {thinkingMode ? formatEffortLevel(effortLevel) || "On" : "Off"}
        </span>
        <ArrowUp className="size-3.5 rotate-180" />
      </Button>
      <DropdownWrapper
        isOpen={open}
        aria-label="Thinking effort"
        minWidth="min-w-32"
      >
        <div className="p-1.5">
        {variant !== "codex" && (
          <PickerOption
            selected={!thinkingMode}
            onSelect={() => {
              onChange({ thinkingMode: false, effortLevel: "" });
              close();
            }}
          >
            Off
          </PickerOption>
        )}
        </div>
        <div className="px-1.5 pb-1.5">
        {supported.map((level) => (
          <PickerOption
            key={level}
            selected={thinkingMode && effortLevel === level}
            onSelect={() => {
              onChange({ thinkingMode: true, effortLevel: level });
              close();
            }}
            className="gap-1.5 capitalize"
          >
            <Brain className="size-3" />
            {formatEffortLevel(level)}
          </PickerOption>
        ))}
        </div>
      </DropdownWrapper>
    </div>
  );
}
