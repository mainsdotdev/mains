/** Format the date-only value used in a routine's timezone for the editor. */
export function formatScheduleDate(iso: string): string {
  const [year, month, day] = iso.split("-");
  return day ? `${day}.${month}.${year}` : "";
}

/** An empty field is optional. An incomplete or invalid date returns null. */
export function parseScheduleDate(text: string): string | null {
  const value = text.trim();
  if (!value) return "";

  const dayFirst = /^(\d{1,2})([./-])(\d{1,2})\2(\d{4})$/.exec(value);
  const iso = dayFirst
    ? `${dayFirst[4]}-${dayFirst[3].padStart(2, "0")}-${dayFirst[1].padStart(2, "0")}`
    : value;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso) || iso.startsWith("0000")) return null;
  const date = new Date(`${iso}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === iso ? iso : null;
}

export function todayInTimezone(timeZone: string) {
  const formatter = new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
  const { year, month, day } = Object.fromEntries(formatter.formatToParts(new Date()).map(({ type, value }) => [type, value]));
  return `${year}-${month}-${day}`;
}

/** A saved date can remain the anchor of a routine that has already started. */
export function isAllowedScheduleDate(date: string | null, today: string, savedDate?: string) {
  return date !== null && (date === "" || date >= today || date === savedDate);
}
import type { PulseFrequency } from "@mains/contracts/routine-schedule";

export type CalendarScheduleDraft = { dateText: string; interval: string; daysOfWeek: number[] };


export function resolveCalendarSchedule(
  draft: CalendarScheduleDraft,
  time: { frequency: PulseFrequency; dayOfWeek: number | null },
  today: string,
  savedDate?: string,
) {
  const startDate = parseScheduleDate(draft.dateText);
  const interval = Number(draft.interval);
  const daysOfWeek = time.frequency === "weekly" ? draft.daysOfWeek : [];
  // Keep a primary day for clients that still display a single weekly day.
  const dayOfWeek = daysOfWeek.includes(time.dayOfWeek ?? -1) ? time.dayOfWeek : daysOfWeek[0] ?? null;
  return {
    startDate,
    dayOfWeek,
    schedule: startDate ? { startDate, interval, daysOfWeek } : null,
    valid: isAllowedScheduleDate(startDate, today, savedDate) && Number.isSafeInteger(interval) && interval >= 1 &&
      (!!startDate || time.frequency !== "monthly" && interval === 1 && daysOfWeek.length <= 1) &&
      (time.frequency !== "weekly" || daysOfWeek.length > 0),
  };
}
