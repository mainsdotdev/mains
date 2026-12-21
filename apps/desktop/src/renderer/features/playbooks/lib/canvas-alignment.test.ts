import { expect, it, vi } from "vitest";
import type { PlaybookAnnotation, PlaybookGroup, PlaybookStep } from "@mains/contracts/playbooks";
import { newAnnotation } from "./annotations";
import { selectionAlignment, type Alignment } from "./canvas-alignment";
import type { CanvasPoint } from "./canvas-copy";
import { canvasBounds, groupBounds, itemBounds, type CanvasBounds } from "./canvas-geometry";
import { newPlaybook, playbookTemplates } from "./templates";

type Item = PlaybookStep | PlaybookAnnotation;
const [entry, mate, output] = newPlaybook(playbookTemplates()[0]).steps;
const note = newAnnotation("sticky", { x: 600, y: 450 });
const pen: PlaybookAnnotation = { kind: "drawing", brush: "pen", color: "blue", size: "medium",
  id: "pen", x: 381, y: 224, width: 63, height: 51, points: [[0, 0], [63, 51]] };
const group = { id: "group", name: "News", itemIds: [mate.id, pen.id] };

function selection(nodes: Item[], groups: PlaybookGroup[] = [], ids = nodes.map(node => node.id)) {
  const commit = vi.fn<(moves: Map<string, CanvasPoint>) => void>();
  const alignment = selectionAlignment(new Map(nodes.map(node => [node.id, node])), groups, ids, commit);
  return { alignment, commit, run(action: Alignment) {
    alignment?.run(action);
    const moves = commit.mock.calls[0]?.[0];
    return nodes.map(item => ({ ...item, ...moves?.get(item.id) }));
  } };
}

it.each(["left", "center", "right", "top", "middle", "bottom"] as const)("aligns %s by visual bounds in one edit", action => {
  const nodes = [{ ...entry, x: -120, y: 92 }, { ...mate, y: -40 }, note, pen];
  const anchor = (box: CanvasBounds) => action === "center" ? Math.round((box.left + box.right) / 2)
    : action === "middle" ? Math.round((box.top + box.bottom) / 2) : box[action];
  const fixed = ["left", "center", "right"].includes(action) ? "y" : "x";
  const target = anchor(canvasBounds(nodes));
  const edit = selection(nodes);
  const next = edit.run(action);
  expect(edit.commit).toHaveBeenCalledTimes(1);
  next.forEach((item, i) => {
    expect(anchor(itemBounds(item))).toBe(target);
    expect(item[fixed]).toBe(nodes[i][fixed]);
  });
  const again = selection(next);
  again.run(action);
  expect(again.commit).not.toHaveBeenCalled();
});

it.each(["horizontal", "vertical"] as const)("evens out %s edge gaps in spatial order and pins the ends", action => {
  const first = { ...entry, x: -180, y: -300 };
  const last = { ...output, x: 1501, y: 1225 };
  const [a, b, c, d] = selection([last, note, pen, first]).run(action);
  expect(a).toEqual(last);
  expect(d).toEqual(first);
  const [start, end, fixed] = action === "horizontal" ? ["left", "right", "y"] as const : ["top", "bottom", "x"] as const;
  expect([b[fixed], c[fixed]]).toEqual([note[fixed], pen[fixed]]);
  const boxes = [d, c, b, a].map(itemBounds);
  const gaps = boxes.slice(1).map((box, i) => box[start] - boxes[i][end]);
  expect(Math.min(...gaps)).toBeGreaterThan(0);
  expect(Math.max(...gaps) - Math.min(...gaps)).toBeLessThanOrEqual(1);
});

it("uses the canvas gaps when there is no space between the outer items", () => {
  const nodes = [entry, { ...mate, x: 10, y: 20 }, { ...output, x: 20, y: 40 }];
  expect(selection(nodes).run("horizontal").map(item => item.x)).toEqual([0, 376, 752]);
  expect(selection(nodes).run("vertical").map(item => itemBounds(item).top)).toEqual([0, 196, 410]);
});

it("moves a complete frame as one item, including its title, padding and drawings", () => {
  expect(selection([mate, pen], [group]).alignment).toBeUndefined();
  const two = selection([mate, pen, note], [group]);
  expect(two.alignment?.canDistribute).toBe(false);
  two.run("vertical");
  expect(two.commit).not.toHaveBeenCalled();
  const [a, b, c] = two.run("top");
  expect(groupBounds([a, b]).top).toBe(c.y);
  const [first, card, line, last] = selection([entry, mate, pen, { ...output, x: 1250 }], [group]).run("horizontal");
  const frame = groupBounds([card, line]);
  expect(frame.left - itemBounds(first).right).toBe(last.x - frame.right);
  expect(line.x - card.x).toBe(pen.x - mate.x);
  expect(line.x).not.toBe(pen.x);
});

it("leaves an unselected sibling in place when aligning an individual group member", () => {
  const edit = selection([entry, mate, pen], [group], [entry.id, mate.id]);
  expect(edit.run("left")).toEqual([entry, { ...mate, x: entry.x }, pen]);
});
