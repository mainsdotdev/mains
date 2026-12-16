import type { PlaybookAnnotation, PlaybookDraft, PlaybookStep } from "@mains/contracts/playbooks";
import { groupBounds, itemBounds } from "./canvas-geometry";
import { indexGroups } from "./canvas-groups";
import { arrange, columnSpacing, rowSpacing, stepHeight, stepWidth } from "./steps";

type Bounds = ReturnType<typeof itemBounds>;
type Block = {
  bounds: Bounds;
  anchorY: number;
  incoming: { parent: string; offsetY: number }[];
};

// Keep the standard row spacing for cards. Tall frames need only the usual
// gap below them, without rounding up to a whole number of card rows.
function freeRow(bounds: Bounds, dy: number, occupied: Bounds[]) {
  const column = occupied.filter(r => r.left < bounds.right + 24 && r.right > bounds.left - 24);
  for (const other of column.sort((a, b) => a.top - b.top)) {
    if (bounds.bottom + dy <= other.top - 16) break;
    if (bounds.top + dy >= other.bottom + 16) continue;
    const bottom = other.bottom - bounds.top;
    dy = dy + rowSpacing >= bottom + 16 ? dy + rowSpacing : bottom + (rowSpacing - stepHeight);
  }
  return dy;
}

/** Arrange connected cards and frames, leaving standalone artwork in place. */
export function arrangeCanvas(draft: PlaybookDraft): PlaybookDraft {
  const { steps, annotations = [], groups = [], lockedIds = [] } = draft;
  const layout = arrange(steps);
  if (!groups.length && !annotations.length && !lockedIds.length) return { ...draft, steps: layout };

  const items = new Map([...steps, ...annotations].map(item => [item.id, item]));
  const index = indexGroups(groups);
  const blockId = (id: string) => index.get(id)?.id ?? id;
  const frames = new Map(groups.map(group => [group.id, groupBounds(group.itemIds.map(id => items.get(id)!))]));
  const pending = new Map<string, Block>();
  // The normal layout gives us a stable left-to-right order, independent of hand-placed positions.
  const cards = new Map(steps.map(step => [step.id, step]));
  const ordered = layout.sort((a, b) => a.x - b.x || a.y - b.y).map(step => cards.get(step.id)!);
  for (const card of ordered) {
    const key = blockId(card.id);
    if (!pending.has(key)) pending.set(key, { bounds: frames.get(key) ?? itemBounds(card), anchorY: card.y, incoming: [] });
  }
  for (const card of ordered) {
    const parent = blockId(card.id);
    for (const { to } of card.links) {
      const target = blockId(to);
      if (parent !== target) pending.get(target)!.incoming.push({ parent, offsetY: card.y - cards.get(to)!.y });
    }
  }

  const occupied = annotations.filter(item => !index.has(item.id)).map(itemBounds);
  for (const [id, bounds] of frames) if (!pending.has(id)) occupied.push(bounds);
  const moves = new Map<string, { dx: number; dy: number; right: number }>();
  // Locked cards and frames are already placed. Their successors can still
  // follow them, and unrelated paths must leave space for them.
  for (const itemId of lockedIds) {
    const id = blockId(itemId);
    const block = pending.get(id);
    if (!block) continue;
    pending.delete(id);
    occupied.push(block.bounds);
    moves.set(id, { dx: 0, dy: 0, right: block.bounds.right });
  }
  while (pending.size) {
    // Grouping A and C in A → B → C creates a cycle only between frames. Break
    // the tie in flow order without splitting the group or changing any links.
    const remaining = [...pending];
    const [id, block] = remaining.find(([, b]) => b.incoming.every(edge => moves.has(edge.parent))) ?? remaining[0];
    pending.delete(id);
    // Leave space for the widest incoming path and line up the linked cards
    // on the first path, even when they sit off-center in their frames.
    const { bounds } = block;
    const incoming = block.incoming.flatMap(({ parent, offsetY }) => {
      const placed = moves.get(parent);
      return placed ? [{ x: placed.right + (columnSpacing - stepWidth), dy: placed.dy + offsetY }] : [];
    });
    const left = Math.max(0, ...incoming.map(edge => edge.x));
    const right = left + bounds.right - bounds.left;
    const dy = freeRow({ ...bounds, left, right }, incoming[0]?.dy ?? -block.anchorY, occupied);
    occupied.push({ left, right, top: bounds.top + dy, bottom: bounds.bottom + dy });
    moves.set(id, { dx: left - bounds.left, dy, right });
  }

  function move<T extends PlaybookStep | PlaybookAnnotation>(item: T): T {
    const delta = moves.get(blockId(item.id));
    return delta ? { ...item, x: item.x + delta.dx, y: item.y + delta.dy } : item;
  }
  return { ...draft, steps: steps.map(move), ...(draft.annotations && { annotations: annotations.map(move) }) };
}
