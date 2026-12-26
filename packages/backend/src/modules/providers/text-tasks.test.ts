import { describe, expect, it, vi } from "vitest";
import { textGenerationChoice } from "@mains/contracts/text-generation";
import { cleanGeneratedTitle, generateChatTitle, generateTaskText } from "./text-tasks";

const provider = (config: Record<string, unknown> | null) => ({ displayName: "Fixture", config }) as never;

describe("saved text generation choices", () => {
  it("treats unusable values as Automatic", () => {
    expect(textGenerationChoice({ textGeneration: { model: "small", effort: "low" } })).toEqual({ model: "small", effort: "low" });
    expect(textGenerationChoice({ textGeneration: { model: " big " } })).toEqual({ model: "big" });
    // Effort belongs to a chosen model.
    for (const broken of [null, undefined, {}, { textGeneration: null }, { textGeneration: "x" }, { textGeneration: { model: 4 } }, { textGeneration: { effort: "high" } }]) {
      expect(textGenerationChoice(broken)).toEqual({});
    }
  });

  it("sends the saved model and effort with each task's own time limit", async () => {
    const generateText = vi.fn().mockResolvedValue("text");
    const config = { textGeneration: { model: "text-model", effort: "medium" } };
    await generateTaskText({ generateText }, provider(config), "commit", "diff", { system: "rules" });
    await generateTaskText({ generateText }, provider(config), "pullRequest", "diff", { system: "rules" });
    expect(generateText.mock.calls).toEqual([
      ["diff", { system: "rules", model: "text-model", effort: "medium", timeoutMs: 60_000 }],
      ["diff", { system: "rules", model: "text-model", effort: "medium", timeoutMs: 90_000 }],
    ]);
    await expect(generateTaskText({}, provider(null), "commit", "diff", { system: "rules" })).rejects.toThrow("Fixture");
  });

  it.each([
    ["```text\nfix: retry\n\nBody\n```", "fix: retry\n\nBody"],
    ["<think>\nThe diff changes retries.\n</think>\n\nfix: retry", "fix: retry"],
    ["fix: strip <think>x</think> tags\n\n```ts\ncode\n```", "fix: strip <think>x</think> tags\n\n```ts\ncode\n```"],
    ["  ", ""],
  ])("returns only the text itself from %j", async (raw, expected) => {
    expect(await generateTaskText({ generateText: async () => raw }, provider(null), "commit", "diff", { system: "rules" })).toBe(expected);
  });
});

describe("generated chat titles", () => {
  it("gives every provider the same instructions and a bounded context", async () => {
    const calls: unknown[][] = [];
    for (const config of [null, { textGeneration: { model: "chosen" } }]) {
      const generateText = vi.fn().mockResolvedValue('Title: "Fix Login Redirect."');
      const title = await generateChatTitle({ generateText }, provider(config), "g".repeat(9_000), [
        { kind: "file", ref: "src/app.ts", content: "c".repeat(900) }, { kind: "note", content: "short" },
      ] as never, new AbortController().signal);
      expect(title).toBe("Fix Login Redirect");
      calls.push(generateText.mock.calls[0]);
    }
    const [[prompt, options], [otherPrompt, otherOptions]] = calls as Array<[string, { system: string; model?: string }]>;
    expect(otherPrompt).toBe(prompt);
    expect(otherOptions.system).toBe(options.system);
    expect([options.model, otherOptions.model]).toEqual([undefined, "chosen"]);
    expect(prompt).toContain(`[file: src/app.ts] ${"c".repeat(200)}\n[note] short`);
    expect(prompt.match(/g{100,}/)![0]).toHaveLength(4_000);
  });

  it("rejects a reply with no usable title", async () => {
    const generateText = vi.fn().mockResolvedValue(' "" ');
    await expect(generateChatTitle({ generateText }, provider(null), "goal", undefined, new AbortController().signal))
      .rejects.toThrow("Empty title");
  });

  it.each([
    ["Fix Login Redirect", "Fix Login Redirect"],
    ['"Add Dark Mode"', "Add Dark Mode"],
    ["`Update Icons`", "Update Icons"],
    ["title:   Refactor Header", "Refactor Header"],
    ["Why Is This Broken?", "Why Is This Broken"],
    ["\n\nBest Title\nignored explanation here", "Best Title"],
    ["A".repeat(120), "A".repeat(50)],
    ["**Fix Login Redirect**", "Fix Login Redirect"],
    ["**Title:** “Fix Login Redirect.”", "Fix Login Redirect"],
    ["# Fix Login Redirect", "Fix Login Redirect"],
    ['"Fix Login Redirect".', "Fix Login Redirect"],
    ['Rename "a" to "b"', 'Rename "a" to "b"'],
    ["Don't Use 'Any'", "Don't Use 'Any'"],
    ["🚀".repeat(60), "🚀".repeat(50)],
    ["   ", ""],
  ])("cleans %j", (raw, expected) => { expect(cleanGeneratedTitle(raw)).toBe(expected); });
});
