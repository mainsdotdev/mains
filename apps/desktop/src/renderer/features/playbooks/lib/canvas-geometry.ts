import type { PlaybookAnnotation, PlaybookStep } from "@mains/contracts/playbooks";
import { cardHeight, stepHeight, stepWidth } from "./steps";

export function itemBounds(item: PlaybookStep | PlaybookAnnotation) {
  if (!("links" in item)) {
    return { left: item.x, top: item.y, right: item.x + item.width, bottom: item.y + item.height };
  }
  // Taller cards grow equally above and below their connection points.
  const height = cardHeight(item);
  const top = item.y + (stepHeight - height) / 2;
  return { left: item.x, top, right: item.x + stepWidth, bottom: top + height };
}

export function canvasBounds(items: (PlaybookStep | PlaybookAnnotation)[]) {
  const rects = items.map(itemBounds);
  return {
    left: Math.min(...rects.map(rect => rect.left)),
    top: Math.min(...rects.map(rect => rect.top)),
    right: Math.max(...rects.map(rect => rect.right)),
    bottom: Math.max(...rects.map(rect => rect.bottom)),
  };
}

/** Include the title and frame padding in the space reserved for a group. */
export function groupBounds(items: (PlaybookStep | PlaybookAnnotation)[]) {
  const bounds = canvasBounds(items);
  const left = bounds.left - 20;
  return {
    left, top: bounds.top - 44,
    right: Math.max(left + 144, bounds.right + 20), bottom: bounds.bottom + 20,
  };
}
