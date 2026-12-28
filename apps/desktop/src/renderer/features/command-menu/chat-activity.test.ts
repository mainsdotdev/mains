import { expect, it } from "vitest";
import type { ToolApprovalRequest } from "@mains/contracts/runs";
import type { Run } from "@/lib/redux/api";
import { selectChatActivity } from "./chat-activity";

const HOUR = 3_600_000;

function chat(id: string, hoursAgo: number, extra: Partial<Run> = {}): Run {
  return { id, providerId: "codex", status: "succeeded", isArchived: false, updatedAt: Date.now() - hoursAgo * HOUR, ...extra } as Run;
}
function request(runId: string, kind: ToolApprovalRequest["kind"], requestId = `${runId}-${kind}`): ToolApprovalRequest {
  return { runId, requestId, kind, toolName: "Bash", timestamp: 1 };
}
const summary = (input: Parameters<typeof selectChatActivity>[0]) =>
  selectChatActivity(input).map(({ run, status, label }) => [run.id, status, label]);

it("lists waiting chats, then running ones, then the most recently used", () => {
  const running = chat("running", 3, { status: "running" });
  expect(summary({
    requests: [request("old", "tool_approval"), request("asks", "ask_user")],
    activeRuns: [running, chat("asks", 1, { status: "running" }), chat("old", 90, { status: "running" })],
    recentRuns: [chat("done", 2), chat("failed", 1, { status: "failed" }), chat("extra", 5), running],
  })).toEqual([
    ["asks", "waiting", "Answer needed"],
    ["old", "waiting", "Approval needed"],
    ["running", "running", "Running"],
    ["failed", "failed", "Failed · 1h"],
    ["done", undefined, "2h"],
  ]);
});

it("keeps every waiting chat past the limit and counts requests in one chat", () => {
  const waiting = ["a", "b", "c", "d", "e", "f"].map((id, index) => chat(id, index));
  const rows = summary({
    requests: [...waiting.map(({ id }) => request(id, "tool_approval")), request("a", "elicitation")],
    activeRuns: waiting,
    recentRuns: [chat("done", 0)],
  });
  expect(rows.map(([id]) => id)).toEqual(["a", "b", "c", "d", "e", "f"]);
  expect(rows[0][2]).toBe("2 requests waiting");
});

it("trusts the active list over a saved running status and skips chats it cannot show", () => {
  expect(summary({
    requests: [],
    activeRuns: [],
    recentRuns: [
      chat("stale", 2, { status: "running" }),
      chat("archived", 1, { isArchived: true }),
      chat("unknown", 1, { providerId: "removed-provider" }),
    ],
  })).toEqual([["stale", undefined, "2h"]]);
});

it("orders chats whose timestamps arrive as dates, seconds or text", () => {
  const at = (hoursAgo: number) => new Date(Date.now() - hoursAgo * HOUR);
  expect(summary({
    requests: [],
    activeRuns: [],
    recentRuns: [
      chat("text", 0, { updatedAt: at(3).toISOString() as unknown as number }),
      chat("seconds", 0, { updatedAt: Math.floor(at(2).getTime() / 1000) }),
      chat("date", 0, { updatedAt: at(1) as unknown as number }),
    ],
  }).map(([id]) => id)).toEqual(["date", "seconds", "text"]);
});
