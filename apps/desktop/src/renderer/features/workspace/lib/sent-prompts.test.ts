import { describe, expect, it } from "vitest";
import { DEFAULT_RUN_HANDOFF_MESSAGE } from "@mains/contracts/run-handoff";
import { collectSentPrompts, stepSentPrompt } from "./sent-prompts";
import type { RunEvent } from "../types";

function prompt(id: string, content: string, metadata: Record<string, unknown> = {}): RunEvent {
  return { id, type: "artifact", content, timestamp: new Date(0), metadata: { kind: "user-prompt", source: "user", ...metadata } };
}
const texts = (events: RunEvent[]) => collectSentPrompts(events).map(({ text }) => text);

describe("collectSentPrompts", () => {
  it("keeps typed prompts in order and skips everything the user did not type", () => {
    expect(texts([
      prompt("1", "  First\nline  "),
      { ...prompt("2", "A reply"), metadata: { kind: "report", source: "agent_message" } },
      { ...prompt("3", "Read file"), type: "tool_call" },
      prompt("4", "Spoken", { voice: true }),
      prompt("5", "Delegated by voice", { voiceDelegation: { id: "v" } }),
      prompt("6", "Subagent task", { isFromSubagent: true }),
      prompt("7", "Mate task", { assistantTaskInput: { kind: "request" } }),
      prompt("8", "Assignment", { source: "assistant_assignment" }),
      prompt("9", "Yes", { asyncQuestionReply: { artifactId: 1 } }),
      prompt("10", "Commit 1234567", { isReview: true }),
      prompt("11", "The first 8192 characters", { mobileContentDeferred: { chars: 9000 } }),
      prompt("12", DEFAULT_RUN_HANDOFF_MESSAGE),
      prompt("13", "   "),
      prompt("14", "Second", { source: undefined }),
    ])).toEqual(["First\nline", "Second"]);
  });

  it("counts a prompt repeated back to back once and keeps later repeats", () => {
    const prompts = collectSentPrompts([
      prompt("1", "continue"), prompt("2", "continue"), prompt("3", "fix it"), prompt("4", "continue"),
    ]);
    expect(prompts.map(({ id, text }) => [id, text])).toEqual([["2", "continue"], ["3", "fix it"], ["4", "continue"]]);
  });

  it("uses the same id for the optimistic and the stored prompt", () => {
    const metadata = { clientPromptId: "client-1" };
    expect(collectSentPrompts([prompt("pending-prompt:client-1", "Hi", metadata)])[0].id).toBe("client-1");
    expect(collectSentPrompts([prompt("artifact-9", "Hi", metadata)])[0].id).toBe("client-1");
    expect(collectSentPrompts([prompt("artifact-9", "Hi")])[0].id).toBe("artifact-9");
  });

  it("closes a trailing mention or command so its menu stays shut", () => {
    expect(texts([prompt("1", "look at @/repo/a.ts"), prompt("2", "/compact"), prompt("3", "use $review"), prompt("4", "mail a@b.co")]))
      .toEqual(["look at @/repo/a.ts ", "/compact ", "use $review ", "mail a@b.co"]);
  });

  it("restores the context of mentions that are in the text", () => {
    const [{ mentions }] = collectSentPrompts([prompt("1",
      "Check @/repo/src/a.ts in @/repo/docs with $review, @Notes, @assistant-m1, @chat-login and @atlas-page-p1", {
        files: [{ path: "/repo/src/a.ts" }, { path: "/repo/docs", type: "directory" }, { path: "/repo/other.ts" }],
        skills: [{ name: "review", path: "/skills/review/SKILL.md" }, { name: "notes-app", displayName: "Notes", scope: "computer" }, { name: "unused" }],
        assistantMentions: [{ id: "m1", name: "Ada", token: "@assistant-m1" }],
        atlasPageMentions: [{ pageId: "missing", title: "Not in the text" }],
        chatMentions: [{ runId: "login", title: "Fix login", providerId: "codex" }, { runId: "other", title: "Not in the text", providerId: "codex" }],
      })]);
    expect(mentions).toEqual([
      { kind: "file", name: "a.ts", fullPath: "/repo/src/a.ts", type: "file" },
      { kind: "file", name: "docs", fullPath: "/repo/docs", type: "directory" },
      { kind: "skill", name: "review", path: "/skills/review/SKILL.md" },
      { kind: "skill", name: "notes-app", displayName: "Notes", scope: "computer" },
      { kind: "assistant", id: "m1", assistantId: "m1", name: "Ada", token: "@assistant-m1" },
      { kind: "chat", runId: "login", title: "Fix login", providerId: "codex" },
    ]);
  });
});

describe("stepSentPrompt", () => {
  const prompts = collectSentPrompts([prompt("1", "one"), prompt("2", "two")]);

  it("goes back from the empty composer and forward to it again", () => {
    expect(stepSentPrompt(prompts, null, "older")?.id).toBe("2");
    expect(stepSentPrompt(prompts, "2", "older")?.id).toBe("1");
    expect(stepSentPrompt(prompts, "1", "newer")?.id).toBe("2");
    expect(stepSentPrompt(prompts, "2", "newer")).toBeNull();
  });

  it("has nowhere to go past either end or from an unknown prompt", () => {
    expect(stepSentPrompt(prompts, "1", "older")).toBeUndefined();
    expect(stepSentPrompt(prompts, null, "newer")).toBeUndefined();
    expect(stepSentPrompt([], null, "older")).toBeUndefined();
    expect(stepSentPrompt(prompts, "gone", "older")).toBeUndefined();
    expect(stepSentPrompt(prompts, "gone", "newer")).toBeUndefined();
  });
});
