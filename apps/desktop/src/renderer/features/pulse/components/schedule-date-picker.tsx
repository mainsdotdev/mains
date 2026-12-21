import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type FocusEvent, type KeyboardEvent } from "react";
import { Button, DropdownWrapper, ErrorText, Input, Text, focusNextFrom } from "@/components/ui";
import { ArrowUp, Undo } from "@/components/ui/icons";
import { useClickOutside } from "@/hooks/use-click-outside";
import { cn } from "@/lib/cn";
import { WEEK_DAYS } from "../lib/format-schedule";
import { formatScheduleDate, isAllowedScheduleDate, parseScheduleDate, todayInTimezone } from "../lib/schedule-date";

const monthLabel = new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
const dayLabel = new Intl.DateTimeFormat("en-US", { dateStyle: "full", timeZone: "UTC" });
const dayOffsets: Partial<Record<string, number>> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
const CALENDAR_WIDTH = 256;
const CALENDAR_HEIGHT = 300;
const POPUP_GAP = 8;

function calendarDate(iso: string) {
  return new Date(`${iso}T00:00:00Z`);
}

function isoDate(date: Date) {
  const year = date.getUTCFullYear();
  return year >= 1 && year <= 9999 ? date.toISOString().slice(0, 10) : null;
}

type Placement = { upward: boolean; align: "left" | "right"; width: number; maxHeight: number };

