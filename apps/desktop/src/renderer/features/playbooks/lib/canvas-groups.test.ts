import { expect, it } from "vitest";
import { expandSelection, indexGroups, moveGroupMembers } from "./canvas-groups";

const group = { id: "frame", name: "Sources", itemIds: ["task", "note"] };
const index = indexGroups([group]);
const nodes = [
  { id: "frame", position: { x: -20, y: -44 } },
  { id: "task", position: { x: 0, y: 0 } },
  { id: "note", position: { x: 320, y: 25 } },
  { id: "other", position: { x: 410, y: 50 } },
];

it("expands a partial box selection without duplicating members or selecting the frame", () => {
  expect(expandSelection(index, ["note", "other"])).toEqual(["task", "note", "other"]);
  expect(expandSelection(index, ["frame", "task", "note"])).toEqual(group.itemIds);
});

it.each(["frame", "task", "note"])("translates members by the same delta when dragged from %s", id => {
  const { position } = nodes.find(node => node.id === id)!;
  const moves = new Map([[id, { x: position.x - 60, y: position.y + 40 }]]);
  moveGroupMembers(moves, index, nodes, []);
  expect(moves.get("task")).toEqual({ x: -60, y: 40 });
  expect(moves.get("note")).toEqual({ x: 260, y: 65 });
  expect(moves.has("other")).toBe(false);
});

it("keeps an individually selected member movable inside the frame", () => {
  const moves = new Map([["note", { x: 100, y: 120 }]]);
  moveGroupMembers(moves, index, nodes, ["note"]);
  expect([...moves.keys()]).toEqual(["note"]);
});
