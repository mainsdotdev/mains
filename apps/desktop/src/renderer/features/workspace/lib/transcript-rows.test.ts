import { describe, it, expect } from "vitest";
import { HTML_APP_ARTIFACT_SOURCE } from "@mains/contracts/html-apps";
import { groupEvents } from "./group-events";
import { mergeRunEvents } from "./run-event-mappers";
import {
  buildTurnRenderRows,
  matchPromptTurns,
  matchTurnsToGroups,
  lastPromptSuggestionIndex,
} from "./transcript-rows";
import type { RunEvent } from "../types";
import type { RunTurn } from "@/lib/redux/api";

function ev(partial: Partial<RunEvent> & { id: string }): RunEvent {
  return {
    type: "artifact",
    content: "",
    timestamp: new Date(partial.id.length * 1000),
    ...partial,
  };
}

/**
 * A turn with enough segments to collapse: prompt, a Write, a reply, then a
 * second reply. Everything before the last reply is what the accordion hides.
 */
function turnWithFileWrite(): RunEvent[] {
  return [
    ev({ id: "u1", content: "write the list", metadata: { kind: "user-prompt" } }),
    ev({
      id: "w1",
      type: "tool_call",
      content: "Write: list.md",
      metadata: { status: "done", toolName: "Write" },
    }),
    ev({ id: "r1", content: "created it", metadata: { kind: "report" } }),
    ev({ id: "r2", content: "anything else?", metadata: { kind: "report" } }),
  ];
}

const writeGroupIndex = (groups: ReturnType<typeof groupEvents>) =>
  groups.findIndex((g) => g.events.some((e) => e.id === "w1"));

function turn(turnIndex: number, model: string | null): RunTurn {
  return {
    id: turnIndex + 1,
    runId: "run-1",
    turnIndex,
    promptContent: null,
    responseContent: null,
    startedAt: null,
    endedAt: null,
    elapsedMs: null,
    status: "completed",
    inputTokens: null,
    outputTokens: null,
    cacheReadTokens: null,
    cacheWriteTokens: null,
    costMicros: null,
    model,
    modelUsage: null,
    metadata: null,
    changes: null,
    createdAt: turnIndex,
  };
}

