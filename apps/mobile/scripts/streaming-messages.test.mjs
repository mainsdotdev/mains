import assert from "node:assert/strict";
import test, { afterEach, beforeEach } from "node:test";
import React from "react";
import { act, create } from "react-test-renderer";
import * as streams from "../src/backend/streaming-messages.ts";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let frames, next, renderer, latest;
beforeEach(() => {
  frames = new Map(); next = 0; latest = [];
  globalThis.requestAnimationFrame = (callback) => { frames.set(++next, callback); return next; };
  globalThis.cancelAnimationFrame = (id) => frames.delete(id);
});
afterEach(async () => { if (renderer) await act(() => renderer.unmount()); renderer = undefined; streams.clearAllStreamingMessages(); });
async function mount() {
  function Probe() { latest = streams.useStreamingMessages("run"); return null; }
  await act(() => { renderer = create(React.createElement(Probe)); });
}
async function frame() { await act(() => { const pending = [...frames.values()]; frames.clear(); pending.forEach((callback) => callback(0)); }); }
function receive(content, streamId = "message") {
  streams.receiveStreamingMessage({ runId: "run", ts: 1000, event: { type: "artifact", kind: "report", streamId, content,
    metadata: { source: "agent_message_streaming" } } });
}

test("MCP progress replaces the matching line without entering assistant text", async () => {
  let progress;
  function Probe() {
    latest = streams.useStreamingMessages("run");
    progress = [streams.useMcpProgress("run", "one"), streams.useMcpProgress("run", "two")];
    return null;
  }
  await act(() => { renderer = create(React.createElement(Probe)); });
  function update(toolCallId, content, runId = "run") {
    streams.receiveStreamingMessage({ runId, ts: 1000, event: {
      type: "artifact", kind: "tool_progress", streamId: "progress-" + toolCallId, content,
      metadata: { source: "codex_mcp_progress", toolCallId },
    } });
  }
  update("one", "Searching");
  update("two", "Loading");
  await frame();
  assert.deepEqual(progress, ["Searching", "Loading"]);
  assert.deepEqual(latest, []);
  receive("Answer");
  update("one", "Reading");
  update("two", "");
  update("two", "Different run", "other");
  await frame();
  assert.deepEqual(progress, ["Reading", undefined]);
  assert.deepEqual(latest.map((message) => message.text), ["Answer"]);
  await act(() => streams.settleStreamingMessages("run", true));
  assert.deepEqual(progress, [undefined, undefined]);
  update("one", "New turn"); await frame();
  await act(() => streams.clearStreamingMessages("run"));
  assert.deepEqual(progress, [undefined, undefined]);
});

test("a durable stream identity retires a phone preview and late snapshots cannot revive it", async () => {
  await mount(); receive("Final answer"); await frame();
  assert.equal(latest.length, 1);
  await act(() => streams.reconcileStreamingMessages("run", new Set(["message"])));
  await frame(); assert.equal(latest.length, 0);
  receive("Late partial"); await frame(); assert.equal(latest.length, 0);
});
test("terminal status retains the phone's answer until history acknowledges it", async () => {
  await mount(); receive("Interrupted answer"); await frame();
  await act(() => streams.settleStreamingMessages("run", true));
  assert.equal(latest[0].text, "Interrupted answer");
  receive("Late replacement"); receive(""); await frame();
  assert.equal(latest[0].text, "Interrupted answer");
  receive("Next reply", "next-message"); await frame();
  assert.deepEqual(latest.map((message) => message.text), ["Interrupted answer", "Next reply"]);
  await act(() => streams.reconcileStreamingMessages("run", new Set(["message"])));
  await frame(); assert.deepEqual(latest.map((message) => message.text), ["Next reply"]);
});
