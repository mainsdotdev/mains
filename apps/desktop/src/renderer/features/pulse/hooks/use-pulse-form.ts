import { LEGACY_COPILOT_PROVIDER_ID } from "@mains/contracts/provider-ids";
import type { RoutineSchedule } from "@mains/contracts/routine-schedule";
import type {
  CreatePulseInput,
  Pulse,
  PulseFrequency,
} from "@/lib/redux/api/pulseApi";
import type { ModeId } from "../../../../shared/modes";
import type { PulseTemplate } from "../templates";
import { formatScheduleDate, type CalendarScheduleDraft } from "../lib/schedule-date";

export interface PulseFormState {
  title: string;
  prompt: string;
  /** Experience mode the pulse runs under — fixed at creation. */
  mode: ModeId;
  /** Developer pulses target a workspace… */
  workspaceId: string;
  /** …work/chat pulses optionally target a collection ("" = standalone). */
  collectionId: string;
  providerId: string;
  model: string;
  frequency: PulseFrequency;
  hour: number;
  minute: number;
  dayOfWeek: number | null;
  timezone: string;
  recurrence: CalendarScheduleDraft;
  scheduleEnabled: boolean;
  thinkingMode: boolean;
  effortLevel: string;
}

export const getLocalTimezone = () => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
};

function pulseTimezone(timezone: string): string {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: timezone });
    return timezone || getLocalTimezone();
  } catch {
    return getLocalTimezone();
  }
}

export const EMPTY_PULSE_FORM: PulseFormState = {
  title: "",
  prompt: "",
  mode: "developer",
  workspaceId: "",
  collectionId: "",
  providerId: "",
  model: "",
  frequency: "daily",
  hour: 9,
  minute: 0,
  dayOfWeek: null,
  timezone: "",
  recurrence: { dateText: "", interval: "1", daysOfWeek: [1] },
  scheduleEnabled: true,
  thinkingMode: false,
  effortLevel: "",
};

export function pulseToForm(pulse: Pulse): PulseFormState {
  const retired = pulse.providerId === LEGACY_COPILOT_PROVIDER_ID;
  return {
    title: pulse.title,
    prompt: pulse.prompt,
    mode: pulse.mode,
    workspaceId: pulse.workspaceId ?? "",
    collectionId: pulse.collectionId ?? "",
    providerId: retired ? "" : pulse.providerId,
    model: retired ? "" : pulse.model,
    frequency: pulse.frequency,
    hour: pulse.hour,
    minute: pulse.minute,
    dayOfWeek: pulse.dayOfWeek,
    timezone: pulseTimezone(pulse.timezone),
    recurrence: {
      dateText: formatScheduleDate(pulse.schedule?.startDate ?? ""),
      interval: String(pulse.schedule?.interval ?? 1),
      daysOfWeek: pulse.schedule?.daysOfWeek.length ? pulse.schedule.daysOfWeek : [pulse.dayOfWeek ?? 1],
    },
    scheduleEnabled: pulse.scheduleEnabled !== false,
    thinkingMode: !retired && pulse.thinkingMode,
    effortLevel: retired ? "" : pulse.effortLevel ?? "",
  };
}

export function applyTemplate(
  form: PulseFormState,
  template: PulseTemplate,
): PulseFormState {
  return {
    ...form,
    title: template.title,
    prompt: template.prompt,
    frequency: template.defaultFrequency,
    hour: template.defaultHour,
    minute: template.defaultMinute,
    dayOfWeek:
      template.defaultFrequency === "weekly"
        ? template.defaultDayOfWeek ?? 1
        : null,
    recurrence: { ...form.recurrence, daysOfWeek: [template.defaultDayOfWeek ?? 1] },
  };
}

export function formToCreateInput(
  form: PulseFormState,
  calendar?: { schedule: RoutineSchedule | null; dayOfWeek: number | null },
): CreatePulseInput {
  const isDeveloper = form.mode === "developer";
  return {
    title: form.title.trim(),
    prompt: form.prompt.trim(),
    mode: form.mode,
    workspaceId: isDeveloper ? form.workspaceId : null,
    collectionId: !isDeveloper && form.collectionId ? form.collectionId : null,
    providerId: form.providerId,
    model: form.model,
    frequency: form.frequency,
    hour: form.hour,
    minute: form.minute,
    dayOfWeek: form.frequency === "weekly" ? calendar?.dayOfWeek ?? form.dayOfWeek ?? 1 : null,
    scheduleEnabled: form.scheduleEnabled,
    thinkingMode: form.thinkingMode,
    effortLevel: form.effortLevel || null,
    timezone: form.timezone || getLocalTimezone(),
    ...(calendar && { schedule: calendar.schedule }),
    isActive: true,
  };
}

/** A pulse can be saved once it has a title, a prompt, and a full run target.
 *  Only developer pulses need a workspace; work/chat run workspace-less. */
export function isPulseFormValid(form: PulseFormState): boolean {
  return (
    form.title.trim().length > 0 &&
    form.prompt.trim().length > 0 &&
    (form.mode !== "developer" || !!form.workspaceId) &&
    !!form.providerId && form.providerId !== LEGACY_COPILOT_PROVIDER_ID &&
    !!form.model
  );
}
