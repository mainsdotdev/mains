import { useEffect, type RefObject } from "react";
import { isMacDesktop } from "@/lib/platform/platform";

const SVG = "http://www.w3.org/2000/svg";
const controlProperties = [
  "background-color", "border", "border-bottom", "border-radius", "box-shadow", "color",
  "fill", "stroke", "stroke-width", "fill-opacity", "stroke-opacity",
  "display", "align-items", "justify-content", "place-items", "flex-shrink",
  "font", "line-height", "width", "height", "min-width", "padding", "box-sizing",
  "position", "inset", "opacity", "rotate", "transform", "object-fit",
];

function copyImage(source: HTMLImageElement, copy: HTMLImageElement, style: CSSStyleDeclaration) {
  if (!source.complete || !source.naturalWidth) {
    copy.removeAttribute("src");
    return;
  }
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(source.clientWidth * 2));
  canvas.height = Math.max(1, Math.round(source.clientHeight * 2));
  const context = canvas.getContext("2d")!;
  const scale = Math.min(canvas.width / source.naturalWidth, canvas.height / source.naturalHeight);
  const width = source.naturalWidth * scale;
  const height = source.naturalHeight * scale;
  context.drawImage(source, (canvas.width - width) / 2, (canvas.height - height) / 2, width, height);
  if (style.filter !== "none") {
    // MCP's monochrome rail mark uses the source alpha with currentColor.
    context.globalCompositeOperation = "source-in";
    context.fillStyle = style.color;
    context.fillRect(0, 0, canvas.width, canvas.height);
  }
  copy.src = canvas.toDataURL("image/png");
  copy.removeAttribute("srcset");
  copy.removeAttribute("loading");
}

function* railItems(viewport: Element): IterableIterator<Element> {
  for (const child of viewport.children) {
    // Tooltip triggers use display: contents, so only their children have bounds.
    if (getComputedStyle(child).display === "contents") yield* railItems(child);
    else yield child;
  }
}

/** Paint only the controls, preserving CSS focus/hover and the visible scroll slice. */
export async function captureNavigationRailControls(viewport: HTMLElement, bounds: DOMRect): Promise<string | null> {
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("width", String(bounds.width));
  svg.setAttribute("height", String(bounds.height));
  const content = document.createElementNS(SVG, "foreignObject");
  content.setAttribute("width", "100%");
  content.setAttribute("height", "100%");
  svg.append(content);
  const frame = document.createElement("div");
  frame.style.position = "relative";
  content.append(frame);

  for (const child of railItems(viewport)) {
    const rect = child.getBoundingClientRect();
    if (!rect.width || !rect.height || rect.bottom <= bounds.top || rect.top >= bounds.bottom) continue;
    const copy = child.cloneNode(true) as HTMLElement;
    const nodes = [child, ...child.querySelectorAll("*")];
    const copies = [copy, ...copy.querySelectorAll<HTMLElement | SVGElement>("*")];
    nodes.forEach((node, index) => {
      const style = getComputedStyle(node);
      const target = copies[index];
      for (const property of controlProperties) {
        target.style.setProperty(property, style.getPropertyValue(property));
      }
      if (node instanceof HTMLImageElement) copyImage(node, target as HTMLImageElement, style);
    });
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

  const image = new Image();
  image.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(new XMLSerializer().serializeToString(svg));
  await image.decode();
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bounds.width * 2);
  canvas.height = Math.round(bounds.height * 2);
  canvas.getContext("2d")!.drawImage(image, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/png").split(",")[1];
}

export function useNavigationRailGlass(ref: RefObject<HTMLElement | null>, revealed: boolean) {
  useEffect(() => {
    const present = isMacDesktop && window.api?.app?.setNavigationRailGlass;
    const nav = ref.current;
    const viewport = nav?.firstElementChild;
    if (!revealed || !present || !nav || !(viewport instanceof HTMLElement)) return;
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
  }, [ref, revealed]);
}
