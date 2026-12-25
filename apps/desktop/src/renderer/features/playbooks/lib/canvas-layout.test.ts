import { expect, it } from "vitest";
import { samePlaybookAutomation, type PlaybookDraft } from "@mains/contracts/playbooks";
import { newAnnotation } from "./annotations";
import { groupBounds, itemBounds } from "./canvas-geometry";
import { arrangeCanvas } from "./canvas-layout";
import { defaultDrawingTools, newDrawing } from "./drawing";
import { addStep, rowSpacing, stepHeight } from "./steps";
import { newPlaybook, playbookTemplates } from "./templates";

function expectLayout(before: PlaybookDraft, after: PlaybookDraft) {
  const items = (draft: PlaybookDraft) => [...draft.steps, ...(draft.annotations ?? [])];
  const members = new Set(before.groups?.flatMap(group => group.itemIds));
  const rects = items(after).filter(item => !members.has(item.id)).map(itemBounds);
  for (const group of before.groups ?? []) {
    const grouped = (draft: PlaybookDraft) => items(draft).filter(item => group.itemIds.includes(item.id));
    const groupBefore = grouped(before);
    const groupAfter = grouped(after);
    const dx = groupAfter[0].x - groupBefore[0].x;
    const dy = groupAfter[0].y - groupBefore[0].y;
    expect(groupAfter).toEqual(groupBefore.map(item => ({ ...item, x: item.x + dx, y: item.y + dy })));
    rects.push(groupBounds(groupAfter));
  }
  for (const [i, a] of rects.entries()) {
    for (const b of rects.slice(i + 1)) {
      expect(a.right < b.left || b.right < a.left || a.bottom < b.top || b.bottom < a.top).toBe(true);
    }
  }
  expect(after.groups).toEqual(before.groups);
  expect(after.steps.map(s => [s.id, s.links])).toEqual(before.steps.map(s => [s.id, s.links]));
  expect(samePlaybookAutomation(before, after)).toBe(true);
  expect(arrangeCanvas(after)).toEqual(after);
}

it("moves a hand-placed group as one frame and lines up both external connections", () => {
  const [entry, mate, review, output] = newPlaybook(playbookTemplates()[1]).steps;
  const note = newAnnotation("sticky", { x: -230, y: -150 });
  const ink = newDrawing([[420, 60, 0.2], [540, 130, 0.7]], "pen", defaultDrawingTools.pen);
  const draft = {
    title: "Review", steps: [output, { ...review, x: 75, y: 340 }, entry, { ...mate, x: -250, y: 30 }],
    annotations: [note, ink],
    groups: [{ id: "team", name: "Team", itemIds: [ink.id, review.id, note.id, mate.id] }],
  };
  const next = arrangeCanvas(draft);
  const [end, last, start, first] = next.steps;
  const frame = groupBounds([first, last, ...next.annotations!]);
  expect(itemBounds(start).right).toBeLessThan(frame.left);
  expect(end.x).toBeGreaterThan(frame.right);
  expect(first.y).toBe(start.y);
  expect(last.y).toBe(end.y);
  expect(next.annotations![0].x).not.toBe(note.x);
  expectLayout(draft, next);
});

it("reserves locked cards and their frames first, and routes successors from their actual position", () => {
  const source = newPlaybook(playbookTemplates()[0]);
  const [entry, mate, output] = source.steps;
  const note = newAnnotation("sticky", { x: 410, y: 105 });
  const group = { id: "frame", name: "News", itemIds: [mate.id, note.id] };
  const draft = { ...source, steps: [entry, { ...mate, x: 5, y: 26 }, output], annotations: [note],
    groups: [group], lockedIds: group.itemIds };
  const next = arrangeCanvas(draft);
  expect(next.steps[1]).toEqual(draft.steps[1]);
  expect(next.annotations).toEqual([note]);
  expect(next.steps[2].x).toBeGreaterThan(groupBounds([draft.steps[1], note]).right);
  expect(next.steps[2].y).toBe(26);
  expectLayout(draft, next);
  const single = { ...source, steps: [{ ...entry, x: 234, y: 112 }, mate, output], lockedIds: [entry.id] };
  const placed = arrangeCanvas(single);
  expect(placed.steps[0]).toEqual(single.steps[0]);
  expectLayout(single, placed);
});

it("keeps loose artwork and annotation-only frames fixed, including the space between notes", () => {
  const source = newPlaybook(playbookTemplates()[0]);
  const a = newAnnotation("text", { x: -360, y: 20 });
  const b = newAnnotation("sticky", { x: 1100, y: 112 });
  const ink = newDrawing([[0, 410], [300, 500]], "pen", defaultDrawingTools.pen);
  const draft = { ...source, annotations: [a, b, ink], groups: [{ id: "notes", name: "Notes", itemIds: [a.id, b.id] }] };
  const next = arrangeCanvas(draft);
  expect(next.annotations).toEqual(draft.annotations);
  expect(next.steps[0].y).toBeGreaterThan(ink.y + ink.height);
  expectLayout(draft, next);
});

it("leaves a standalone note in place and puts the flow clear of it", () => {
  const note = newAnnotation("sticky", { x: 140, y: 70 });
  const draft = { ...newPlaybook(playbookTemplates()[0]), annotations: [note] };
  const next = arrangeCanvas(draft);
  expect(next.annotations).toEqual([note]);
  expect(next.steps[0].y).toBeGreaterThan(note.y + note.height);
  expectLayout(draft, next);
});

it("separates parallel frames of different sizes before the shared Merge", () => {
  const { steps } = addStep([], "parallel");
  const [fork, top, bottom, merge] = steps;
  const sticky = newAnnotation("sticky", { x: 900, y: 320 });
  const text = newAnnotation("text", { x: 210, y: 130 });
  const draft = { title: "News", steps, annotations: [sticky, text], groups: [
    { id: "top", name: "Tech", itemIds: [top.id, sticky.id] },
    { id: "bottom", name: "AI", itemIds: [bottom.id, text.id] },
  ] };
  const next = arrangeCanvas(draft);
  const [start, first, second, end] = next.steps;
  const upper = groupBounds([first, next.annotations![0]]);
  const lower = groupBounds([second, next.annotations![1]]);
  expect(start.id).toBe(fork.id);
  expect(end.id).toBe(merge.id);
  expect(Math.min(upper.left, lower.left)).toBeGreaterThan(itemBounds(start).right);
  expect(lower.top).toBeGreaterThan(upper.bottom);
  expect(lower.top - upper.bottom).toBeLessThanOrEqual(rowSpacing - stepHeight);
  expect(end.x).toBeGreaterThan(Math.max(upper.right, lower.right));
  expectLayout(draft, next);
});

it("handles a path leaving and re-entering the same group without creating an execution cycle", () => {
  const source = newPlaybook(playbookTemplates()[0]);
  const [first, , last] = source.steps;
  const draft = { ...source, groups: [{ id: "ends", name: "Ends", itemIds: [last.id, first.id] }] };
  expectLayout(draft, arrangeCanvas(draft));
});