describe("buildTurnRenderRows — deliverable breakout", () => {
  it("groups RegisterApp with adjacent tools when the preview card has the same timestamp", () => {
    const runId = "run-1";
    const artifacts = [
      { id: 1, runId, kind: "user-prompt", createdAt: 1_000 },
      { id: 2, runId, kind: "report", createdAt: 2_000 },
      { id: 3, runId, kind: "file", createdAt: 4_000,
        metadata: { source: HTML_APP_ARTIFACT_SOURCE, appName: "Stillwater" } },
      { id: 4, runId, kind: "report", createdAt: 5_000, metadata: { messagePhase: "final_answer" } },
    ];
    const read = { id: 1, runId, toolName: "Read", status: "done", createdAt: 3_000 };
    const register = { id: 2, runId, toolName: "RegisterApp", status: "done", createdAt: 4_000 };
    const live = mergeRunEvents([], artifacts, [read]);
    const groups = groupEvents(mergeRunEvents(live, [], [register]));

    expect(groups[2]).toMatchObject({ type: "tool_calls", events: [{ id: "tool-1" }, { id: "tool-2" }] });
    const rows = buildTurnRenderRows(groups);
    expect(rows[1]).toMatchObject({ kind: "accordion", previousSegments: [[1, 2]],
      previousToolSummary: "2 tool calls", messageBreakoutIndices: [3], lastSegment: [4] });
    expect(buildTurnRenderRows(groupEvents(mergeRunEvents([], artifacts, [read, register])))).toEqual(rows);
  });

  it("keeps async questions reachable in their original position after a confirmed final answer", () => {
    const groups = groupEvents([
      ev({ id: "u", metadata: { kind: "user-prompt" } }),
      ev({ id: "progress", content: "Checking", metadata: { kind: "report" } }),
      ev({ id: "final", content: "Done", metadata: { kind: "report", messagePhase: "final_answer" } }),
      ev({ id: "question", content: "Continue?", metadata: { kind: "report", source: "codex_async_questions" } }),
      ev({ id: "later", content: "More background work", metadata: { kind: "report" } }),
    ]);
    const rows = buildTurnRenderRows(groups);
    expect(rows.find((row) => row.kind === "flat" && row.indices.includes(3))).toEqual({ kind: "flat", indices: [3] });
    const collapsed = rows.flatMap((row) => row.kind === "accordion" ? row.previousSegments.flat() : []);
    expect(collapsed).not.toContain(3);
    const visible = rows.flatMap((row) => row.kind === "flat" ? row.indices : [...row.messageBreakoutIndices, ...row.lastSegment]);
    expect(visible.indexOf(2)).toBeLessThan(visible.indexOf(3));
    expect(visible.indexOf(3)).toBeLessThan(visible.indexOf(4));
  });

  it("leaves compaction visible in chronological order between collapsed activity on both sides", () => {
    const groups = groupEvents([
      ev({ id: "u", metadata: { kind: "user-prompt" } }),
      ev({ id: "r1", content: "Before", metadata: { kind: "report" } }),
      ev({ id: "t1", type: "tool_call", metadata: { status: "done" } }),
      ev({ id: "r2", content: "Before again", metadata: { kind: "report" } }),
      ev({ id: "c", type: "log", content: "Context compacted", metadata: { source: "context_compaction", level: "info" } }),
      ev({ id: "r3", content: "After", metadata: { kind: "report" } }),
      ev({ id: "t2", type: "tool_call", metadata: { status: "done" } }),
      ev({ id: "r4", content: "After again", metadata: { kind: "report" } }),
    ]);
    const rows = buildTurnRenderRows(groups);
    expect(rows.map((row) => row.kind)).toEqual(["flat", "accordion", "flat", "accordion"]);
    expect(rows[2]).toEqual({ kind: "flat", indices: [4] });
    const before = rows[1];
    const after = rows[3];
    expect(before.kind === "accordion" && [...before.previousSegments.flat(), ...before.lastSegment]).toEqual([1, 2, 3]);
    expect(after.kind === "accordion" && [...after.previousSegments.flat(), ...after.lastSegment]).toEqual([5, 6, 7]);
  });

  // Every mode now: the file is reachable from its artifact card and from
  // the agent's own prose link, so the write row has nothing left to offer
  // that would justify a place outside the accordion.
  it("collapses a file write into the accordion", () => {
    const groups = groupEvents(turnWithFileWrite());
    const rows = buildTurnRenderRows(groups);
    const accordion = rows.find((r) => r.kind === "accordion");

    expect(accordion).toBeDefined();
    if (accordion?.kind !== "accordion") return;
    expect(accordion.messageBreakoutIndices).not.toContain(
      writeGroupIndex(groups),
    );
    expect(accordion.previousSegments.flat()).toContain(writeGroupIndex(groups));
  });

  it("keeps an interactive visualization outside the collapsed accordion", () => {
    const events = turnWithFileWrite();
    events[2] = ev({
      id: "viz1",
      metadata: { kind: "visualization", path: "/tmp/chart.html" },
    });
    const groups = groupEvents(events);
    const visualizationIndex = groups.findIndex((group) =>
      group.events.some((event) => event.id === "viz1"),
    );
    const rows = buildTurnRenderRows(groups);
    const accordion = rows.find((row) => row.kind === "accordion");

    expect(accordion).toBeDefined();
    if (accordion?.kind !== "accordion") return;
    expect(accordion.messageBreakoutIndices).toContain(visualizationIndex);
    expect(accordion.previousSegments.flat()).not.toContain(
      visualizationIndex,
    );
  });

  it("keeps an MCP App visible outside the collapsed turn accordion", () => {
    const events = [
      ev({
        id: "u1",
        content: "find a flight",
        metadata: { kind: "user-prompt" },
      }),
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
      ev({ id: "r1", content: "Live fares are ready.", metadata: { kind: "report" } }),
      ev({ id: "r2", content: "Here is the cheapest option.", metadata: { kind: "report" } }),
    ];
    const groups = groupEvents(events);
    const appIndex = groups.findIndex((group) => group.type === "mcp_app");
    const rows = buildTurnRenderRows(groups);
    const accordion = rows.find((row) => row.kind === "accordion");

    expect(appIndex).toBeGreaterThan(-1);
    expect(accordion).toBeDefined();
    if (accordion?.kind !== "accordion") return;
    expect(accordion.messageBreakoutIndices).toContain(appIndex);
    expect(accordion.previousSegments.flat()).not.toContain(appIndex);
    expect(accordion.previousToolSummary).toBe("");
  });

  it("keeps only the latest version of the same document visible", () => {
    const events = [
      ev({
        id: "u1",
        content: "create a pitch deck",
        metadata: { kind: "user-prompt" },
      }),
      ev({
        id: "d1",
        metadata: {
          kind: "document",
          path: "/work/build/preview/mains_pitch_deck.pptx",
          fileName: "mains_pitch_deck.pptx",
        },
      }),
      ev({
        id: "t1",
        type: "tool_call",
        content: "Bash: refine deck",
        metadata: { status: "done", toolName: "Bash" },
      }),
      ev({
        id: "d2",
        metadata: {
          kind: "document",
          path: "/work/final/mains-pitch-deck.pptx",
          fileName: "mains-pitch-deck.pptx",
        },
      }),
      ev({
        id: "r1",
        content: "The presentation is ready.",
        metadata: { kind: "report" },
      }),
    ];
    const groups = groupEvents(events);
    const firstDocument = groups.findIndex((group) =>
      group.events.some((event) => event.id === "d1"),
    );
    const finalDocument = groups.findIndex((group) =>
      group.events.some((event) => event.id === "d2"),
    );
    const rows = buildTurnRenderRows(groups);
    const accordion = rows.find((row) => row.kind === "accordion");

    expect(accordion).toBeDefined();
    if (accordion?.kind !== "accordion") return;
    expect(accordion.messageBreakoutIndices).toEqual([finalDocument]);
    expect(accordion.previousSegments.flat()).toContain(firstDocument);
  });

  // The real shape of a presentation run: three scratch renders under a hidden
  // build directory and one file in the folder the answer points at. Before
  // this rule each of the four took a card of its own.
  it("leaves working copies inside the accordion", () => {
    const events = [
      ev({
        id: "u1",
        content: "create a pitch deck",
        metadata: { kind: "user-prompt" },
      }),
      ev({
        id: "d1",
        metadata: {
          kind: "document",
          path: "/work/.build/pptx/mains_pitch.pptx",
          fileName: "mains_pitch.pptx",
          working: true,
        },
      }),
      ev({
        id: "t1",
        type: "tool_call",
        content: "Bash: refine deck",
        metadata: { status: "done", toolName: "Bash" },
      }),
      ev({
        id: "d2",
        metadata: {
          kind: "document",
          path: "/work/deliverables/mains-pitch-deck.pptx",
          fileName: "mains-pitch-deck.pptx",
        },
      }),
      ev({
        id: "t2",
        type: "tool_call",
        content: "Bash: render the handout",
        metadata: { status: "done", toolName: "Bash" },
      }),
      ev({
        id: "d3",
        metadata: {
          kind: "document",
          path: "/work/.build/final-pdf/mains-pitch-deck.pdf",
          fileName: "mains-pitch-deck.pdf",
          working: true,
        },
      }),
      ev({
        id: "r1",
        content: "The presentation is ready.",
        metadata: { kind: "report" },
      }),
    ];
    const groups = groupEvents(events);
    const groupOf = (id: string) =>
      groups.findIndex((group) => group.events.some((event) => event.id === id));
    const rows = buildTurnRenderRows(groups);
    const accordion = rows.find((row) => row.kind === "accordion");

    expect(accordion).toBeDefined();
    if (accordion?.kind !== "accordion") return;
    expect(accordion.messageBreakoutIndices).toEqual([groupOf("d2")]);
    expect(accordion.previousSegments.flat()).toContain(groupOf("d1"));
    expect(accordion.previousSegments.flat()).toContain(groupOf("d3"));
  });

  // A late scratch render shares its key with the deliverable. If it could
  // claim that key the real card would be suppressed as "not the latest" while
  // the working copy is never shown either — the turn would end with no
  // document at all.
  it("does not let a working copy shadow the deliverable it was rendered from", () => {
    const events = [
      ev({ id: "u1", content: "deck please", metadata: { kind: "user-prompt" } }),
      ev({
        id: "d1",
        metadata: {
          kind: "document",
          path: "/work/deliverables/deck.pptx",
          fileName: "deck.pptx",
        },
      }),
      ev({
        id: "t1",
        type: "tool_call",
        content: "Bash: re-render",
        metadata: { status: "done", toolName: "Bash" },
      }),
      ev({
        id: "d2",
        metadata: {
          kind: "document",
          path: "/work/.build/deck.pptx",
          fileName: "deck.pptx",
          working: true,
        },
      }),
      ev({ id: "r1", content: "Done.", metadata: { kind: "report" } }),
    ];
    const groups = groupEvents(events);
    const deliverable = groups.findIndex((group) =>
      group.events.some((event) => event.id === "d1"),
    );
    const rows = buildTurnRenderRows(groups);
    const accordion = rows.find((row) => row.kind === "accordion");

    expect(accordion).toBeDefined();
    if (accordion?.kind !== "accordion") return;
    expect(accordion.messageBreakoutIndices).toEqual([deliverable]);
  });

  // An image the agent opened stays inside the turn; one it produced does not.
  it("keeps viewed images out of the breakout, generated ones in", () => {
    const events = [
      ev({ id: "u1", content: "make a chart", metadata: { kind: "user-prompt" } }),
      ev({
        id: "i1",
        metadata: {
          kind: "image",
          path: "/work/assets/logo.png",
          fileName: "logo.png",
          viewed: true,
        },
      }),
      ev({
        id: "t1",
        type: "tool_call",
        content: "Bash: plot",
        metadata: { status: "done", toolName: "Bash" },
      }),
      ev({
        id: "i2",
        metadata: {
          kind: "image",
          path: "/work/chart.png",
          fileName: "chart.png",
        },
      }),
      ev({ id: "r1", content: "Here it is.", metadata: { kind: "report" } }),
    ];
    const groups = groupEvents(events);
    const groupOf = (id: string) =>
      groups.findIndex((group) => group.events.some((event) => event.id === id));
    const rows = buildTurnRenderRows(groups);
    const accordion = rows.find((row) => row.kind === "accordion");

    expect(accordion).toBeDefined();
    if (accordion?.kind !== "accordion") return;
    expect(accordion.messageBreakoutIndices).toEqual([groupOf("i2")]);
    expect(accordion.previousSegments.flat()).toContain(groupOf("i1"));
  });
});

