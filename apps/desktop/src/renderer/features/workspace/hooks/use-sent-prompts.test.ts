// @vitest-environment jsdom
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { useSentPrompts } from "./use-sent-prompts";
import type { RunEvent } from "../types";

afterEach(cleanup);

const event = (id: string, content: string, metadata: Record<string, unknown> = {}): RunEvent =>
  ({ id, type: "artifact", content, timestamp: new Date(0), metadata: { kind: "user-prompt", source: "user", ...metadata } });
const reply = (content: string) => event("reply", content, { kind: "report", source: "agent_message" });

function renderPrompts(events: RunEvent[], runId: string | null = "run-1") {
  const view = renderHook((props: { events: RunEvent[]; runId: string | null; historical: boolean }) =>
    useSentPrompts(props.events, props.runId, props.historical), { initialProps: { events, runId, historical: false } });
  return {
    prompts: () => view.result.current,
    texts: () => view.result.current.map(({ text }) => text),
    show: (next: RunEvent[], id: string | null = runId, historical = false) => view.rerender({ events: next, runId: id, historical }),
  };
}

it("keeps one list while a reply streams and when the stored prompt arrives", () => {
  const view = renderPrompts([event("pending-prompt:c1", "Fix it", { clientPromptId: "c1" })]);
  const first = view.prompts();
  view.show([event("pending-prompt:c1", "Fix it", { clientPromptId: "c1" }), reply("Look")]);
  view.show([event("artifact-1", "Fix it", { clientPromptId: "c1" }), reply("Looking")]);
  expect(view.prompts()).toBe(first);
  view.show([event("artifact-1", "Fix it", { clientPromptId: "c1" }), event("artifact-2", "Thanks")]);
  expect(view.texts()).toEqual(["Fix it", "Thanks"]);
});

it("keeps the newest prompts while an older part of the chat is on screen", () => {
  const view = renderPrompts([event("8", "Eighth"), event("9", "Ninth")]);
  view.show([event("1", "First")], "run-1", true);
  expect(view.texts()).toEqual(["Eighth", "Ninth"]);
  view.show([event("8", "Eighth"), event("9", "Ninth"), event("10", "Tenth")]);
  expect(view.texts()).toEqual(["Eighth", "Ninth", "Tenth"]);
});

it("never carries prompts into another or a new chat", () => {
  const view = renderPrompts([event("1", "First chat")]);
  view.show([event("5", "Old part")], "run-2", true);
  expect(view.texts()).toEqual([]);
  view.show([event("6", "Second chat")], "run-2");
  expect(view.texts()).toEqual(["Second chat"]);
  view.show([event("6", "Second chat")], null);
  expect(view.texts()).toEqual([]);
});
