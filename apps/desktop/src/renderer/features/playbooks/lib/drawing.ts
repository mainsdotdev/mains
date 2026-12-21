import { nanoid } from "@reduxjs/toolkit";
import { PLAYBOOK_MAX_STROKE_POINTS, type PlaybookDrawing } from "@mains/contracts/playbooks";
import { getStroke } from "perfect-freehand";

export type StrokePoint = PlaybookDrawing["points"][number];
export type StrokeStyle = Pick<PlaybookDrawing, "color" | "size">;
export type DrawingTools = {
  tool: PlaybookDrawing["brush"] | "eraser";
  pen: StrokeStyle;
  highlighter: StrokeStyle;
};

export const defaultDrawingTools: DrawingTools = {
  tool: "pen",
  pen: { size: "medium", color: "default" },
  highlighter: { size: "medium", color: "yellow" },
};

const diameters = {
  pen: { thin: 2, medium: 4, thick: 8 },
  highlighter: { thin: 10, medium: 18, thick: 28 },
};

// Keep long gestures bounded without truncating their tail.
export function appendPoint(points: StrokePoint[], point: StrokePoint, zoom: number) {
  const prev = points.at(-1);
  if (prev && Math.hypot(prev[0] - point[0], prev[1] - point[1]) * zoom < 0.75) return;
  if (points.length >= PLAYBOOK_MAX_STROKE_POINTS) {
    const half = points.filter((_, i) => i % 2 === 0);
    points.splice(0, points.length, ...half);
  }
  points.push(point);
}

export function strokePath(points: StrokePoint[], brush: PlaybookDrawing["brush"], size: PlaybookDrawing["size"]) {
  const outline = getStroke(points, {
    size: diameters[brush][size], thinning: brush === "highlighter" ? 0 : 0.42,
    smoothing: 0.5, streamline: 0.35, simulatePressure: points[0]?.length !== 3, last: true,
  });
  if (!outline.length) return "";
  return "M" + outline.map(([x, y]) => x.toFixed(2) + " " + y.toFixed(2)).join("L") + "Z";
}

export function newDrawing(points: StrokePoint[], brush: PlaybookDrawing["brush"], style: StrokeStyle): PlaybookDrawing {
  const xs = points.map(p => p[0]);
  const ys = points.map(p => p[1]);
  const padding = diameters[brush][style.size] + 2;
  const x = Math.floor(Math.min(...xs)) - padding;
  const y = Math.floor(Math.min(...ys)) - padding;
  return {
    id: nanoid(), kind: "drawing", brush, ...style, x, y,
    width: Math.ceil(Math.max(...xs)) + padding - x,
    height: Math.ceil(Math.max(...ys)) + padding - y,
    points: points.map(([px, py, pressure]) => {
      const dx = Math.round((px - x) * 10) / 10;
      const dy = Math.round((py - y) * 10) / 10;
      return pressure === undefined ? [dx, dy] : [dx, dy, Math.round(pressure * 100) / 100];
    }),
  };
}
