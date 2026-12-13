import { describe, expect, it } from "vitest";
import { computeRoutineNextRunAt } from "./routine-schedule";

const daily = { frequency: "daily" as const, hour: 9, minute: 0, timezone: "Europe/Istanbul" };
describe("assistant routine wall-clock schedules", () => {
  it("uses the saved timezone and chooses a time strictly after the current instant", () => {
    expect(computeRoutineNextRunAt(daily, new Date("2026-11-16T05:59:59Z")).toISOString()).toBe("2026-11-16T06:00:00.000Z");
    expect(computeRoutineNextRunAt(daily, new Date("2026-11-16T06:00:00Z")).toISOString()).toBe("2026-11-17T06:00:00.000Z");
  });
  it("skips weekends and resolves weekly days in the saved timezone", () => {
    const now = new Date("2026-11-13T08:00:00Z");
    expect(computeRoutineNextRunAt({ ...daily, frequency: "weekdays" }, now).toISOString()).toBe("2026-11-16T06:00:00.000Z");
    expect(computeRoutineNextRunAt({ ...daily, frequency: "weekly", dayOfWeek: 6 }, now).toISOString()).toBe("2026-11-14T06:00:00.000Z");
  });
  it("supports fractional UTC offsets for hourly schedules", () => {
    expect(computeRoutineNextRunAt({ ...daily, frequency: "hourly", minute: 15, timezone: "Asia/Kathmandu" }, new Date("2026-11-16T00:31:00Z")).toISOString()).toBe("2026-11-16T01:30:00.000Z");
  });
  it("skips nonexistent spring-forward times instead of shifting the routine's wall time", () => {
    expect(computeRoutineNextRunAt({ ...daily, hour: 2, minute: 30, timezone: "America/New_York" }, new Date("2026-03-08T05:00:00Z")).toISOString()).toBe("2026-03-09T06:30:00.000Z");
  });
  it("finds the following week when the next weekly slot falls in a spring-forward gap", () => {
    expect(computeRoutineNextRunAt({ ...daily, frequency: "weekly", dayOfWeek: 0, hour: 2, minute: 30, timezone: "America/New_York" }, new Date("2026-03-02T05:00:00Z")).toISOString()).toBe("2026-03-15T06:30:00.000Z");
  });
  it("runs a daily routine only once during a fall-back day", () => {
    const spec = { ...daily, hour: 1, minute: 30, timezone: "America/New_York" };
    expect(computeRoutineNextRunAt(spec, new Date("2026-11-01T04:00:00Z")).toISOString()).toBe("2026-11-01T05:30:00.000Z");
    expect(computeRoutineNextRunAt(spec, new Date("2026-11-01T05:30:00Z")).toISOString()).toBe("2026-11-02T06:30:00.000Z");
  });

  it("uses the start date and the routine's timezone for every other week across multiple days", () => {
    const spec = { ...daily, frequency: "weekly" as const, dayOfWeek: 1,
      schedule: { startDate: "2027-01-08", interval: 2, daysOfWeek: [5, 1] } };
    const next = (after: string) => computeRoutineNextRunAt(spec, new Date(after)).toISOString();
    expect(next("2026-12-13T10:00:00Z")).toBe("2027-01-08T06:00:00.000Z");
    expect(next("2027-01-08T06:00:00Z")).toBe("2027-01-18T06:00:00.000Z");
    expect(next("2027-01-18T06:00:00Z")).toBe("2027-01-22T06:00:00.000Z");
  });

  it("keeps multi-hour repeats anchored to their starting clock time across midnight", () => {
    const spec = { ...daily, frequency: "hourly" as const, hour: 16, minute: 15,
      schedule: { startDate: "2027-01-08", interval: 5, daysOfWeek: [] } };
    expect(computeRoutineNextRunAt(spec, new Date("2027-01-08T18:15:00Z")).toISOString()).toBe("2027-01-08T23:15:00.000Z");
  });

  it("uses the date to anchor business days and skips inactive days without shifting the repeat", () => {
    const spec = { ...daily, frequency: "weekdays" as const,
      schedule: { startDate: "2027-01-09", interval: 4, daysOfWeek: [] } };
    expect(computeRoutineNextRunAt(spec, new Date("2027-01-09T00:00:00Z")).toISOString()).toBe("2027-01-11T06:00:00.000Z");
    expect(computeRoutineNextRunAt(spec, new Date("2027-01-15T06:00:00Z")).toISOString()).toBe("2027-01-21T06:00:00.000Z");
  });

  it("skips a nonexistent time while keeping the calendar anchor across a DST change", () => {
    const spec = { ...daily, hour: 2, minute: 30, timezone: "America/New_York",
      schedule: { startDate: "2026-03-06", interval: 2, daysOfWeek: [] } };
    expect(computeRoutineNextRunAt(spec, new Date("2026-03-06T07:30:00Z")).toISOString()).toBe("2026-03-10T06:30:00.000Z");
  });

  it.each([
    { startDate: "2027-01-30", february: "2027-02-28", march: "2027-03-30" },
    { startDate: "2027-01-31", february: "2027-02-28", march: "2027-03-31" },
    { startDate: "2028-01-30", february: "2028-02-29", march: "2028-03-30" },
    { startDate: "2028-01-31", february: "2028-02-29", march: "2028-03-31" },
    { startDate: "2100-01-31", february: "2100-02-28", march: "2100-03-31" },
  ])("uses $february for $startDate and restores the original day in March", ({ startDate, february, march }) => {
    const spec = { ...daily, frequency: "monthly" as const,
      schedule: { startDate, interval: 1, daysOfWeek: [] } };
    const first = computeRoutineNextRunAt(spec, new Date(`${startDate}T00:00:00Z`));
    expect(first.toISOString()).toBe(`${startDate}T06:00:00.000Z`);
    const second = computeRoutineNextRunAt(spec, first);
    expect(second.toISOString()).toBe(`${february}T06:00:00.000Z`);
    expect(computeRoutineNextRunAt(spec, second).toISOString()).toBe(`${march}T06:00:00.000Z`);
  });

  it("keeps an every-other-month interval across year boundaries and short months", () => {
    const spec = { ...daily, frequency: "monthly" as const,
      schedule: { startDate: "2027-12-31", interval: 2, daysOfWeek: [] } };
    const next = (after: string) => computeRoutineNextRunAt(spec, new Date(after)).toISOString();
    expect(next("2027-12-31T06:00:00Z")).toBe("2028-02-29T06:00:00.000Z");
    expect(next("2028-02-29T06:00:00Z")).toBe("2028-04-30T06:00:00.000Z");
    expect(next("2028-06-30T06:00:00Z")).toBe("2028-08-31T06:00:00.000Z");
  });

  it("keeps leap day as the anchor of a twelve-month schedule through common years", () => {
    const spec = { ...daily, frequency: "monthly" as const,
      schedule: { startDate: "2028-02-29", interval: 12, daysOfWeek: [] } };
    expect(computeRoutineNextRunAt(spec, new Date("2028-02-29T06:00:00Z")).toISOString()).toBe("2029-02-28T06:00:00.000Z");
    expect(computeRoutineNextRunAt(spec, new Date("2031-02-28T06:00:00Z")).toISOString()).toBe("2032-02-29T06:00:00.000Z");
  });
});
