import type { PlaybookAnnotation, PlaybookGroup, PlaybookStep } from "@mains/contracts/playbooks";
import type { CanvasPoint } from "./canvas-copy";
import { groupBounds, itemBounds, unionBounds, type CanvasBounds } from "./canvas-geometry";
import { columnSpacing, rowSpacing, stepHeight, stepWidth } from "./steps";

type Item = PlaybookStep | PlaybookAnnotation;
export type Alignment = "left" | "center" | "right" | "top" | "middle" | "bottom" | "horizontal" | "vertical";
export interface SelectionAlignment {
  canDistribute: boolean;
  run(action: Alignment): void;
}

/** A complete group moves by its frame. Individually selected members never
 * bring unselected siblings along. */
export function selectionAlignment(items: Map<string, Item>, groups: PlaybookGroup[], ids: string[],
  commit: (moves: Map<string, CanvasPoint>) => void): SelectionAlignment | undefined {
  if (ids.length < 2) return;
  const selected = new Set(ids);
  const units: Item[][] = [];
  for (const group of groups) {
    if (!group.itemIds.every(id => selected.has(id))) continue;
    units.push(group.itemIds.map(id => items.get(id)!));
    for (const id of group.itemIds) selected.delete(id);
  }
  for (const item of items.values()) if (selected.has(item.id)) units.push([item]);
  if (units.length < 2) return;

  const canDistribute = units.length >= 3;
  return { canDistribute, run(action) {
    const distribute = action === "horizontal" || action === "vertical";
    if (distribute && !canDistribute) return;
    const horizontal = action === "left" || action === "center" || action === "right" || action === "horizontal";
    const start = horizontal ? "left" : "top";
    const end = horizontal ? "right" : "bottom";
    const cross = horizontal ? "top" : "left";
    const size = (box: CanvasBounds) => box[end] - box[start];
    const anchor = (box: CanvasBounds) => action === start || action === end
      ? box[action] : Math.round((box[start] + box[end]) / 2);
    const blocks = units.map(members => ({
      members, box: members.length > 1 ? groupBounds(members) : itemBounds(members[0]),
    }));
    const bounds = unionBounds(blocks.map(block => block.box));
    const moves = new Map<string, CanvasPoint>();
    let gap = 0;
    if (distribute) {
      blocks.sort((a, b) => a.box[start] - b.box[start] || a.box[cross] - b.box[cross]);
      const free = size(bounds) - blocks.reduce((sum, block) => sum + size(block.box), 0);
      // Preserve the outside edges when possible. Stacked items need room to spread out.
      gap = free > 0 ? free / (blocks.length - 1) : horizontal ? columnSpacing - stepWidth : rowSpacing - stepHeight;
    }
    let cursor = bounds[start];
    for (const [index, { members, box }] of blocks.entries()) {
      // Round the total gap so subpixel rounding never shifts the last item.
      const delta = distribute ? cursor + Math.round(index * gap) - box[start] : anchor(bounds) - anchor(box);
      cursor += size(box);
      if (!delta) continue;
      for (const item of members) {
        moves.set(item.id, { x: item.x + (horizontal ? delta : 0), y: item.y + (horizontal ? 0 : delta) });
      }
    }
    if (moves.size) commit(moves);
  } };
}