describe("final-answer transcript layout", () => {
  const prompt = () => ev({ id: "prompt", metadata: { kind: "user-prompt" } });
  const report = (id: string, messagePhase?: string) => ev({ id, content: id, metadata: { kind: "report", messagePhase } });

  it.each(["commentary", "partial_answer"])("keeps the confirmed final answer outside even when %s arrives afterward", (phase) => {
    const rows = buildTurnRenderRows(groupEvents([prompt(), report("progress", "commentary"),
      report("final", "final_answer"), report("late", phase)]));
    const row = rows[1];
    expect(row.kind).toBe("accordion");
    if (row.kind !== "accordion") return;
    expect(row.lastSegment).toEqual([2]);
    expect(row.previousSegments.flat()).toEqual([1, 3]);
    expect(row.previousMessageCount).toBe(2);
  });

  it("keeps every block of a split final reply visible", () => {
    const rows = buildTurnRenderRows(groupEvents([prompt(), report("progress", "commentary"),
      report("final-1", "final_answer"), report("final-2", "final_answer"),
      ev({ id: "image", metadata: { kind: "image" }, content: "/tmp/output.png" })]));
    const row = rows[1];
    expect(row.kind).toBe("accordion");
    if (row.kind !== "accordion") return;
    expect(row.lastSegment).toEqual([2, 3]);
    expect(row.messageBreakoutIndices).toEqual([4]);
    expect(row.previousSegments.flat()).toEqual([1]);
  });

  it("folds prefix tools when the only reply is a confirmed final answer", () => {
    const rows = buildTurnRenderRows(groupEvents([prompt(),
      ev({ id: "tool", type: "tool_call", metadata: { status: "done" } }), report("final", "final_answer")]));
    const row = rows[1];
    expect(row.kind).toBe("accordion");
    if (row.kind !== "accordion") return;
    expect(row.previousToolSummary).toBe("1 tool call");
    expect(row.previousMessageCount).toBe(0);
    expect(row.lastSegment).toEqual([2]);
  });

  it.each([undefined, "commentary", "partial_answer", "unknown"])("falls back to the latest reply without confirmed final evidence (%s)", (phase) => {
    const rows = buildTurnRenderRows(groupEvents([prompt(), report("first", phase), report("last", phase)]));
    const row = rows[1];
    expect(row.kind).toBe("accordion");
    if (row.kind !== "accordion") return;
    expect(row.lastSegment).toEqual([2]);
    expect(row.previousSegments.flat()).toEqual([1]);
  });
});

