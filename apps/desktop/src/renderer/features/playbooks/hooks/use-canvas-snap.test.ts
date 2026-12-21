// @vitest-environment jsdom
import { act, fireEvent, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { newPlaybook, playbookTemplates } from "../lib/templates";
import { useCanvasSnap } from "./use-canvas-snap";

it("temporarily releases the whole selection with Alt and keeps nudges free after dragging", () => {
  const { steps } = newPlaybook(playbookTemplates()[0]);
  const [entry, mate, output] = steps;
  const items = new Map(steps.map(step => [step.id, step]));
  const view = () => ({ left: -400, top: -400, right: 1400, bottom: 800, zoom: 1 });
  const commit = vi.fn();
  const { result, unmount } = renderHook(() => useCanvasSnap(true, items, [], view, commit));
  const raw = new Map([
    [entry.id, { x: output.x - mate.x + 4, y: -250 }],
    [mate.id, { x: output.x + 4, y: -250 }],
  ]);
  const aligned = new Map([
    [entry.id, { x: output.x - mate.x, y: -250 }],
    [mate.id, { x: output.x, y: -250 }],
  ]);
  act(() => {
    result.current.start(false);
    result.current.move(raw);
  });
  expect(commit).toHaveBeenLastCalledWith(aligned);
  expect(result.current.guides).toHaveLength(1);
  fireEvent.keyDown(window, { key: "Alt", altKey: true });
  expect(commit).toHaveBeenLastCalledWith(raw);
  expect(result.current.guides).toBeUndefined();
  fireEvent.keyUp(window, { key: "Alt" });
  expect(commit).toHaveBeenLastCalledWith(aligned);
  act(() => result.current.stop());
  expect(result.current.guides).toBeUndefined();
  act(() => result.current.move(raw));
  expect(commit).toHaveBeenLastCalledWith(raw);
  unmount();
});
