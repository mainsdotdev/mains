import {
  createContext,
  ReactNode,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { createPortal } from "react-dom";
import { cn } from "../../lib/cn";
import { ArrowUp, Selected } from "./icons";
import { Button } from "./button";
import { CheckboxMark } from "./checkbox";
import { MenuToggleMark } from "./toggle";
import { focusNextFrom } from "./focus-navigation";
import { canRestoreOverlayFocus, createOverlayFocusLifecycle, restoreOverlayFocus } from "@/lib/overlay-lifecycle";
import { useOverlayLifecycle } from "@/hooks/use-overlay-lifecycle";

const MENU_ITEM_SELECTOR = [
  '[role="menuitem"]',
  '[role="menuitemradio"]',
  '[role="menuitemcheckbox"]',
].join(",");

const VIEWPORT_PADDING = 8;
const SUBMENU_GAP = 4;
const SUBMENU_WIDTH_ESTIMATE = 180;
const SUBMENU_HEIGHT_ESTIMATE = 160;
const MENU_SURFACE_CLASSES = {
  glass: "glass-menu shadow-lg",
  solid: "bg-primary-50 dark:bg-primary-950",
} as const;

type DropdownMenuSurface = keyof typeof MENU_SURFACE_CLASSES;
type DropdownMenuOrigin = "top-left" | "top-right" | "bottom-left" | "bottom-right" | "right" | "auto";
type MenuSideAnchor = Pick<DOMRect, "top" | "right" | "left">;
type MenuPoint = {
  x: number;
  y: number;
  /** Anchor the menu's right edge at x. */
  alignRight?: boolean;
  /** Top edge of the trigger, used when the menu needs to open upward. */
  anchorTop?: number;
};

function clampToViewport(value: number, size: number, viewportSize: number) {
  return Math.max(
    VIEWPORT_PADDING,
    Math.min(value, viewportSize - size - VIEWPORT_PADDING),
  );
}

function placeSubmenu(
  anchor: MenuSideAnchor,
  size: { width: number; height: number; insetTop: number },
  viewport: { width: number; height: number },
) {
  const spaceRight =
    viewport.width - VIEWPORT_PADDING - anchor.right - SUBMENU_GAP;
  const spaceLeft = anchor.left - VIEWPORT_PADDING - SUBMENU_GAP;
  const opensRight =
    size.width <= spaceRight ||
    (size.width > spaceLeft && spaceRight >= spaceLeft);
  const desiredLeft = opensRight
    ? anchor.right + SUBMENU_GAP
    : anchor.left - size.width - SUBMENU_GAP;

  return {
    top: clampToViewport(anchor.top - size.insetTop, size.height, viewport.height),
    left: clampToViewport(desiredLeft, size.width, viewport.width),
    transformOrigin: opensRight ? "top left" : "top right",
  };
}

function placeDropdown(
  position: MenuPoint,
  size: { width: number; height: number; placementHeight: number },
  viewport: { width: number; height: number },
  origin: DropdownMenuOrigin,
  openUpward: boolean,
) {
  const spaceBelow = viewport.height - VIEWPORT_PADDING - position.y;
  const upwardAnchor = position.anchorTop ?? position.y;
  const spaceAbove = upwardAnchor - VIEWPORT_PADDING;
  const opensUpward = openUpward || (size.placementHeight > spaceBelow && spaceAbove > spaceBelow);
  const desiredTop = opensUpward ? upwardAnchor - size.height : position.y;
  const verticalOrigin = opensUpward ? "bottom" : "top";
  const horizontalOrigin = position.alignRight || origin === "right" || position.x > viewport.width / 2 ? "right" : "left";
  const desiredLeft = position.alignRight ? position.x - size.width : position.x;

  return {
    left: clampToViewport(desiredLeft, size.width, viewport.width),
    top: clampToViewport(desiredTop, size.height, viewport.height),
    transformOrigin: origin === "auto" || origin === "right"
      ? `${verticalOrigin} ${horizontalOrigin}`
      : origin.replace("-", " "),
  };
}

function getEnabledMenuItems(container: HTMLElement | null): HTMLElement[] {
  if (!container) return [];
  return Array.from(
    container.querySelectorAll<HTMLElement>(MENU_ITEM_SELECTOR),
  ).filter(
    (item) =>
      item.getAttribute("aria-disabled") !== "true" &&
      !(item instanceof HTMLButtonElement && item.disabled),
  );
}

export function moveMenuFocus(
  event: KeyboardEvent<HTMLElement>,
  container: HTMLElement | null,
): boolean {
  if (
    event.key !== "ArrowDown" &&
    event.key !== "ArrowUp" &&
    event.key !== "Home" &&
    event.key !== "End"
  ) {
    return false;
  }

  const items = getEnabledMenuItems(container);
  if (items.length === 0) return true;

  const currentIndex = items.indexOf(document.activeElement as HTMLElement);
  let nextIndex = currentIndex;

  if (event.key === "Home") nextIndex = 0;
  else if (event.key === "End") nextIndex = items.length - 1;
  else if (event.key === "ArrowDown") {
    nextIndex = currentIndex < 0 ? 0 : (currentIndex + 1) % items.length;
  } else {
    nextIndex =
      currentIndex < 0
        ? items.length - 1
        : (currentIndex - 1 + items.length) % items.length;
  }

  event.preventDefault();
  event.stopPropagation();
  items[nextIndex]?.focus();
  return true;
}

// Parent menus register portaled submenus so clicks inside either surface do
// not count as outside clicks.
const DropdownContext = createContext<{
  surface: DropdownMenuSurface;
  registerSubmenu: (element: HTMLElement) => void;
  unregisterSubmenu: (element: HTMLElement) => void;
}>({
  surface: "glass",
  registerSubmenu: () => undefined,
  unregisterSubmenu: () => undefined,
});

interface DropdownMenuBaseProps {
  id?: string;
  isOpen: boolean;
  /** Side anchors prefer the right edge and stay beside the trigger as space allows. */
  position: MenuPoint | { sideAnchor: MenuSideAnchor };
  onClose: () => void;
  /** Supplying the trigger allows outside presses to be captured before a canvas consumes them. */
  triggerRef?: React.RefObject<HTMLElement | null>;
  // Optional like its siblings (DropdownMenuSub, DropdownMenuItem): a menu
  // whose every row is conditional can legitimately render none of them.
  children?: ReactNode;
  minWidth?: number;
  className?: string;
  surface?: DropdownMenuSurface;
  /** `right` keeps the horizontal animation anchor while allowing upward placement. */
  origin?: DropdownMenuOrigin;
  /** `none` lets hover previews preserve the user's current input focus. */
  initialFocus?: "first" | "selected" | "none";
  onMouseEnter?: React.MouseEventHandler<HTMLDivElement>;
  onMouseLeave?: React.MouseEventHandler<HTMLDivElement>;
  /** A search field can receive focus before the selectable rows. */
  initialFocusRef?: React.RefObject<HTMLElement | null>;
  /** Prefer the space above the trigger even when the menu would fit below. */
  openUpward?: boolean;
  /** Bounded scrolling, edge arrows and a smooth resize as async rows arrive. */
  scrollable?: boolean;
  maxHeight?: number;
}

export type DropdownMenuProps = DropdownMenuBaseProps &
  (
    | { "aria-label": string; "aria-labelledby"?: string }
    | { "aria-label"?: undefined; "aria-labelledby": string }
  );

export function DropdownMenu({
  id,
  isOpen,
  position,
  onClose,
  triggerRef,
  children,
  minWidth = 144,
  className = "",
  surface = "glass",
  origin = "auto",
  initialFocus = "first",
  initialFocusRef,
  onMouseEnter,
  onMouseLeave,
  openUpward = false,
  scrollable = false,
  maxHeight = 384,
  "aria-label": ariaLabel,
  "aria-labelledby": ariaLabelledBy,
}: DropdownMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const [scrollOverflow, setScrollOverflow] = useState(false);
  const [scrollEdges, setScrollEdges] = useState({ up: false, down: false });
  const submenuRefs = useRef<Set<HTMLElement>>(new Set());
  const [focus] = useState(createOverlayFocusLifecycle);
  const tabDirection = useRef<boolean | null>(null);
  const shouldRestoreFocus = useRef(true);
  const [menuSize, setMenuSize] = useState<{
    width: number;
    height: number;
  } | null>(null);

  const registerSubmenu = useCallback((element: HTMLElement) => {
    submenuRefs.current.add(element);
  }, []);

  const unregisterSubmenu = useCallback((element: HTMLElement) => {
    submenuRefs.current.delete(element);
  }, []);

  useLayoutEffect(() => {
    if (!isOpen) return;
    const target = document.activeElement as HTMLElement | null;
    const surface = menuRef.current;
    shouldRestoreFocus.current = initialFocus !== "none";
    tabDirection.current = null;
    const release = focus.acquire({
      enter() {
        const enabledItems = getEnabledMenuItems(menuRef.current);
        const selectedItem = enabledItems.find((item) => item.getAttribute("aria-checked") === "true");
        const itemToFocus = initialFocus === "selected" ? (selectedItem ?? enabledItems[0]) : enabledItems[0];
        if (initialFocus !== "none" || initialFocusRef) (initialFocusRef?.current ?? itemToFocus)?.focus();
      },
      restore() {
        if (tabDirection.current !== null) {
          if (canRestoreOverlayFocus(target, surface)) focusNextFrom(target, tabDirection.current);
        } else if (shouldRestoreFocus.current) restoreOverlayFocus(target, surface);
      },
    });
    return () => {
      // A newer trigger may have taken focus and closed its menu by the restore frame.
      if (!canRestoreOverlayFocus(target, surface)) shouldRestoreFocus.current = false;
      release();
    };
  }, [focus, initialFocus, initialFocusRef, isOpen]);

  useLayoutEffect(() => {
    if (!isOpen || !menuRef.current) return;
    const measure = () => {
      const menu = menuRef.current;
      if (!menu) return;
      // Measure natural content, not the animated viewport's intermediate size.
      const width = menu.offsetWidth;
      const naturalHeight = scrollable && contentRef.current
        ? contentRef.current.offsetHeight + menu.offsetHeight - menu.clientHeight
        : menu.offsetHeight;
      const height = scrollable
        ? Math.min(naturalHeight, maxHeight, window.innerHeight - VIEWPORT_PADDING * 2)
        : naturalHeight;
      if (width <= 0 || height <= 0) return;
      setMenuSize((current) =>
        current?.width === width && current.height === height ? current : { width, height },
      );
      if (scrollable) setScrollOverflow(naturalHeight > height);
    };
    measure();
    if (!scrollable || !contentRef.current) return;
    const observer = new ResizeObserver(measure);
    observer.observe(contentRef.current);
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [children, isOpen, minWidth, scrollable, maxHeight]);

  const updateScrollEdges = useCallback(() => {
    const viewport = scrollRef.current;
    if (!viewport) return;
    const up = viewport.scrollTop > 1;
    const down = viewport.scrollTop + viewport.clientHeight < viewport.scrollHeight - 1;
    setScrollEdges((current) => current.up === up && current.down === down ? current : { up, down });
  }, []);

  useLayoutEffect(() => {
    if (!isOpen || !scrollable || !scrollRef.current) return;
    updateScrollEdges();
    const observer = new ResizeObserver(updateScrollEdges);
    observer.observe(scrollRef.current);
    return () => observer.disconnect();
  }, [isOpen, scrollable, scrollOverflow, menuSize, updateScrollEdges]);

  useEffect(() => {
    if (!isOpen || !scrollable) return;
    // Initial placement settles before transitions are enabled. Later content
    // changes retarget the current height/position without scaling the text.
    const frame = requestAnimationFrame(() => {
      menuRef.current?.setAttribute("data-resize-ready", "true");
    });
    return () => cancelAnimationFrame(frame);
  }, [isOpen, scrollable]);

  useEffect(() => {
    if (!isOpen) return;

    const handleClickOutside = (event: MouseEvent) => {
      const target = event.target as Node;
      if (menuRef.current?.contains(target) || triggerRef?.current?.contains(target)) return;
      if (target instanceof Element) {
        const dropdownPortal = target.closest<HTMLElement>(
          '[data-dropdown-portal="true"]',
        );
        const labelledBy = dropdownPortal?.getAttribute("aria-labelledby");
        const portalTrigger = labelledBy
          ? document.getElementById(labelledBy)
          : null;
        if (portalTrigger && menuRef.current?.contains(portalTrigger)) return;
      }
      for (const submenu of submenuRefs.current) {
        if (submenu.contains(target)) return;
      }
      shouldRestoreFocus.current = false;
      onClose();
    };

    const handleDocumentKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      onClose();
    };

    const capture = !!triggerRef;
    document.addEventListener("mousedown", handleClickOutside, capture);
    document.addEventListener("keydown", handleDocumentKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside, capture);
      document.removeEventListener("keydown", handleDocumentKeyDown);
    };
  }, [isOpen, onClose, triggerRef]);

  const handleMenuKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    // Home/End move the caret in a menu's search input. Arrow keys still move
    // from that input into the rows through the normal menu navigation.
    if (event.target instanceof HTMLInputElement && (event.key === "Home" || event.key === "End")) return;
    if (moveMenuFocus(event, menuRef.current)) return;

    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onClose();
    } else if (event.key === "Tab") {
      // Menu items use roving focus and are not part of the page tab sequence.
      // Continue from the trigger so a portaled menu cannot dump focus on body.
      event.preventDefault();
      shouldRestoreFocus.current = false;
      tabDirection.current = event.shiftKey;
      onClose();
    }
  };

  if (!isOpen) {
    // The next opening starts with its own content, rather than the previous
    // file's dimensions. Reset while closed, before measuring the next portal.
    if (scrollable && menuSize !== null) setMenuSize(null);
    if (scrollable && scrollOverflow) setScrollOverflow(false);
    return null;
  }

  const viewportPadding = VIEWPORT_PADDING;
  const menuWidth = Math.max(minWidth, menuSize?.width ?? minWidth);
  // Keep the previous estimate for the first render. The layout effect above
  // replaces it with the real size before the browser paints.
  const menuHeight = menuSize?.height ?? 125;
  // Async menus choose their side using the eventual height so loading apps
  // does not flip the menu across its trigger halfway through opening.
  const placementHeight = scrollable
    ? Math.min(maxHeight, window.innerHeight - viewportPadding * 2)
    : menuHeight;
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  const placement = "sideAnchor" in position
    ? placeSubmenu(position.sideAnchor, { width: menuWidth, height: menuHeight, insetTop: 0 }, viewport)
    : placeDropdown(position, { width: menuWidth, height: menuHeight, placementHeight }, viewport, origin, openUpward);

  const scrollArrow = (direction: "up" | "down") => (
    <div className={cn("pointer-events-none absolute inset-x-0 z-10 flex h-5 items-center justify-center", direction === "up" ? "top-0" : "bottom-0")}>
      {scrollEdges[direction] && (
        <Button
          variant="bare"
          tabIndex={-1}
          aria-label={`Scroll menu ${direction}`}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            const viewport = scrollRef.current;
            if (!viewport) return;
            viewport.scrollBy({
              top: (direction === "up" ? -1 : 1) * viewport.clientHeight * 0.7,
              behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
            });
          }}
          className="pointer-events-auto flex h-5 w-full cursor-pointer items-center justify-center text-primary-500 hover:text-primary-900 dark:hover:text-primary-100"
        >
          <ArrowUp aria-hidden="true" className={cn("size-3", direction === "down" && "rotate-180")} />
        </Button>
      )}
    </div>
  );
  const scrollMask = `linear-gradient(to bottom, ${
    scrollOverflow && scrollEdges.up ? "transparent, black 1.5rem" : "black"
  }, ${scrollOverflow && scrollEdges.down ? "black calc(100% - 1.5rem), transparent" : "black"})`;

  return createPortal(
    <DropdownContext.Provider value={{ surface, registerSubmenu, unregisterSubmenu }}>
      <div
        ref={menuRef}
        id={id}
        role="menu"
        aria-label={ariaLabel}
        aria-labelledby={ariaLabelledBy}
        onKeyDown={handleMenuKeyDown}
        onMouseEnter={onMouseEnter}
        onMouseLeave={onMouseLeave}
        className={cn(
          "fixed z-(--z-dropdown) overflow-hidden rounded-2xl animate-dropdown-in",
          MENU_SURFACE_CLASSES[surface],
          scrollable ? "dropdown-scroll-menu" : "p-1.25 space-y-0.5",
          className,
        )}
        style={{
          ...placement,
          minWidth: scrollable ? Math.min(minWidth, window.innerWidth - viewportPadding * 2) : minWidth,
          ...(scrollable ? {
            height: menuSize?.height,
            maxHeight: Math.min(maxHeight, window.innerHeight - viewportPadding * 2),
            maxWidth: window.innerWidth - viewportPadding * 2,
          } : {}),
        }}
      >
        {scrollable ? (
          <div className="flex h-full min-h-0 flex-col">
            <div ref={scrollRef} data-dropdown-scroll="true" onScroll={updateScrollEdges}
              className="noscrollbar min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain"
              style={{ maskImage: scrollMask, WebkitMaskImage: scrollMask, scrollPaddingBlock: "1.5rem" }}>
              <div ref={contentRef} data-dropdown-content="true" className="p-1.25 space-y-0.5">{children}</div>
            </div>
            {scrollOverflow && scrollArrow("up")}
            {scrollOverflow && scrollArrow("down")}
          </div>
        ) : children}
      </div>
    </DropdownContext.Provider>,
    document.body,
  );
}

