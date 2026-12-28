import { describe, expect, it } from "vitest";
import { budgetReviewDiff } from "./review-diff-budget";

const section = (path: string, lines: number) =>
  `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -0,0 +1,${lines} @@\n${"+x\n".repeat(lines)}`;

describe("budgetReviewDiff", () => {
  it("returns a diff within budget untouched", () => {
    const diff = section("a.ts", 2) + section("b.ts", 2);
    expect(budgetReviewDiff(diff)).toEqual({ diffText: diff, omittedFiles: 0 });
  });

  it("leaves out the largest files whole and keeps the rest in their original order", () => {
    const first = section("a.ts", 3), huge = section("package-lock.json", 5_000), last = section("z.ts", 2);
    expect(budgetReviewDiff(first + huge + last, 1_000)).toEqual({ diffText: first + last, omittedFiles: 1 });
  });

  it("returns no partial patch when a single file exceeds the budget", () => {
    expect(budgetReviewDiff(section("big.ts", 5_000), 1_000)).toEqual({ diffText: "", omittedFiles: 1 });
  });
});
