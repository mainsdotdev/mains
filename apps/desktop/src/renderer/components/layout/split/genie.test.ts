// @vitest-environment jsdom
import { expect, it } from "vitest";
import { genieLine } from "./genie";

const pane = new DOMRect(50, 51, 450, 740);
const tile = new DOMRect(1060, 14, 64, 28);

it("lands on the measured tile and returns to the full pane at the opposite endpoint", () => {
  for (const row of [0, 0.5, 1]) {
    for (const [time, rect] of [pane, tile].entries()) {
      expect(genieLine(pane, tile, row, time)).toEqual({
        left: rect.left, width: rect.width, y: rect.top + row * rect.height,
      });
    }
  }
});

it("pulls the top in before the bottom without folding the picture over itself", () => {
  const top = genieLine(pane, tile, 0, 0.5);
  const bottom = genieLine(pane, tile, 1, 0.5);
  expect(top.width).toBeLessThan(bottom.width / 4);
  expect(top.left).toBeGreaterThan(bottom.left);
  for (let t = 0; t <= 100; t++) {
    let previous = -Infinity;
    for (let row = 0; row <= 100; row++) {
      const { y } = genieLine(pane, tile, row / 100, t / 100);
      if (y <= previous) throw new Error(`Overlapping strip at row ${row} and time ${t}`);
      previous = y;
    }
  }
});
