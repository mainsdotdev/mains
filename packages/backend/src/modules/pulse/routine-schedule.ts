import type { CreatePulseInput } from "./pulse.dto";

type Schedule = Pick<CreatePulseInput, "frequency" | "hour" | "minute" | "dayOfWeek" | "timezone" | "schedule">;
type Recurrence = NonNullable<Schedule["schedule"]>;

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const WEEK = 7 * DAY;
const MONDAY = Date.UTC(1970, 0, 5);
const END_OF_CALENDAR = Date.UTC(10000, 0, 1);
const OFFSET_WINDOW = 36 * HOUR;

function firstSlot(anchor: number, step: number, lowerBound: number): number {
  return anchor + Math.max(0, Math.ceil((lowerBound - anchor) / step)) * step;
}

// Number the business days from a Monday. A weekend maps to the coming Monday.
function businessDay(at: number): number {
  const days = Math.floor((at - MONDAY) / DAY);
  const week = Math.floor(days / 7);
  return week * 5 + Math.min(days - week * 7, 5);
}

function monthIndex(date: Date) {
  return date.getUTCFullYear() * 12 + date.getUTCMonth();
}

function* monthlyTimes(start: number, time: number, interval: number, lowerBound: number): Generator<number> {
  const anchor = new Date(start);
  const originalDay = anchor.getUTCDate();
  const firstMonth = firstSlot(monthIndex(anchor), interval, monthIndex(new Date(lowerBound)));
  const calendarEnd = monthIndex(new Date(END_OF_CALENDAR));
  const month = new Date(start);
  for (let index = firstMonth; index < calendarEnd; index += interval) {
    // Day zero of the following month is this month's last day, including leap day.
    month.setUTCFullYear(Math.floor(index / 12), index % 12 + 1, 0);
    month.setUTCDate(Math.min(originalDay, month.getUTCDate()));
    const at = month.getTime() + time;
    if (at >= lowerBound) yield at;
  }
}

function* wallTimes(spec: Schedule, rule: Recurrence, lowerBound: number): Generator<number> {
  const start = Date.parse(`${rule.startDate}T00:00:00Z`);
  const time = spec.hour * HOUR + spec.minute * 60_000;
  const first = start + time;

  if (spec.frequency === "monthly") {
    yield* monthlyTimes(start, time, rule.interval, lowerBound);
    return;
  }

  if (spec.frequency === "weekly") {
    const anchorWeek = MONDAY + Math.floor((start - MONDAY) / WEEK) * WEEK;
    const step = rule.interval * WEEK;
    const days = rule.daysOfWeek.map(day => (day + 6) % 7).sort((a, b) => a - b);
    for (let week = firstSlot(anchorWeek, step, lowerBound - WEEK); week < END_OF_CALENDAR; week += step) {
      for (const day of days) {
        const at = week + day * DAY + time;
        if (at >= first && at >= lowerBound && at < END_OF_CALENDAR) yield at;
      }
    }
    return;
  }

  if (spec.frequency === "weekdays") {
    const initial = firstSlot(businessDay(start), rule.interval, businessDay(lowerBound));
    for (let day = initial; ; day += rule.interval) {
      const week = Math.floor(day / 5);
      const weekday = day - week * 5;
      const at = MONDAY + (week * 7 + weekday) * DAY + time;
      if (at >= END_OF_CALENDAR) break;
      if (at >= lowerBound) yield at;
    }
    return;
  }

  const step = rule.interval * (spec.frequency === "hourly" ? HOUR : DAY);
  for (let at = firstSlot(first, step, lowerBound); at < END_OF_CALENDAR; at += step) yield at;
}

/** Resolve wall-clock candidates in the routine's IANA zone, independently of the backend's zone. */
export function computeRoutineNextRunAt(spec: Schedule, from: Date): Date {
  if (spec.frequency === "monthly" && !spec.schedule) throw new Error("Choose a start date for a monthly schedule");
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: spec.timezone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit",
  });
  const wall = (at: number) => {
    const parts = Object.fromEntries(formatter.formatToParts(at).filter(part => part.type !== "literal").map(part => [part.type, Number(part.value)]));
    return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
  };
  const matchesFor = (target: number) => {
    const samples = [target - OFFSET_WINDOW, target, target + OFFSET_WINDOW];
    const offsets = new Set(samples.map(sample => wall(sample) - sample));
    const matches = [...offsets].map(offset => target - offset).filter(at => wall(at) === target).sort((a, b) => a - b);
    // Calendar schedules fire once on a fall-back date. Hourly slots can occur twice.
    return spec.frequency === "hourly" ? matches : matches.slice(0, 1);
  };
  const now = from.getTime();
  const localNow = wall(now);
  if (spec.schedule) {
    let next = Infinity;
    // A clock change can make a later instant look earlier on the local calendar.
    for (const target of wallTimes(spec, spec.schedule, localNow - OFFSET_WINDOW)) {
      if (target >= next + OFFSET_WINDOW) break;
      for (const at of matchesFor(target)) {
        if (at > now && at < next) next = at;
      }
    }
    if (Number.isFinite(next)) return new Date(next);
    throw new Error("Could not determine this routine's next scheduled time");
  }

  const today = new Date(localNow);
  const dayStart = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
  // A weekly wall time can disappear during DST; allow the following week too.
  for (let day = 0; day < 15; day++) {
    const date = new Date(dayStart + day * DAY);
    const weekday = date.getUTCDay();
    if (spec.frequency === "weekdays" && (weekday === 0 || weekday === 6)) continue;
    if (spec.frequency === "weekly" && weekday !== (spec.dayOfWeek ?? 1)) continue;
    const hours = spec.frequency === "hourly" ? Array.from({ length: 24 }, (_, hour) => hour) : [spec.hour];
    const candidates: number[] = [];
    for (const hour of hours) {
      const target = date.getTime() + hour * HOUR + spec.minute * 60_000;
      candidates.push(...matchesFor(target));
    }
    const next = candidates.filter(at => at > now).sort((a, b) => a - b)[0];
    if (next !== undefined) return new Date(next);
  }
  throw new Error("Could not determine this routine's next scheduled time");
}
