import { useLayoutEffect, useRef, type ReactNode, type RefObject } from "react";
import DropdownWrapper from "../dropdown-wrapper";

/** Space between the outer edges of the model menu and either side panel. */
export const MODEL_MENU_GAP = 5.5;
export const PROVIDER_MENU_HEIGHT = 240;
const VIEWPORT_INSET = 8;

interface ModelMenuProps {
  isOpen: boolean;
  triggerRef: RefObject<HTMLDivElement | null>;
  menuRef?: RefObject<HTMLDivElement | null>;
  renderProviders?: (close: () => void) => ReactNode;
  onClose: () => void;
  onProviderFocus?: () => void;
  openUpward?: boolean;
  alignRight?: boolean;
  /** Escape the clipping and scaling of a form or canvas. */
  portaled?: boolean;
  compact?: boolean;
  providersOnly?: boolean;
  maxMenuHeight?: number;
  children: ReactNode;
}

/** Keep the model column anchored to its trigger. The icon panel sits outside
 * that column and stays in the same click-outside and keyboard scope. */
export function ModelMenu({
  isOpen, triggerRef, menuRef: externalMenuRef, renderProviders, onClose, onProviderFocus, openUpward,
  alignRight, portaled, compact, providersOnly, maxMenuHeight = PROVIDER_MENU_HEIGHT, children,
}: ModelMenuProps) {
  const internalMenuRef = useRef<HTMLDivElement>(null);
  const menuRef = externalMenuRef ?? internalMenuRef;
  const panelRef = useRef<HTMLDivElement>(null);
  const hasProviders = !!renderProviders && !providersOnly;

  useLayoutEffect(() => {
    const menu = menuRef.current;
    const panel = panelRef.current;
    // When switching layouts with the menu open, React attaches the parent
    // trigger ref after this layout effect. The menu is already in its DOM.
    const trigger = triggerRef.current ?? menu?.parentElement;
    if (!isOpen || !menu || !panel || !trigger) return;

    // Measure on open and resize only. A shorter catalog or loading state
    // should keep the same height and top edge as a long, scrolling catalog.
    const fit = () => {
      const bounds = trigger.getBoundingClientRect();
      const room = openUpward ? bounds.top - 56 : window.innerHeight - bounds.bottom - 16;
      const limit = compact ? Math.min(maxMenuHeight, window.innerHeight * 0.6) : maxMenuHeight;
      const left = alignRight ? bounds.right - menu.offsetWidth : bounds.left;
      // Floating composers open effort on the left, so reserve room for
      // their providers on the right. The regular composer mirrors this.
      const providerWidth = panel.offsetWidth + MODEL_MENU_GAP;
      const minLeft = VIEWPORT_INSET + (alignRight ? 0 : providerWidth);
      const maxLeft = window.innerWidth - menu.offsetWidth - VIEWPORT_INSET - (alignRight ? providerWidth : 0);
      const clamped = Math.max(minLeft, Math.min(left, maxLeft));
      // Absolute positioning starts inside the glass border. clientLeft and
      // clientTop round fractional CSS pixels, which made the gaps uneven.
      const border = parseFloat(getComputedStyle(menu).borderTopWidth) || 0;
      const offset = `calc(100% + ${border + MODEL_MENU_GAP}px)`;
      menu.style.height = `${Math.min(limit, room > 0 ? room : limit)}px`;
      menu.style.translate = `${clamped - left}px 0`;
      panel.style.top = `${-border}px`;
      panel.style.left = alignRight ? offset : "";
      panel.style.right = alignRight ? "" : offset;
    };
    fit();
    window.addEventListener("resize", fit);
    return () => {
      window.removeEventListener("resize", fit);
      menu.style.removeProperty("height");
      menu.style.removeProperty("translate");
    };
  }, [triggerRef, menuRef, hasProviders, alignRight, compact, isOpen, openUpward, maxMenuHeight]);

  return (
    <DropdownWrapper
      isOpen={isOpen}
      usePortal={portaled}
      triggerRef={triggerRef}
      matchTriggerWidth={false}
      aria-label={compact ? "Composer controls" : "Model selection"}
      openUpward={openUpward}
      position={alignRight ? "right" : "left"}
      minWidth={providersOnly ? "w-fit" : hasProviders ? (compact ? "w-52" : "w-48") : (compact ? "min-w-52" : "min-w-48")}
      // The default dropdown animation contains paint, which clips the panel.
      className={portaled ? "z-(--z-modal-critical) w-56" : hasProviders ? "[contain:layout_style]! max-w-[calc(100vw-4.5rem)]" : undefined}
      dropdownRef={menuRef}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        onClose();
        triggerRef.current?.querySelector("button")?.focus();
      }}
    >
      {hasProviders && renderProviders && (
        <div ref={panelRef} className="absolute max-h-full overflow-y-auto overscroll-contain noscrollbar rounded-2xl glass-menu shadow-lg"
          onFocusCapture={onProviderFocus} onPointerDownCapture={onProviderFocus}>
          {renderProviders(onClose)}
        </div>
      )}
      {providersOnly ? renderProviders?.(onClose) : children}
    </DropdownWrapper>
  );
}
