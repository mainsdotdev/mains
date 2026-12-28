import { describe, it, expect } from "vitest";
import { groupEvents, reconcileEventGroups } from "./group-events";
import { mapArtifactToEvent } from "./run-event-mappers";
import { buildTurnRenderRows } from "./transcript-rows";
import type { RunEvent } from "../types";

function ev(partial: Partial<RunEvent> & { id: string }): RunEvent {
  return {
    type: "artifact",
    content: "",
    timestamp: new Date(partial.id.length * 1000),
    ...partial,
  };
}

/** A user prompt + an agent response + a streamed tail tool call. */
function baseEvents(): RunEvent[] {
  return [
    ev({ id: "u1", type: "artifact", content: "hello", metadata: { kind: "user-prompt" } }),
    ev({ id: "r1", type: "artifact", content: "hi there", metadata: { kind: "report" } }),
    ev({ id: "t1", type: "tool_call", content: "Read: a.ts", metadata: { status: "done" } }),
  ];
}

describe("groupEvents", () => {
  it("keeps one worktree row below the first prompt and outside the agent accordion", () => {
    const worktree = { workspaceId: "ws", includeChanges: false, baseBranch: "topic" };
    const [prompt, answer] = baseEvents();
    const preview = { ...prompt, id: "pending-prompt:1", worktree };
    const log = mapArtifactToEvent({ id: 42, kind: "log", runId: "run", content: "Worktree created",
      metadata: { source: "chat_worktree", worktree: { ...worktree, branch: "mains/chat", result: "ready" } } });
    for (const events of [[preview], [preview, log], [log, preview], [log, prompt, answer]]) {
      const groups = groupEvents(events);
      expect(groups[0].events[0].content).toBe("hello");
      expect(groups.filter(item => item.type === "worktree")).toHaveLength(1);
      expect(groups[1].id).toBe("worktree-ws");
      expect(buildTurnRenderRows(groups)[1]).toEqual({ kind: "flat", indices: [1] });
      if (events.includes(log)) expect(groups[1].events[0].worktree?.result).toBe("ready");
    }
  });

  const browserCall = ev({ id: "browser", type: "tool_call", content: "mcp__cua_repl__js: {}" });
  const browserComplete = ev({ id: "browser-complete", content: '::browser-complete{title="Paused for a sign-in code"}',
    metadata: { kind: "report", source: "agent_message", messagePhase: "commentary" } });

  it("folds a completed browser marker into its tool group without showing its live prefix", () => {
    const shell = ev({ id: "shell", type: "tool_call", content: "Bash: {}" });
    const preview = ev({ id: "preview", content: "::brow", metadata: { kind: "report", source: "agent_message_streaming", streaming: true } });
    const live = groupEvents([browserCall, shell, preview], "codex");
    const complete = reconcileEventGroups(live, groupEvents([browserCall, shell, browserComplete], "codex"));

    expect(live).toHaveLength(1);
    expect(live[0].browserActivityTitle).toBeUndefined();
    expect(complete).toHaveLength(1);
    expect(complete[0]).toMatchObject({ id: live[0].id, events: [browserCall, shell], browserActivityTitle: "Paused for a sign-in code" });
  });

  it("keeps unpaired titles at their own turn and preserves marker examples and other providers' prose", () => {
    const prompt = ev({ id: "prompt", metadata: { kind: "user-prompt" } });
    const example = { ...browserComplete, id: "example", content: `\`\`\`md\n${browserComplete.content}\n\`\`\`` };
    const final = { ...browserComplete, id: "final", metadata: { ...browserComplete.metadata, messagePhase: "final_answer" } };
    const groups = groupEvents([browserCall, prompt, browserComplete, example, final], "codex");

    expect(groups[0].browserActivityTitle).toBeUndefined();
    expect(groups[2]).toMatchObject({ type: "browser_activity", browserActivityTitle: "Paused for a sign-in code" });
    expect(groups.slice(3).map((group) => group.events[0].content)).toEqual([example.content, final.content]);
    expect(groupEvents([browserComplete], "claude_code")[0]).toMatchObject({ type: "response", events: [browserComplete] });
  });

  it("keeps one stable status row when a native review completes or replays", () => {
    const start = ev({ id: "review-start", type: "log", content: "Codex is reviewing the action", metadata: {
      source: "codex_runtime_status", statusId: "review:1", kind: "review", phase: "start", level: "info",
    } });
    const complete = ev({ id: "review-complete", type: "log", content: "The safety review denied the action", metadata: { ...start.metadata, phase: "complete", level: "warn" } });
    const pending = groupEvents([start]);
    const finished = groupEvents([start, complete, { ...start, id: "late-start" }]);
    expect(finished).toHaveLength(1);
    expect(finished[0]).toMatchObject({ id: pending[0].id, type: "info", isRunning: false, events: [complete] });
  });

  it.each(["approved", "denied"])("shows the %s decision once whether the Guardian warning arrives first or last", (status) => {
    const metadata = { source: "codex_runtime_status", providerTurnId: "turn", phase: "complete" };
    const rationale = "Native assessment.";
    const guardianWarning = (id: number, turn: string, reason: string) => {
      const content = `Automatic approval review ${status} (risk: low, authorization: high): ${reason}`;
      return mapArtifactToEvent({ id, runId: "run", kind: "log", content, metadata: { ...metadata,
        providerTurnId: turn, statusId: `${turn}:warning:guardianWarning:${content}`, status: "warning", level: "warn" } });
    };
    const warning = guardianWarning(2, "turn", rationale);
    const review = mapArtifactToEvent({ id: 3, runId: "run", kind: "log",
      content: `The automatic safety review ${status} this action. ${rationale}`,
      metadata: JSON.stringify({ ...metadata, statusId: "review:1", kind: "review", status, level: status === "denied" ? "warn" : "info",
        riskLevel: "low", userAuthorization: "high", rationale }) });
    const tool = ev({ id: "command", type: "tool_call", content: "Bash: npm test" });
    const nextTool = { ...tool, id: "next-command" };

    expect(groupEvents([warning])[0].events).toEqual([warning]);
    expect(groupEvents([warning, review])).toEqual(groupEvents([review]));
    expect(groupEvents([review, tool, warning, nextTool])).toEqual(groupEvents([review, tool, nextTool]));

    const nextReview = { ...review, id: "another-review", metadata: { ...review.metadata, statusId: "review:2" } };
    const otherReason = guardianWarning(4, "turn", "Different assessment.");
    const otherTurn = guardianWarning(5, "other", rationale);
    expect(groupEvents([review, warning, nextReview, otherReason, otherTurn]).flatMap(group => group.events))
      .toEqual([review, nextReview, otherReason, otherTurn]);
  });

  it("omits routine Codex hook statuses without splitting adjacent tool calls", () => {
    const hook = { source: "codex_runtime_status", statusId: "hook:1", kind: "hook", level: "info" };
    const start = ev({ id: "hook-start", type: "log", content: "Before tool use hook is running.",
      metadata: { ...hook, phase: "start", status: "running" } });
    const complete = mapArtifactToEvent({ id: 42, runId: "run", kind: "log",
      content: "Before tool use hook completed. Reporting status to Orca",
      metadata: JSON.stringify({ ...hook, phase: "complete", status: "completed" }) });
    const first = ev({ id: "first", type: "tool_call", content: "Read: a.ts" });
    const second = ev({ id: "second", type: "tool_call", content: "Read: b.ts" });

    expect(groupEvents([first, start])).toEqual(groupEvents([first]));
    expect(groupEvents([first, complete, second])).toEqual(groupEvents([first, second]));
  });

  it("shows Codex hook warnings from persisted logs", () => {
    const blocked = mapArtifactToEvent({ id: 42, runId: "run", kind: "log",
      content: "Before tool use hook blocked the action.",
      metadata: { source: "codex_runtime_status", statusId: "hook:1", kind: "hook", phase: "complete", status: "blocked", level: "warn" } });

    expect(groupEvents([blocked])).toMatchObject([{ id: "codex-status-hook:1", type: "info", events: [blocked] }]);
  });

  it("shows long runtime notices and can re-enter buffering after it clears", () => {
    const metadata = { source: "codex_runtime_status", statusId: "turn:buffering:model", kind: "buffering", phase: "start", level: "info" };
    const start = ev({ id: "start", type: "log", content: "Waiting ".repeat(50), metadata });
    const clear = ev({ id: "clear", type: "log", content: "Cleared", metadata: { ...metadata, phase: "complete" } });
    const again = { ...start, id: "again" };
    expect(groupEvents([start, clear, again])[0]).toMatchObject({ isRunning: true, events: [again] });
  });

  it("renders a Markdown-delivered image once while retaining other structured images", () => {
    const report = ev({ id: "report", content: "![Result](/out/image.png)", metadata: { kind: "report" } });
    const duplicate = ev({ id: "image", metadata: { kind: "image", inlineInReport: true, path: "/out/image.png" } });
    const other = ev({ id: "other", metadata: { kind: "image", path: "/out/other.png" } });
    expect(groupEvents([report, duplicate, other]).flatMap((group) => group.events).map((event) => event.id))
      .toEqual(["report", "other"]);
  });
  it("keeps a selected image after image inspection instead of applying the legacy preview filter", () => {
    const view = ev({ id: "view", type: "tool_call", metadata: { codexItemType: "imageView", input: { path: "/out/result.png" } } });
    const image = ev({ id: "image", metadata: { kind: "image", outputSelected: true, path: "/out/result.png" } });
    expect(groupEvents([view, image]).flatMap((group) => group.events).map((event) => event.id)).toEqual(["view", "image"]);
  });
  it("replaces the running compaction row with its completed separator at the same position", () => {
    const start = ev({ id: "start", type: "log", timestamp: new Date(1000), metadata: { source: "context_compaction", itemId: "compact-1", phase: "start" } });
    const complete = ev({ id: "complete", type: "log", timestamp: new Date(2000), metadata: { ...start.metadata, phase: "complete" } });
    const before = ev({ id: "before", type: "tool_call", metadata: { status: "done" } });
    const live = groupEvents([before, start]);
    const settled = groupEvents([before, start, complete]);
    expect(live[1].isRunning).toBe(true);
    expect(settled).toHaveLength(2);
    expect(settled[1]).toMatchObject({ id: live[1].id, isRunning: false, events: [complete], startTime: start.timestamp, endTime: complete.timestamp });
    expect(groupEvents([complete, start])[0]).toMatchObject({ isRunning: false, events: [complete] });
  });

  it("keeps a persisted compaction boundary between separate tool groups", () => {
    const groups = groupEvents([
      ev({ id: "before", type: "tool_call", content: "Read: a.ts", metadata: { status: "done" } }),
      ev({ id: "compacted", type: "log", content: "Context compacted", metadata: { source: "context_compaction", level: "info", itemId: "compact-1" } }),
      ev({ id: "after", type: "tool_call", content: "Read: b.ts", metadata: { status: "done" } }),
    ]);
    expect(groups.map((group) => group.type)).toEqual(["tool_calls", "context_compaction", "tool_calls"]);
    expect(groups.map((group) => group.events.map((event) => event.id))).toEqual([["before"], ["compacted"], ["after"]]);
    expect(groups[0].isRunning).toBeFalsy();
  });

  it("keeps the report group mounted when a native stream becomes a persisted artifact", () => {
    const metadata = { kind: "report", streamId: "native-message-1" };
    const live = groupEvents([ev({ id: "stream-native-message-1", metadata: { ...metadata, streaming: true } })]);
    const final = groupEvents([ev({ id: "artifact-42", metadata })]);
    expect(final[0].id).toBe(live[0].id);
    expect(final[0].events[0].id).toBe("artifact-42");
    expect(groupEvents([ev({ id: "artifact-43", metadata: { ...metadata, streamId: "native-message-2" } })])[0].id)
      .not.toBe(final[0].id);
    expect(groupEvents([ev({ id: "artifact-44", metadata: { kind: "document", streamId: "native-message-1" } })])[0].id)
      .toBe("response-artifact-44");
  });

  it("keeps image inspections with surrounding tool calls in chronological order", () => {
    const view = (id: string, path: string) => ev({ id, type: "tool_call", content: `ImageView: ${JSON.stringify({ path })}`,
      metadata: { codexItemType: "imageView", input: { path } } });
    const groups = groupEvents([
      ev({ id: "capture", type: "tool_call", content: "Bash: capture" }),
      view("view-1", "/out/first.png"),
      ev({ id: "first-preview", metadata: { kind: "image", path: "/out/first.png" } }),
      ev({ id: "edit", type: "tool_call", content: "Edit: view.ts" }),
      view("view-2", "/out/second.png"),
      ev({ id: "verify", type: "tool_call", content: "Bash: verify" }),
    ]);

    expect(groups.map((group) => group.type)).toEqual(["tool_calls"]);
    expect(groups[0].events.map((event) => event.id)).toEqual(["capture", "view-1", "edit", "view-2", "verify"]);
  });

  it("restores legacy imageView logs as tool calls and hides their large preview artifacts", () => {
    const firstPage = "/runs/work/tmp/pdfs/page-1.png";
    const secondPage = "/runs/work/tmp/pdfs/page-2.png";
    const events = [
      ev({ id: "render", type: "tool_call", content: "Bash: render pages" }),
      ev({ id: "log-1", type: "log", content: `[codex:item:imageView] ${JSON.stringify({ type: "imageView", id: "view-1", path: firstPage })}`, metadata: { kind: "log", level: "info" } }),
      ev({ id: "image-1", metadata: { kind: "image", path: firstPage } }),
      ev({ id: "log-2", type: "log", content: `[codex:item:imageView] ${JSON.stringify({ type: "imageView", id: "view-2", path: secondPage })}`, metadata: { kind: "log", level: "info" } }),
      ev({ id: "image-2", metadata: { kind: "image", path: secondPage } }),
      ev({ id: "result", content: "Created the PDF", metadata: { kind: "report" } }),
    ];

    const groups = groupEvents(events);
    expect(groups.map((group) => group.type)).toEqual(["tool_calls", "response"]);
    expect(groups[0].events).toHaveLength(3);
    expect(groups[0].events[1]).toMatchObject({
      type: "tool_call",
      metadata: { toolName: "ImageView", input: { path: firstPage } },
    });
    expect(groups[0].events[2].metadata?.input).toEqual({ path: secondPage });
    expect(groups.flatMap((group) => group.events).some((event) => event.metadata?.kind === "image"))
      .toBe(false);
  });

  it("keeps a generated image visible even if Codex also inspected its path", () => {
    const imagePath = "/runs/work/output/illustration.png";
    const groups = groupEvents([
      ev({ id: "view", type: "tool_call", content: `ImageView: ${JSON.stringify({ path: imagePath })}`, metadata: { codexItemType: "imageView", input: { path: imagePath } } }),
      ev({ id: "generated", metadata: { kind: "image", source: "codex_image_generation", path: imagePath } }),
    ]);

    expect(groups.map((group) => group.type)).toEqual(["tool_calls", "response"]);
    expect(groups[1].events[0].id).toBe("generated");
  });

  it("merges consecutive image artifacts into one response group", () => {
    const groups = groupEvents([
      ev({ id: "i1", metadata: { kind: "image", path: "/a/1.png" } }),
      ev({ id: "i2", metadata: { kind: "image", path: "/a/2.png" } }),
      ev({ id: "i3", metadata: { kind: "image", path: "/a/3.png" } }),
      ev({ id: "r1", content: "done", metadata: { kind: "report" } }),
    ]);
    expect(groups).toHaveLength(2);
    expect(groups[0].type).toBe("response");
    expect(groups[0].events.map((e) => e.id)).toEqual(["i1", "i2", "i3"]);
    expect(groups[1].events[0].id).toBe("r1");
  });

  it("does not merge image artifacts separated by a text response", () => {
    const groups = groupEvents([
      ev({ id: "i1", metadata: { kind: "image", path: "/a/1.png" } }),
      ev({ id: "r1", content: "and another", metadata: { kind: "report" } }),
      ev({ id: "i2", metadata: { kind: "image", path: "/a/2.png" } }),
    ]);
    expect(groups).toHaveLength(3);
    expect(groups.map((g) => g.events.length)).toEqual([1, 1, 1]);
  });

  it("keeps a stable group id while images stream in, so reconciliation matches", () => {
    const first = groupEvents([
      ev({ id: "i1", metadata: { kind: "image", path: "/a/1.png" } }),
    ]);
    const second = groupEvents([
      ev({ id: "i1", metadata: { kind: "image", path: "/a/1.png" } }),
      ev({ id: "i2", metadata: { kind: "image", path: "/a/2.png" } }),
    ]);
    expect(second[0].id).toBe(first[0].id);
    // Grown group must NOT be reused by reference — the new image has to render.
    const result = reconcileEventGroups(first, second);
    expect(result[0]).not.toBe(first[0]);
    expect(result[0].events).toHaveLength(2);
  });

  it("keeps MCP Apps out of surrounding tool-call groups", () => {
    const groups = groupEvents([
      ev({ id: "t1", type: "tool_call", content: "Bash: prepare" }),
      ev({
        id: "app1",
        type: "tool_call",
        content: "mcp__skyscanner__search: Tokyo to Seoul",
        metadata: {
          mcpApp: {
            server: "skyscanner",
            tool: "search",
            resourceUri: "ui://skyscanner/flights.html",
          },
        },
      }),
      ev({ id: "t2", type: "tool_call", content: "Read: result.json" }),
    ]);

    expect(groups.map((group) => group.type)).toEqual([
      "tool_calls",
      "mcp_app",
      "tool_calls",
    ]);
    expect(groups[1].events.map((event) => event.id)).toEqual(["app1"]);
  });
});