describe("follow-up transcript layout", () => {
  const suggestion = (id = "suggestion") => ev({ id, content: "pdf olarak da hazırla", metadata: { kind: "prompt_suggestion" } });
  const reply = (id = "final", messagePhase: string | null = "final_answer") => ev({ id, content: "CV is ready", metadata: { kind: "report", messagePhase: messagePhase ?? undefined } });
  const prompt = (id = "prompt") => ev({ id, metadata: { kind: "user-prompt" } });
  const tool = () => ev({ id: "tool", type: "tool_call", content: "Write: CV.md", metadata: { status: "done" } });

  it.each(["document", "image", "visualization"])("keeps the suggestion outside the accordion when a %s follows the confirmed final answer", (kind) => {
    const groups = groupEvents([prompt(), tool(), reply(),
      ev({ id: "deliverable", metadata: { kind, path: "/tmp/CV.md", outputSelected: true } }), suggestion()]);
    const row = buildTurnRenderRows(groups)[1];
    const at = (id: string) => groups.findIndex((group) => group.events.some((event) => event.id === id));
    expect(row.kind).toBe("accordion");
    if (row.kind !== "accordion") return;
    expect(row.previousSegments.flat()).toEqual([at("tool")]);
    expect(row.messageBreakoutIndices).toEqual([at("deliverable")]);
    expect(row.lastSegment).toEqual([at("final")]);
    expect(row.suggestionIndices).toEqual([at("suggestion")]);
    expect(row.previousToolSummary).toBe("1 tool call");
    expect(row.previousMessageCount).toBe(0);
  });

  it.each(["before", "after"])("places a follow-up after the reply when it arrives %s the reply", (position) => {
    const events = [prompt(), tool(), ...(position === "before" ? [suggestion(), reply()] : [reply(), suggestion()])];
    const groups = groupEvents(events);
    const row = buildTurnRenderRows(groups)[1];
    const at = (id: string) => groups.findIndex((group) => group.events.some((event) => event.id === id));
    expect(row.kind).toBe("accordion");
    if (row.kind !== "accordion") return;
    expect(row.previousSegments.flat()).toEqual([at("tool")]);
    expect(row.lastSegment).toEqual([at("final")]);
    expect(row.suggestionIndices).toEqual([at("suggestion")]);
  });

  it("keeps every suggestion once after a split final answer and late commentary", () => {
    const groups = groupEvents([prompt(), reply("first"), suggestion("s1"), reply("second"),
      suggestion("s2"), reply("late", "commentary")]);
    const row = buildTurnRenderRows(groups)[1];
    expect(row.kind).toBe("accordion");
    if (row.kind !== "accordion") return;
    expect(row.previousSegments.flat()).toEqual([5]);
    expect(row.lastSegment).toEqual([1, 3]);
    expect(row.suggestionIndices).toEqual([2, 4]);
    const indices = [...row.previousSegments.flat(), ...row.lastSegment, ...row.suggestionIndices!];
    expect(indices.sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5]);
  });

  it("keeps a single historical reply flat with its suggestion afterward", () => {
    const rows = buildTurnRenderRows(groupEvents([prompt(), suggestion(), reply("legacy", null)]));
    expect(rows).toEqual([
      { kind: "flat", indices: [0] },
      { kind: "flat", indices: [2], suggestionIndices: [1] },
    ]);
  });

  it("keeps each suggestion in its own turn before the next user prompt", () => {
    const rows = buildTurnRenderRows(groupEvents([prompt("p1"), tool(), reply("r1"), suggestion("s1"),
      prompt("p2"), reply("r2"), suggestion("s2")]));
    expect(rows[1].suggestionIndices).toEqual([3]);
    expect(rows[2]).toEqual({ kind: "flat", indices: [4] });
    expect(rows[3]).toEqual({ kind: "flat", indices: [5], suggestionIndices: [6] });
  });

  it("keeps a suggestion available when final content arrives after it", () => {
    const groups = groupEvents([prompt(), tool(), suggestion(), reply(),
      ev({ id: "document", metadata: { kind: "document", path: "/tmp/CV.md" } })]);
    expect(lastPromptSuggestionIndex(groups)).toBe(2);
  });

  it("hides the previous suggestion after a user sends another message", () => {
    expect(lastPromptSuggestionIndex(groupEvents([prompt("p1"), reply("r1"), suggestion(), prompt("p2"), reply("r2")]))).toBe(-1);
  });

  it("uses the latest suggestion offered after the new user message", () => {
    expect(lastPromptSuggestionIndex(groupEvents([prompt("p1"), reply("r1"), suggestion("s1"),
      prompt("p2"), suggestion("s2"), reply("r2")]))).toBe(4);
  });

  it("does not invent a follow-up for an empty or suggestion-free transcript", () => {
    expect(lastPromptSuggestionIndex([])).toBe(-1);
    expect(lastPromptSuggestionIndex(groupEvents([prompt(), reply()]))).toBe(-1);
  });

  it("keeps the same layout when a final-answer phase and projected document arrive in a history refresh", () => {
    const stored = (id: number, kind: string, content: string, metadata: Record<string, unknown> = {}) => ({
      id, runId: "claude-run", kind, content, metadata: JSON.stringify(metadata), createdAt: new Date(10_000),
    });
    const artifacts = [stored(1, "user-prompt", "Review my CV"), stored(2, "report", "CV is ready", { providerMessageId: "reply" }),
      stored(3, "prompt_suggestion", "pdf olarak da hazırla")];
    const live = mergeRunEvents([], artifacts, []);
    const complete = [artifacts[0], stored(2, "report", "CV is ready", { providerMessageId: "reply", messagePhase: "final_answer" }),
      artifacts[2], stored(-12, "document", "", { outputSelected: true, path: "/tmp/CV.md", outputAnchor: { source: "artifact", id: 2 } })];
    const refreshed = mergeRunEvents(live, complete, []);
    const reopened = mergeRunEvents([], complete, []);
    expect(refreshed.map((event) => event.metadata?.kind)).toEqual(["user-prompt", "report", "document", "prompt_suggestion"]);
    const groups = groupEvents(refreshed);
    expect(buildTurnRenderRows(groups)).toEqual([
      { kind: "flat", indices: [0] },
      { kind: "flat", indices: [2, 1], suggestionIndices: [3] },
    ]);
    expect(buildTurnRenderRows(groupEvents(reopened))).toEqual(buildTurnRenderRows(groups));
  });

  it("offsets suggestion indices after a compaction boundary", () => {
    const groups = groupEvents([ev({ id: "compaction", type: "log", metadata: { source: "context_compaction", level: "info" } }),
      prompt(), tool(), reply(), suggestion()]);
    const rows = buildTurnRenderRows(groups);
    const row = rows[2];
    expect(row.kind).toBe("accordion");
    if (row.kind !== "accordion") return;
    expect(row.previousSegments).toEqual([[2]]);
    expect(row.lastSegment).toEqual([3]);
    expect(row.suggestionIndices).toEqual([4]);
  });

  it("keeps tool-only and suggestion-only transcripts reachable without an empty accordion", () => {
    expect(buildTurnRenderRows(groupEvents([tool(), suggestion()]))).toEqual([
      { kind: "flat", indices: [0], suggestionIndices: [1] },
    ]);
    expect(buildTurnRenderRows(groupEvents([suggestion()]))).toEqual([{ kind: "flat", indices: [0] }]);
  });
});

