export const ROUTINE_SCHEDULE_CAPABILITY = "mate-routine-schedule";
export const ROUTINE_MONTHLY_CAPABILITY = "mate-routine-monthly";
export const MOBILE_ROUTINE_CALENDAR_EDITING_CAPABILITY = "mobileRoutineCalendarEditing";
export const PULSE_SCHEDULE_CAPABILITY = "pulse-calendar-schedule";
export const PULSE_FREQUENCIES = ["hourly", "daily", "weekdays", "weekly", "monthly"] as const;
export type PulseFrequency = (typeof PULSE_FREQUENCIES)[number];

/** A calendar recurrence anchored to a local date in the routine's saved timezone. */
export interface RoutineSchedule {
  startDate: string;
  interval: number;
  /** Sunday = 0 through Saturday = 6. Used by weekly schedules. */
  daysOfWeek: number[];
}
