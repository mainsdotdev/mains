import { checkPlaybookLinks, link, PLAYBOOK_MAX_ANNOTATIONS, PLAYBOOK_MAX_STEPS, type PlaybookDraft } from "@mains/contracts/playbooks";
import { expect, it } from "vitest";
import { newAnnotation } from "./annotations";
import { copyCanvasItem, pasteCanvasItem } from "./canvas-copy";
import { defaultDrawingTools, newDrawing } from "./drawing";
import { addStep, rowSpacing, stepHeight, stepWidth } from "./steps";
import { newPlaybook, playbookTemplates } from "./templates";

it("makes detached copies without re-routing a live path and finds a free row on each paste", () => {
  const draft = newPlaybook(playbookTemplates()[0]);
  const card = draft.steps[1];
  const copy = copyCanvasItem(draft, card.id)!;
  const first = pasteCanvasItem(draft, copy);
  const second = pasteCanvasItem(first.draft, copy);
  expect(second.draft.steps.slice(0, 3)).toEqual(draft.steps);
  expect(second.draft.steps.slice(3)).toEqual([
    { ...card, id: first.id, links: [], y: card.y + rowSpacing },
    { ...card, id: second.id, links: [], y: card.y + rowSpacing * 2 },
  ]);
  expect(new Set(second.draft.steps.map(step => step.id)).size).toBe(5);
  expect(copyCanvasItem(draft, "removed")).toBeUndefined();
});

it.each(["parallel", "merge"])("copies a %s with its paired group, internal references and layout only", kind => {
  const source = newPlaybook(playbookTemplates()[0]);
  const group = addStep(source.steps, "parallel", source.steps[0].id);
  const [fork, first, second, merge] = group.steps.slice(-4);
  const draft = { ...source, steps: group.steps.map(s => s.id === second.id && s.kind === "mate"
    ? { ...s, instructions: "Use {{" + first.id + ".result}}" } : s) };
  const anchor = kind === "merge" ? merge : fork;
  const copy = copyCanvasItem(draft, anchor.id)!;
  const result = pasteCanvasItem(draft, copy, { x: -250, y: 720 });
  const added = result.draft.steps.slice(draft.steps.length);
  const [newFork, left, right, newMerge] = added;
  expect(result.ids).toEqual(added.map(step => step.id));
  expect(newFork).toMatchObject({ mergeId: newMerge.id, links: [{ to: left.id }, { to: right.id }] });
  expect(left.links).toEqual(link(newMerge.id));
  expect(right).toMatchObject({ instructions: "Use {{" + left.id + ".result}}", links: link(newMerge.id) });
  expect(newMerge.links).toEqual([]);
  expect(right.y - left.y).toEqual(second.y - first.y);
  expect(added.find(step => step.id === result.id)).toMatchObject({ kind, x: -250 - stepWidth / 2, y: 720 - stepHeight / 2 });
  expect(checkPlaybookLinks(result.draft.steps)).toHaveLength(2);
});

it("shares immutable attachment data and gives webhook cards a new identity", () => {
  const draft: PlaybookDraft = { title: "Inputs", steps: [
    { kind: "document", fileId: "stored", name: "notes.txt", byteSize: 12, id: "file", x: 0, y: 10, links: [] },
    { kind: "entry", webhook: true, id: "entry", x: 500, y: 10, links: [] },
  ] };
  for (const item of draft.steps) {
    const result = pasteCanvasItem(newPlaybook(), copyCanvasItem(draft, item.id)!);
    expect(result.id).not.toBe(item.id);
    expect(result.draft.steps[0]).toMatchObject({ ...item, id: result.id, y: item.y + rowSpacing });
  }
});

it("preserves stroke pressure, text and sticky formatting across independent copies", () => {
  const pen = newDrawing([[12, 16, 0.25], [17, 19, 0.7]], "pen", defaultDrawingTools.pen);
  const notes = [pen, newAnnotation("text", { x: 50, y: 0 }),
    { ...newAnnotation("sticky", { x: -10, y: 20 }), text: "Remember", bold: true, strike: true }];
  const draft = { ...newPlaybook(), annotations: notes };
  for (const item of notes) {
    const copy = copyCanvasItem(draft, item.id)!;
    const first = pasteCanvasItem(draft, copy);
    const second = pasteCanvasItem(first.draft, copy);
    const clone = second.draft.annotations!.at(-1)!;
    expect(clone).toEqual({ ...item, id: second.id, x: item.x + 48, y: item.y + 48 });
    expect(new Set([item.id, first.id, second.id]).size).toBe(3);
    if (clone.kind === "drawing") expect(clone.points[0]).not.toBe(pen.points[0]);
  }
});

it("refuses an entire group or annotation before exceeding the draft limits", () => {
  const { steps, id } = addStep([], "parallel");
  const card = copyCanvasItem({ title: "", steps }, id)!;
  const nearlyFull = Array.from({ length: PLAYBOOK_MAX_STEPS - 1 }, () => addStep([], "mate").steps[0]);
  expect(() => pasteCanvasItem({ title: "", steps: nearlyFull }, card)).toThrow("steps");
  const annotations = Array.from({ length: PLAYBOOK_MAX_ANNOTATIONS }, () => newAnnotation("text", { x: 0, y: 0 }));
  expect(() => pasteCanvasItem({ ...newPlaybook(), annotations }, { annotation: annotations[0] })).toThrow("annotations");
});
