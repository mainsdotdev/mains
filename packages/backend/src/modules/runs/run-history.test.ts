import { eq } from "drizzle-orm";
import { runTurnChanges, toolCalls } from "../../db/schema";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb } from "../../../test/setup-db";
import { createRun, createRunArtifact, createRunTurn, createToolCall } from "../../../test/factories";
import type { DatabaseInstance } from "../../db/types";
import type { ReadRunHistoryPayload, RunHistoryContentPage, RunHistoryCursor } from "@mains/contracts/runs";

let db: DatabaseInstance;
let cleanup: () => void;
vi.mock("../../db/client", () => ({ getDb: () => db }));
import { runsRepo } from "./runs.repo";
import { historyEndAfter } from "@mains/contracts/run-history";
import { validateHistoryContentRequest, validateHistoryRequest } from "./run-history";

const at = (index: number, offset = 0) => new Date(1700000000000 + index * 10000 + offset);
function turn(index: number, runId = "r") {
  createRunTurn(db, { runId, turnIndex: index, startedAt: at(index), createdAt: at(index), status: "completed" });
  const prompt = createRunArtifact(db, { runId, kind: "user-prompt" as "report", content: `prompt-${index}`, createdAt: at(index) });
  createRunArtifact(db, { runId, kind: "report", content: `reply-${index}`, createdAt: at(index, 1000) });
  createToolCall(db, { runId, createdAt: at(index, 2000), updatedAt: at(index, 3000), toolName: `tool-${index}` });
  return prompt;
}
const prompts = (page: ReturnType<typeof runsRepo.findHistoryPage>) => page.artifacts.filter((a) => (a.kind as string) === "user-prompt").map((a) => a.content);