export function ScheduleDatePicker({ value, timezone, savedDate, disabled, required = false, onChange }: {
  value: string; timezone: string; savedDate?: string; disabled: boolean; required?: boolean; onChange(value: string): void;
}) {
  const today = todayInTimezone(timezone);
  const id = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const popupRef = useRef<HTMLDivElement>(null);
  const [placement, setPlacement] = useState<Placement | null>(null);
  const [activeDate, setActiveDate] = useState(today);
  const [focusDay, setFocusDay] = useState(false);
  const [showError, setShowError] = useState(false);
  const parsed = parseScheduleDate(value);
  const dateMissing = required && parsed === "";
  const isOpen = !!placement && !disabled;
  const invalid = showError && (dateMissing || !isAllowedScheduleDate(parsed, today, savedDate));
  const close = useCallback(() => setPlacement(null), []);
  useClickOutside(inputRef, close, popupRef);

  useEffect(() => {
    if (!isOpen) return;
    const onScroll = (event: Event) => {
      if (event.target instanceof Node && popupRef.current?.contains(event.target)) return;
      close();
    };
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", close);
    return () => {
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", close);
    };
  }, [close, isOpen]);

  function open(focus: boolean) {
    if (!inputRef.current || disabled) return;
    setFocusDay(focus);
    if (isOpen) return;
    setActiveDate(parsed && parsed >= today ? parsed : today);
    const { top, left, right, bottom } = inputRef.current.getBoundingClientRect();
    const above = top - POPUP_GAP * 2;
    const below = window.innerHeight - bottom - POPUP_GAP * 2;
    const availableRight = window.innerWidth - left - POPUP_GAP;
    const availableLeft = right - POPUP_GAP;
    const align = availableRight < CALENDAR_WIDTH && availableLeft > availableRight ? "right" : "left";
    const upward = below < CALENDAR_HEIGHT && above > below;
    setPlacement({
      upward, align,
      width: Math.min(CALENDAR_WIDTH, align === "left" ? availableRight : availableLeft),
      maxHeight: upward ? above : below,
    });
  }

  function finishDateEdit() {
    setShowError(dateMissing || !isAllowedScheduleDate(parsed, todayInTimezone(timezone), savedDate));
    if (parsed) onChange(formatScheduleDate(parsed));
  }

  function handleBlur(event: FocusEvent<HTMLDivElement>) {
    const target = event.relatedTarget;
    if (target === inputRef.current || target && popupRef.current?.contains(target)) return;
    close();
  }

  function selectDate(date: string) {
    const earliest = todayInTimezone(timezone);
    if (date < earliest) {
      setActiveDate(earliest);
      return;
    }
    onChange(formatScheduleDate(date));
    setShowError(false);
    close();
    inputRef.current?.focus({ preventScroll: true });
  }

  function handleCalendarKey(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close();
      inputRef.current?.focus({ preventScroll: true });
    } else if (event.key === "Tab") {
      const buttons = popupRef.current?.querySelectorAll('button:not([disabled]):not([tabindex="-1"])');
      if (!buttons?.length || event.target !== buttons[event.shiftKey ? 0 : buttons.length - 1]) return;
      event.preventDefault();
      close();
      if (event.shiftKey) inputRef.current?.focus({ preventScroll: true });
      else focusNextFrom(inputRef.current, false);
    }
  }

  return <div onBlur={handleBlur} className="flex max-w-full items-start gap-2">
    <label htmlFor={id} className="flex h-8 items-center">
      <Text as="span" size="s" tone="secondary">Starting</Text>
    </label>
    <div className="w-32 min-w-0">
      <Input id={id} ref={inputRef} role="combobox" aria-label="Start date" aria-haspopup="dialog"
        aria-expanded={isOpen} aria-controls={isOpen ? `${id}-calendar` : undefined}
        aria-describedby={invalid ? `${id}-error` : undefined}
        hasError={invalid} value={value} placeholder="dd.mm.yyyy" autoComplete="off" spellCheck={false}
        disabled={disabled} required={required} variant="bare" className={cn(
          "w-full rounded-xl border-[0.5px] border-transparent px-3 py-2 text-xs dark:text-primary",
          "bg-[color:color-mix(in_srgb,currentColor_6%,transparent)] focus-visible:ring-2 focus-visible:ring-accent",
        )}
        onClick={() => open(false)} onBlur={finishDateEdit}
        onChange={event => {
          const text = event.target.value;
          const date = parseScheduleDate(text);
          onChange(text);
          setShowError(false);
          if (date && date >= today) setActiveDate(date);
        }}
        onKeyDown={event => {
          if (event.key === "ArrowDown") {
            event.preventDefault();
            open(true);
          } else if (isOpen && (event.key === "Escape" || event.key === "Enter")) {
            event.preventDefault();
            event.stopPropagation();
            finishDateEdit();
            close();
          }
        }} />
      {invalid && <ErrorText as="div" id={`${id}-error`} size="xs" className="mt-1">
        {dateMissing ? "Choose a start date." : parsed === null ? "Enter a valid date." : "Choose today or a later date."}
      </ErrorText>}
    </div>
    <DropdownWrapper id={`${id}-calendar`} isOpen={isOpen} usePortal triggerRef={inputRef} dropdownRef={popupRef}
      className="z-(--z-modal-critical)" matchTriggerWidth={false} minWidth="min-w-0" openUpward={placement?.upward} position={placement?.align}
      role="dialog" aria-label="Calendar" onKeyDown={handleCalendarKey}>
      {isOpen && placement && <div className="overflow-y-auto overscroll-contain p-2.5"
        style={{ width: placement.width, maxHeight: placement.maxHeight }}>
        <ScheduleCalendar activeDate={activeDate >= today ? activeDate : today} selectedDate={parsed} today={today} focusDay={focusDay}
          onNavigate={(date, focus) => { setFocusDay(focus); setActiveDate(date); }} onSelect={selectDate} />
      </div>}
    </DropdownWrapper>
  </div>;
}

