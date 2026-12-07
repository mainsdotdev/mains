import {
  type AriaAttributes,
  ReactNode,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { useClickOutside } from "@/hooks/use-click-outside";
import { isAppReady } from "@/lib/app-ready";
import { useOverlayLifecycle } from "@/hooks/use-overlay-lifecycle";
import { cn } from "@/lib/cn";
import { restoreOverlayFocus } from "@/lib/overlay-lifecycle";
import { Button } from "./button";
import { focusNextFrom } from "./focus-navigation";
import Text, { Caption } from "./text";
import { Close, Plus, Search, SelectOption as SelectOptionIcon } from "./icons";
import { CheckboxMark } from "./checkbox";
import { Input } from "./input";

export interface SelectOption<T extends string = string> {
  value: T;
  label: string;
  /** Visual label; the plain label still drives search and accessibility. */
  labelContent?: ReactNode;
  /**
   * What the closed trigger shows instead of `label`, for a choice that has to
   * restate its context once the list it was picked from is gone.
   */
  selectedLabel?: string;
  icon?: ReactNode;
  /**
   * Trigger-only glyph, falling back to `icon`. Set it alone when the glyph
   * says what *kind* of thing is selected: repeated down a list where every row
   * is that kind, it marks nothing and is pure noise.
   */
  selectedIcon?: ReactNode;
  description?: string;
  /** Heading shared by consecutive options in the same group. */
  group?: string;
}

/**
 * How much room the control takes. `sm` carries the exact metrics of `Input` /
 * `Textarea`, so a select dropped into a compact form lines up with the fields
 * around it instead of standing a row taller than all of them.
 */
export type SelectSize = "sm" | "s" | "md";

const TRIGGER_SIZE: Record<SelectSize, string> = {
  md: "min-w-52 px-2.5 py-2 text-s",
  s: "min-w-40 px-2-5 py-2 text-s",
  sm: "px-3 py-2 text-xs",
};

const OPTION_SIZE: Record<SelectSize, string> = {
  md: "text-s",
  s: "text-s",
  sm: "text-xs",
};

// Tint the surrounding surface so the control reads as a field on pages and cards.
const FIELD_FILL = "bg-[color:color-mix(in_srgb,currentColor_6%,transparent)]";
const VIEWPORT_PADDING = 8;

interface SelectBaseProps<T extends string = string>
  extends Pick<AriaAttributes, "aria-describedby" | "aria-invalid"> {
  id?: string;
  /** Classes for the trigger button. */
  className?: string;
  /** Classes for the portaled dropdown surface. */
  dropdownClassName?: string;
  /** Maximum dropdown height in rem, capped by the available viewport space. */
  dropdownMaxHeight?: number;
  options: SelectOption<T>[];
  placeholder?: string;
  title?: string;
  /** Inert trigger — for a control an in-flight action has taken over. */
  disabled?: boolean;
  size?: SelectSize;
  onOpenChange?: (open: boolean) => void;
  /** Keep the default anchored spring, or reveal vertically without scaling the options. */
  animationDirection?: "origin" | "up" | "down";
  /** Show each option's full description in a tooltip on hover or focus. */
  showOptionDescriptionTooltip?: boolean;
  searchable?: boolean;
  searchPlaceholder?: string;
  maxSearchLength?: number;
  emptyMessage?: string;
}

export type SelectProps<T extends string = string> = SelectBaseProps<T> &
  (
    | { multiple?: false; value: T; onChange: (value: T) => void }
    | {
        multiple: true;
        value: T[];
        onChange: (value: T[]) => void;
        /** Return a new option value; undefined leaves the query unselected. */
        onCreateOption?: (label: string) => T | undefined;
        maxSelected?: number;
        /** Summarize selected values in the trigger when their labels are shown below. */
        selectionLabel?: (count: number) => string;
        /** Keep compact forms at one row; values remain visible in the trigger. */
        showSelectedOptions?: boolean;
      }
  ) &
  (
    | { "aria-label": string; "aria-labelledby"?: string }
    | { "aria-label"?: undefined; "aria-labelledby": string }
  );

export default function Select<T extends string = string>(
  props: SelectProps<T>,
) {
  const {
    id,
    className = "",
    dropdownClassName,
    dropdownMaxHeight = props.multiple ? 18 : 15,
    options,
    placeholder = "Select an option",
    title,
    disabled,
    size = "md",
    onOpenChange,
    animationDirection = "down",
    showOptionDescriptionTooltip = false,
    searchable = props.multiple ?? false,
    searchPlaceholder = "Search options",
    maxSearchLength,
    emptyMessage = "No matching options",
    "aria-label": ariaLabel,
    "aria-labelledby": ariaLabelledBy,
    "aria-describedby": ariaDescribedBy,
    "aria-invalid": ariaInvalid,
  } = props;
  const generatedId = useId();
  const triggerId = id ?? `${generatedId}-trigger`;
  const listboxId = `${generatedId}-listbox`;
  const overlay = useOverlayLifecycle({ frames: 2, disabled });
  const { open: openOverlay, close: closeOverlay } = overlay;
  const isOpen = !disabled && overlay.isVisible;
  const animateIn = overlay.isAnimatedIn;
  const [activeIndex, setActiveIndex] = useState(-1);
  const [query, setQuery] = useState("");
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const listboxRef = useRef<HTMLDivElement>(null);
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const initialFocusIndex = useRef(-1);
  const notifiedOpenRef = useRef(false);
  const onOpenChangeRef = useRef(onOpenChange);
  const [dropdownPosition, setDropdownPosition] = useState({
    anchor: 0,
    left: 0,
    width: 0,
    maxHeight: 0,
    opensUpward: false,
  });

  const selectedValues = props.multiple ? props.value : [props.value];
  const selectedIndex = options.findIndex((option) =>
    selectedValues.includes(option.value),
  );
  const selectedOption =
    selectedIndex >= 0 ? options[selectedIndex] : undefined;
  const selectedOptions: SelectOption<T>[] = selectedValues.map(
    (value) =>
      options.find((option) => option.value === value) ?? {
        value,
        label: value,
      },
  );
  const normalize = (value: string) =>
    value.normalize("NFKC").trim().toLowerCase();
  const filteredOptions =
    searchable && query.trim()
      ? options.filter((option) =>
          normalize(`${option.label} ${option.description ?? ""}`).includes(
            normalize(query),
          ),
        )
      : options;
  const canCreate =
    props.multiple &&
    props.onCreateOption &&
    query.trim() &&
    !options.some((option) => normalize(option.label) === normalize(query));
  const limitReached =
    props.multiple &&
    props.maxSelected !== undefined &&
    props.value.length >= props.maxSelected;
  type MenuEntry = { option: SelectOption<T> } | { create: string };
  const entries: MenuEntry[] = [
    ...filteredOptions.map((option) => ({ option })),
    ...(canCreate ? [{ create: query.trim() }] : []),
  ];
  const sections: Array<{ label?: string; startIndex: number; entries: MenuEntry[] }> = [];
  if (isOpen) {
    for (const [index, entry] of entries.entries()) {
      const label = "option" in entry ? entry.option.group : undefined;
      const previous = sections.at(-1);
      if (previous && previous.label === label) previous.entries.push(entry);
      else sections.push({ label, startIndex: index, entries: [entry] });
    }
  }
  const entryDisabled = (entry: MenuEntry) =>
    !!limitReached &&
    (!("option" in entry) || !selectedValues.includes(entry.option.value));

  const setOpen = useCallback((open: boolean) => {
    if (open === notifiedOpenRef.current) return;
    if (open) openOverlay({ immediate: !isAppReady() });
    else closeOverlay();
    notifiedOpenRef.current = open;
    onOpenChangeRef.current?.(open);
  }, [openOverlay, closeOverlay]);

  const updateDropdownPosition = useCallback(() => {
    if (!triggerRef.current) return;
    const rect = triggerRef.current.getBoundingClientRect();
    const rootFontSize = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    const heightLimit = dropdownMaxHeight * rootFontSize;
    // Use the full scroll height so a constrained list can still flip later.
    const contentHeight = listboxRef.current
      ? listboxRef.current.scrollHeight + (searchRef.current?.parentElement?.offsetHeight ?? 0) + 1
      : heightLimit;
    const preferredHeight = Math.min(heightLimit, contentHeight);
    const spaceBelow = window.innerHeight - VIEWPORT_PADDING - rect.bottom;
    const spaceAbove = rect.top - VIEWPORT_PADDING;
    const opensUpward = preferredHeight > spaceBelow && spaceAbove > spaceBelow;
    setDropdownPosition({
      anchor: opensUpward ? window.innerHeight - rect.top : rect.bottom,
      left: rect.left,
      width: rect.width,
      maxHeight: Math.max(0, Math.min(heightLimit, opensUpward ? spaceAbove : spaceBelow)),
      opensUpward,
    });
  }, [dropdownMaxHeight]);

  const openMenu = (preferredIndex: number, focusSearch = searchable) => {
    setQuery("");
    const nextIndex =
      options.length === 0
        ? -1
        : Math.min(options.length - 1, Math.max(0, preferredIndex));
    initialFocusIndex.current = focusSearch ? -1 : nextIndex;
    setActiveIndex(nextIndex);
    // The first portal render needs the trigger width to measure wrapped rows.
    updateDropdownPosition();
    setOpen(true);
  };

  const closeMenu = (restoreTriggerFocus: boolean) => {
    setOpen(false);
    if (restoreTriggerFocus) {
      overlay.frame(() => restoreOverlayFocus(triggerRef.current));
    }
  };

  const focusOption = (index: number) => {
    if (entries.length === 0) return;
    const direction = index < activeIndex ? -1 : 1;
    for (let step = 0; step < entries.length; step++) {
      const nextIndex =
        (((index + direction * step) % entries.length) + entries.length) %
        entries.length;
      if (entryDisabled(entries[nextIndex])) continue;
      setActiveIndex(nextIndex);
      optionRefs.current[nextIndex]?.focus({ preventScroll: true });
      optionRefs.current[nextIndex]?.scrollIntoView({ block: "nearest" });
      return;
    }
  };

  const selectOption = (option: SelectOption<T>) => {
    if (props.multiple) {
      if (props.value.includes(option.value))
        props.onChange(props.value.filter((value) => value !== option.value));
      else if (!limitReached) props.onChange([...props.value, option.value]);
    } else {
      props.onChange(option.value);
      closeMenu(true);
    }
  };

  const clearSearch = () => {
    setQuery("");
    setActiveIndex(-1);
    searchRef.current?.focus();
  };

  const createOption = () => {
    if (
      !props.multiple ||
      !props.onCreateOption ||
      !query.trim() ||
      limitReached
    )
      return;
    const value = props.onCreateOption(query.trim());
    if (value === undefined) return;
    if (!props.value.includes(value)) props.onChange([...props.value, value]);
    clearSearch();
  };

  const handleTriggerKeyDown = (
    event: React.KeyboardEvent<HTMLButtonElement>,
  ) => {
    switch (event.key) {
      case "ArrowDown":
        event.preventDefault();
        event.stopPropagation();
        openMenu(selectedIndex >= 0 ? selectedIndex : 0, false);
        break;
      case "ArrowUp":
        event.preventDefault();
        event.stopPropagation();
        openMenu(
          selectedIndex >= 0 ? selectedIndex : options.length - 1,
          false,
        );
        break;
      case "Home":
        event.preventDefault();
        event.stopPropagation();
        openMenu(0, false);
        break;
      case "End":
        event.preventDefault();
        event.stopPropagation();
        openMenu(options.length - 1, false);
        break;
      case "Enter":
      case " ":
        event.preventDefault();
        event.stopPropagation();
        if (isOpen) closeMenu(true);
        else openMenu(selectedIndex >= 0 ? selectedIndex : 0);
        break;
      case "Escape":
        if (isOpen) {
          event.preventDefault();
          event.stopPropagation();
          closeMenu(true);
        }
        break;
    }
  };

  const handleListboxKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.target === searchRef.current) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        event.stopPropagation();
        focusOption(event.key === "ArrowDown" ? 0 : entries.length - 1);
        return;
      }
      if (event.key === "Enter") {
        event.preventDefault();
        event.stopPropagation();
        const exact = filteredOptions.find(
          (option) => normalize(option.label) === normalize(query),
        );
        if (exact) selectOption(exact);
        else if (canCreate) createOption();
        else if (filteredOptions[0]) selectOption(filteredOptions[0]);
        return;
      }
      if (event.key !== "Escape" && event.key !== "Tab") return;
    }
    switch (event.key) {
      case "ArrowDown":
        event.preventDefault();
        event.stopPropagation();
        focusOption(activeIndex + 1);
        break;
      case "ArrowUp":
        event.preventDefault();
        event.stopPropagation();
        if (searchable && activeIndex === 0) {
          setActiveIndex(-1);
          searchRef.current?.focus();
        } else focusOption(activeIndex - 1);
        break;
      case "Home":
        event.preventDefault();
        event.stopPropagation();
        focusOption(0);
        break;
      case "End":
        event.preventDefault();
        event.stopPropagation();
        focusOption(entries.length - 1);
        break;
      case "Escape":
        event.preventDefault();
        event.stopPropagation();
        closeMenu(true);
        break;
      case "Tab":
        // Continue from the trigger rather than from a portaled option, which
        // would otherwise disappear before the browser resolves its next stop.
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
        overlay.frame(() => focusNextFrom(triggerRef.current, event.shiftKey));
        break;
    }
  };

  useLayoutEffect(() => {
    if (isOpen) updateDropdownPosition();
  }, [isOpen, options, updateDropdownPosition]);

  useLayoutEffect(() => {
    if (!isOpen) return;
    const index = initialFocusIndex.current;
    if (index < 0 && searchable) searchRef.current?.focus({ preventScroll: true });
    else if (index >= 0) {
      optionRefs.current[index]?.focus({ preventScroll: true });
      optionRefs.current[index]?.scrollIntoView({ block: "nearest" });
    }
  }, [isOpen, searchable]);

  useEffect(() => {
    if (!isOpen) return;

    let frameId = 0;
    const schedulePositionUpdate = () => {
      if (frameId) return;
      frameId = requestAnimationFrame(() => {
        frameId = 0;
        updateDropdownPosition();
      });
    };

    const onScroll = (event: Event) => {
      if (event.target instanceof Node && dropdownRef.current?.contains(event.target)) return;
      schedulePositionUpdate();
    };

    document.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", schedulePositionUpdate);
    // Centered dialogs move the trigger when their content grows, without a
    // window resize or scroll. Track its layout ancestors as well as the field.
    const observer = typeof ResizeObserver !== "undefined"
      ? new ResizeObserver(schedulePositionUpdate)
      : undefined;
    for (let element: HTMLElement | null = triggerRef.current; element; element = element.parentElement) {
      observer?.observe(element);
    }

    return () => {
      if (frameId) cancelAnimationFrame(frameId);
      observer?.disconnect();
      document.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", schedulePositionUpdate);
    };
  }, [isOpen, updateDropdownPosition]);

  useClickOutside(
    containerRef,
    () => {
      if (isOpen) setOpen(false);
    },
    dropdownRef,
  );

  useLayoutEffect(() => {
    onOpenChangeRef.current = onOpenChange;
    if (disabled && notifiedOpenRef.current) setOpen(false);
  }, [onOpenChange, disabled, setOpen]);

  useEffect(
    () => () => {
      if (notifiedOpenRef.current) onOpenChangeRef.current?.(false);
    },
    [],
  );

  const { anchor, opensUpward, left, width, maxHeight } = dropdownPosition;

  return (
    <div ref={containerRef} className="relative">
      <Button
        ref={triggerRef}
        id={triggerId}
        type="button"
        variant="bare"
        aria-label={ariaLabel}
        aria-labelledby={ariaLabelledBy}
        aria-describedby={ariaDescribedBy}
        aria-invalid={ariaInvalid}
        aria-haspopup="listbox"
        aria-expanded={isOpen}
        aria-controls={listboxId}
        disabled={disabled}
        onClick={() => {
          if (isOpen) closeMenu(false);
          else openMenu(selectedIndex >= 0 ? selectedIndex : 0);
        }}
        onKeyDown={handleTriggerKeyDown}
        className={`
          w-full ${TRIGGER_SIZE[size]}
          glass-outline border-[0.5px] border-transparent ${FIELD_FILL}
          pl-4.5 pr-2.5
          text-primary-900 dark:text-primary
          cursor-pointer
          disabled:cursor-not-allowed disabled:opacity-60
          flex items-center justify-between gap-3
          transition-[color,background-color,border-radius,box-shadow]
          focus:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2
          aria-[invalid=true]:inset-ring-1 aria-[invalid=true]:inset-ring-danger
          ${isOpen ? cn("shadow-lg", opensUpward ? "rounded-b-xl" : "rounded-t-xl") : "rounded-xl"}
          ${className}
        `}
      >
        <div className="flex min-w-0 items-center gap-2">
          {selectedOption?.selectedIcon ?? selectedOption?.icon}
          <Text
            as="span"
            size="inherit"
            tone={
              (props.multiple ? selectedOptions.length > 0 : !!selectedOption)
                ? "inherit"
                : "subtle"
            }
            className="truncate"
          >
            {props.multiple
              ? selectedOptions.length
                ? props.selectionLabel?.(selectedOptions.length) ?? selectedOptions
                    .map((option) => option.selectedLabel ?? option.label)
                    .join(", ")
                : placeholder
              : selectedOption?.selectedLabel ||
                selectedOption?.labelContent ||
                selectedOption?.label ||
                placeholder}
          </Text>
        </div>
        <Caption
          tone="default"
          className="absolute right-8 top-1/2 -translate-y-1/2"
        >
          {title}
        </Caption>
        <SelectOptionIcon
          aria-hidden="true"
          className={`size-3 shrink-0 text-primary-900 transition-transform duration-200 dark:text-primary-100`}
        />
      </Button>

      {isOpen &&
        createPortal(
          <div
            ref={dropdownRef}
            data-dropdown-portal="true"
            data-animation-direction={opensUpward && animationDirection !== "origin" ? "up" : animationDirection}
            onKeyDown={handleListboxKeyDown}
            onMouseDown={(event) => event.stopPropagation()}
            className={cn(`fixed z-(--z-modal-critical) flex flex-col
              overflow-hidden border border-primary-950/10 shadow-lg dark:border-primary/5
              ${opensUpward ? "rounded-t-xl border-b-0" : "rounded-b-xl border-t-0"}
              ${animationDirection !== "origin"
                ? `dropdown-vertical ${animateIn ? "animate-dropdown-vertical-in" : "dropdown-prewarm-vertical"}`
                : animateIn ? "animate-dropdown-in" : "dropdown-prewarm"}
              bg-primary-50 dark:bg-(--glass-fill-menu)`, dropdownClassName)}
            style={{
              [opensUpward ? "bottom" : "top"]: anchor,
              left,
              width,
              maxHeight,
              transformOrigin: opensUpward ? "bottom" : "top",
            }}
          >
            {searchable && (
              <div className="relative shrink-0 border-b border-primary-950/5 p-1.5 dark:border-primary/10">
                <Search
                  aria-hidden="true"
                  className="pointer-events-none absolute left-4 top-1/2 size-3.5 -translate-y-1/2 text-primary-500"
                />
                <Input
                  ref={searchRef}
                  type="search"
                  aria-label={searchPlaceholder}
                  placeholder={searchPlaceholder}
                  maxLength={maxSearchLength}
                  variant="bare"
                  value={query}
                  className={cn(
                    "h-8 w-full rounded-lg py-1 pl-8 text-xs [&::-webkit-search-cancel-button]:hidden",
                    FIELD_FILL,
                    query ? "pr-8" : "pr-2",
                  )}
                  onChange={(event) => {
                    setQuery(event.target.value);
                    setActiveIndex(-1);
                  }}
                />
                {query && (
                  <Button
                    variant="icon"
                    iconSize="xs"
                    tabIndex={-1}
                    aria-label="Clear search"
                    tooltip="Clear search"
                    className="absolute right-2.5 top-1/2 -translate-y-1/2"
                    onClick={clearSearch}
                  >
                    <Close aria-hidden="true" />
                  </Button>
                )}
              </div>
            )}
            <div
              ref={listboxRef}
              id={listboxId}
              role="listbox"
              aria-labelledby={triggerId}
              aria-multiselectable={props.multiple || undefined}
              className="min-h-0 overflow-auto noscrollbar space-y-0.5 p-1"
            >
              {sections.flatMap(({ label, startIndex, entries: sectionEntries }) => {
                const rows = sectionEntries.map((entry, offset) => {
                  const index = startIndex + offset;
                  const option = "option" in entry ? entry.option : undefined;
                  const isSelected =
                    !!option && selectedValues.includes(option.value);
                  const isActive = activeIndex === index;
                  return (
                    <Button
                      ref={(element) => {
                        optionRefs.current[index] = element;
                      }}
                      id={`${listboxId}-option-${index}`}
                      type="button"
                      variant="bare"
                      role="option"
                      aria-label={option?.labelContent ? option.label : undefined}
                      aria-selected={isSelected}
                      tabIndex={-1}
                      key={option ? `option:${option.value}` : "create"}
                      onFocus={() => setActiveIndex(index)}
                      disabled={entryDisabled(entry)}
                      onClick={() =>
                        option ? selectOption(option) : createOption()
                      }
                      tooltip={
                        showOptionDescriptionTooltip
                          ? option?.description
                          : undefined
                      }
                      className={`
                        flex w-full cursor-pointer items-center px-3 text-left ${OPTION_SIZE[size]}
                        ${props.multiple ? "gap-2 rounded-lg py-1.5" : "gap-1 rounded-[10px] py-1.5"}
                        text-primary-900 transition-colors focus:outline-none dark:text-primary
                        hover:bg-primary-950/5 focus:bg-primary-950/5 dark:hover:bg-primary/5 dark:focus:bg-primary/5
                        ${isSelected || !props.multiple && isActive ? "bg-primary-950/5 dark:bg-primary/10" : isActive ? "bg-primary-950/5 dark:bg-primary/5" : ""}
                      `}
                    >
                      {option ? (
                        <>
                          {props.multiple && (
                            <CheckboxMark checked={isSelected} />
                          )}
                          {option.icon}
                        </>
                      ) : (
                        <Plus
                          aria-hidden="true"
                          className="mr-1 size-4 shrink-0"
                        />
                      )}
                      <div className="flex min-w-0 flex-col">
                        <span className=" truncate">
                          {option?.labelContent ?? option?.label ??
                            ("create" in entry ? `Create “${entry.create}”` : "")}
                        </span>
                        {option?.description && (
                          <Text
                            as="span"
                            size="xxs"
                            tone="subtle"
                            weight="normal"
                            className="truncate tracking-tight"
                          >
                            {option.description}
                          </Text>
                        )}
                      </div>
                    </Button>
                  );
                });
                if (!label) return rows;
                return (
                  <div key={`group:${startIndex}`} role="group" aria-label={label} className="px-1 pb-2 pt-1">
                    <Text
                      as="div"
                      size="xxs"
                      tone="subtle"
                      weight="semibold"
                      aria-hidden="true"
                      className="px-1.5 pb-1.5 uppercase tracking-wide"
                    >
                      {label}
                    </Text>
                    <div role="presentation" className="space-y-0.5 rounded-xl bg-primary-100/75 p-0.5 ring-1 ring-inset ring-primary-950/10 dark:bg-primary-950/45 dark:ring-primary/10">
                      {rows}
                    </div>
                  </div>
                );
              })}
              {!entries.length && (
                <Text as="div" size="xs" tone="subtle" className="px-3 py-2">
                  {emptyMessage}
                </Text>
              )}
            </div>
          </div>,
          document.body,
        )}
      {props.multiple && props.showSelectedOptions !== false && selectedOptions.length > 0 && (
        <div
          className="mt-2 flex flex-wrap gap-1.5"
          aria-label="Selected options"
        >
          {selectedOptions.map((option) => (
            <span
              key={option.value}
              className="inline-flex max-w-full items-center gap-1 rounded-lg bg-primary-100 px-2 py-1 text-xs text-primary-700 dark:bg-primary-800 dark:text-primary-300"
            >
              {option.selectedIcon ?? option.icon}
              <span className="truncate">{option.labelContent ?? option.label}</span>
              <Button
                type="button"
                disabled={disabled}
                aria-label={`Remove ${option.label}`}
                className="shrink-0 rounded p-0.5"
                onClick={() => {
                  if (props.multiple)
                    props.onChange(
                      props.value.filter((value) => value !== option.value),
                    );
                  triggerRef.current?.focus();
                }}
              >
                <Close aria-hidden="true" className="size-3" />
              </Button>
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
