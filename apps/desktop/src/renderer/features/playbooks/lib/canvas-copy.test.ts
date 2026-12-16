import { checkPlaybookLinks, link, PLAYBOOK_MAX_ANNOTATIONS, PLAYBOOK_MAX_STEPS, type PlaybookDraft } from "@mains/contracts/playbooks";
import { expect, it } from "vitest";
import { newAnnotation } from "./annotations";
import { copyCanvasItems, pasteCanvasItems } from "./canvas-copy";
import { defaultDrawingTools, newDrawing } from "./drawing";
import { addStep, cardHeight, rowSpacing, stepHeight, stepWidth } from "./steps";
import { duplicatePlaybook, newPlaybook, playbookTemplates } from "./templates";

it("copies complete groups with fresh member IDs while leaving partial copies independent", () => {
  const source = newPlaybook(playbookTemplates()[0]);
  const sticky = newAnnotation("sticky", { x: 20, y: 50 });
  const group = { id: "review", name: "Review", color: "blue" as const, itemIds: [sticky.id, source.steps[1].id] };
  const draft = { ...source, annotations: [sticky], groups: [group], lockedIds: group.itemIds };
  const partial = copyCanvasItems(draft, [sticky.id])!;
  expect(pasteCanvasItems(newPlaybook(), partial).draft.groups).toBeUndefined();
  const copy = copyCanvasItems(draft, group.itemIds)!;
  const { draft: pasted, ids } = pasteCanvasItems(draft, copy);
  expect(pasted.groups).toHaveLength(2);
  expect(pasted.lockedIds).toEqual(group.itemIds);
  expect(pasted.groups![0]).toEqual(group);
  expect(pasted.groups![1]).toEqual({ name: "Review", color: "blue", id: expect.not.stringMatching(/^review$/), itemIds: [ids[1], ids[0]] });
  const duplicate = duplicatePlaybook(draft);
  expect(duplicate.groups![0].color).toBe("blue");
  expect(duplicate.groups![0].itemIds).toEqual([duplicate.annotations![0].id, duplicate.steps[1].id]);
  expect(duplicate.groups![0].id).not.toBe(group.id);
  expect(duplicate.lockedIds).toEqual(duplicate.groups![0].itemIds);
});

it("makes detached copies without re-routing a live path and finds a free row on each paste", () => {
  const draft = newPlaybook(playbookTemplates()[0]);
  const card = draft.steps[1];
  const copy = copyCanvasItems(draft, [card.id])!;
  const first = pasteCanvasItems(draft, copy);
  const second = pasteCanvasItems(first.draft, copy);
  expect(second.draft.steps.slice(0, 3)).toEqual(draft.steps);
  expect(second.draft.steps.slice(3)).toEqual([
    { ...card, id: first.ids[0], links: [], y: card.y + rowSpacing },
    { ...card, id: second.ids[0], links: [], y: card.y + rowSpacing * 2 },
  ]);
  expect(new Set(second.draft.steps.map(step => step.id)).size).toBe(5);
  expect(copyCanvasItems(draft, ["removed"])).toBeUndefined();
});

it.each(["parallel", "merge"])("copies a %s with its paired group, internal references and layout only", kind => {
  const source = newPlaybook(playbookTemplates()[0]);
  const group = addStep(source.steps, "parallel", source.steps[0].id);
  const [fork, first, second, merge] = group.steps.slice(-4);
  const draft = { ...source, steps: group.steps.map(s => s.id === second.id && s.kind === "mate"
    ? { ...s, instructions: "Use {{" + first.id + ".result}}" } : s) };
  const anchor = kind === "merge" ? merge : fork;
  const copy = copyCanvasItems(draft, [anchor.id])!;
  const result = pasteCanvasItems(draft, copy, { x: -250, y: 720 });
  const added = result.draft.steps.slice(draft.steps.length);
  const [newFork, left, right, newMerge] = added;
  expect(result.ids).toEqual(added.map(step => step.id));
  expect(newFork).toMatchObject({ mergeId: newMerge.id, links: [{ to: left.id }, { to: right.id }] });
  expect(left.links).toEqual(link(newMerge.id));
  expect(right).toMatchObject({ instructions: "Use {{" + left.id + ".result}}", links: link(newMerge.id) });
  expect(newMerge.links).toEqual([]);
  expect(right.y - left.y).toEqual(second.y - first.y);
  expect(added.find(step => step.kind === kind)).toMatchObject({ kind, x: -250 - stepWidth / 2, y: 720 - stepHeight / 2 });
  expect(checkPlaybookLinks(result.draft.steps)).toHaveLength(2);
});

