import { expect, it } from "vitest";
import type { PlaybookAnnotation, PlaybookStep } from "@mains/contracts/playbooks";
import { newAnnotation } from "./annotations";
import { snapMove } from "./canvas-snap";
import { newPlaybook, playbookTemplates } from "./templates";

const view = { left: -400, top: -400, right: 1400, bottom: 800, zoom: 1 };
const [entry, mate, output] = newPlaybook(playbookTemplates()[0]).steps;
const items = (...nodes: (PlaybookStep | PlaybookAnnotation)[]) => new Map(nodes.map(node => [node.id, node]));
const note = { ...newAnnotation("sticky", { x: 112, y: 112 }), id: "note" };

it("centers cards of different heights and spans the whole aligned row", () => {
  const moves = new Map([[entry.id, { x: -60, y: 4 }]]);
  expect(snapMove(items(entry, mate, output), [], moves, view)).toEqual({
    dx: 0, dy: -4, guides: [{ axis: "y", at: 74, start: -60, end: 1048 }],
  });
  expect(moves.get(entry.id)).toEqual({ x: -60, y: 4 });
});

it("uses the nearest visible alignment per axis and draws guides at the final position", () => {
  const moves = new Map([[note.id, { x: 378, y: 303 }]]);
  const lower = { ...entry, x: 700, y: 300 };
  const farther = { ...output, x: 383, y: -350 };
  const hidden = { ...output, id: "hidden", x: 378, y: 900 };
  expect(snapMove(items(note, farther, hidden, lower, mate), [], moves, view)).toEqual({
    dx: -2, dy: -3, guides: [
      { axis: "x", at: 376, start: -9, end: 524 },
      { axis: "y", at: 300, start: 376, end: 996 },
    ],
  });
});

it.each([0.1, 0.5, 1, 1.5])("uses six screen pixels at zoom %s", zoom => {
  const snap = (distance: number) => snapMove(items(note, entry), [],
    new Map([[note.id, { x: -distance / zoom, y: 400 }]]), { ...view, zoom });
  expect(snap(6)?.dx).toBe(6 / zoom);
  expect(snap(7)).toBeUndefined();
});

it("uses the selection's outer edges and includes the title and padding of complete groups", () => {
  const pen: PlaybookAnnotation = { kind: "drawing", brush: "pen", color: "blue", size: "medium",
    id: "pen", x: 360, y: 15, width: 60, height: 50, points: [[0, 0], [60, 50]] };
  const group = { id: "group", name: "News", itemIds: [entry.id, pen.id] };
  const moves = new Map([[entry.id, { x: 605, y: 40 }], [pen.id, { x: 965, y: 55 }]]);
  const nodes = items(entry, pen, output);
  expect(snapMove(nodes, [], moves, view)).toBeUndefined();
  expect(snapMove(nodes, [group], moves, view)).toEqual({
    dx: 3, dy: 4, guides: [
      { axis: "x", at: 1048, start: 0, end: 212 },
      { axis: "y", at: 0, start: 588, end: 1048 },
    ],
  });
  expect(snapMove(items(entry, pen), [group], moves, view)).toBeUndefined();
});

it("can align to another frame but never sticks to a frame being edited from inside", () => {
  const group = { id: "group", name: "Review", itemIds: [entry.id, mate.id] };
  const nodes = items(entry, mate, note);
  const moves = new Map([[note.id, { x: -23, y: 350 }]]);
  expect(snapMove(nodes, [group], moves, view)?.dx).toBe(3);
  expect(snapMove(items(entry, mate), [group], new Map([[entry.id, { x: -23, y: 350 }]]), view)).toBeUndefined();
});
