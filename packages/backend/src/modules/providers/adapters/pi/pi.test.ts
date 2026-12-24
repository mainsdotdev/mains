import { expect, it, vi } from "vitest";
import { projectPiTurn } from "./pi-events";
import { piTools, toolInput } from "./pi-tools";

it("applies the mode allowlist and denials to both Pi and Mains tools", () => {
  expect(piTools({ allowedTools: [], disallowedTools: [] }).names).toEqual([]);
  const tools = piTools({
    allowedTools: ["Read", "Bash", "Write", "RegisterDeliverable", "RegisterApp"],
    disallowedTools: ["bash", "RegisterDeliverable"],
  });
  expect(tools.names).toEqual(["read", "write"]);
  expect(tools.registry).toEqual([]);
});

// Exercise the same standalone module that Pi loads without requiring a CLI in CI.
async function loadToolHook({ source }: ReturnType<typeof piTools>) {
  const url = "data:text/javascript;base64," + Buffer.from(source).toString("base64");
  const extension = await import(/* @vite-ignore */ url);
  const on = vi.fn();
  extension.default({ on, registerTool: vi.fn() });
  const hook = on.mock.calls.find(([event]) => event === "tool_call")![1];
  const confirm = vi.fn();
  const call = (toolName: string) => hook({ toolName, input: {} }, { ui: { confirm } });
  return { call, confirm };
}

it("defaults to Full Access but still rejects disabled tools", async () => {
  const { call, confirm } = await loadToolHook(piTools());
  for (const name of ["write", "edit", "bash", "read", "RegisterDeliverable"]) {
    expect(await call(name)).toBeUndefined();
  }
  expect(await call("unexpected")).toMatchObject({ block: true });
  expect(confirm).not.toHaveBeenCalled();
  const restricted = await loadToolHook(piTools({ allowedTools: null, disallowedTools: ["Bash"] }));
  expect(await restricted.call("bash")).toMatchObject({ block: true });
  expect(restricted.confirm).not.toHaveBeenCalled();
});

it("requires a positive response for every mutation in Ask and blocks unlisted tools", async () => {
  const { call, confirm } = await loadToolHook(piTools(null, "default"));
  for (const name of ["read", "find", "grep", "ls", "RegisterDeliverable"]) {
    expect(await call(name)).toBeUndefined();
  }
  expect(await call("unexpected")).toMatchObject({ block: true });
  expect(confirm).not.toHaveBeenCalled();
  for (const name of ["write", "edit", "bash"]) {
    confirm.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    expect(await call(name)).toBeUndefined();
    expect(await call(name)).toMatchObject({ block: true });
    expect(await call(name)).toMatchObject({ block: true });
  }
  expect(confirm).toHaveBeenCalledTimes(9);
});

it("shows all replacements in a multi-edit confirmation", () => {
  const edits = [{ oldText: "a", newText: "b" }, { oldText: "c", newText: "d" }];
  expect(toolInput("edit", { path: "x", edits })).toMatchObject({
    path: "x", old_string: "a\n…\nc", new_string: "b\n…\nd",
  });
});

it("waits through retries and settles only after the final model response", async () => {
  const onEvent = vi.fn();
  const project = projectPiTurn("provider/model", onEvent);
  expect(await project({ type: "message_end", message: {
    role: "assistant", stopReason: "error", errorMessage: "temporary", content: [],
  } })).toBeUndefined();
  await project({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "ok" } });
  expect(onEvent).toHaveBeenCalledWith(expect.objectContaining({ ephemeral: true, content: "ok" }));
  expect(await project({ type: "message_end", message: {
    role: "assistant", stopReason: "stop", content: [{ type: "text", text: "ok" }],
  } })).toBeUndefined();
  expect(await project({ type: "agent_settled", aborted: false })).toMatchObject({
    status: "succeeded", usage: { numTurns: 2 },
  });
});

it("does not count canceled or incomplete turns as successful", async () => {
  const project = projectPiTurn("provider/model", vi.fn());
  expect(await project({ type: "agent_settled", aborted: true })).toMatchObject({ status: "canceled" });
  await project({ type: "message_end", message: {
    role: "assistant", stopReason: "toolUse", content: [],
  } });
  expect(await project({ type: "agent_settled", aborted: false })).toMatchObject({ status: "failed" });
  await project({ type: "message_end", message: {
    role: "assistant", stopReason: "error", errorMessage: "unavailable", content: [],
  } });
  expect(await project({ type: "agent_settled", aborted: false })).toMatchObject({
    status: "failed", summary: "unavailable",
  });
});