describe("conversation history pages", () => {
  beforeEach(() => { ({ db, cleanup } = createTestDb()); createRun(db, { id: "r" }); });
  afterEach(() => cleanup());

  it("keeps twenty conversation blocks visible despite hundreds of hidden child events", () => {
    for (let i = 0; i < 45; i++) turn(i);
    for (let i = 0; i < 450; i++) {
      createRunArtifact(db, { runId: "r", kind: "report", content: "Child output", createdAt: at(45, i), metadata: JSON.stringify({ isFromSubagent: true }) });
      createToolCall(db, { runId: "r", parentToolCallId: "child-root", createdAt: at(45, i), output: JSON.stringify({ stdout: "x".repeat(128_000) }) });
    }
    const page = runsRepo.findHistoryPage({ runId: "r", profile: "mobile", conversationWindow: true });
    expect(prompts(page)).toEqual(Array.from({ length: 20 }, (_, i) => `prompt-${i + 25}`));
    expect(page.artifacts.filter(row => row.content?.startsWith("reply-"))).toHaveLength(20);
    expect(page.artifacts.length + page.toolCalls.length).toBe(400);
    expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThanOrEqual(2 * 1024 * 1024);
    expect(page.activity?.omittedCount).toBeGreaterThan(0);
    expect(page.hasOlder).toBe(true);
    expect(page.hasNewer).toBe(false);
  });

  it.each(["rows", "bytes"])("retains the newest dialogue when the native window runs out of %s", (limit) => {
    turn(0);
    const prompt = createRunArtifact(db, { runId: "r", kind: "user-prompt" as "report", content: "Latest prompt", createdAt: at(1) });
    const replies = Array.from({ length: 410 }, (_, index) => createRunArtifact(db, {
      runId: "r", kind: "report", content: limit === "bytes" ? "x".repeat(7900) : `reply ${index}`,
      createdAt: at(2, index),
    }).id);

    const page = runsRepo.findHistoryPage({ runId: "r", profile: "mobile", conversationWindow: true });
    const bytes = Buffer.byteLength(JSON.stringify(page));
    expect(page.artifacts.map(row => row.id)).toEqual([prompt.id, ...replies.slice(1 - page.artifacts.length)]);
    if (limit === "rows") {
      expect(page.artifacts).toHaveLength(400);
    } else {
      expect(page.artifacts.length).toBeLessThan(400);
      expect(bytes).toBeGreaterThan(1024 * 1024);
      expect(bytes).toBeLessThanOrEqual(2 * 1024 * 1024);
    }
    expect(page.activity).toMatchObject({ start: page.start, omittedCount: replies.length + 4 - page.artifacts.length - page.toolCalls.length });
  });

  it("rejects malformed native window and activity range options", () => {
    const start: RunHistoryCursor = { timestamp: 1, source: "artifact", id: 1 };
    const end: RunHistoryCursor = { timestamp: 2, source: "tool", id: 2 };
    expect(() => validateHistoryRequest({ runId: "r", conversationWindow: true })).toThrow("Invalid conversation window");
    expect(() => validateHistoryRequest({ runId: "r", profile: "mobile", conversationWindow: true, range: { start, end } })).toThrow("Invalid activity range");
    expect(() => validateHistoryRequest({ runId: "r", profile: "mobile", range: { start: end, end: start } })).toThrow("Invalid activity range");
    expect(() => validateHistoryRequest({ runId: "r", profile: "mobile", range: { start, end: { ...end, id: Infinity } } })).toThrow("Invalid history cursor");
    expect(() => validateHistoryRequest({ runId: "r", profile: "mobile", range: { start, end } })).not.toThrow();
  });

  it("keeps the latest question and live thought without presenting hidden thinking as missing activity", () => {
    const prompt = createRunArtifact(db, { runId: "r", kind: "user-prompt" as "report", content: "Check", createdAt: at(0) });
    for (let i = 0; i < 240; i++) createRunArtifact(db, { runId: "r", kind: "report", content: "Thought", createdAt: at(0, i + 1), metadata: JSON.stringify({ source: "agent_thinking_streaming" }) });
    const question = createRunArtifact(db, { runId: "r", kind: "report", content: "Choose", createdAt: at(0, 250), metadata: JSON.stringify({ source: "codex_async_questions", questions: [{ title: "Which?", options: ["A", "B"] }] }) });
    const thought = createRunArtifact(db, { runId: "r", kind: "report", content: "Verifying", createdAt: at(0, 251), metadata: JSON.stringify({ source: "agent_thinking_streaming" }) });
    const page = runsRepo.findHistoryPage({ runId: "r", profile: "mobile", conversationWindow: true });
    expect(page.artifacts.map(row => row.id)).toEqual(expect.arrayContaining([prompt.id, question.id, thought.id]));
    expect(page.activity).toBeUndefined();
  });

  it("keeps both context compaction phases in a mobile conversation after newer logs and tools", () => {
    turn(0);
    const phases = ["start", "complete"].map((phase, index) => createRunArtifact(db, {
      runId: "r", kind: "log", createdAt: at(1, index), content: phase,
      metadata: JSON.stringify({ source: "context_compaction", itemId: "compact-1", level: "info", phase,
        ...(index ? { padding: "x".repeat(20_000) } : {}) }),
    }));
    for (let i = 0; i < 10; i++) {
      createRunArtifact(db, { runId: "r", kind: "log", content: "Noise", createdAt: at(2, i), metadata: '{"level":"info"}' });
    }
    const read = () => runsRepo.findHistoryPage({ runId: "r", profile: "mobile", conversationWindow: true });
    const page = read();
    expect(page.activity).toBeUndefined();
    for (let i = 0; i < 400; i++) createToolCall(db, { runId: "r", createdAt: at(3, i) });
    const busy = read();
    for (const result of [page, busy]) {
      const logs = result.artifacts.filter(row => row.metadata?.source === "context_compaction");
      expect(logs.map(row => row.id)).toEqual(phases.map(row => row.id));
      expect(logs.map(row => row.metadata)).toMatchObject([
        { itemId: "compact-1", phase: "start" }, { itemId: "compact-1", phase: "complete" },
      ]);
      expect(logs[1].metadata).not.toHaveProperty("padding");
    }
    expect(busy.activity?.omittedCount).toBe(5);
  });

  it("preserves child/thought ownership and stream identity when oversized metadata is projected", () => {
    turn(0);
    const padding = "private-padding".repeat(3000);
    const child = createRunArtifact(db, { runId: "r", kind: "report", content: "Child reply", createdAt: at(1), metadata: JSON.stringify({ agentId: "child", parentToolCallId: "root", streamId: "child-stream", padding }) });
    const thought = createRunArtifact(db, { runId: "r", kind: "report", content: "Thinking", createdAt: at(2), metadata: JSON.stringify({ kind: "thinking", streamId: "thought-stream", padding }) });
    const page = runsRepo.findHistoryPage({ runId: "r", profile: "mobile", conversationWindow: true });
    expect(page.artifacts.find(row => row.id === child.id)?.metadata).toMatchObject({ agentId: "child", parentToolCallId: "root", streamId: "child-stream" });
    expect(page.artifacts.find(row => row.id === thought.id)?.metadata).toMatchObject({ kind: "thinking", streamId: "thought-stream" });
    expect(JSON.stringify(page)).not.toContain("private-padding");
  });

  it("retains bounded file and folder mentions in compact mobile prompt metadata", () => {
    const files = [{ path: "src/app.ts", type: "file" }, { path: "docs", type: "directory" }];
    const prompt = createRunArtifact(db, {
      runId: "r", kind: "user-prompt" as "report", content: "Compare @src/app.ts and @docs", createdAt: at(0),
      metadata: JSON.stringify({ files, skills: [{ iconSmall: "a".repeat(17000) }] }),
    });
    const page = runsRepo.findHistoryPage({ runId: "r", profile: "mobile", conversationWindow: true });
    expect(page.artifacts.find(row => row.id === prompt.id)?.metadata).toMatchObject({ files });
  });

  it("retains a plan card and pages only its decoded Markdown inside the owning conversation", () => {
    turn(0);
    const body = "## Plan\n\n" + "Line with é and 💡.\n".repeat(1400);
    const plan = createToolCall(db, { runId: "r", toolName: "Plan", createdAt: at(0, 4000),
      input: JSON.stringify({ plan: body, secret: "other arguments" }), metadata: JSON.stringify({ planStatus: "applied" }) });
    for (let index = 0; index < 205; index++) createToolCall(db, { runId: "r", toolName: "Read", createdAt: at(0, 5000 + index) });
    const history = runsRepo.findHistoryPage({ runId: "r", profile: "mobile", conversationWindow: true });
    expect(history.toolCalls.find(call => call.id === plan.id)).toMatchObject({
      input: { type: "mains/deferred-plan", preview: Array.from(body).slice(0, 4096).join("") }, metadata: { planStatus: "applied" },
    });
    const pages: string[] = [];
    let offset: number | null = 0;
    while (offset !== null) {
      const page = runsRepo.findHistoryContent({ runId: "r", id: plan.id, source: "plan", offset });
      expect(page).not.toBeNull();
      pages.push(page!.text);
      offset = page!.nextOffset;
    }
    expect(pages.join("")).toBe(body);
    expect(runsRepo.findHistoryContent({ runId: "other", id: plan.id, source: "plan" })).toBeNull();
  });

  it("uses desktop prompt boundaries and stable overlapping windows on native phones", () => {
    for (let i = 0; i < 85; i++) turn(i);
    let page = runsRepo.findHistoryPage({ runId: "r", profile: "mobile", conversationWindow: true });
    const seen = new Set(prompts(page));
    while (page.hasOlder) {
      page = runsRepo.findHistoryPage({ runId: "r", profile: "mobile", conversationWindow: true, direction: "older", cursor: page.start! });
      expect(prompts(page).length).toBeLessThanOrEqual(60);
      prompts(page).forEach(prompt => seen.add(prompt));
    }
    expect(seen.size).toBe(85);
    while (page.hasNewer) page = runsRepo.findHistoryPage({ runId: "r", profile: "mobile", conversationWindow: true, direction: "newer", cursor: page.end! });
    expect(prompts(page).at(-1)).toBe("prompt-84");
  });

  it("retains the opening prompt and answer while all omitted activity stays traversable in a frozen bounded range", () => {
    const prompt = createRunArtifact(db, { runId: "r", kind: "user-prompt" as "report", content: "Review", createdAt: at(0) });
    const reply = createRunArtifact(db, { runId: "r", kind: "report", content: "I will check", createdAt: at(0, 1) });
    const ids = new Set([`artifact:${prompt.id}`, `artifact:${reply.id}`]);
    for (let i = 0; i < 450; i++) {
      const call = createToolCall(db, { runId: "r", createdAt: at(0, i + 2), output: JSON.stringify({ stdout: "\u0001".repeat(8000) }) });
      ids.add(`tool:${call.id}`);
    }
    const main = runsRepo.findHistoryPage({ runId: "r", profile: "mobile", conversationWindow: true });
    expect(main.artifacts.map(row => row.id)).toEqual([prompt.id, reply.id]);
    const range = main.activity!;
    expect(range).toBeDefined();
    const future = createRunArtifact(db, { runId: "r", kind: "report", content: "Future", createdAt: at(1) });
    let page = runsRepo.findHistoryPage({ runId: "r", profile: "mobile", range, direction: "refresh", cursor: range.start, end: range.end });
    const seen = new Set<string>();
    let pages = 0;
    do {
      expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThanOrEqual(1024 * 1024);
      expect(page.artifacts.some(row => row.id === future.id)).toBe(false);
      page.artifacts.forEach(row => seen.add(`artifact:${row.id}`));
      page.toolCalls.forEach(row => seen.add(`tool:${row.id}`));
      if (!page.hasOlder) break;
      page = runsRepo.findHistoryPage({ runId: "r", profile: "mobile", range, direction: "older", cursor: page.start! });
    } while (++pages < 30);
    expect(seen).toEqual(ids);
    while (page.hasNewer) page = runsRepo.findHistoryPage({ runId: "r", profile: "mobile", range, direction: "newer", cursor: page.end! });
    expect(page.artifacts.some(row => row.id === future.id)).toBe(false);
    expect(page.toolCalls.at(-1)?.id).toBe(Number([...ids].at(-1)!.split(":")[1]));
  });

  it("prioritizes an exact searched message and keeps a frozen conversation refresh out of future turns", () => {
    for (let i = 0; i < 45; i++) turn(i);
    const match = createRunArtifact(db, { runId: "r", kind: "report", content: "Searched message", createdAt: at(26, 1500) });
    const found = runsRepo.findHistoryPage({ runId: "r", profile: "mobile", conversationWindow: true, direction: "newer", cursor: { timestamp: at(26, 1500).getTime(), source: "artifact", id: match.id } });
    expect(found.artifacts.some(row => row.id === match.id)).toBe(true);
    const latest = runsRepo.findHistoryPage({ runId: "r", profile: "mobile", conversationWindow: true });
    const end = historyEndAfter(latest.last!);
    turn(46);
    const frozen = runsRepo.findHistoryPage({ runId: "r", profile: "mobile", conversationWindow: true, direction: "refresh", cursor: latest.start!, end });
    expect(prompts(frozen)).not.toContain("prompt-46");
    expect(frozen.end).toEqual(end);
    expect(frozen.hasNewer).toBe(true);
  });

  it("tolerates a deleted search match and never injects another run's cursor into the native window", () => {
    turn(0);
    const foreign = createRunArtifact(db, { runId: "other", kind: "report", content: "Private foreign reply", createdAt: at(0, 1500) });
    for (const id of [foreign.id, 999999]) {
      const page = runsRepo.findHistoryPage({ runId: "r", profile: "mobile", conversationWindow: true, direction: "newer",
        cursor: { timestamp: at(0, 1500).getTime(), source: "artifact", id } });
      expect(prompts(page)).toEqual(["prompt-0"]);
      expect(page.artifacts.every(row => row.runId === "r")).toBe(true);
      expect(page.artifacts.map(row => row.id)).not.toContain(id);
    }
  });

  it("bounds a phone page even when one prompt produces hundreds of large tool results", () => {
    createRunArtifact(db, { runId: "r", kind: "user-prompt" as "report", content: "one long-running prompt", createdAt: at(0) });
    const output = JSON.stringify({ stdout: "x".repeat(128 * 1024) });
    for (let i = 0; i < 300; i++) createToolCall(db, {
      runId: "r", toolName: "mcp__large_result", status: "done", output,
      createdAt: at(i, 1000), updatedAt: at(i, 2000),
    });
    const request = { runId: "r", profile: "mobile" } as ReadRunHistoryPayload;
    const page = runsRepo.findHistoryPage(request);
    const bytes = Buffer.byteLength(JSON.stringify(page));
    console.info(`Phone history stress: ${page.toolCalls.length} tools, ${bytes} bytes`);
    expect(page.artifacts.length + page.toolCalls.length).toBeLessThanOrEqual(200);
    expect(bytes).toBeLessThanOrEqual(1024 * 1024);
    expect(page.hasOlder).toBe(true);
    expect(runsRepo.findToolOutput("r", page.toolCalls[0].id)?.output).toEqual(JSON.parse(output));
  });

  it("lets a phone traverse a tool-heavy prompt in both directions without gaps", () => {
    const prompt = createRunArtifact(db, { runId: "r", kind: "user-prompt" as "report", content: "prompt", createdAt: at(0) });
    const ids = new Set<string>([`artifact:${prompt.id}`]);
    for (let i = 0; i < 425; i++) {
      const call = createToolCall(db, { runId: "r", createdAt: at(0, 1000) });
      ids.add(`tool:${call.id}`);
    }
    let page = runsRepo.findHistoryPage({ runId: "r", profile: "mobile" });
    const seen = new Set(page.toolCalls.map((call) => `tool:${call.id}`));
    for (let i = 0; page.hasOlder && i < 5; i++) {
      page = runsRepo.findHistoryPage({ runId: "r", profile: "mobile", direction: "older", cursor: page.start! });
      page.artifacts.forEach((row) => seen.add(`artifact:${row.id}`));
      page.toolCalls.forEach((row) => seen.add(`tool:${row.id}`));
    }
    expect(page.hasOlder).toBe(false);
    expect(seen).toEqual(ids);
    for (let i = 0; page.hasNewer && i < 5; i++) {
      page = runsRepo.findHistoryPage({ runId: "r", profile: "mobile", direction: "newer", cursor: page.end! });
    }
    expect(page.hasNewer).toBe(false);
    expect(page.toolCalls.at(-1)?.id).toBe(Number([...ids].at(-1)?.split(":")[1]));
  });

  it("bounds escaped Unicode bytes, excludes blobs and duplicate turn bodies, and leaves full text readable in chunks", () => {
    const text = "😀\u0001".repeat(30_000);
    const artifact = createRunArtifact(db, { runId: "r", kind: "report", content: text, blobData: Buffer.alloc(1024 * 1024), createdAt: at(0) });
    createRunTurn(db, { runId: "r", promptContent: text, responseContent: text, startedAt: at(0), createdAt: at(0) });
    for (let i = 0; i < 150; i++) createToolCall(db, { runId: "r", createdAt: at(i, 1000), output: JSON.stringify("\u0001".repeat(8000)) });
    const page = runsRepo.findHistoryPage({ runId: "r", profile: "mobile" });
    expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThanOrEqual(1024 * 1024);
    expect(page.turns).toHaveLength(1);
    expect(page.turns[0]).toMatchObject({ promptContent: null, responseContent: null });
    let oldest = page;
    while (oldest.hasOlder) oldest = runsRepo.findHistoryPage({ runId: "r", profile: "mobile", direction: "older", cursor: oldest.start! });
    const preview = oldest.artifacts.find((row) => row.id === artifact.id)!;
    expect(preview.blobData).toBeNull();
    expect(preview.metadata?.mobileContentDeferred).toEqual({ chars: 60_000 });
    let restored = "", offset: number | null = 0;
    while (offset !== null) {
      const chunk: RunHistoryContentPage = runsRepo.findHistoryContent({ runId: "r", source: "artifact", id: artifact.id, offset })!;
      expect(Array.from(chunk.text)).toHaveLength(Math.min(8192, 60_000 - offset));
      restored += chunk.text;
      offset = chunk.nextOffset;
    }
    expect(restored).toBe(text);
    expect(runsRepo.findHistoryContent({ runId: "other", source: "artifact", id: artifact.id })).toBeNull();
  });

  it("defers large UI outputs without truncating storage, mobile history or another run's data", () => {
    const output = { stdout: "x".repeat(100_000) };
    const call = createToolCall(db, { runId: "r", toolName: "Bash", status: "done", output: JSON.stringify(output) });
    const page = runsRepo.findHistoryPage({ runId: "r", deferToolOutput: true });
    expect(page.toolCalls[0].output).toMatchObject({ type: "mains/deferred-tool-output", chars: JSON.stringify(output).length });
    expect(JSON.stringify(page.toolCalls[0].output).length).toBeLessThan(2500);
    expect(runsRepo.findHistoryPage({ runId: "r" }).toolCalls[0].output).toEqual(output);
    expect(runsRepo.findToolOutput("r", call.id)).toEqual({ output });
    expect(runsRepo.findToolOutput("other-run", call.id)).toBeNull();
  });

  it("opens on 20 complete prompt blocks and keeps unrelated runs out", () => {
    for (let i = 0; i < 45; i++) turn(i);
    turn(100, "another");
    const page = runsRepo.findHistoryPage({ runId: "r" });
    expect(prompts(page)).toEqual(Array.from({ length: 20 }, (_, i) => `prompt-${i + 25}`));
    expect(page.artifacts).toHaveLength(40);
    expect(page.toolCalls).toHaveLength(20);
    expect(page.turns.map((t) => t.turnIndex)).toEqual(Array.from({ length: 20 }, (_, i) => i + 25));
    expect(page.hasOlder).toBe(true);
    expect(page.hasNewer).toBe(false);
  });

  it("pages to the beginning and back with a 60-block bounded window", () => {
    for (let i = 0; i < 65; i++) turn(i);
    let page = runsRepo.findHistoryPage({ runId: "r" });
    const seen = new Set(prompts(page));
    while (page.hasOlder) {
      page = runsRepo.findHistoryPage({ runId: "r", direction: "older", cursor: page.start! });
      expect(prompts(page).length).toBeLessThanOrEqual(60);
      expect(new Set(page.artifacts.map((a) => a.id)).size).toBe(page.artifacts.length);
      prompts(page).forEach((prompt) => seen.add(prompt));
    }
    expect(seen.size).toBe(65);
    expect(prompts(page)[0]).toBe("prompt-0");
    const refresh = runsRepo.findHistoryPage({ runId: "r", direction: "refresh", cursor: page.start! });
    while (page.hasNewer) page = runsRepo.findHistoryPage({ runId: "r", direction: "newer", cursor: page.end! });
    expect(prompts(page).at(-1)).toBe("prompt-64");
    expect(prompts(page)).toHaveLength(60);
    expect(prompts(refresh)).toEqual(prompts(page));
  });

  it("keeps all tool calls in a prompt block", () => {
    createRunArtifact(db, { runId: "r", kind: "user-prompt" as "report", content: "prompt", createdAt: at(0) });
    for (let i = 0; i < 60; i++) createToolCall(db, { runId: "r", createdAt: at(i, 1000), toolName: `tool-${i}` });
    const page = runsRepo.findHistoryPage({ runId: "r" });
    expect(prompts(page)).toEqual(["prompt"]);
    expect(page.toolCalls).toHaveLength(60);
  });

  it("refreshes changed tools in an older window without pulling in new turns", () => {
    for (let i = 0; i < 65; i++) turn(i);
    const latest = runsRepo.findHistoryPage({ runId: "r" });
    const old = runsRepo.findHistoryPage({ runId: "r", direction: "older", cursor: latest.start! });
    const middle = runsRepo.findHistoryPage({ runId: "r", direction: "older", cursor: old.start! });
    const older = runsRepo.findHistoryPage({ runId: "r", direction: "older", cursor: middle.start! });
    turn(65);
    const call = older.toolCalls[0];
    db.update(toolCalls).set({ output: JSON.stringify("updated") }).where(eq(toolCalls.id, call.id)).run();
    const refreshed = runsRepo.findHistoryPage({ runId: "r", direction: "refresh", cursor: older.start!, end: older.end });
    expect(prompts(refreshed)).toEqual(prompts(older));
    expect(refreshed.toolCalls.find((t) => t.id === call.id)?.output).toBe("updated");
    expect(refreshed.hasNewer).toBe(true);
  });

  it("freezes a reading window even when new tools share the last second", () => {
    for (let i = 0; i < 20; i++) turn(i);
    const page = runsRepo.findHistoryPage({ runId: "r" });
    const late = createToolCall(db, { runId: "r", toolName: "late", createdAt: at(19, 2000) });
    const frozen = runsRepo.findHistoryPage({ runId: "r", direction: "refresh", cursor: page.start!, end: historyEndAfter(page.last!) });
    expect(frozen.toolCalls.map((c) => c.id)).not.toContain(late.id);
    expect(frozen.hasNewer).toBe(true);
  });

  it("uses ids to navigate prompts tied at the same timestamp", () => {
    for (let i = 0; i < 42; i++) createRunArtifact(db, { runId: "r", kind: "user-prompt" as "report", content: `prompt-${i}`, createdAt: at(0) });
    let page = runsRepo.findHistoryPage({ runId: "r" });
    const seen = new Set(prompts(page));
    while (page.hasOlder) {
      page = runsRepo.findHistoryPage({ runId: "r", direction: "older", cursor: page.start! });
      prompts(page).forEach((p) => seen.add(p));
    }
    expect(seen.size).toBe(42);
  });

  it("cuts tied rows by source then numeric id, including the start and excluding the end", () => {
    const createdAt = at(1);
    createRunArtifact(db, { runId: "r", id: 8, kind: "report", createdAt });
    createRunArtifact(db, { runId: "r", id: 9, kind: "user-prompt" as "report", createdAt });
    createRunArtifact(db, { runId: "r", id: 10, kind: "report", createdAt });
    for (const id of [8, 9, 10]) createToolCall(db, { runId: "r", id, createdAt });
    const start: RunHistoryCursor = { timestamp: createdAt.getTime(), source: "artifact", id: 9 };
    const end: RunHistoryCursor = { timestamp: createdAt.getTime(), source: "tool", id: 10 };
    const frozen = runsRepo.findHistoryPage({ runId: "r", direction: "refresh", cursor: start, end });
    const activity = runsRepo.findHistoryPage({ runId: "r", profile: "mobile", range: { start, end } });
    for (const page of [frozen, activity]) {
      expect(page).toMatchObject({ start, end });
      expect(page.artifacts.map(row => row.id)).toEqual([9, 10]);
      expect(page.toolCalls.map(row => row.id)).toEqual([8, 9]);
    }
    expect(frozen).toMatchObject({ last: end, hasOlder: true, hasNewer: true });
    expect(activity).toMatchObject({ last: { ...end, id: 9 }, hasOlder: false, hasNewer: false });
  });

  it("anchors a refresh one millisecond after earlier activity despite late voice persistence", () => {
    createToolCall(db, { runId: "r", createdAt: at(1) });
    const later = createToolCall(db, { runId: "r", createdAt: at(3) });
    const earlier = createToolCall(db, { runId: "r", createdAt: at(2) });
    const reply = createRunArtifact(db, { runId: "r", kind: "report", createdAt: at(2) });
    const voiceStartedAt = at(1, 1).getTime();
    const voice = createRunArtifact(db, { runId: "r", kind: "user-prompt" as "report", createdAt: at(8),
      metadata: JSON.stringify({ voice: true, voiceStartedAt }) });
    const cursor: RunHistoryCursor = { timestamp: voiceStartedAt, source: "artifact", id: voice.id };
    const refresh = { runId: "r", direction: "refresh", cursor } as const;
    const desktop = runsRepo.findHistoryPage(refresh);
    const phone = runsRepo.findHistoryPage({ ...refresh, profile: "mobile", conversationWindow: true });
    for (const page of [desktop, phone]) {
      expect(page).toMatchObject({ start: cursor, last: { timestamp: at(3).getTime(), source: "tool", id: later.id }, hasOlder: true });
    }
    expect(desktop.artifacts.map(row => row.id)).toEqual([reply.id, voice.id]);
    expect(desktop.toolCalls.map(row => row.id)).toEqual([later.id, earlier.id]);
    expect(phone.artifacts.map(row => row.id)).toEqual([voice.id, reply.id]);
    expect(phone.toolCalls.map(row => row.id)).toEqual([earlier.id, later.id]);
  });

  it("uses the displayed start time of a voice prompt persisted much later", () => {
    for (let i = 0; i < 40; i++) turn(i);
    const voice = createRunArtifact(db, { runId: "r", kind: "user-prompt" as "report", content: "spoken", createdAt: at(100),
      metadata: JSON.stringify({ voice: true, voiceStartedAt: at(0, 4000).getTime() }) });
    const latest = runsRepo.findHistoryPage({ runId: "r" });
    expect(latest.artifacts.map((a) => a.id)).not.toContain(voice.id);
    const old = runsRepo.findHistoryPage({ runId: "r", direction: "older", cursor: latest.start! });
    expect(old.artifacts.map((a) => a.id)).toContain(voice.id);
  });

  it("includes both voice speakers and bounded work provenance in the phone conversation window", () => {
    const prompt = createRunArtifact(db, { runId: "r", kind: "user-prompt" as "report", content: "Spoken request", createdAt: at(10),
      metadata: JSON.stringify({ voice: true, voiceStartedAt: at(1).getTime(), streamId: "voice-user" }) });
    const reply = createRunArtifact(db, { runId: "r", kind: "report", content: "Spoken answer", createdAt: at(11),
      metadata: JSON.stringify({ voice: true, voiceStartedAt: at(2).getTime(), streamId: "voice-assistant" }) });
    const native = createRunTurn(db, { runId: "r", turnIndex: 1, startedAt: at(1), createdAt: at(1), metadata: JSON.stringify({
      inputSource: "voice", providerTurnId: "native-work", realtimeSessionId: "voice-call", secret: "must-not-project",
    }) });
    const page = runsRepo.findHistoryPage({ runId: "r", profile: "mobile", conversationWindow: true });
    expect(page.artifacts.map(a => a.id)).toEqual([prompt.id, reply.id]);
    expect(page.artifacts.map(a => a.metadata?.streamId)).toEqual(["voice-user", "voice-assistant"]);
    expect(page.turns.find(t => t.id === native.id)?.metadata).toEqual({
      inputSource: "voice", providerTurnId: "native-work", realtimeSessionId: "voice-call",
    });
    expect(JSON.stringify(page)).not.toContain("must-not-project");
  });

  it("loads complete promptless histories and handles empty conversations", () => {
    expect(runsRepo.findHistoryPage({ runId: "r" }).start).toBeNull();
    for (let i = 0; i < 900; i++) createRunArtifact(db, { runId: "r", kind: "log", content: `log-${i}`, createdAt: at(i) });
    const page = runsRepo.findHistoryPage({ runId: "r" });
    expect(page.artifacts).toHaveLength(900);
    expect(page.hasOlder).toBe(false);
    expect(page.hasNewer).toBe(false);
  });

  it("validates navigation inputs before querying", () => {
    expect(() => validateHistoryRequest({ runId: "r", direction: "older" })).toThrow("cursor is required");
    const cursor: RunHistoryCursor = { timestamp: 1, source: "tool", id: 1 };
    expect(() => validateHistoryRequest({ runId: "r", cursor: { ...cursor, id: NaN } })).toThrow("Invalid history cursor");
    expect(() => validateHistoryRequest({ runId: "r", cursor, end: { ...cursor, timestamp: 0 } })).toThrow("Invalid history window");
    expect(() => validateHistoryContentRequest({ runId: "r", source: "artifact", id: 1, offset: -1 })).toThrow("Invalid conversation content");
  });

  it("sends the active plan and visible turn summaries without bodies or stored patches", () => {
    const files = [{ path: "src/app.ts", status: "modified", additions: 3, deletions: 1, binary: false }];
    const first = createRunTurn(db, { runId: "r", turnIndex: 0, status: "completed", startedAt: at(0), endedAt: at(1), createdAt: at(0) });
    const plan = { providerTurnId: "native-turn", steps: [{ step: "Verify the change", status: "in_progress" }] };
    const active = createRunTurn(db, { runId: "r", turnIndex: 1, status: "active", startedAt: at(2), createdAt: at(2), metadata: JSON.stringify({ codexPlan: plan, internal: "private" }) });
    for (const item of [first, active]) createRunArtifact(db, { runId: "r", kind: "report", content: "reply", createdAt: item.startedAt!, metadata: JSON.stringify({ turnId: item.id }) });
    db.insert(runTurnChanges).values({ id: "changes", runId: "r", turnId: first.id, filesJson: JSON.stringify(files), additions: 3, deletions: 1, diffText: "patch".repeat(100_000) }).run();
    const page = runsRepo.findHistoryPage({ runId: "r", profile: "mobile" });
    expect(page.turns).toHaveLength(2);
    expect(page.turns[0].changes).toMatchObject({ files, additions: 3, deletions: 1, fileCount: 1 });
    expect(page.turns[1].metadata).toEqual({ codexPlan: plan });
    expect(page.turns.every((item) => item.promptContent === null && item.responseContent === null)).toBe(true);
    expect(JSON.stringify(page)).not.toContain("patchpatch");
  });

  it("reads a stored turn patch in bounded Unicode chunks and checks the owning run", () => {
    const item = createRunTurn(db, { runId: "r" });
    const diffText = "diff --git a/file b/file\n" + "😀+new line\n".repeat(3000);
    db.insert(runTurnChanges).values({ id: "changes", runId: "r", turnId: item.id, filesJson: "[]", diffText }).run();
    let restored = "", offset: number | null = 0;
    while (offset !== null) {
      const page: RunHistoryContentPage = runsRepo.findHistoryContent({ runId: "r", source: "turn-diff", id: item.id, offset })!;
      expect(Array.from(page.text).length).toBeLessThanOrEqual(8192);
      restored += page.text;
      offset = page.nextOffset;
    }
    expect(restored).toBe(diffText);
    expect(runsRepo.findHistoryContent({ runId: "another-run", source: "turn-diff", id: item.id })).toBeNull();
    expect(() => validateHistoryContentRequest({ runId: "r", source: "turn-diff", id: item.id, offset: -1 })).toThrow();
  });

  it("budgets turn summaries together with rows and keeps oversized file counts accurate", () => {
    const largeFiles = Array.from({ length: 400 }, (_, i) => ({ path: `file-${i}`, status: "modified", additions: 1, deletions: 0, binary: false }));
    const plan = { providerTurnId: "native", steps: [{ step: "\u0001".repeat(2000), status: "pending" }] };
    for (let i = 0; i < 120; i++) {
      const item = createRunTurn(db, { runId: "r", turnIndex: i, startedAt: at(i), createdAt: at(i), metadata: JSON.stringify({ codexPlan: plan }) });
      createRunArtifact(db, { runId: "r", kind: "report", content: "\u0001".repeat(2000), createdAt: at(i), metadata: JSON.stringify({ turnId: item.id }) });
      db.insert(runTurnChanges).values({ id: `changes-${i}`, runId: "r", turnId: item.id, filesJson: JSON.stringify(largeFiles), diffText: "huge".repeat(100_000) }).run();
    }
    let page = runsRepo.findHistoryPage({ runId: "r", profile: "mobile" });
    const seen = new Set(page.artifacts.map((row) => row.id));
    for (let i = 0; i < 10; i++) {
      expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThanOrEqual(1024 * 1024);
      expect(page.turns.at(-1)?.changes).toMatchObject({ files: [], fileCount: 400 });
      for (const artifact of page.artifacts) expect(page.turns.some((item) => item.id === artifact.metadata?.turnId)).toBe(true);
      if (!page.hasOlder) break;
      page = runsRepo.findHistoryPage({ runId: "r", profile: "mobile", direction: "older", cursor: page.start! });
      page.artifacts.forEach((row) => seen.add(row.id));
    }
    expect(seen.size).toBe(120);
  });
});
