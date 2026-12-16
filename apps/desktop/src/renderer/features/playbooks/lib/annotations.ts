import { nanoid } from "@reduxjs/toolkit";
import type { PlaybookAnnotation } from "@mains/contracts/playbooks";

export const annotationTools = {
  text: { label: "Text", placeholder: "Add text", color: "default", width: 240, height: 44, offset: { x: 8, y: 20 } },
  sticky: { label: "Sticky Note", placeholder: "Type anything", color: "yellow", width: 224, height: 224, offset: { x: 112, y: 112 } },
} as const;

export function newAnnotation(kind: PlaybookAnnotation["kind"], point: { x: number; y: number }): PlaybookAnnotation {
  const { offset, color, width, height } = annotationTools[kind];
  return {
    id: nanoid(), kind, color, width, height, text: "", size: "medium", bold: false, strike: false,
    x: Math.round(point.x - offset.x), y: Math.round(point.y - offset.y),
  };
}
