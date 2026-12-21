import { describe, expect, it } from "vitest";
import { markdownRegions, wholeMessage } from "./streaming-markdown";

const text = "Independent **paragraph**. ".repeat(24);

describe("streaming Markdown boundaries", () => {
  it("reuses the plan while typing and checks only independent top-level breaks", () => {
    const first = text + "\n\n";
    const second = first + text + "\n\n";
    const plan = markdownRegions(first + "A", true, wholeMessage);
    expect(plan.starts).toEqual([0, first.length]);
    expect(markdownRegions(first + "Another line", true, plan)).toBe(plan);
    const more = markdownRegions(second + "B", true, plan);
    expect(more.starts).toEqual([0, first.length, second.length]);
    expect(markdownRegions(second + "Body", false, more)).toBe(more);
    expect(markdownRegions(second + "Body", false, wholeMessage)).toBe(wholeMessage);
  });

  it.each([
    ["fenced code", "~~~ts", "~~~"],
    ["longer fence", "````md\n```", "````"],
    ["display math", "$$", "$$"],
    ["raw HTML", "<pre>", "</pre>"],
  ])("does not treat blank lines inside %s as boundaries", (_, open, close) => {
    const partial = open + "\n" + text + "\n\nAnother line";
    const plan = markdownRegions(partial, true, wholeMessage);
    expect(plan.starts).toEqual([0]);
    const complete = partial + "\n" + close + "\n\n";
    expect(markdownRegions(complete + "Next", true, plan).starts).toEqual([0, complete.length]);
  });

  it("reconsiders the boundary when a replacement extends a loose list", () => {
    const first = "1. " + text + "\n\n";
    const plan = markdownRegions(first + "Next", true, wholeMessage);
    expect(plan.starts).toEqual([0, first.length]);
    expect(markdownRegions(first + "2. More", true, plan).starts).toEqual([0]);
    expect(markdownRegions(first + "   Still the same item", true, plan).starts).toEqual([0]);
    expect(markdownRegions("Short replacement", true, plan)).toBe(wholeMessage);
  });

  it("invalidates every earlier region for definitions and footnotes", () => {
    const reference = "[Guide][id] [^1] " + text + "\n\nNext";
    const plan = markdownRegions(reference, true, wholeMessage);
    expect(plan.starts).toHaveLength(2);
    for (const definition of ["[id]: /guide", "[^1]: Footnote"]) {
      expect(markdownRegions(reference + "\n\n" + definition, true, plan)).toBe(wholeMessage);
    }
  });
});
