import { nanoid } from "@reduxjs/toolkit";
import type { PlaybookGroup, PlaybookGroupColor } from "@mains/contracts/playbooks";
import type { CanvasPoint } from "./canvas-copy";

export function indexGroups(groups: PlaybookGroup[]) {
  const index = new Map<string, PlaybookGroup>();
  for (const group of groups) {
    index.set(group.id, group);
    for (const id of group.itemIds) index.set(id, group);
  }
  return index;
}

export function expandSelection(index: Map<string, PlaybookGroup>, ids: string[]) {
  if (!index.size) return ids;
  const selection = new Set<string>();
  for (const id of ids) {
    if (selection.has(id)) continue;
    const group = index.get(id);
    if (group) group.itemIds.forEach(member => selection.add(member));
    else selection.add(id);
  }
  return [...selection];
}

export interface GroupAction {
  label: "Group" | "Ungroup";
  shortcut: "G" | "Shift+G";
  palette?: { id: string; color: PlaybookGroupColor; onChange(color: PlaybookGroupColor): void };
  run(): void;
}

export function groupAction(groups: PlaybookGroup[], ids: string[], save: (next: PlaybookGroup[]) => void): GroupAction | undefined {
  if (ids.length < 2) return;
  const selected = new Set(ids);
  const included = groups.filter(group => group.itemIds.some(id => selected.has(id)));
  if (included.length) {
    if (included.some(group => !group.itemIds.every(id => selected.has(id)))) return;
    const single = included.length === 1 && included[0].itemIds.length === selected.size ? included[0] : undefined;
    return {
      label: "Ungroup", shortcut: "Shift+G",
      palette: single && {
        id: single.id, color: single.color ?? "default",
        onChange: color => save(groups.map(group => group === single ? { ...group, color } : group)),
      },
      run: () => save(groups.filter(group => !included.includes(group))),
    };
  }
  return { label: "Group", shortcut: "G", run: () => {
    let number = 1;
    while (groups.some(group => group.name === `Group ${number}`)) number++;
    save([...groups, { id: nanoid(), name: `Group ${number}`, itemIds: [...ids] }]);
  } };
}

/** React Flow moves the selection, but a drag that starts on an unselected item
 * or a group title only reports that one node. Translate its peers by the same delta. */
export function moveGroupMembers(
  moves: Map<string, CanvasPoint | undefined>, index: Map<string, PlaybookGroup>,
  nodes: { id: string; position: CanvasPoint }[], selectedIds: string[],
) {
  if (!index.size || !moves.size) return;
  const positions = new Map(nodes.map(node => [node.id, node.position]));
  const moved = new Set<string>();
  for (const [id, point] of moves) {
    const group = index.get(id);
    const start = positions.get(id);
    if (!group || !point || !start || moved.has(group.id)) continue;
    // Double-clicking a member selects it individually for editing or repositioning.
    if (selectedIds.length === 1 && selectedIds[0] === id) continue;
    moved.add(group.id);
    for (const member of group.itemIds) {
      const position = positions.get(member);
      if (position && !moves.has(member)) {
        moves.set(member, { x: position.x + point.x - start.x, y: position.y + point.y - start.y });
      }
    }
  }
}