it("pastes a mixed selection at its center with the same spacing and only internal links", () => {
  const source = newPlaybook(playbookTemplates()[0]);
  const sticky = newAnnotation("sticky", { x: 100, y: 320 });
  const ink = newDrawing([[33, 25, 0.2], [88, 78, 0.65]], "pen", defaultDrawingTools.pen);
  const draft = { ...source, annotations: [sticky, ink] };
  const [entry, mate] = draft.steps;
  const copy = copyCanvasItems(draft, [ink.id, mate.id, entry.id, sticky.id])!;
  const result = pasteCanvasItems(newPlaybook(), copy, { x: 350, y: -40 });
  const [a, b] = result.draft.steps;
  const [note, stroke] = result.draft.annotations!;
  expect(new Set(result.ids).size).toBe(4);
  expect(a.links).toEqual(link(b.id));
  expect(b.links).toEqual([]);
  expect(note.x - a.x).toBe(sticky.x - entry.x);
  expect(stroke.y - b.y).toBe(ink.y - mate.y);
  expect((note.x + b.x + stepWidth) / 2).toBe(350);
  const top = b.y + (stepHeight - cardHeight(b)) / 2;
  expect(Math.abs((top + note.y + note.height) / 2 + 40)).toBeLessThanOrEqual(0.5);
  expect(draft.steps[1].links).toEqual(link(draft.steps[2].id));
});

it("expands overlapping Parallel selections only once, including the rest of each branch", () => {
  const { steps } = addStep([], "parallel");
  const copy = copyCanvasItems({ title: "", steps }, steps.map(s => s.id))!;
  const result = pasteCanvasItems(newPlaybook(), copy);
  expect(result.ids).toHaveLength(4);
  expect(checkPlaybookLinks(result.draft.steps)).toHaveLength(1);
});

it("places repeated mixed duplicates below the entire selection, including a tall sticky note", () => {
  const source = newPlaybook(playbookTemplates()[0]);
  const sticky = newAnnotation("sticky", { x: 120, y: -125 });
  const draft = { ...source, annotations: [sticky] };
  const copy = copyCanvasItems(draft, [sticky.id, source.steps[0].id])!;
  const first = pasteCanvasItems(draft, copy);
  const second = pasteCanvasItems(first.draft, copy);
  expect(first.draft.annotations![1].y).toBeGreaterThan(source.steps[0].y + stepHeight);
  expect(second.draft.annotations![2].y).toBeGreaterThan(first.draft.steps[3].y + stepHeight);
});

it("shares immutable attachment data and gives webhook cards a new identity", () => {
  const draft: PlaybookDraft = { title: "Inputs", steps: [
    { kind: "document", fileId: "stored", name: "notes.txt", byteSize: 12, id: "file", x: 0, y: 10, links: [] },
    { kind: "entry", webhook: true, id: "entry", x: 500, y: 10, links: [] },
  ] };
  for (const item of draft.steps) {
    const result = pasteCanvasItems(newPlaybook(), copyCanvasItems(draft, [item.id])!);
    expect(result.ids[0]).not.toBe(item.id);
    expect(result.draft.steps[0]).toMatchObject({ ...item, id: result.ids[0], y: item.y + rowSpacing });
  }
});

it("preserves stroke pressure, text and sticky formatting across independent copies", () => {
  const pen = newDrawing([[12, 16, 0.25], [17, 19, 0.7]], "pen", defaultDrawingTools.pen);
  const notes = [pen, newAnnotation("text", { x: 50, y: 0 }),
    { ...newAnnotation("sticky", { x: -10, y: 20 }), text: "Remember", bold: true, strike: true }];
  const draft = { ...newPlaybook(), annotations: notes };
  for (const item of notes) {
    const copy = copyCanvasItems(draft, [item.id])!;
    const first = pasteCanvasItems(draft, copy);
    const second = pasteCanvasItems(first.draft, copy);
    const clone = second.draft.annotations!.at(-1)!;
    expect(clone).toEqual({ ...item, id: second.ids[0], x: item.x + 48, y: item.y + 48 });
    expect(new Set([item.id, first.ids[0], second.ids[0]]).size).toBe(3);
    if (clone.kind === "drawing") expect(clone.points[0]).not.toBe(pen.points[0]);
  }
});

it("refuses an entire group or annotation before exceeding the draft limits", () => {
  const { steps, id } = addStep([], "parallel");
  const card = copyCanvasItems({ title: "", steps }, [id])!;
  const nearlyFull = Array.from({ length: PLAYBOOK_MAX_STEPS - 1 }, () => addStep([], "mate").steps[0]);
  expect(() => pasteCanvasItems({ title: "", steps: nearlyFull }, card)).toThrow("steps");
  const annotations = Array.from({ length: PLAYBOOK_MAX_ANNOTATIONS }, () => newAnnotation("text", { x: 0, y: 0 }));
  const mixed = copyCanvasItems({ title: "", steps, annotations }, [annotations[0].id, id])!;
  const full = { ...newPlaybook(), annotations };
  expect(() => pasteCanvasItems(full, mixed)).toThrow("annotations");
  expect(full.steps).toHaveLength(0);
});
