import { nanoid } from "@reduxjs/toolkit";
import { checkPlaybookLinks, PLAYBOOK_MAX_ANNOTATIONS, PLAYBOOK_MAX_STEPS, variablePattern,
  type PlaybookAnnotation, type PlaybookDraft, type PlaybookStep } from "@mains/contracts/playbooks";
import { overlapsStep, rowSpacing, stepHeight, stepWidth } from "./steps";

export type CanvasPoint = { x: number; y: number };
export type CanvasCopy = { annotation: PlaybookAnnotation } | { steps: PlaybookStep[]; anchor: number };

/** Keep only links within the copy. File cards share their immutable backend original. */
export function duplicateSteps(steps: PlaybookStep[]): PlaybookStep[] {
  const ids = new Map(steps.map(step => [step.id, nanoid()]));
  const remap = (text: string) => text.replace(variablePattern, (token, id) => token.replace(id, ids.get(id) ?? id));
  return structuredClone(steps).map(step => ({
    ...step,
    id: ids.get(step.id)!,
    links: step.links.filter(edge => ids.has(edge.to)).map(edge => ({ ...edge, to: ids.get(edge.to)! })),
    ...(step.kind === "parallel" && { mergeId: ids.get(step.mergeId)! }),
    ...(step.kind === "mate" && { instructions: remap(step.instructions) }),
    ...(step.kind === "prompt" && { text: remap(step.text) }),
  }));
}

export function copyCanvasItem(draft: PlaybookDraft, id: string): CanvasCopy | undefined {
  const annotation = draft.annotations?.find(item => item.id === id);
  if (annotation) return { annotation };
  const step = draft.steps.find(item => item.id === id);
  if (!step) return;
  const fork = step.kind === "merge" ? draft.steps.find(item => item.kind === "parallel" && item.mergeId === id) : step;
  if (fork?.kind !== "parallel") return { steps: [step], anchor: 0 };

  // Either end selects the group. Keep unfinished Mate branches, stopping before any downstream work.
  const members = new Set([fork.id, fork.mergeId]);
  for (const edge of fork.links) {
    let next = draft.steps.find(item => item.id === edge.to);
    while (next?.kind === "mate" && !members.has(next.id)) {
      members.add(next.id);
      const to = next.links.find(link => link.port === "next")?.to;
      next = draft.steps.find(item => item.id === to);
    }
  }
  const steps = draft.steps.filter(item => members.has(item.id));
  return { steps, anchor: steps.indexOf(step) };
}

export function pasteCanvasItem(draft: PlaybookDraft, copy: CanvasCopy, point?: CanvasPoint) {
  if ("annotation" in copy) {
    const notes = draft.annotations ?? [];
    if (notes.length >= PLAYBOOK_MAX_ANNOTATIONS) throw new Error(`Use at most ${PLAYBOOK_MAX_ANNOTATIONS} annotations`);
    const item = structuredClone(copy.annotation);
    item.id = nanoid();
    if (point) {
      item.x = Math.round(point.x - item.width / 2);
      item.y = Math.round(point.y - item.height / 2);
    } else {
      do {
        item.x += 24;
        item.y += 24;
      } while (notes.some(note => note.x === item.x && note.y === item.y));
    }
    return { draft: { ...draft, annotations: [...notes, item] }, id: item.id, ids: [item.id] };
  }

  if (draft.steps.length + copy.steps.length > PLAYBOOK_MAX_STEPS) throw new Error(`Use at most ${PLAYBOOK_MAX_STEPS} steps`);
  const steps = duplicateSteps(copy.steps);
  const anchor = steps[copy.anchor];
  const dx = point ? Math.round(point.x - stepWidth / 2) - anchor.x : 0;
  let dy = point ? Math.round(point.y - stepHeight / 2) - anchor.y : rowSpacing;
  // Move the whole group by the same amount to preserve the user's layout.
  while (!point && steps.some(step => overlapsStep(draft.steps, step, step.x, step.y + dy))) dy += rowSpacing;
  for (const step of steps) {
    step.x += dx;
    step.y += dy;
  }
  const next = [...draft.steps, ...steps];
  checkPlaybookLinks(next);
  return { draft: { ...draft, steps: next }, id: anchor.id, ids: steps.map(step => step.id) };
}