describe("matchTurnsToGroups", () => {
  it("binds the exact Codex reply even when two turns end within the same second", () => {
    const groups = groupEvents([1, 2].flatMap((id) => [
      ev({ id: `p${id}`, timestamp: new Date(1000), content: "question", metadata: { kind: "user-prompt", turnId: id } }),
      ev({ id: `a${id}`, timestamp: new Date(1000), content: `answer ${id}`, metadata: { kind: "report", source: "agent_message", turnId: id } }),
    ]));
    const turns = [0, 1].map((index) => ({ ...turn(index, "codex"), endedAt: 1, elapsedMs: 200, metadata: { providerTurnId: `native-${index}` } }));
    const sessions = matchTurnsToGroups(groups, turns, undefined, true);
    expect([...sessions].map(([index, info]) => [groups[index].events[0].id, info.forkTurnId, info.responseContent]))
      .toEqual([["a1", "native-0", "answer 1"], ["a2", "native-1", "answer 2"]]);
    expect(matchTurnsToGroups(groups, [{ ...turns[0], metadata: null }, turns[1]]).get(1)?.forkTurnId).toBeUndefined();
    expect(matchTurnsToGroups(groups, [{ ...turns[0], status: "active" }]).size).toBe(0);
  });

  it("keeps a verified reply after an aborted attempt and a rounded end timestamp", () => {
    const groups = groupEvents([
      ev({ id: "aborted", timestamp: new Date(1000), metadata: { kind: "user-prompt", turnId: 1 } }),
      ev({ id: "retry", timestamp: new Date(1200), metadata: { kind: "user-prompt", turnId: 2 } }),
      ev({ id: "reply", timestamp: new Date(1875), content: "answer", metadata: { kind: "report", source: "agent_message", turnId: 2 } }),
    ]);
    const sessions = matchTurnsToGroups(groups, [
      { ...turn(0, "codex"), endedAt: 1, elapsedMs: 0, metadata: null },
      { ...turn(1, "codex"), endedAt: 1, elapsedMs: 675, metadata: { providerTurnId: "retry-turn" } },
    ]);
    expect(sessions.get(2)).toMatchObject({ responseContent: "answer", forkTurnId: "retry-turn" });
  });

  it("keeps inherited history copyable and separate from this chat's first real answer", () => {
    const groups = groupEvents([
      ev({ id: "parent-p", content: "previous", metadata: { kind: "user-prompt", forkHistory: true } }),
      ev({ id: "parent-a", content: "context", metadata: { kind: "report", forkHistory: true, forkTurnId: "original" } }),
      ev({ id: "p", content: "new", metadata: { kind: "user-prompt", turnId: 1 } }),
      ev({ id: "a", content: "reply", metadata: { kind: "report", turnId: 1, source: "agent_message" } }),
    ]);
    const idle = matchTurnsToGroups(groups.slice(0, 2), [], undefined, true);
    expect(idle.get(1)).toMatchObject({ responseContent: "context", forkTurnId: "original", elapsed: 0 });
    const resumed = matchTurnsToGroups(groups, [{ ...turn(0, "codex"), endedAt: 50, elapsedMs: 100,
      metadata: { providerTurnId: "fresh" } }], undefined, true);
    expect(resumed.get(1)).toEqual(idle.get(1));
    expect(resumed.get(3)).toMatchObject({ responseContent: "reply", forkTurnId: "fresh" });
  });

  it.each([true, false])("keeps the footer below the final answer and above its follow-up (backend turn: %s)", (withTurn) => {
    const groups = groupEvents([
      ev({ id: "prompt", timestamp: new Date(1000), metadata: { kind: "user-prompt" } }),
      ev({ id: "tool", timestamp: new Date(2000), type: "tool_call", metadata: { status: "done" } }),
      ev({ id: "final", timestamp: new Date(4000), content: "CV is ready", metadata: { kind: "report", messagePhase: "final_answer" } }),
      ev({ id: "document", timestamp: new Date(4000), metadata: { kind: "document", path: "/tmp/CV.md", outputSelected: true } }),
      ev({ id: "suggestion", timestamp: new Date(5000), content: "pdf olarak da hazırla", metadata: { kind: "prompt_suggestion" } }),
    ]);
    const final = groups.findIndex((group) => group.events.some((event) => event.id === "final"));
    const turns = withTurn ? [{ ...turn(0, "claude"), elapsedMs: 4000, endedAt: 5 }] : [];
    const sessions = matchTurnsToGroups(groups, turns, new Date(1000), true);
    expect([...sessions.keys()]).toEqual([final]);
    expect(sessions.get(final)?.responseContent).toContain("CV is ready");
    expect(sessions.get(final)?.responseContent).not.toContain("pdf olarak da hazırla");
  });

  it.each([true, false])("gives a turn that only compacts no footer, as Codex never shows one (backend turn: %s)", (withTurn) => {
    const compaction = (id: string, phase: string, at: number, turnId: number) => ev({
      id, type: "log", timestamp: new Date(at), content: "Context compacted",
      metadata: { source: "context_compaction", itemId: `compaction-${turnId}`, phase },
    });
    const groups = groupEvents([
      ev({ id: "p1", timestamp: new Date(1000), content: "/compact", metadata: { kind: "user-prompt", turnId: 1 } }),
      compaction("c1-start", "start", 2000, 1),
      compaction("c1-done", "complete", 9000, 1),
      ev({ id: "p2", timestamp: new Date(10000), content: "go on", metadata: { kind: "user-prompt", turnId: 2 } }),
      compaction("c2-start", "start", 11000, 2),
      compaction("c2-done", "complete", 12000, 2),
      ev({ id: "a2", timestamp: new Date(13000), content: "done", metadata: { kind: "report", source: "agent_message", turnId: 2 } }),
    ]);
    expect(groups.map((group) => group.type)).toEqual(["info", "context_compaction", "info", "context_compaction", "response"]);
    const turns = withTurn ? [
      { ...turn(0, "claude"), endedAt: 9, elapsedMs: 8000 },
      { ...turn(1, "claude"), endedAt: 13, elapsedMs: 3000 },
    ] : [];
    const sessions = matchTurnsToGroups(groups, turns, new Date(1000), true);
    expect([...sessions.keys()].map((index) => groups[index].events[0].id)).toEqual(["a2"]);
  });

  it.each([true, false])("ignores Claude's hidden /compact output echo after the boundary (backend turn: %s)", (withTurn) => {
    const groups = groupEvents([
      ev({ id: "p1", timestamp: new Date(1000), content: "/compact", metadata: { kind: "user-prompt", turnId: 1 } }),
      ev({ id: "c1-start", type: "log", timestamp: new Date(2000), content: "Compacting context…",
        metadata: { source: "context_compaction", itemId: "compaction-1", phase: "start" } }),
      ev({ id: "c1-done", type: "log", timestamp: new Date(9000), content: "Context compacted",
        metadata: { source: "context_compaction", itemId: "compaction-1", phase: "complete" } }),
      ev({ id: "echo", type: "log", timestamp: new Date(9000), content: "<local-command-stdout>Compacted </local-command-stdout>",
        metadata: { level: "sdk-user" } }),
      ev({ id: "p2", timestamp: new Date(10000), content: "go on", metadata: { kind: "user-prompt", turnId: 2 } }),
      ev({ id: "a2", timestamp: new Date(13000), content: "done", metadata: { kind: "report", source: "agent_message", turnId: 2 } }),
    ]);
    expect(groups.map((group) => group.events[0].id)).toEqual(["p1", "c1-done", "echo", "p2", "a2"]);
    const turns = withTurn ? [
      { ...turn(0, "claude"), endedAt: 9, elapsedMs: 72000 },
      { ...turn(1, "claude"), endedAt: 13, elapsedMs: 3000 },
    ] : [];
    const sessions = matchTurnsToGroups(groups, turns, new Date(1000), true);
    expect([...sessions.keys()].map((index) => groups[index].events[0].id)).toEqual(["a2"]);
  });

  it.each([true, false])("puts the footer after the visible final answer when a later image breaks out (backend turn: %s)", (withTurn) => {
    const groups = groupEvents([
      ev({ id: "prompt", timestamp: new Date(1000), metadata: { kind: "user-prompt" } }),
      ev({ id: "progress", timestamp: new Date(2000), content: "Working", metadata: { kind: "report", messagePhase: "commentary" } }),
      ev({ id: "tool", timestamp: new Date(3000), type: "tool_call", metadata: { status: "done" } }),
      ev({ id: "final", timestamp: new Date(4000), content: "Updated all three sections", metadata: { kind: "report", messagePhase: "final_answer" } }),
      ev({ id: "image", timestamp: new Date(4000), content: "/tmp/generated.png", metadata: { kind: "image", outputSelected: true } }),
    ]);
    const row = buildTurnRenderRows(groups)[1];
    expect(row.kind).toBe("accordion");
    if (row.kind !== "accordion") return;
    const final = groups.findIndex((g) => g.events.some((e) => e.id === "final"));
    const image = groups.findIndex((g) => g.events.some((e) => e.id === "image"));
    expect(row.messageBreakoutIndices).toEqual([image]);
    expect(row.lastSegment).toEqual([final]);
    const turns = withTurn ? [{ ...turn(0, "codex"), elapsedMs: 3000, endedAt: 4 }] : [];
    const sessions = matchTurnsToGroups(groups, turns, new Date(1000), true);
    expect([...sessions.keys()]).toEqual([final]);
    expect(sessions.get(final)?.responseContent).toContain("Updated all three sections");
  });
  it("keeps each turn's footer outside collapsed late commentary and before the next prompt", () => {
    const groups = groupEvents([
      ev({ id: "u1", timestamp: new Date(1000), metadata: { kind: "user-prompt" } }),
      ev({ id: "final1", timestamp: new Date(2000), content: "First answer", metadata: { kind: "report", messagePhase: "final_answer" } }),
      ev({ id: "late", timestamp: new Date(3000), content: "Late commentary", metadata: { kind: "report", messagePhase: "commentary" } }),
      ev({ id: "u2", timestamp: new Date(4000), metadata: { kind: "user-prompt" } }),
      ev({ id: "final2", timestamp: new Date(5000), content: "Second answer", metadata: { kind: "report", messagePhase: "final_answer" } }),
      ev({ id: "document", timestamp: new Date(5000), metadata: { kind: "document", path: "/tmp/report.pdf", outputSelected: true } }),
    ]);
    const at = (id: string) => groups.findIndex((g) => g.events.some((e) => e.id === id));
    const sessions = matchTurnsToGroups(groups, [
      { ...turn(0, "codex"), elapsedMs: 2000, endedAt: 3 },
      { ...turn(1, "codex"), elapsedMs: 1000, endedAt: 5 },
    ], undefined, true);
    expect([...sessions.keys()]).toEqual([at("final1"), at("final2")]);
  });
  // A continue that died before the provider emitted anything leaves a short
  // turn row with no prompt of its own in the transcript. Its bar must not
  // land on the previous turn's reply — that reply's own duration belongs
  // there. (Seen live: a 2m50s first turn rendered as "3s".)
  it("ignores a turn that produced no groups of its own", () => {
    // Turn timestamps arrive from the DB as epoch seconds; event timestamps
    // are Dates. Keep both on one clock so the match is the real one.
    const t0 = 1_789_913_752;
    const at = (offsetSec: number) => new Date((t0 + offsetSec) * 1000);
    const groups = groupEvents([
      ev({ id: "u1", content: "write the guide", timestamp: at(0), metadata: { kind: "user-prompt" } }),
      ev({ id: "r1", content: "here it is", timestamp: at(170), metadata: { kind: "report" } }),
      ev({ id: "u2", content: "now as a doc", timestamp: at(1_370), metadata: { kind: "user-prompt" } }),
      ev({ id: "r2", content: "done", timestamp: at(2_058), metadata: { kind: "report" } }),
    ]);
    const groupOf = (id: string) =>
      groups.findIndex((g) => g.events.some((e) => e.id === id));

    const info = matchTurnsToGroups(groups, [
      { ...turn(0, "gpt-5.6-terra"), elapsedMs: 170_461, endedAt: t0 + 170 },
      // Started and finalized between the two prompts, 3s and nothing to show.
      { ...turn(1, null), elapsedMs: 3_151, endedAt: t0 + 1_327 },
      { ...turn(2, "gpt-5.6-terra"), elapsedMs: 689_073, endedAt: t0 + 2_058 },
    ]);

    expect(info.get(groupOf("r1"))?.elapsed).toBe(170_461);
    expect(info.get(groupOf("r2"))?.elapsed).toBe(689_073);
    expect([...info.values()].map((i) => i.elapsed)).not.toContain(3_151);
  });
});