function ScheduleCalendar({ activeDate, selectedDate, today, focusDay, onNavigate, onSelect }: {
  activeDate: string; selectedDate: string | null; today: string; focusDay: boolean;
  onNavigate(date: string, focus: boolean): void; onSelect(date: string): void;
}) {
  const activeRef = useRef<HTMLButtonElement>(null);
  const headingId = useId();
  const first = calendarDate(`${activeDate.slice(0, 7)}-01`);
  const offset = (first.getUTCDay() + 6) % 7;
  const last = calendarDate(activeDate);
  last.setUTCMonth(first.getUTCMonth() + 1, 0);
  const daysInMonth = last.getUTCDate();
  const weeksInMonth = Math.ceil((offset + daysInMonth) / 7);

  useLayoutEffect(() => {
    if (focusDay) activeRef.current?.focus({ preventScroll: true });
  }, [activeDate, focusDay]);

  function otherMonth(delta: number) {
    const date = new Date(first);
    date.setUTCMonth(date.getUTCMonth() + delta);
    const iso = isoDate(date);
    if (!iso || iso.slice(0, 7) < today.slice(0, 7)) return null;
    return iso < today ? today : iso;
  }

  function moveDay(event: KeyboardEvent<HTMLButtonElement>, date: Date) {
    const delta = dayOffsets[event.key];
    if (delta === undefined) return;
    event.preventDefault();
    const next = new Date(date);
    next.setUTCDate(next.getUTCDate() + delta);
    const iso = isoDate(next);
    if (iso && iso >= today) onNavigate(iso, true);
  }

  const previous = otherMonth(-1);
  const next = otherMonth(1);
  const isCurrentMonth = activeDate.slice(0, 7) === today.slice(0, 7);
  return <>
    <div className="flex items-center justify-between gap-2 pb-1">
      <Text id={headingId} size="s" weight="medium" aria-live="polite" className="min-w-0 truncate">
        {monthLabel.format(first)}
      </Text>
      <div className="flex shrink-0 items-center gap-0.5">
        {!isCurrentMonth && <Button variant="icon" iconSize="sm" aria-label="Return to current month"
          onClick={() => onNavigate(today, true)}>
          <Undo aria-hidden="true" />
        </Button>}
        <Button variant="icon" iconSize="sm" aria-label="Previous month" disabled={!previous}
          onClick={() => { if (previous) onNavigate(previous, previous === today); }}>
          <ArrowUp aria-hidden="true" className="-rotate-90" />
        </Button>
        <Button variant="icon" iconSize="sm" aria-label="Next month" disabled={!next}
          onClick={() => { if (next) onNavigate(next, false); }}>
          <ArrowUp aria-hidden="true" className="rotate-90" />
        </Button>
      </div>
    </div>
    <table role="grid" aria-labelledby={headingId} className="w-full table-fixed text-center">
      <thead><tr>{WEEK_DAYS.map(day => <th key={day.value} scope="col" aria-label={day.label}
        className="h-7 text-xs font-normal text-primary-500">{day.short}</th>)}</tr></thead>
      <tbody>{Array.from({ length: weeksInMonth }, (_, week) => <tr key={week}>
        {Array.from({ length: 7 }, (_, column) => {
          const day = week * 7 + column - offset + 1;
          if (day < 1 || day > daysInMonth) return <td key={column} role="gridcell" className="h-8" />;
          const date = new Date(first);
          date.setUTCDate(day);
          const iso = date.toISOString().slice(0, 10);
          const selected = iso === selectedDate;
          const active = iso === activeDate;
          const past = iso < today;
          return <td key={column} role="gridcell" aria-selected={selected}
            onMouseDown={past ? event => event.preventDefault() : undefined}>
            <Button ref={active ? activeRef : undefined} tabIndex={active ? 0 : -1} aria-label={dayLabel.format(date)}
              disabled={past} aria-current={iso === today ? "date" : undefined} onKeyDown={event => moveDay(event, date)}
              onClick={() => onSelect(iso)}
              className={cn("h-8 w-full rounded-lg text-xs tabular-nums disabled:pointer-events-none",
                selected ? "bg-accent text-accent-foreground" : "button-quiet text-primary-900 dark:text-primary-100",
                iso === today && !selected && "ring-1 ring-inset ring-accent/60")}>
              {day}
            </Button>
          </td>;
        })}
      </tr>)}</tbody>
    </table>
  </>;
}
