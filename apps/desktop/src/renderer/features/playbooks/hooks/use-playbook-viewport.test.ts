// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import type { ReactFlowInstance, Viewport } from "@xyflow/react";
import { afterEach, expect, it, vi } from "vitest";
import type { PlaybookCamera } from "@/lib/redux/slices/playbooksSlice";
import { usePlaybookViewport, type CanvasAddition } from "./use-playbook-viewport";

afterEach(() => vi.unstubAllGlobals());

it("fits wide flows clear of a pinned rail without adding a second gutter in a split pane", () => {
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  const board = document.createElement("div");
  Object.defineProperties(board, { clientWidth: { value: 800 }, clientHeight: { value: 600 } });
  const rail = document.createElement("nav");
  rail.dataset.pinnedNavRail = "";
  vi.spyOn(rail, "getBoundingClientRect").mockReturnValue(new DOMRect(5, 100, 48, 400));
  const position = vi.spyOn(board, "getBoundingClientRect").mockReturnValue(new DOMRect(5, 50, 800, 600));
  const instance = {
    getNodes: () => [{ id: "entry" }],
    getNodesBounds: () => ({ x: 0, y: 0, width: 1000, height: 100 }),
    getViewport: () => ({ x: 0, y: 0, zoom: 1 }),
    setViewport: vi.fn(),
  };
  const hook = renderHook(() => usePlaybookViewport("entry"));
  document.body.append(rail);
  try {
    hook.result.current.board.current = board;
    hook.result.current.onInit(instance as unknown as ReactFlowInstance);
    expect(instance.setViewport).toHaveBeenLastCalledWith(expect.objectContaining({ x: 68 }));
    position.mockReturnValue(new DOMRect(56, 50, 800, 600));
    hook.result.current.fit();
    expect(instance.setViewport).toHaveBeenLastCalledWith(expect.objectContaining({ x: 20 }));
  } finally {
    rail.remove();
    hook.unmount();
  }
});

it("centers a toolbar addition once, keeping the current zoom unless the new group needs more room", () => {
  let frame!: FrameRequestCallback;
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("requestAnimationFrame", (next: FrameRequestCallback) => { frame = next; return 1; });
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  const board = document.createElement("div");
  Object.defineProperties(board, { clientWidth: { value: 800 }, clientHeight: { value: 600 } });
  let view = { x: 0, y: 0, zoom: 1 };
  const bounds = vi.fn(() => ({ x: 900, y: 500, width: 200, height: 100 }));
  const instance = {
    getViewport: () => view,
    setViewport: vi.fn((next: Viewport) => { view = next; }),
    getNodes: () => [{ id: "old" }],
    getNode: (id: string) => ({ id }),
    getNodesBounds: bounds,
  };
  const initialProps: { structure: string; added?: CanvasAddition; selected?: string } = { structure: "old" };
  const hook = renderHook(({ structure, added, selected }) =>
    usePlaybookViewport(structure, selected, undefined, undefined, added), { initialProps });
  act(() => {
    hook.result.current.board.current = board;
    hook.result.current.onInit(instance as unknown as ReactFlowInstance);
    frame(0);
  });
  view = { x: -280, y: 20, zoom: 1.2 };
  hook.rerender({ structure: "old.new", added: { ids: ["new"] } });
  act(() => frame(0));
  expect(bounds).toHaveBeenLastCalledWith(["new"]);
  expect(view).toEqual({ x: -800, y: -360, zoom: 1.2 });

  const added = { ids: ["parallel", "left", "right", "merge"] };
  const structure = ["old", "new", ...added.ids].join(".");
  bounds.mockReturnValue({ x: 0, y: 0, width: 1000, height: 400 });
  instance.setViewport.mockClear();
  hook.rerender({ structure, added, selected: "parallel" });
  act(() => frame(0));
  expect(instance.setViewport).toHaveBeenCalledOnce();
  expect(bounds).toHaveBeenLastCalledWith(added.ids);
  expect(view).toEqual({ x: 20, y: 148, zoom: 0.76 });
  hook.rerender({ structure, added });
  act(() => frame(0));
  expect(instance.setViewport).toHaveBeenCalledOnce();
  const pasted = document.createElement("div");
  pasted.className = "react-flow__node selected";
  pasted.dataset.id = "pasted";
  board.append(pasted);
  const focus = vi.spyOn(pasted, "focus");
  hook.rerender({ structure: structure + ".pasted", added: { ids: ["pasted"], atPointer: true }, selected: "pasted" });
  act(() => frame(0));
  expect(focus).toHaveBeenCalledWith({ preventScroll: true });
  expect(instance.setViewport).toHaveBeenCalledOnce();
  hook.unmount();
});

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
