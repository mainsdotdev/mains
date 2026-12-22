// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { prepareToolCalls } from "../../lib/group-tool-calls";
import { mapToolCallToEvent, mergeRunEvents, type MappableToolCall } from "../../lib/run-event-mappers";
import { summarizeToolCalls } from "../../lib/tool-group-summary";
import { ToolCallItem } from "./tool-call-item";

vi.mock("../../hooks/use-open-file-in-editor", () => ({ useOpenFileInEditor: () => vi.fn() }));
vi.mock("../../hooks", () => ({ usePluginLogoMap: () => new Map(), renderPluginIcon: () => null, normalizeSlug: (name: string) => name }));

afterEach(cleanup);

function call(id: number, kind: string, toolName: string, input: Record<string, unknown>, output?: unknown): MappableToolCall {
  return { id, providerId: "antigravity", status: "done", toolName, input: JSON.stringify(input),
    metadata: JSON.stringify({ kind, toolCallId: `call-${id}` }), output };
}

it("uses the read and command displays and summarizes commands by their recorded kind", () => {
  const read = call(1, "read", "File src/example.ts", { Path: "src/example.ts", StartLine: 2, EndLine: 3 }, "const answer = 42;");
  const grep = call(2, "execute", "grep -n answer src/example.ts", { CommandLine: "grep -n answer src/example.ts" }, "2:const answer = 42;");
  const events = mergeRunEvents([], [], [read, grep]);
  expect(summarizeToolCalls(prepareToolCalls(events))).toBe("Read a file, ran a command");
  render(<>{events.map(event => <ToolCallItem key={event.id} event={event} isCompact={false} />)}</>);

  fireEvent.click(screen.getByRole("button", { name: /Read.*example\.ts/ }));
  expect(screen.getByText("const answer = 42;")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: /Ran.*grep -n answer/ }));
  expect(screen.getByText("2:const answer = 42;")).toBeTruthy();
});

it("shows each same-file edit and counts all replacements in a batch", () => {
  const path = "src/example.ts";
  const first = call(1, "edit", `File ${path}`, { Path: path, Target: "before", Replacement: "after" });
  const second = call(2, "edit", `File ${path}`, { Path: path, Edits: [
    { Target: "first", Replacement: "next" },
    { Target: "last", Replacement: "end\nmore" },
  ] });
  const events = prepareToolCalls(mergeRunEvents([], [], [first, second]));
  expect(events.map(event => event.id)).toEqual(["tool-1", "tool-2"]);
  render(<>{events.map(event => <ToolCallItem key={event.id} event={event} isCompact={false} />)}</>);
  expect(screen.getByRole("button", { name: /Edited.*example\.ts.*\+1.*-1/ })).toBeTruthy();
  expect(screen.getByRole("button", { name: /Edited.*example\.ts.*\+3.*-2/ })).toBeTruthy();
});

it("shows the written contents without attributing new-file changes to an overwrite", () => {
  const event = mapToolCallToEvent(call(3, "edit", "File src/example.ts", {
    Path: "src/example.ts", Content: "const changed = true;", Overwrite: true,
  }))!;
  render(<ToolCallItem event={event} isCompact={false} />);
  fireEvent.click(screen.getByRole("button", { name: /Wrote.*example\.ts/ }));
  expect(screen.getByText("const changed = true;")).toBeTruthy();
  expect(screen.queryByText("+1")).toBeNull();
});

it("keeps failed edit diagnostics available and leaves other providers or unknown shapes alone", () => {
  const edit = call(4, "edit", "File src/example.ts", { Path: "src/example.ts", Target: "old", Replacement: "new" }, "Target not found");
  const event = mapToolCallToEvent({ ...edit, status: "error" })!;
  render(<ToolCallItem event={event} isCompact={false} />);
  fireEvent.click(screen.getByRole("button", { name: /Edit.*example\.ts/ }));
  expect(screen.getByText("Target not found")).toBeTruthy();
  expect(mapToolCallToEvent({ ...edit, providerId: "opencode" })?.metadata?.toolName).toBe(edit.toolName);
  expect(mapToolCallToEvent(call(5, "edit", "Unknown operation", { Path: "file", Edits: [{}] }))?.metadata?.toolName).toBe("Unknown operation");
});
