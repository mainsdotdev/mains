import { useEffect, useState } from "react";

interface UseDropdownKeyboardNavigationArgs {
  isOpen: boolean;
  itemCount: number;
  disabled?: boolean;
  resetKey?: string;
  /** Row Enter picks until the user moves. It follows rows that load later. */
  defaultIndex?: number;
  onSelectActive: (index: number) => void;
}

function isPlainEnter(event: KeyboardEvent) {
  return (
    event.key === "Enter" &&
    !event.shiftKey &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.altKey &&
    !event.isComposing
  );
}

export function useDropdownKeyboardNavigation({
  isOpen,
  itemCount,
  disabled = false,
  resetKey = "",
  defaultIndex = 0,
  onSelectActive,
}: UseDropdownKeyboardNavigationArgs) {
  const [chosenIndex, setActiveIndex] = useState<number | null>(null);
  const [openEpoch, setOpenEpoch] = useState({ isOpen, resetKey });

  const maxIndex = Math.max(itemCount - 1, 0);
  let nextIndex = chosenIndex;

  if (openEpoch.isOpen !== isOpen || openEpoch.resetKey !== resetKey) {
    setOpenEpoch({ isOpen, resetKey });
    if (isOpen && (!openEpoch.isOpen || openEpoch.resetKey !== resetKey)) {
      nextIndex = null;
    }
  }

  if (nextIndex !== null) nextIndex = Math.min(nextIndex, maxIndex);
  if (nextIndex !== chosenIndex) {
    setActiveIndex(nextIndex);
  }
  const activeIndex = nextIndex ?? Math.min(defaultIndex, maxIndex);

  useEffect(() => {
    if (!isOpen || disabled || itemCount === 0) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "ArrowDown") {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        setActiveIndex((current) => ((current ?? activeIndex) + 1) % itemCount);
        return;
      }

      if (event.key === "ArrowUp") {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        setActiveIndex((current) => ((current ?? activeIndex) - 1 + itemCount) % itemCount);
        return;
      }

      if (!isPlainEnter(event)) return;

      // Composite rows may expose a focused secondary action (for example,
      // browsing into a folder while the row itself mentions that folder).
      // Let the button handle Enter instead of turning it into row selection.
      if (
        event.target instanceof Element &&
        event.target.closest("[data-dropdown-secondary-action]")
      ) {
        return;
      }

      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      onSelectActive(activeIndex);
    };

    window.addEventListener("keydown", handleKeyDown, true);
    return () => window.removeEventListener("keydown", handleKeyDown, true);
  }, [activeIndex, disabled, isOpen, itemCount, onSelectActive]);

  useEffect(() => {
    if (!isOpen || itemCount === 0) return;

    const frameId = window.requestAnimationFrame(() => {
      document
        .querySelector('[data-dropdown-active="true"]')
        ?.scrollIntoView({ block: "nearest" });
    });

    return () => window.cancelAnimationFrame(frameId);
  }, [activeIndex, isOpen, itemCount]);

  return { activeIndex, setActiveIndex };
}
