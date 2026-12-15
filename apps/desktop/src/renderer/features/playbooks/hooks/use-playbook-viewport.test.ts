// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import type { ReactFlowInstance, Viewport } from "@xyflow/react";
import { afterEach, expect, it, vi } from "vitest";
import type { PlaybookCamera } from "@/lib/redux/slices/playbooksSlice";
import { usePlaybookViewport } from "./use-playbook-viewport";

afterEach(() => vi.unstubAllGlobals());

it("restores pan and zoom once per tab, refitting only when the board or step structure changes", () => {
  let resize!: () => void;
  let frame!: FrameRequestCallback;
  vi.stubGlobal("ResizeObserver", class {
    constructor(callback: () => void) { resize = callback; }
    observe() {}
    disconnect() {}
  });
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => { frame = callback; return 1; });
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  const saved = vi.fn<(view: PlaybookCamera) => void>();
  const board = document.createElement("div");
  let width = 1100;
  Object.defineProperties(board, { clientWidth: { get: () => width }, clientHeight: { value: 720 } });
  const bounds = vi.fn(() => ({ x: 0, y: 0, width: 320, height: 120 }));
  function mount(initial?: PlaybookCamera) {
    let viewport = { x: 0, y: 0, zoom: 1 };
    const instance = {
      getViewport: () => viewport,
      setViewport: (next: Viewport) => { viewport = next; },
      getNodes: () => [{ id: "first" }],
      getNodesBounds: bounds,
    };
    const hook = renderHook(structure => usePlaybookViewport(structure, undefined, initial, saved),
      { initialProps: "first" });
    act(() => {
      hook.result.current.board.current = board;
      hook.result.current.onInit(instance as unknown as ReactFlowInstance);
      frame(0);
    });
    return { ...hook, instance };
  }

  const first = mount();
  const moved = { x: -160, y: 240, zoom: 1.35 };
  first.instance.setViewport(moved);
  expect(saved).not.toHaveBeenCalled();
  first.unmount();
  expect(saved).toHaveBeenCalledOnce();
  const camera = saved.mock.calls[0][0];
  expect(camera.viewport).toEqual(moved);
  bounds.mockClear();
  const restored = mount(camera);
  act(() => { resize(); frame(0); });
  expect(restored.instance.getViewport()).toEqual(moved);
  expect(bounds).not.toHaveBeenCalled();
  width = 850;
  act(() => { resize(); frame(0); });
  expect(bounds).toHaveBeenCalledOnce();
  expect(restored.instance.getViewport()).not.toEqual(moved);
  restored.rerender("first.second");
  act(() => frame(0));
  expect(bounds).toHaveBeenCalledTimes(2);
  restored.unmount();
});
