// @vitest-environment jsdom
import { StrictMode, useState, type ReactNode } from "react";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { DictationEvent } from "../../../../shared/dictation";

const mock = vi.hoisted(() => ({
  start: vi.fn(), stop: vi.fn(), cancel: vi.fn(), toast: vi.fn(), toastError: vi.fn(), listeners: new Set<(event: unknown) => void>(),
}));
vi.mock("@/lib/platform", () => ({ capabilities: { dictation: true } }));
vi.mock("react-redux", () => ({ useStore: () => ({ getState: () => ({ appSettings: { dictationLanguage: "tr-TR" } }) }) }));
vi.mock("@/components/ui", () => ({ toast: Object.assign(mock.toast, { error: mock.toastError }) }));

import { useComposerDictation } from "./use-composer-dictation";

const Wrapper = ({ children }: { children: ReactNode }) => <StrictMode>{children}</StrictMode>;
type Body = DictationEvent extends infer E ? E extends { id: string } ? Omit<E, "id"> : never : never;
const lastId = () => mock.start.mock.calls.at(-1)![0].id as string;
const emit = (event: Body, id = lastId()) => act(() => { for (const listen of [...mock.listeners]) listen({ id, ...event }); });

function setup(initial = "", split: { before: string; after: string } | null = null) {
  const onSubmit = vi.fn();
  const editor = { current: { splitAtSelection: () => split, focus: vi.fn() } as never };
  const view = renderHook(({ draftKey, enabled }) => {
    const [goal, setGoal] = useState(initial);
    const dictation = useComposerDictation({
      goal, onGoalChange: setGoal, onSubmit: () => onSubmit(goal), editor, draftKey, enabled,
    });
    return { goal, setGoal, dictation };
  }, { wrapper: Wrapper, initialProps: { draftKey: "chat-1", enabled: true } });
  const toggle = () => act(() => { view.result.current.dictation.toggle(); });
  return { ...view, onSubmit, toggle, phase: () => view.result.current.dictation.phase, goal: () => view.result.current.goal };
}

beforeEach(() => {
  for (const call of [mock.start, mock.stop, mock.cancel]) call.mockResolvedValue({ success: true });
  vi.stubGlobal("api", { dictation: {
    start: mock.start, stop: mock.stop, cancel: mock.cancel,
    onEvent: (listener: (event: unknown) => void) => { mock.listeners.add(listener); return () => mock.listeners.delete(listener); },
  } });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.clearAllMocks(); expect(mock.listeners.size).toBe(0); });

it("writes live speech at the caret and settles on the final text", () => {
  const h = setup("Fix now", { before: "Fix ", after: " now" });
  expect(mock.start).not.toHaveBeenCalled();
  h.toggle();
  expect(mock.start).toHaveBeenCalledExactlyOnceWith({ id: expect.any(String), language: "tr-TR" });
  expect(h.phase()).toBe("preparing");
  emit({ type: "listening" }); expect(h.phase()).toBe("listening");
  emit({ type: "transcript", text: "the" }); emit({ type: "transcript", text: "the tests" });
  expect(h.goal()).toBe("Fix the tests now");
  h.toggle(); expect(h.phase()).toBe("finishing"); expect(mock.stop).toHaveBeenCalledOnce();
  emit({ type: "done", text: "the test" });
  expect(h.goal()).toBe("Fix the test now"); expect(h.phase()).toBe("idle"); expect(h.onSubmit).not.toHaveBeenCalled();
});

it("announces a language download once and follows its progress", () => {
  const h = setup(); h.toggle();
  for (const progress of [0, 0.25, 0.9]) {
    emit({ type: "downloading", language: "tr-TR", progress });
    expect(h.phase()).toBe("downloading"); expect(h.result.current.dictation.progress).toBe(progress);
  }
  expect(mock.toast).toHaveBeenCalledExactlyOnceWith("Downloading Turkish (Türkiye) for dictation…");
  h.toggle(); emit({ type: "downloading", language: "tr-TR", progress: 0.95 }); expect(h.phase()).toBe("finishing");
  emit({ type: "done", text: "" }); expect(h.phase()).toBe("idle");
});

it("survives a transcript that returns to an earlier wording", () => {
  const h = setup(); h.toggle(); emit({ type: "listening" });
  for (const text of ["two", "to", "two", "two tests"]) emit({ type: "transcript", text });
  expect(h.goal()).toBe("two tests"); expect(mock.cancel).not.toHaveBeenCalled();
});

it("sends only after the final words are in the draft", () => {
  const h = setup(); h.toggle(); emit({ type: "listening" }); emit({ type: "transcript", text: "run test" });
  act(() => { h.result.current.dictation.submit(); });
  expect(h.onSubmit).not.toHaveBeenCalled();
  emit({ type: "done", text: "Run the tests." });
  expect(h.onSubmit).toHaveBeenCalledExactlyOnceWith("Run the tests.");
});

it("does not send an empty draft or a failed dictation", () => {
  const h = setup();
  h.toggle(); emit({ type: "listening" }); act(() => { h.result.current.dictation.submit(); }); emit({ type: "done", text: "" });
  h.toggle(); emit({ type: "listening" }); emit({ type: "transcript", text: "half" });
  act(() => { h.result.current.dictation.submit(); }); emit({ type: "error", message: "Microphone lost" });
  expect(h.onSubmit).not.toHaveBeenCalled(); expect(h.goal()).toBe("half");
  expect(mock.toastError).toHaveBeenCalledExactlyOnceWith("Microphone lost");
});

it("lets the user's own edit win over late speech", () => {
  const h = setup(); h.toggle(); emit({ type: "listening" }); emit({ type: "transcript", text: "hello" });
  const id = lastId();
  act(() => { h.result.current.setGoal("hello!"); });
  expect(mock.cancel).toHaveBeenCalledExactlyOnceWith(id); expect(h.phase()).toBe("idle");
  emit({ type: "transcript", text: "hello world" }, id);
  expect(h.goal()).toBe("hello!");
});

it.each([
  ["another chat opens", { draftKey: "chat-2", enabled: true }],
  ["the composer is covered", { draftKey: "chat-1", enabled: false }],
])("closes the microphone when %s, even before any speech", (_label, props) => {
  const h = setup(); h.toggle(); emit({ type: "listening" }); const id = lastId();
  h.rerender(props);
  expect(mock.cancel).toHaveBeenCalledExactlyOnceWith(id);
  emit({ type: "transcript", text: "wrong chat" }, id); expect(h.goal()).toBe("");
});

it("closes the microphone on unmount and gives it to one composer at a time", () => {
  const first = setup(), second = setup();
  first.toggle(); expect(second.result.current.dictation.busy).toBe(true);
  second.toggle(); expect(mock.start).toHaveBeenCalledOnce();
  first.unmount(); expect(mock.cancel).toHaveBeenCalledOnce();
  expect(second.result.current.dictation.busy).toBe(false);
  second.toggle(); expect(mock.start).toHaveBeenCalledTimes(2);
});

it("shows why dictation could not start and allows a retry", async () => {
  const h = setup(); mock.start.mockResolvedValueOnce({ success: false, error: "Allow the microphone" });
  h.toggle(); await act(async () => {});
  expect(mock.toastError).toHaveBeenCalledExactlyOnceWith("Allow the microphone"); expect(h.phase()).toBe("idle");
  h.toggle(); expect(mock.start).toHaveBeenCalledTimes(2);
});
