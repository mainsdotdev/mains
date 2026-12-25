import type { CreatePulseInput, UpdatePulseInput } from "./pulse.dto";
import { PULSE_FREQUENCIES } from "@mains/contracts/routine-schedule";
import { isEffortLevel } from "@mains/contracts/effort-levels";
import { PROVIDER_IDS } from "@mains/contracts/provider-ids";
import {
  DEFAULT_MODE_ID,
  isModeId,
  providerModes,
  providerSupportsMode,
} from "@mains/contracts/modes";

function validEffort(providerId: string, level: unknown): boolean {
  return typeof level === "string" &&
    (providerId === PROVIDER_IDS.codex || providerId === PROVIDER_IDS.antigravity || providerId === PROVIDER_IDS.pi ||
      level === "" || isEffortLevel(level));
}

export function validateRecurrence(input: UpdatePulseInput): string | null {
  const schedule = input.schedule;
  if (schedule == null) return input.frequency === "monthly" ? "Choose a start date for a monthly schedule" : null;
  if (typeof schedule !== "object" || Array.isArray(schedule)) return "Invalid calendar schedule";

  const { startDate, interval, daysOfWeek } = schedule;
  if (typeof startDate !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(startDate) || startDate.startsWith("0000")) return "Choose a valid start date";
  const date = new Date(`${startDate}T00:00:00Z`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== startDate) return "Choose a valid start date";
  if (!Number.isSafeInteger(interval) || interval < 1) return "Repeat interval must be a positive whole number";
  if (!Array.isArray(daysOfWeek) || daysOfWeek.length > 7 || new Set(daysOfWeek).size !== daysOfWeek.length ||
      [...daysOfWeek].some(day => !Number.isInteger(day) || day < 0 || day > 6)) return "Choose valid days of the week";
  if (input.frequency === "weekly" && (input.dayOfWeek == null || !daysOfWeek.includes(input.dayOfWeek))) {
    return "Choose at least one weekly day, including the primary day";
  }
  if (input.frequency !== "weekly" && daysOfWeek.length) return "Selected days require a weekly schedule";
  if (!Number.isInteger(input.hour) || !Number.isInteger(input.minute)) return "Choose a valid schedule time";
  try { new Intl.DateTimeFormat("en-US", { timeZone: input.timezone }).format(); }
  catch { return "Choose a valid schedule timezone"; }
  return null;
}

export function validateCreate(input: CreatePulseInput): string | null {
  if (input.scheduleEnabled !== undefined && typeof input.scheduleEnabled !== "boolean") return "Invalid schedule setting";
  if (input.mode !== undefined && !isModeId(input.mode)) {
    return `Invalid mode: ${input.mode}`;
  }
  const mode = input.mode ?? DEFAULT_MODE_ID;
  // Developer pulses run inside a workspace; work/chat pulses run
  // workspace-less and may target a collection instead.
  if (mode === "developer") {
    if (!input.workspaceId) return "workspaceId is required";
    if (input.collectionId) {
      return "collectionId is only allowed for work/chat pulses";
    }
  } else if (input.workspaceId) {
    return "workspaceId is only allowed for developer pulses";
  }
  if (!input.providerId) return "providerId is required";
  // Check that the provider supports the scheduled execution mode before saving.
  if (!providerSupportsMode(input.providerId, mode)) {
    return `${input.providerId} pulses support ${providerModes(input.providerId).join(", ")}`;
  }
  if (!input.model) return "model is required";
  if (!input.title?.trim()) return "title is required";
  if (!input.prompt?.trim()) return "prompt is required";
  if (!PULSE_FREQUENCIES.includes(input.frequency)) return `Invalid frequency: ${input.frequency}`;

  if (input.frequency === "weekly") {
    if (input.dayOfWeek == null || input.dayOfWeek < 0 || input.dayOfWeek > 6) {
      return "dayOfWeek (0-6) is required when frequency is weekly";
    }
  } else if (input.dayOfWeek != null) {
    return "dayOfWeek is only allowed when frequency is weekly";
  }

  if (input.hour < 0 || input.hour > 23) return "hour must be 0-23";
  if (input.minute < 0 || input.minute > 59) return "minute must be 0-59";
  if (!input.timezone?.trim()) return "timezone is required";

  if (input.effortLevel != null && !validEffort(input.providerId, input.effortLevel)) {
    return `Invalid effortLevel: ${input.effortLevel}`;
  }

  return validateRecurrence(input);
}

/** Validate the merged settings so an effort-only patch uses the saved provider. */
export function validateUpdate(input: UpdatePulseInput & { providerId: string }): string | null {
  if (input.scheduleEnabled !== undefined && typeof input.scheduleEnabled !== "boolean") return "Invalid schedule setting";
  if (input.frequency !== undefined && !PULSE_FREQUENCIES.includes(input.frequency)) {
    return `Invalid frequency: ${input.frequency}`;
  }
  if (input.hour !== undefined && (input.hour < 0 || input.hour > 23)) {
    return "hour must be 0-23";
  }
  if (input.minute !== undefined && (input.minute < 0 || input.minute > 59)) {
    return "minute must be 0-59";
  }
  if (input.dayOfWeek != null && (input.dayOfWeek < 0 || input.dayOfWeek > 6)) {
    return "dayOfWeek must be 0-6";
  }
  if (
    input.effortLevel != null &&
    !validEffort(input.providerId, input.effortLevel)
  ) {
    return `Invalid effortLevel: ${input.effortLevel}`;
  }
  return validateRecurrence(input);
}
