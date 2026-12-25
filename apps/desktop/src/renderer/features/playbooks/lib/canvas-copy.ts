import { nanoid } from "@reduxjs/toolkit";
import { checkPlaybookLinks, isPlaybookTask, PLAYBOOK_MAX_ANNOTATIONS, PLAYBOOK_MAX_STEPS, variablePattern,
  type PlaybookAnnotation, type PlaybookDraft, type PlaybookGroup, type PlaybookStep } from "@mains/contracts/playbooks";
import { rowSpacing } from "./steps";
import { canvasBounds, itemBounds } from "./canvas-geometry";

export type CanvasPoint = { x: number; y: number };
export type CanvasCopy = { steps: PlaybookStep[]; annotations: PlaybookAnnotation[]; groups?: PlaybookGroup[]; anchor?: string };

/** Keep only links within the copy. File cards share their immutable backend original. */
export function duplicateCanvasItems(copy: CanvasCopy, lockedIds?: string[]) {
  const ids = new Map([...copy.steps, ...copy.annotations].map(item => [item.id, nanoid()]));
  const remap = (text: string) => text.replace(variablePattern, (token, id) => token.replace(id, ids.get(id) ?? id));
  const steps: PlaybookStep[] = structuredClone(copy.steps).map(step => ({
    ...step,
    id: ids.get(step.id)!,
    links: step.links.filter(edge => ids.has(edge.to)).map(edge => ({ ...edge, to: ids.get(edge.to)! })),
    ...(step.kind === "parallel" && { mergeId: ids.get(step.mergeId)! }),
    ...(isPlaybookTask(step) && { instructions: remap(step.instructions) }),
    ...(step.kind === "prompt" && { text: remap(step.text) }),
  }));
  const annotations = structuredClone(copy.annotations);
  for (const item of annotations) item.id = ids.get(item.id)!;
  const groups = copy.groups?.map(group => ({
    ...group, id: nanoid(), itemIds: group.itemIds.map(id => ids.get(id)!),
  }));
  // Copy layout locks only when duplicating the whole Playbook. Pasted items start movable.
  return { steps, annotations, groups, lockedIds: lockedIds?.map(id => ids.get(id)!) };
}

export function copyCanvasItems(draft: PlaybookDraft, ids: string[]): CanvasCopy | undefined {
  const members = new Set(ids);
  // Either endpoint includes its paired fork, Merge and task chains, even in an unfinished draft.
  for (const fork of draft.steps) {
    if (fork.kind !== "parallel" || !(members.has(fork.id) || members.has(fork.mergeId))) continue;
    members.add(fork.id);
    members.add(fork.mergeId);
    for (const edge of fork.links) {
      let next = draft.steps.find(item => item.id === edge.to);
      for (let i = 0; isPlaybookTask(next) && i < draft.steps.length; i++) {
        members.add(next.id);
        const to = next.links.find(link => link.port === "next")?.to;
        next = draft.steps.find(item => item.id === to);
      }
    }
  }
  const steps = draft.steps.filter(step => members.has(step.id));
  const annotations = draft.annotations?.filter(item => members.has(item.id)) ?? [];
  if (!steps.length && !annotations.length) return;

  const groups = draft.groups?.filter(group => group.itemIds.every(id => members.has(id)));
  return { steps, annotations, groups, anchor: ids.length === 1 ? ids[0] : undefined };
}

function pasteOffset(draft: PlaybookDraft, copy: CanvasCopy, point?: CanvasPoint) {
  // A single Parallel or Merge stays under the pointer. Otherwise center the whole selection.
  const items = [...copy.steps, ...copy.annotations];
  const { left, top, right, bottom } = canvasBounds(items.filter(item => !point || !copy.anchor || item.id === copy.anchor));
  if (point) return { dx: Math.round(point.x - (left + right) / 2), dy: Math.round(point.y - (top + bottom) / 2) };

  if (!copy.steps.length && copy.annotations.length === 1) {
    const item = copy.annotations[0];
    let shift = 24;
    while (draft.annotations?.some(note => note.x === item.x + shift && note.y === item.y + shift)) shift += 24;
    return { dx: shift, dy: shift };
  }

  // Find a free row for the entire block so a copied note cannot cover an existing card.
  const occupied = [...draft.steps, ...(draft.annotations ?? [])].map(itemBounds)
    .filter(rect => rect.left < right + 24 && rect.right > left - 24);
  const stride = Math.max(rowSpacing, bottom - top + (copy.groups?.length ? 80 : 24));
  let dy = stride;
  while (occupied.some(rect => rect.top < bottom + dy + 16 && rect.bottom > top + dy - 16)) dy += stride;
  return { dx: 0, dy };
}

export function pasteCanvasItems(draft: PlaybookDraft, copy: CanvasCopy, point?: CanvasPoint) {
  const notes = draft.annotations ?? [];
  if (draft.steps.length + copy.steps.length > PLAYBOOK_MAX_STEPS) throw new Error(`Use at most ${PLAYBOOK_MAX_STEPS} steps`);
  if (notes.length + copy.annotations.length > PLAYBOOK_MAX_ANNOTATIONS) throw new Error(`Use at most ${PLAYBOOK_MAX_ANNOTATIONS} annotations`);

  const { dx, dy } = pasteOffset(draft, copy, point);
  const { steps, annotations, groups } = duplicateCanvasItems(copy);
  const added = [...steps, ...annotations];
  for (const item of added) {
    item.x += dx;
    item.y += dy;
  }
  const next = { ...draft };
  if (steps.length) {
    next.steps = [...draft.steps, ...steps];
    checkPlaybookLinks(next.steps);
  }
  if (annotations.length) next.annotations = [...notes, ...annotations];
  if (groups?.length) next.groups = [...(draft.groups ?? []), ...groups];
  return { draft: next, ids: added.map(item => item.id) };
}