describe("reconcileEventGroups", () => {
  it("returns the same array reference when nothing changed", () => {
    const prev = groupEvents(baseEvents());
    // Re-group an identical event list (fresh objects, same content).
    const next = groupEvents(baseEvents());
    const result = reconcileEventGroups(prev, next);
    expect(result).toBe(prev);
  });

  it("preserves group identity for unchanged groups when one group changes", () => {
    const prev = groupEvents(baseEvents());

    // Append a new tool call (a streamed token arriving) — only the trailing
    // content changes; the user prompt + response groups are untouched.
    const grown = baseEvents();
    grown.push(ev({ id: "t2", type: "tool_call", content: "Edit: a.ts", metadata: { status: "running" } }));
    const next = groupEvents(grown);

    const result = reconcileEventGroups(prev, next);

    expect(result).not.toBe(prev); // array changed (a group was added)
    // user prompt group + response group reused by reference...
    expect(result[0]).toBe(prev[0]);
    expect(result[1]).toBe(prev[1]);
    // ...but the tool group (now holding t1 + t2) is a fresh object.
    expect(result[2]).not.toBe(prev[2]);
  });

  it("does NOT reuse a group whose event content changed (no stale UI)", () => {
    const prev = groupEvents(baseEvents());

    // Same group ids, but the response text grew (streaming into r1).
    const edited = baseEvents();
    edited[1] = ev({ id: "r1", type: "artifact", content: "hi there, more text", metadata: { kind: "report" } });
    const next = groupEvents(edited);

    const result = reconcileEventGroups(prev, next);

    expect(result[0]).toBe(prev[0]); // user prompt unchanged → reused
    expect(result[1]).not.toBe(prev[1]); // response changed → fresh reference
    expect(result[1].events[0].content).toBe("hi there, more text");
  });

  it("does NOT reuse a tool group whose status flipped running → done", () => {
    const running = baseEvents();
    running[2] = ev({ id: "t1", type: "tool_call", content: "Read: a.ts", metadata: { status: "running" } });
    const prev = groupEvents(running);

    const done = baseEvents(); // t1 is "done"
    const next = groupEvents(done);

    const result = reconcileEventGroups(prev, next);
    expect(result[2]).not.toBe(prev[2]);
    expect(result[2].events[0].metadata?.status).toBe("done");
  });

  it("returns next unchanged when there is no previous result", () => {
    const next = groupEvents(baseEvents());
    expect(reconcileEventGroups(null, next)).toBe(next);
    expect(reconcileEventGroups([], next)).toBe(next);
  });
});

