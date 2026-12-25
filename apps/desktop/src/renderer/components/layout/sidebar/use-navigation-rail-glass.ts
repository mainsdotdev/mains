import { useEffect, type RefObject } from "react";
import { isMacDesktop } from "@/lib/platform/platform";
import { cloneNativeControl, nativeControlPng } from "@/lib/native-control-image";

function* railItems(viewport: Element): IterableIterator<Element> {
  for (const child of viewport.children) {
    // Tooltip triggers use display: contents, so only their children have bounds.
    if (getComputedStyle(child).display === "contents") yield* railItems(child);
    else yield child;
  }
}

/** Paint only the controls, preserving CSS focus/hover and the visible scroll slice. */
export async function captureNavigationRailControls(viewport: HTMLElement, bounds: DOMRect): Promise<string | null> {
  const frame = document.createElement("div");
  frame.style.position = "relative";

  for (const child of railItems(viewport)) {
    const rect = child.getBoundingClientRect();
    if (!rect.width || !rect.height || rect.bottom <= bounds.top || rect.top >= bounds.bottom) continue;
    const copy = cloneNativeControl(child);
    Object.assign(copy.style, {
      position: "absolute",
      left: `${rect.left - bounds.left}px`, top: `${rect.top - bounds.top}px`,
      width: `${rect.width}px`, height: `${rect.height}px`, margin: "0",
      boxSizing: "border-box",
    });
    if (copy instanceof HTMLButtonElement) copy.style.appearance = "none";
    frame.append(copy);
  }

  if (!frame.querySelector("button")) return null;

  return nativeControlPng(frame, bounds.width, bounds.height);
}

export function useNavigationRailGlass(ref: RefObject<HTMLElement | null>, visible: boolean) {
  useEffect(() => {
    const present = isMacDesktop && window.api?.app?.setNavigationRailGlass;
    const nav = ref.current;
    const viewport = nav?.firstElementChild;
    if (!visible || !present || !nav || !(viewport instanceof HTMLElement)) return;
    let disposed = false;
    let measuring = false;
    let dirty = false;
    let animationFrame = 0;

    const hide = () => {
      nav.removeAttribute("data-native-glass");
      void present(null).catch(() => {});
    };

    const schedule = () => {
      dirty = true;
      if (!measuring && !animationFrame) animationFrame = requestAnimationFrame(() => void update());
    };

    const update = async () => {
      animationFrame = 0;
      dirty = false;
      const bounds = nav.getBoundingClientRect();
      // The app's reveal animation owns the opening slide. Attach the panel
      // once its bounds are inside the window, using the same DOM hit targets.
      if (nav.parentElement?.getAnimations().some(animation => animation.playState === "running")) return;
      if (bounds.left < 0 || !bounds.width || !bounds.height || bounds.height > 2048) {
        hide();
        return;
      }
      const target = document.elementFromPoint(bounds.left + bounds.width / 2, bounds.top + bounds.height / 2);
      if (document.hidden || !nav.contains(target)) {
        hide();
        return;
      }

      measuring = true;
      try {
        const controls = await captureNavigationRailControls(viewport, bounds);
        if (disposed || dirty || document.hidden) return;
        if (!controls) {
          hide();
          return;
        }
        const response = await present({
          x: bounds.left, y: bounds.top, width: bounds.width, height: bounds.height, controls,
        });
        if (!disposed) nav.toggleAttribute("data-native-glass", !document.hidden && response.success && response.data);
      } catch {
        if (!disposed) hide();
      } finally {
        measuring = false;
        if (!disposed && dirty) schedule();
      }
    };

    const size = new ResizeObserver(schedule);
    size.observe(nav);
    const changes = new MutationObserver(schedule);
    changes.observe(viewport, { subtree: true, childList: true, characterData: true, attributes: true });
    changes.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    // A dialog portaled over a pinned rail must cover the native panel too.
    changes.observe(document.body, { childList: true });
    const events = new AbortController();
    const options = { capture: true, signal: events.signal };
    for (const event of ["scroll", "pointerover", "pointerout", "load"]) nav.addEventListener(event, schedule, options);
    nav.parentElement?.addEventListener("transitionend", schedule, options);
    nav.parentElement?.addEventListener("transitioncancel", schedule, options);
    window.addEventListener("resize", schedule, options);
    window.addEventListener("focus", schedule, options);
    window.addEventListener("blur", schedule, options);
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) hide();
      else schedule();
    }, options);
    schedule();

    return () => {
      disposed = true;
      cancelAnimationFrame(animationFrame);
      events.abort();
      size.disconnect();
      changes.disconnect();
      hide();
    };
  }, [ref, visible]);
}
