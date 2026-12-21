import { expect, it } from "vitest";
import { canvasLocks, toggleLocks } from "./canvas-locks";
import { addStep } from "./steps";
import { newPlaybook, playbookTemplates } from "./templates";

it("locks the remainder of a mixed selection and unlocks just those items", () => {
  const locked = new Set(["note", "pen"]);
  const next = toggleLocks(locked, ["note", "entry"]);
  expect(next).toEqual(["note", "pen", "entry"]);
  expect(toggleLocks(new Set(next), ["entry", "note"])).toEqual(["pen"]);
  expect(locked).toEqual(new Set(["note", "pen"]));
});

it("protects a locked Parallel or Merge against indirect deletion without pinning its partner", () => {
  const { steps } = addStep([], "parallel");
  const pair = [steps[0].id, steps[3].id];
  for (const id of pair) {
    const locks = canvasLocks(steps, [id]);
    expect(locks.locked).toEqual(new Set([id]));
    expect(locks.protectedIds).toEqual(new Set(pair));
  }
});

it("inserts a connected card without pushing a locked downstream card out of the way", () => {
  const { steps } = newPlaybook(playbookTemplates()[0]);
  const [entry, mate, output] = steps;
  const added = addStep(steps, "mate", entry.id, "next", new Set([mate.id]));
  expect(added.steps[1]).toEqual(mate);
  expect(added.steps[3].links[0].to).toBe(mate.id);
  expect(added.steps[3].y).not.toBe(mate.y);
  expect(added.steps[2].x).toBeGreaterThan(output.x);
});