export interface DropdownMenuSubProps {
  label: ReactNode;
  children?: ReactNode;
  className?: string;
  showChevron?: boolean;
}

export function DropdownMenuSub({
  label,
  children,
  className = "",
  showChevron = true,
}: DropdownMenuSubProps) {
  const { surface, registerSubmenu, unregisterSubmenu } = useContext(DropdownContext);
  const generatedId = useId();
  const triggerId = `${generatedId}-trigger`;
  const submenuId = `${generatedId}-menu`;
  const triggerRef = useRef<HTMLButtonElement>(null);
  const submenuElementRef = useRef<HTMLDivElement | null>(null);
  const focusSubmenuOnOpen = useRef(false);
  const overlay = useOverlayLifecycle({ frames: 0 });
  const { open: openOverlay, close: closeOverlay } = overlay;
  const isOpen = overlay.isVisible;
  const [submenuPosition, setSubmenuPosition] = useState({ top: 0, left: 0, transformOrigin: "top left" });

  const updateSubmenuPosition = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const submenu = submenuElementRef.current;
    const width = submenu?.offsetWidth || SUBMENU_WIDTH_ESTIMATE;
    const height = submenu?.offsetHeight || SUBMENU_HEIGHT_ESTIMATE;
    // Align the first row with the trigger by accounting for the menu frame.
    const style = submenu ? getComputedStyle(submenu) : undefined;
    const insetTop = style ? (Number.parseFloat(style.paddingTop) || 0) + (Number.parseFloat(style.borderTopWidth) || 0) : 0;
    const next = placeSubmenu(
      trigger.getBoundingClientRect(),
      { width, height, insetTop },
      { width: window.innerWidth, height: window.innerHeight },
    );
    setSubmenuPosition((current) =>
      current.top === next.top && current.left === next.left && current.transformOrigin === next.transformOrigin ? current : next,
    );
  }, []);

  const submenuRefCallback = useCallback(
    (element: HTMLDivElement | null) => {
      if (submenuElementRef.current) {
        unregisterSubmenu(submenuElementRef.current);
      }
      submenuElementRef.current = element;
      if (element) registerSubmenu(element);
    },
    [registerSubmenu, unregisterSubmenu],
  );

  const closeSubmenu = useCallback((restoreTriggerFocus = false) => {
    closeOverlay();
    if (restoreTriggerFocus) restoreOverlayFocus(triggerRef.current, submenuElementRef.current);
  }, [closeOverlay]);

  const openSubmenu = useCallback((moveFocusInside: boolean) => {
    updateSubmenuPosition();
    focusSubmenuOnOpen.current = moveFocusInside;
    openOverlay({ immediate: true });
  }, [openOverlay, updateSubmenuPosition]);

  const startCloseTimer = () => overlay.close(150);

  useLayoutEffect(() => {
    if (!isOpen) return;
    // The first position uses an estimate because the portal does not exist
    // yet. Measure the real submenu before paint and correct both axes.
    updateSubmenuPosition();
    if (focusSubmenuOnOpen.current) {
      focusSubmenuOnOpen.current = false;
      getEnabledMenuItems(submenuElementRef.current)[0]?.focus();
    }
  }, [children, isOpen, updateSubmenuPosition]);

  useEffect(() => {
    if (!isOpen) return;
    const update = () => updateSubmenuPosition();
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    return () => {
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
    };
  }, [isOpen, updateSubmenuPosition]);

  const handleTriggerKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === "ArrowRight") {
      event.preventDefault();
      event.stopPropagation();
      openSubmenu(true);
    } else if (event.key === "Escape" && isOpen) {
      event.preventDefault();
      event.stopPropagation();
      closeSubmenu(true);
    }
  };

  const handleSubmenuKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (moveMenuFocus(event, submenuElementRef.current)) return;
    if (event.key === "ArrowLeft" || event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeSubmenu(true);
    }
  };

  return (
    <>
      <Button
        ref={triggerRef}
        id={triggerId}
        type="button"
        variant="bare"
        role="menuitem"
        tabIndex={-1}
        aria-haspopup="menu"
        aria-expanded={isOpen}
        aria-controls={submenuId}
        onClick={() => openSubmenu(true)}
        onKeyDown={handleTriggerKeyDown}
        onMouseEnter={() => openSubmenu(false)}
        onMouseLeave={startCloseTimer}
        className={cn(
          "flex w-full cursor-pointer items-center gap-3 px-1.5 rounded-[10px] py-1.5 text-s",
          "text-primary-700 transition-colors hover:bg-primary-200/40 hover:text-primary-900",
          "dark:text-primary-300 dark:hover:bg-primary/5 dark:hover:text-primary-100",
          className,
        )}
      >
        {label}
        {showChevron && <ArrowUp aria-hidden="true" className="ml-auto size-3 rotate-90" />}
      </Button>
      {isOpen &&
        createPortal(
          <div
            ref={submenuRefCallback}
            id={submenuId}
            role="menu"
            aria-labelledby={triggerId}
            onKeyDown={handleSubmenuKeyDown}
            onMouseEnter={() => overlay.open({ immediate: true })}
            onMouseLeave={startCloseTimer}
            className={cn(
              "fixed z-(--z-dropdown-sub) overflow-x-hidden overflow-y-auto p-1.5 rounded-2xl animate-dropdown-sub-in space-y-0.5",
              MENU_SURFACE_CLASSES[surface],
              surface === "solid" && "border border-primary-200/50 dark:border-primary-800/50",
            )}
            style={{
              top: submenuPosition.top,
              left: submenuPosition.left,
              transformOrigin: submenuPosition.transformOrigin,
              minWidth: SUBMENU_WIDTH_ESTIMATE,
              maxWidth: window.innerWidth - VIEWPORT_PADDING * 2,
              maxHeight: window.innerHeight - VIEWPORT_PADDING * 2,
            }}
          >
            {children}
          </div>,
          document.body,
        )}
    </>
  );
}

