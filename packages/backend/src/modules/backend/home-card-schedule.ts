import { computeRoutineNextRunAt } from "../pulse/routine-schedule";
import { HOME_CARD_REFRESH_HOURS as hours } from "@mains/contracts/mobile-home-cards";

export const HOME_CARD_REFILL_DELAY_MS = 5_000;

export function homeCardWindow(timeZone: string, now: Date) {
  const formatter = new Intl.DateTimeFormat("en", {
    timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit",
  });
  const parts = formatter.formatToParts(now);
  const part = (name: Intl.DateTimeFormatPartTypes) => parts.find((value) => value.type === name)!.value;
  const day = `${part("year")}-${part("month")}-${part("day")}`;
  const hour = Number(part("hour"));
  const yesterday = new Date(Date.parse(day) - 86_400_000).toISOString().slice(0, 10);
  const start = [...hours].reverse().find(value => value <= hour);
  const slot = start === undefined ? `${yesterday}@${hours[hours.length - 1]}` : `${day}@${String(start).padStart(2, "0")}`;
  const nextAt = Math.min(...hours.map((hour) =>
    computeRoutineNextRunAt({ frequency: "daily", hour, minute: 0, dayOfWeek: null, timezone: timeZone }, now).getTime()));
  return { slot, nextAt };
}
