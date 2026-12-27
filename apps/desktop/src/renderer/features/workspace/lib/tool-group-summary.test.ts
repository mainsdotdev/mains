import { describe, it, expect } from "vitest";
import { summarizeToolCalls } from "./tool-group-summary";
import type { RunEvent } from "../types";

function call(id: string, content: string): RunEvent {
  return {
    id,
    type: "tool_call",
    content,
    timestamp: new Date(0),
    metadata: { toolName: content.split(":")[0] },
  };
}

describe("summarizeToolCalls", () => {
  it("never counts a question-skipped write as a changed file", () => {
    const skipped = { ...call("skip", "Write: {}"), metadata: { skippedAfterQuestion: true } };
    expect(summarizeToolCalls([skipped])).toBe("Skipped an action after a question");
    expect(summarizeToolCalls([skipped, skipped])).toBe("Skipped actions after a question");
  });

  it("uses Mate labels for assistant tools across providers", () => {
    for (const prefix of ["", "mcp__mains__"]) {
      expect(summarizeToolCalls([call("list", `${prefix}ListAssistants: {}`)])).toBe("Listed mates");
      expect(summarizeToolCalls([
        call("list", `${prefix}ListAssistantTasks: {}`),
        call("read", `${prefix}ReadAssistantTask: {}`),
      ])).toBe("Listed mate assignments, read mate assignment");
    }
  });

  it("names Atlas page actions consistently across providers", () => {
    for (const prefix of ["", "mcp__mains__"]) {
      expect(summarizeToolCalls([
        call("r", `${prefix}AtlasReadPage: {}`),
        call("u", `${prefix}AtlasUpdatePage: {}`),
      ])).toBe("Updated an Atlas page, read an Atlas page");
    }
  });

  it("does not describe a failed Atlas update as saved", () => {
    const failed = call("u", "mcp__mains__AtlasUpdatePage: {}");
    failed.metadata = { ...failed.metadata, status: "error" };
    expect(summarizeToolCalls([failed])).toBe("Tried to update an Atlas page");
  });

  it("honors MCP error results even when the tool lifecycle completed", () => {
    const failed = call("u", "mcp__mains__AtlasUpdatePage: {}");
    failed.metadata = { ...failed.metadata, status: "done", output: JSON.stringify({ isError: true,
      content: [{ type: "text", text: "Page changed elsewhere" }] }) };
    expect(summarizeToolCalls([failed])).toBe("Tried to update an Atlas page");
  });

  it("groups repeated waits for the same workspace setup", () => {
    expect(summarizeToolCalls([call("a", "WaitForWorkspaceSetup: {}"), call("b", "mcp__mains__WaitForWorkspaceSetup: {}")]))
      .toBe("Waited for workspace setup");
  });

  it("separates chats from files and from chats that could not be read", () => {
    const refused = call("c", "mcp__mains__ReadChat: {}");
    refused.metadata = { ...refused.metadata, status: "error" };
    expect(summarizeToolCalls([call("a", "ReadChat: {}"), call("b", "mcp__mains__ReadChat: {}"), call("r", "Read: {}"), refused]))
      .toBe("Read chats, read a file, tried to read a chat");
  });

  it("counts registered files and keeps rejected ones apart", () => {
    const rejected = call("z", "RegisterDeliverable: {}");
    rejected.metadata = { ...rejected.metadata, status: "error" };
    expect(summarizeToolCalls([
      call("a", "RegisterDeliverable: {}"),
      call("b", "mcp__mains__RegisterDeliverable: {}"),
      rejected,
    ])).toBe("Registered 2 files, tried to register a file");
  });

  it("counts inspected images in both image-only and mixed groups", () => {
    const first = { ...call("v1", "ImageView: {}"), metadata: { codexItemType: "imageView" } };
    const second = { ...call("v2", "ImageView: {}"), metadata: { codexItemType: "imageView" } };
    expect(summarizeToolCalls([first, second])).toBe("Viewed 2 images");
    expect(summarizeToolCalls([call("b", "Bash: {}"), first, call("e", "Edit: {}"), second]))
      .toBe("Edited a file, viewed 2 images, ran a command");
  });

  it("counts each kind of work once, in sentence form", () => {
    expect(
      summarizeToolCalls([
        call("t1", "Edit: {}"),
        call("t2", "Bash: {}"),
        call("t3", "Bash: {}"),
      ]),
    ).toBe("Edited a file, ran commands");
  });

  // Ordering by rank, not by arrival: a group that streams Bash in last must
  // not reshuffle the clauses in front of it on every new call.
  it("orders clauses by rank rather than by when the call happened", () => {
    const order = summarizeToolCalls([
      call("t1", "Bash: {}"),
      call("t2", "Read: {}"),
      call("t3", "Edit: {}"),
    ]);
    const reverse = summarizeToolCalls([
      call("t1", "Edit: {}"),
      call("t2", "Read: {}"),
      call("t3", "Bash: {}"),
    ]);

    expect(order).toBe("Edited a file, read a file, ran a command");
    expect(reverse).toBe(order);
  });

  // The same tool returning later is the same work, not a new clause.
  it("merges a kind of work that appears more than once", () => {
    expect(
      summarizeToolCalls([
        call("t1", "Bash: {}"),
        call("t2", "Edit: {}"),
        call("t3", "Bash: {}"),
      ]),
    ).toBe("Edited a file, ran commands");
  });

  it("names the integrations once instead of per call", () => {
    expect(
      summarizeToolCalls([
        call("t1", "mcp__cua_repl__js: {}"),
        call("t2", "mcp__cua_repl__js: {}"),
        call("t3", "Bash: {}"),
      ]),
    ).toBe("Used the Computer use integration, ran a command");
  });

  it("lists several integrations in one clause", () => {
    const summary = summarizeToolCalls([
      call("t1", "mcp__cua_repl__js: {}"),
      call("t2", "mcp__linear__list_issues: {}"),
    ]);

    expect(summary).toBe("Used the Computer use and Linear integrations");
  });

  it("limits the summary to three kinds of work", () => {
    expect(
      summarizeToolCalls([
        call("t1", "Edit: {}"),
        call("t2", "Read: {}"),
        call("t3", "Glob: {}"),
        call("t4", "WebSearch: {}"),
        call("t5", "Bash: {}"),
      ]),
    ).toBe("Edited a file, read a file, looked for files");
  });

  // An unregistered tool must still reach the header — duller, never missing.
  it("falls back to the tool's own label", () => {
    expect(summarizeToolCalls([call("t1", "Frobnicate: {}")])).toBe(
      "Used Frobnicate",
    );
  });

  it("returns an empty string for no calls", () => {
    expect(summarizeToolCalls([])).toBe("");
  });
});
