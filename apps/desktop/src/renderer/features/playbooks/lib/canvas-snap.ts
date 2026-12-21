import type { PlaybookAnnotation, PlaybookGroup, PlaybookStep } from "@mains/contracts/playbooks";
import type { CanvasPoint } from "./canvas-copy";
import { groupBounds, itemBounds, unionBounds, type CanvasBounds } from "./canvas-geometry";

export type CanvasMoves = Map<string, CanvasPoint | undefined>;
export type SnapGuide = { axis: "x" | "y"; at: number; start: number; end: number };
const snapPixels = 6;

function nearest(axis: SnapGuide["axis"], box: CanvasBounds, targets: CanvasBounds[], tolerance: number) {
  const min = axis === "x" ? "left" : "top";
  const max = axis === "x" ? "right" : "bottom";
  const start = axis === "x" ? "top" : "left";
  const end = axis === "x" ? "bottom" : "right";
  let best: { offset: number; at: number; start: number; end: number } | undefined;
  for (const target of targets) {
    // Prefer the center when two equal-sized objects share all three alignments.
    const pairs = [
      [(box[min] + box[max]) / 2, (target[min] + target[max]) / 2],
      [box[min], target[min]], [box[max], target[max]],
      [box[min], target[max]], [box[max], target[min]],
    ];
    for (const [from, at] of pairs) {
      const offset = at - from;
      if (Math.abs(offset) > tolerance) continue;
      if (!best || Math.abs(offset) < Math.abs(best.offset)) {
        best = { offset, at, start: target[start], end: target[end] };
      } else if (at === best.at && offset === best.offset) {
        // A row of aligned cards should share one continuous guide.
        best.start = Math.min(best.start, target[start]);
        best.end = Math.max(best.end, target[end]);
      }
    }
  }
  return best;
}

/** Match the outside of the whole moving selection. Never use a moving frame
 * or one of its moving members as a stationary alignment target. */
export function snapMove(items: Map<string, PlaybookStep | PlaybookAnnotation>, groups: PlaybookGroup[],
  moves: CanvasMoves, view: CanvasBounds & { zoom: number }) {
  const moving: CanvasBounds[] = [];
  const targets: CanvasBounds[] = [];
  const addTarget = (rect: CanvasBounds) => {
    if (rect.left <= view.right && rect.right >= view.left && rect.top <= view.bottom && rect.bottom >= view.top) {
      targets.push(rect);
    }
  };
  for (const item of items.values()) {
    const point = moves.get(item.id);
    if (point) moving.push(itemBounds({ ...item, ...point }));
    else addTarget(itemBounds(item));
  }
  for (const group of groups) {
    const members = group.itemIds.map(id => items.get(id)!);
    if (members.every(item => moves.get(item.id))) {
      moving.push(groupBounds(members.map(item => ({ ...item, ...moves.get(item.id) }))));
    } else if (!members.some(item => moves.get(item.id))) {
      addTarget(groupBounds(members));
    }
  }
  if (!moving.length || !targets.length) return;
  const box = unionBounds(moving);
  const tolerance = snapPixels / view.zoom;
  const x = nearest("x", box, targets, tolerance);
  const y = nearest("y", box, targets, tolerance);
  if (!x && !y) return;

  const dx = x?.offset ?? 0;
  const dy = y?.offset ?? 0;
  const guides: SnapGuide[] = [];
  if (x) guides.push({ axis: "x", at: x.at, start: Math.min(x.start, box.top + dy), end: Math.max(x.end, box.bottom + dy) });
  if (y) guides.push({ axis: "y", at: y.at, start: Math.min(y.start, box.left + dx), end: Math.max(y.end, box.right + dx) });
  return { dx, dy, guides };
}
