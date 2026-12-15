import { useMemo, useState } from "react";
import type { Playbook, PlaybookStep, PlaybookTiming } from "@mains/contracts/playbooks";
import { Button, Label, SegmentedTabs } from "@/components/ui";
import { ScheduleFields } from "@/features/pulse/components/pulse-pickers";
import { WebhookSettings } from "@/features/pulse/components/pulse-webhook-settings";
import { formatScheduleDate, resolveCalendarSchedule, todayInTimezone, type CalendarScheduleDraft } from "@/features/pulse/lib/schedule-date";
import { defaultTiming } from "../lib/steps";

type Entry = Extract<PlaybookStep, { kind: "entry" }>;
const triggers = [
  { value: "manual", label: "Manual" },
  { value: "scheduled", label: "Scheduled" },
  { value: "webhook", label: "Webhook" },
] as const;
type Trigger = (typeof triggers)[number]["value"];

function calendarDraft(time: PlaybookTiming): CalendarScheduleDraft {
  return {
    dateText: formatScheduleDate(time.schedule?.startDate ?? ""),
    interval: String(time.schedule?.interval ?? 1),
    daysOfWeek: time.schedule?.daysOfWeek.length ? time.schedule.daysOfWeek : [time.dayOfWeek ?? 1],
  };
}

interface Props {
  step: Entry;
  saved: Playbook;
  onChange(step: Entry): void;
  onOpenRun(id: string): void;
}

export function EntrySettings({ step, saved, onChange, onOpenRun }: Props) {
  const { id, nextId, x, y } = step;
  const base = { id, nextId, x, y, kind: "entry" } as const;
  const target = useMemo(() => ({ playbookId: saved.id, entryId: id }), [saved.id, id]);
  const live = saved.liveWebhookEntryIds.includes(id);
  const persisted = saved.steps.some(item => item.id === id && item.kind === "entry" && item.webhook);
  const [configured, setConfigured] = useState<boolean | null>(null);
  const trigger = step.webhook ? "webhook" : step.timing ? "scheduled" : "manual";
  const [replacement, setReplacement] = useState<Exclude<Trigger, "webhook"> | null>(null);
  const [time, setTime] = useState(() => step.timing ?? defaultTiming());
  const [savedDate] = useState(step.timing?.schedule?.startDate);
  const [repeat, setRepeat] = useState(() => calendarDraft(time));
  const today = todayInTimezone(time.timezone);
  const calendar = resolveCalendarSchedule(repeat, time, today, savedDate);

  function applyTrigger(next: Trigger) {
    setReplacement(null);
    setConfigured(null);
    if (step.timing && !calendar.valid) {
      setTime(step.timing);
      setRepeat(calendarDraft(step.timing));
    }
    if (next === "manual") onChange({ ...base, timing: null });
    else if (next === "webhook") onChange({ ...base, webhook: true });
    else commit(time, repeat);
  }

  function selectTrigger(next: Trigger) {
    if (next === trigger) {
      setReplacement(null);
      return;
    }
    // Changing a registered webhook to either other mode can revoke its URL.
    if (step.webhook && next !== "webhook" && (live || saved.webhookEntryIds.includes(id) || (persisted && configured !== false))) {
      setReplacement(next);
      return;
    }
    applyTrigger(next);
  }

  function commit(next: PlaybookTiming, recurrence: CalendarScheduleDraft) {
    const result = resolveCalendarSchedule(recurrence, next, todayInTimezone(next.timezone), savedDate);
    if (!result.valid) return;
    onChange({ ...base, timing: { ...next, dayOfWeek: result.dayOfWeek, schedule: result.schedule } });
  }

  // Typed dates can be incomplete. Keep them local until the full rule is valid.
  function edit(next: PlaybookTiming, patch: Partial<CalendarScheduleDraft> = {}, needsDate = false) {
    const recurrence = { ...repeat, ...patch };
    if (needsDate && !recurrence.dateText.trim()) recurrence.dateText = formatScheduleDate(today);
    setRepeat(recurrence);
    setTime(next);
    commit(next, recurrence);
  }

  return <>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <Label as="span">Trigger</Label>
      <SegmentedTabs aria-label="Trigger" semantics="radiogroup" className="ml-auto w-fit"
        options={triggers} value={replacement ?? trigger} onChange={selectTrigger} />
    </div>
    {replacement ? <div className="space-y-3">
      <p className="text-s">{live
        ? "The current URL stays active until you update or pause the published version. Then it will be revoked."
        : "Replacing this webhook will revoke its URL."}</p>
      <div className="flex justify-end gap-2">
        <Button variant="ghost" onClick={() => setReplacement(null)}>Cancel</Button>
        <Button variant="secondary" onClick={() => applyTrigger(replacement)}>Replace webhook</Button>
      </div>
    </div> : trigger === "scheduled" ? <div role="group" aria-label="Schedule" className="space-y-3">
      <ScheduleFields inline {...time} showLeadingBranch={false} keepWeekdays={time.frequency === "weekdays"}
        onChange={next => edit({ ...time, ...next }, {}, next.frequency === "monthly" || next.frequency === "weekly" && repeat.daysOfWeek.length > 1)}
        recurrence={{ ...repeat, timezone: time.timezone, savedDate, supportsMonthly: true,
          onDateTextChange: dateText => edit(time, { dateText }),
          onInterval: interval => edit(time, { interval }, Number(interval) > 1),
          onDaysOfWeek: daysOfWeek => edit(time, { daysOfWeek }, daysOfWeek.length > 1),
        }} />
      {!calendar.valid && <p role="alert" className="text-xs text-danger">{time.frequency === "weekly" && !repeat.daysOfWeek.length
        ? "Select at least one day of the week." : "Complete the start date to save this schedule."}</p>}
    </div> : trigger === "webhook" && (persisted
      ? <WebhookSettings target={target} liveEntry={live} onOpenRun={onOpenRun} onWebhookPresenceChange={setConfigured} />
      : <p role="status" className="text-xs text-primary-500">Saving webhook Entry…</p>)}
    {!replacement && <p className="text-xs leading-5 text-primary-500">
      {trigger === "manual" && "Use Run to start this Entry manually. "}
      {step.webhook && live
        ? "This webhook runs the published version. Pause it in the toolbar before removing the URL."
        : saved.scheduledRevision != null
          ? "The published version stays active until you update or pause it in the toolbar."
          : trigger !== "manual" && "Enable automatic runs in the toolbar when the playbook is ready. The backend must be running."}
    </p>}
  </>;
}
