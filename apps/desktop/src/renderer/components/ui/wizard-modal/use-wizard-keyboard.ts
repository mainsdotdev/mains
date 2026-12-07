import { useEffect } from "react";

const FOCUSABLE_SELECTOR =
  'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])';

export function useWizardEscape(
  open: boolean,
  isSubmitting: boolean,
  close: () => void,
) {
  useEffect(() => {
    if (!open) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented && !isSubmitting) {
        e.preventDefault();
        close();
      }
    };

    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [open, isSubmitting, close]);
}

export function useWizardFocusTrap(open: boolean, stepIndex: number) {
  useEffect(() => {
    if (!open) return;

    const modalEl = document.getElementById("wizard-modal-container");
    if (!modalEl) return;

    const getFocusable = () => Array.from(modalEl.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
      element => element.tabIndex >= 0 && !element.hasAttribute("disabled") &&
        element.getAttribute("aria-disabled") !== "true" && element.getClientRects().length > 0,
    );
    const focusFirst = () => {
      if (modalEl.contains(document.activeElement)) return;
      getFocusable()[0]?.focus({ preventScroll: true });
    };

    const focusFrame = requestAnimationFrame(focusFirst);

    const handleTab = (e: KeyboardEvent) => {
      if (e.key !== "Tab" || e.defaultPrevented) return;

      const focusable = getFocusable();
      if (focusable.length === 0) return;

      const first = focusable[0];
      const last = focusable[focusable.length - 1];

      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };

    document.addEventListener("keydown", handleTab);
    return () => {
      cancelAnimationFrame(focusFrame);
      document.removeEventListener("keydown", handleTab);
    };
  }, [open, stepIndex]);
}