describe("matchPromptTurns", () => {
  const events = [
    ev({ id: "u1", content: "first", metadata: { kind: "user-prompt" } }),
    ev({ id: "r1", content: "one", metadata: { kind: "report" } }),
    ev({ id: "u2", content: "second", metadata: { kind: "user-prompt" } }),
    ev({ id: "r2", content: "two", metadata: { kind: "report" } }),
    ev({ id: "u3", content: "third", metadata: { kind: "user-prompt" } }),
  ];

  it("places a change marker on the prompt that starts the new model turn", () => {
    const groups = groupEvents(events);
    const secondPrompt = groups.findIndex((group) =>
      group.events.some((event) => event.id === "u2"),
    );

    const { modelChanges } = matchPromptTurns(groups, [
      turn(0, "gpt-5.6-sol"),
      turn(1, "gpt-5.6-terra"),
      turn(2, "gpt-5.6-terra"),
    ]);

    expect([...modelChanges.entries()]).toEqual([
      [
        secondPrompt,
        { fromModel: "gpt-5.6-sol", toModel: "gpt-5.6-terra" },
      ],
    ]);
  });

  it("keeps consecutive handoffs on their prompts even when two providers serve the same model", () => {
    const groups = groupEvents(events);
    const { modelChanges, promptProviders } = matchPromptTurns(groups, [
      { ...turn(0, "gpt-6.1-terra"), metadata: { handoffProviderId: "codex" } },
      { ...turn(1, "gpt-6.1-terra"), metadata: { handoffProviderId: "cursor" } },
      turn(2, "claude-sonnet-5-5"),
    ], "claude_code");

    expect([...promptProviders.values()]).toEqual(["codex", "cursor", "claude_code"]);
    expect([...modelChanges].map(([index, change]) => [groups[index].events[0].id, change.handoff])).toEqual([
      ["u2", { fromProviderId: "codex", toProviderId: "cursor" }],
      ["u3", { fromProviderId: "cursor", toProviderId: "claude_code" }],
    ]);
  });

  it("treats a model switch inside a previous provider session as an ordinary change", () => {
    const metadata = { handoffProviderId: "cursor" };
    const { modelChanges, promptProviders } = matchPromptTurns(groupEvents(events), [
      { ...turn(0, "gpt-6.1-terra"), metadata },
      { ...turn(1, "claude-sonnet-5-5"), metadata },
    ], "codex");

    expect([...promptProviders.values()]).toEqual(["cursor", "cursor"]);
    expect([...modelChanges.values()]).toEqual([{ fromModel: "gpt-6.1-terra", toModel: "claude-sonnet-5-5" }]);
  });

  it("matches a partially loaded page by turn id before the destination reports its model", () => {
    const groups = groupEvents([ev({ id: "u2", content: "second", metadata: { kind: "user-prompt", turnId: 2 } })]);
    const { modelChanges, promptProviders } = matchPromptTurns(groups, [
      { ...turn(0, "claude-sonnet-5-5"), metadata: { handoffProviderId: "claude_code" } },
      turn(1, null),
    ], "codex");

    expect(promptProviders.get(0)).toBe("codex");
    expect(modelChanges.get(0)).toEqual({
      fromModel: "claude-sonnet-5-5", toModel: "",
      handoff: { fromProviderId: "claude_code", toProviderId: "codex" },
    });
  });

  it("does not guess across missing historical model data", () => {
    const groups = groupEvents(events);
    const { modelChanges } = matchPromptTurns(groups, [
      turn(0, "gpt-5.6-sol"),
      turn(1, null),
      turn(2, "gpt-5.6-terra"),
    ]);

    expect(modelChanges.size).toBe(0);
  });
});