describe("groupEvents — subagent machinery stays out of the chat", () => {
  it("drops spawn tool calls — Codex collab variants and Claude's Agent/Task", () => {
    const groups = groupEvents([
      ev({ id: "t1", type: "tool_call", content: "Bash: git status" }),
      ev({ id: "c1", type: "tool_call", content: "spawnAgent: security_review" }),
      ev({ id: "c2", type: "tool_call", content: "waitCollabAgent: security_review" }),
      ev({ id: "c3", type: "tool_call", content: "closeCollabAgent: security_review" }),
      ev({ id: "c4", type: "tool_call", content: "sendCollabMessage: security_review" }),
      ev({ id: "c5", type: "tool_call", content: "followupCollabTask: security_review" }),
      ev({ id: "c6", type: "tool_call", content: "interruptCollabAgent: security_review" }),
      ev({ id: "c7", type: "tool_call", content: "listCollabAgents" }),
      ev({ id: "a1", type: "tool_call", content: "Agent: security review" }),
      ev({ id: "a2", type: "tool_call", content: "Task: audit deps" }),
      ev({ id: "t2", type: "tool_call", content: "Read: a.ts" }),
    ]);

    expect(groups).toHaveLength(1);
    expect(groups[0].events.map((e) => e.id)).toEqual(["t1", "t2"]);
  });

  it("drops subagent message artifacts from the chat", () => {
    const groups = groupEvents([
      ev({ id: "r1", content: "parent says hi", metadata: { kind: "report" } }),
      ev({
        id: "m1",
        content: "subagent inner monologue",
        metadata: { kind: "report", isFromSubagent: true, parentToolUseId: "item-spawn" },
      }),
    ]);

    expect(groups).toHaveLength(1);
    expect(groups[0].events[0].id).toBe("r1");
  });

  it("keeps native child feedback and errors in the agent detail without splitting parent activity", () => {
    const groups = groupEvents([
      ev({ id: "t1", type: "tool_call", content: "Read: a.ts" }),
      ev({ id: "child-user", type: "log", content: "Child feedback", metadata: { level: "sdk-user", agentId: "child", isFromSubagent: true } }),
      ev({ id: "child-error", type: "log", content: "Child error", metadata: { level: "error", agentId: "child", isFromSubagent: true } }),
      ev({ id: "t2", type: "tool_call", content: "Read: b.ts" }),
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0].events.map((event) => event.id)).toEqual(["t1", "t2"]);
  });

  it("drops a subagent's own tool calls without splitting the accordion", () => {
    const groups = groupEvents([
      ev({ id: "t1", type: "tool_call", content: "Bash: git status" }),
      ev({
        id: "child1",
        type: "tool_call",
        content: "Bash: npm audit",
        metadata: { parentToolCallId: "item-spawn" },
      }),
      ev({
        id: "child2",
        type: "tool_call",
        content: "Read: b.ts",
        metadata: { isFromSubagent: true },
      }),
      ev({ id: "t2", type: "tool_call", content: "Read: a.ts" }),
    ]);

    // One unbroken accordion — dropping children must not flush the group.
    expect(groups).toHaveLength(1);
    expect(groups[0].events.map((e) => e.id)).toEqual(["t1", "t2"]);
  });
});

