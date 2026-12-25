import { PLAYBOOK_MAX_STROKE_POINTS } from "@mains/contracts/playbooks";
import { expect, it } from "vitest";
import { appendPoint, defaultDrawingTools, newDrawing, strokePath, type StrokePoint } from "./drawing";
import { duplicatePlaybook } from "./templates";

it("keeps stylus pressure and local points when moving or copying a drawing", () => {
  const stroke = newDrawing([[-24.5, 12, 0.45], [-19, -16.2, 0.8]], "pen", defaultDrawingTools.pen);
  expect(stroke.points.map(([x, y, p]) => [x + stroke.x, y + stroke.y, p])).toEqual([
    [-24.5, 12, 0.45], [-19, -16.2, 0.8],
  ]);
  const copy = duplicatePlaybook({ title: "Drawing", steps: [], annotations: [stroke] });
  expect(copy.annotations?.[0]).toEqual({ ...stroke, id: expect.any(String) });
  expect(copy.annotations?.[0].id).not.toBe(stroke.id);
});

it("renders taps and long, zoomed strokes without truncating the final point", () => {
  expect(strokePath([[25, 50]], "highlighter", "thick")).toMatch(/^M.+Z$/);
  const points: StrokePoint[] = [];
  appendPoint(points, [0, 0], 0.5);
  appendPoint(points, [1, 0], 0.5);
  expect(points).toHaveLength(1);
  const end = 3 * PLAYBOOK_MAX_STROKE_POINTS;
  for (let i = 1; i <= end; i++) appendPoint(points, [i, i / 2], 1);
  expect(points.length).toBeLessThanOrEqual(PLAYBOOK_MAX_STROKE_POINTS);
  expect(points[0]).toEqual([0, 0]);
  expect(points.at(-1)).toEqual([end, end / 2]);
  expect(strokePath(points, "pen", "medium")).not.toMatch(/NaN|Infinity/);
});