describe("steer transcript boundaries", () => {
  it("keeps a steer inside the running turn for session timing and model markers", () => {
    const groups = groupEvents([
      ev({ id: "u1", timestamp: new Date(1000), content: "initial", metadata: { kind: "user-prompt" } }),
      ev({ id: "a1", timestamp: new Date(3000), content: "working", metadata: { kind: "report" } }),
      ev({ id: "steer", timestamp: new Date(5000), content: "guidance", metadata: { kind: "user-prompt", delivery: "steer" } }),
      ev({ id: "a2", timestamp: new Date(8000), content: "updated answer", metadata: { kind: "report" } }),
      ev({ id: "u2", timestamp: new Date(10000), content: "next turn", metadata: { kind: "user-prompt" } }),
      ev({ id: "a3", timestamp: new Date(13000), content: "done", metadata: { kind: "report" } }),
    ]);
    const at = (id: string) => groups.findIndex((group) => group.events.some((event) => event.id === id));
    const sessions = matchTurnsToGroups(groups, [], undefined, true);
    expect(sessions.size).toBe(2);
    expect(sessions.get(at("a2"))?.elapsed).toBe(7000);
    expect(sessions.has(at("a1"))).toBe(false);
    const { modelChanges, promptProviders } = matchPromptTurns(groups, [
      { ...turn(0, "first-model"), metadata: { handoffProviderId: "claude_code" } },
      turn(1, "second-model"),
    ], "codex");
    expect([...modelChanges.keys()]).toEqual([at("u2")]);
    expect(promptProviders.get(at("steer"))).toBe("claude_code");
    expect(promptProviders.get(at("u2"))).toBe("codex");
  });
});