describe("groupEvents / warning and error logs", () => {
  const retry = mapArtifactToEvent({ id: 30, runId: "run", kind: "log",
    content: "Sonnet 5.6's safeguards stopped the response above · continuing once with that noted",
    metadata: { source: "informational", informationalLevel: "notice", level: "info" } });
  const fallback = mapArtifactToEvent({ id: 32, runId: "run", kind: "log",
    content: "[model] claude-sonnet-5-6 declined (bio) — continuing on claude-sonnet-5-5",
    metadata: JSON.stringify({ source: "model_refusal_fallback", level: "warn", category: "bio",
      originalModel: "claude-sonnet-5-6", fallbackModel: "claude-sonnet-5-5" }) });
  const notice = "Sonnet 5.6's safeguards stopped the response. Continuing with Sonnet 5.5.";

  it("updates the Claude retry notice in place when the fallback arrives after an SDK echo", () => {
    const echo = ev({ id: "echo", type: "log", metadata: { level: "sdk-user" } });
    const live = groupEvents([retry, echo]);
    const completed = reconcileEventGroups(live, groupEvents([retry, echo, fallback]));
    expect(completed).toHaveLength(2);
    expect(completed[0]).toMatchObject({ id: live[0].id, type: "info", events: [
      { content: notice, metadata: { level: "info", category: "bio" } },
    ] });
    expect(completed[1]).toBe(live[1]);
    expect(live[0].events[0]).toEqual(retry);
    expect(fallback.metadata?.level).toBe("warn");
  });

  it("shows a single neutral fallback even without an earlier notice", () => {
    for (const events of [[fallback], [fallback, retry]]) {
      expect(groupEvents(events)).toMatchObject([{ events: [{ content: notice, metadata: { level: "info" } }] }]);
    }
  });

  it("keeps separate turns, different models, unrelated notices and failed retries distinct", () => {
    const prompt = ev({ id: "prompt", metadata: { kind: "user-prompt" } });
    const otherModel = { ...retry, content: retry.content.replace("Sonnet 5.6", "Opus 5") };
    const otherNotice = { ...retry, content: "Session ready." };
    const failed = ev({ id: "failed", type: "log", content: "[model] No fallback was available",
      metadata: { source: "model_refusal_no_fallback", level: "error" } });
    expect(groupEvents([retry, prompt, fallback])).toHaveLength(3);
    expect(groupEvents([otherModel, fallback])).toHaveLength(2);
    expect(groupEvents([otherNotice, fallback])).toHaveLength(2);
    expect(groupEvents([retry, failed]).flatMap(group => group.events)).toEqual([retry, failed]);
  });

  it.each(["codex_auth_recovery", "codex_model_rerouted"])("keeps long %s status messages visible", (source) => {
    const event = ev({ id: "provider-status", type: "log", content: "Provider status details ".repeat(20),
      metadata: { level: "info", source } });
    expect(groupEvents([event]).flatMap((group) => group.events)).toContain(event);
  });

  function shown(level: string, content: string): boolean {
    return groupEvents([ev({ id: "l1", type: "log", content, metadata: { level } })]).some(
      (group) => group.events.some((event) => event.id === "l1"),
    );
  }

  it("shows warnings and errors whatever shape the message takes", () => {
    // Providers tag exactly these with a bracketed prefix — a rate limit, a
    // denied tool, a model refusal — and the shape heuristic below reads a
    // leading "[" as internal chrome, so judging them by prefix hid the whole
    // set. Level decides for these two.
    expect(shown("warn", "[permission] Bash denied — matched deny rule")).toBe(true);
    expect(shown("error", "[model] claude-opus-5 declined and no fallback was available")).toBe(
      true,
    );
    expect(shown("warn", "[rate-limit] Rate limit reached")).toBe(true);
  });

  it("still hides internal chrome", () => {
    expect(shown("start", "[system] Session initialized with model: x")).toBe(false);
    expect(shown("resume", "Resuming session")).toBe(false);
    expect(shown("info", "[context] Conversation compacted (900 → 400 tokens)")).toBe(false);
  });

  it("keeps showing plain info prose", () => {
    expect(shown("info", "Wrote 3 files")).toBe(true);
  });
});