export interface DropdownMenuItemProps {
  onClick: () => void;
  children?: ReactNode;
  variant?: "default" | "danger";
  className?: string;
  disabled?: boolean;
  selected?: boolean;
  /**
   * `checkbox` draws a bordered box in place of the check, for multi-select
   * lists where an unchecked row's empty check column reads as a gap.
   */
  indicator?: "check" | "checkbox" | "toggle" | "none";
  /** Exclusive choices are radios. Independent choices, such as source filters, are checkboxes. */
  selection?: "single" | "multiple";
}

export function DropdownMenuItem({
  onClick,
  children,
  variant = "default",
  className = "",
  disabled = false,
  selected,
  indicator = "check",
  selection = "single",
}: DropdownMenuItemProps) {
  const variantClasses = {
    default:
      "text-primary-700 dark:text-primary-300 hover:text-primary-900 dark:hover:text-primary-100",
    danger: "text-danger dark:text-danger",
  };

  return (
    <Button
      type="button"
      variant="bare"
      role={
        selected === undefined
          ? "menuitem"
          : selection === "multiple"
            ? "menuitemcheckbox"
            : "menuitemradio"
      }
      aria-checked={selected}
      aria-disabled={disabled || undefined}
      tabIndex={-1}
      onClick={onClick}
      disabled={disabled}
      className={cn(
        "flex w-full items-center gap-3 px-2 py-1.5 rounded-[10px] text-s",
        "focus-visible:ring-0 focus-visible:ring-offset-0",
        "transition-colors hover:bg-primary-200/40 ",
        "dark:hover:bg-primary/5 ",

        indicator === "none" && selected
          ? "bg-primary-200/40 dark:bg-primary/5"
          : "",
        disabled ? "cursor-not-allowed opacity-50" : "cursor-pointer",
        variantClasses[variant],
        className,
      )}
    >
      {selected !== undefined && indicator === "check" && (
        <Selected
          aria-hidden="true"
          className={cn("size-4", selected ? "opacity-100" : "opacity-0")}
        />
      )}
      {selected !== undefined && indicator === "checkbox" && (
        <CheckboxMark checked={selected} className={selected ? undefined : "border border-primary-300 dark:border-primary-600"} />
      )}
      {children}
      {selected !== undefined && indicator === "toggle" && <MenuToggleMark checked={selected} />}
    </Button>
  );
}
