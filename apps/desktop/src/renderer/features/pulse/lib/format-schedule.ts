import type { PulseFrequency } from "@/lib/redux/api/pulseApi";
import type { RoutineSchedule } from "@mains/contracts/routine-schedule";

const DAY_NAMES = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
];

const DAY_NAMES_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export function formatTime(hour: number, minute: number): string {
  const m = minute.toString().padStart(2, "0");
  const period = hour >= 12 ? "PM" : "AM";
  const h12 = hour % 12 === 0 ? 12 : hour % 12;
  return `${h12}:${m} ${period}`;
}

export function formatSchedule(args: {
  frequency: PulseFrequency;
  hour: number;
  minute: number;
  dayOfWeek?: number | null;
  schedule?: RoutineSchedule | null;
  short?: boolean;
}): string {
  const { frequency, hour, minute, dayOfWeek, schedule, short } = args;
  const time = formatTime(hour, minute);
  const interval = schedule?.interval ?? 1;

  switch (frequency) {
    case "hourly":
      if (!schedule) return "Every hour";
      return `Every ${interval === 1 ? "hour" : `${interval} hours`} from ${time}`;
    case "daily":
      return `${interval === 1 ? "Daily" : `Every ${interval} days`} at ${time}`;
    case "weekdays":
      return `${interval === 1 ? "Weekdays" : `Every ${interval} weekdays`} at ${time}`;
    case "monthly": {
      const repeat = interval === 1 ? "Monthly" : `Every ${interval} months`;
      const day = schedule ? ` on day ${Number(schedule.startDate.slice(-2))}` : "";
      return `${repeat}${day} at ${time}`;
    }
    case "weekly": {
      const names = short ? DAY_NAMES_SHORT : DAY_NAMES;
      const days = schedule?.daysOfWeek ?? [dayOfWeek ?? 1];
      const weekdays = WEEK_DAYS.filter(day => days.includes(day.value)).map(day => names[day.value]).join(", ") || names[1];
      const repeat = interval === 1 ? "Weekly" : `Every ${interval} weeks`;
      return short && interval === 1 ? `${weekdays} ${time}` : `${repeat} on ${weekdays} at ${time}`;
    }
  }
}

export const FREQUENCY_OPTIONS: { value: PulseFrequency; label: string }[] = [
  { value: "hourly", label: "Hourly" },
  { value: "daily", label: "Daily" },
  { value: "weekdays", label: "Weekdays" },
  { value: "weekly", label: "Weekly" },
  { value: "monthly", label: "Monthly" },
];

export const WEEK_DAYS: { value: number; label: string; short: string }[] = [
  { value: 1, label: "Monday", short: "Mon" },
  { value: 2, label: "Tuesday", short: "Tue" },
  { value: 3, label: "Wednesday", short: "Wed" },
  { value: 4, label: "Thursday", short: "Thu" },
  { value: 5, label: "Friday", short: "Fri" },
  { value: 6, label: "Saturday", short: "Sat" },
  { value: 0, label: "Sunday", short: "Sun" },
];
