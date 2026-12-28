import { describe, expect, it } from "vitest";
import { readReviewComments, type ReviewComment } from "@mains/contracts/review-comments";
import { isCommentFromSource, reviewFiles, reviewLineText, reviewLineRangeText, reviewCommentMatches } from "./review-diff";
import { buildRunContextPayload } from "./run-context-payload";
import { composerAnnotationPrompt } from "./composer-message";
import { groupContextItems } from "./composer-context";
import { isRunTab, isReviewTab } from "./repo-utils";

const patch = `diff --git a/src/a.ts b/src/a.ts
index 1234567..7654321 100644
--- a/src/a.ts
+++ b/src/a.ts
@@ -10,3 +10,3 @@
 context
-oldValue
+newValue
 end
`;
const comment = (overrides: Partial<ReviewComment> = {}): ReviewComment => ({
  id: "comment-1", workspaceId: "ws", filePath: "src/a.ts", absolutePath: "/repo/src/a.ts",
  side: "deletions", lineNumber: 11, lineText: "oldValue", patchId: reviewFiles(patch, ["src/a.ts"])[0].patchId,
  comment: "Keep the previous behavior.", ...overrides,
});

describe("review diffs and comments", () => {
  it("anchors old and new versions independently, including context and missing lines", () => {
    const file = reviewFiles(patch, ["src/a.ts"])[0];
    expect(reviewLineText(file.diff!, "deletions", 11)).toBe("oldValue");
    expect(reviewLineText(file.diff!, "additions", 11)).toBe("newValue");
    expect(reviewLineText(file.diff!, "additions", 10)).toBe("context");
    expect(reviewLineText(file.diff!, "additions", 9)).toBeUndefined();
    expect(reviewCommentMatches(comment(), "ws", file)).toBe(true);
    expect(reviewCommentMatches(comment(), "another-workspace", file)).toBe(false);
  });

  it("keeps a consecutive range on one diff side and rejects gaps", () => {
    const file = reviewFiles(patch, ["src/a.ts"])[0];
    expect(reviewLineRangeText(file.diff!, "deletions", 10, 12)).toBe("context\noldValue\nend");
    expect(reviewLineRangeText(file.diff!, "additions", 10, 12)).toBe("context\nnewValue\nend");
    expect(reviewLineRangeText(file.diff!, "deletions", 9, 11)).toBeUndefined();
    expect(reviewLineRangeText(file.diff!, "deletions", 10, Number.MAX_SAFE_INTEGER)).toBeUndefined();
    expect(reviewCommentMatches(comment({ lineNumber: 10, endLineNumber: 12, lineText: "context\noldValue\nend" }), "ws", file)).toBe(true);
    expect(reviewCommentMatches(comment({ lineNumber: 10, endLineNumber: 12, lineText: "context\nnewValue\nend" }), "ws", file)).toBe(false);
  });

  it("keeps comments off a changed snapshot even when the line number remains the same", () => {
    const file = reviewFiles(patch.replace("newValue", "changedAgain"), ["src/a.ts"])[0];
    expect(reviewCommentMatches(comment(), "ws", file)).toBe(false);
  });

  it("tells the agent when a comment's lines belong to the full branch diff", () => {
    const text = (item: ReviewComment) => buildRunContextPayload([{ kind: "review", ...item }], undefined).initialContext![0].content;
    expect(text(comment())).toContain("(old version, line 11):");
    expect(text(comment({ baseBranch: "main" }))).toContain("(old version, line 11, in the full branch diff against main):");
    expect(readReviewComments([comment({ baseBranch: "main" })])).toEqual([comment({ baseBranch: "main" })]);
    expect(readReviewComments([{ ...comment(), baseBranch: 4 }])).toEqual([comment()]);
    const commitSha = "abcdef0123456789".repeat(3).slice(0, 40);
    expect(text(comment({ commitSha }))).toContain("(old version, line 11, in commit abcdef012345; the file may have changed since):");
    expect(readReviewComments([comment({ commitSha })])).toEqual([comment({ commitSha })]);
    expect(readReviewComments([{ ...comment(), commitSha: "HEAD" }])).toEqual([comment()]);
  });

  it("knows which source a comment was written on", () => {
    const sha = "a".repeat(40);
    const sources = (item: ReviewComment) => [
      isCommentFromSource(item, "uncommitted"), isCommentFromSource(item, "branch"),
      isCommentFromSource(item, "commit", sha), isCommentFromSource(item, "commit", "b".repeat(40)),
    ];
    expect(sources(comment())).toEqual([true, false, false, false]);
    expect(sources(comment({ baseBranch: "main" }))).toEqual([false, true, false, false]);
    expect(sources(comment({ commitSha: sha }))).toEqual([false, false, true, false]);
    expect(isCommentFromSource(comment(), "commit", undefined)).toBe(false);
  });

  it("anchors comments after an insertion shifts the next hunk on the new side", () => {
    const shifted = patch.replace("+10,3", "+10,4").replace("+newValue", "+newValue\n+extra") +
      "@@ -20 +21 @@\n-oldTail\n+newTail\n";
    const files = reviewFiles(shifted + patch.split("src/a.ts").join("src/b.ts"), ["src/a.ts", "src/b.ts"]);
    const [first, second] = files;
    const note = comment({ patchId: first.patchId, side: "additions", lineNumber: 21, lineText: "newTail" });
    expect(reviewCommentMatches(note, "ws", first)).toBe(true);
    expect(reviewCommentMatches(note, "ws", second)).toBe(false);
    expect(reviewLineText(first.diff!, "deletions", 20)).toBe("oldTail");
    expect(reviewLineText(first.diff!, "additions", 20)).toBeUndefined();
  });

  it("reuses worker cache identities for unchanged patches and invalidates changed content", () => {
    const first = reviewFiles(patch, ["src/a.ts"])[0];
    const same = reviewFiles(patch, ["src/a.ts"])[0];
    const changed = reviewFiles(patch.replace("newValue", "changedAgain"), ["src/a.ts"])[0];
    expect(first.diff?.cacheKey).toContain(`review:${first.patchId}:${patch.length}`);
    expect(same.diff?.cacheKey).toBe(first.diff?.cacheKey);
    expect(changed.diff?.cacheKey).not.toBe(first.diff?.cacheKey);
    expect(same.patchId).toBe(first.patchId);
  });

  it("keeps a large snapshot complete, with unique fallbacks and no rename duplicates", () => {
    const paths = Array.from({ length: 1000 }, (_, index) => `src/file-${index.toString().padStart(4, "0")}.ts`);
    const text = paths.map((path) => patch.split("src/a.ts").join(path)).join("");
    const files = reviewFiles(text, [...paths, ...paths, "binary.png", "binary.png"]);
    expect(files).toHaveLength(1001);
    expect(files[0].path).toBe("binary.png");
    expect(files.slice(1).every((file) => file.diff?.cacheKey && !file.error)).toBe(true);
  });

  it("keeps binary patch identities independent of other files and changes them with the blob", () => {
    const binary = `diff --git a/logo.png b/logo.png\nindex 1234567..7654321 100644\nBinary files a/logo.png and b/logo.png differ\n`;
    const first = reviewFiles(patch + binary, ["src/a.ts", "logo.png"])[0];
    const unrelated = reviewFiles(patch.replace("newValue", "changed") + binary, ["src/a.ts", "logo.png"])[0];
    const changed = reviewFiles(patch + binary.replace("7654321", "abcdef0"), ["src/a.ts", "logo.png"])[0];
    expect(first.path).toBe("logo.png");
    expect(first.reviewUnavailable).not.toBe(true);
    expect(unrelated.patchId).toBe(first.patchId);
    expect(changed.patchId).not.toBe(first.patchId);
  });

  it("keeps identities when a commit replaces Mains' untracked patch with git's own", () => {
    const tracked = patch.split("src/a.ts").join("src/m.ts");
    const header = "diff --git a/z.txt b/z.txt\nnew file mode 100644\n";
    // An untracked section follows the tracked ones after an extra newline and ends without one.
    const before = reviewFiles(`${tracked}\n${header}--- /dev/null\n+++ b/z.txt\n@@ -0,0 +1,1 @@\n+draft`, []);
    const after = reviewFiles(`${tracked}${header}index 0000000..a92e05a\n--- /dev/null\n+++ b/z.txt\n@@ -0,0 +1 @@\n+draft\n`, []);
    const edited = reviewFiles(`${tracked}${header}index 0000000..b11e05a\n--- /dev/null\n+++ b/z.txt\n@@ -0,0 +1 @@\n+final\n`, []);
    expect(before.map((file) => file.path)).toEqual(["src/m.ts", "z.txt"]);
    expect(after.map((file) => file.patchId)).toEqual(before.map((file) => file.patchId));
    expect(edited[0].patchId).toBe(before[0].patchId);
    expect(edited[1].patchId).not.toBe(before[1].patchId);
  });

  it("tells apart new binary files, whose index line is their only version", () => {
    const binary = (blob: string) => `diff --git a/new.png b/new.png\nnew file mode 100644\nindex 0000000..${blob}\nBinary files /dev/null and b/new.png differ\n`;
    expect(reviewFiles(binary("1111111"), [])[0].patchId).not.toBe(reviewFiles(binary("2222222"), [])[0].patchId);
  });

  it("uses the malformed file's patch for fallback identity without invalidating it for unrelated edits", () => {
    const broken = `diff --git a/broken.ts b/broken.ts\n--- a/broken.ts\n+++ b/broken.ts\n@@ -1 +1 @@\n?invalid hunk\n`;
    const first = reviewFiles(patch + broken, ["src/a.ts", "broken.ts"])[0];
    const unrelated = reviewFiles(patch.replace("newValue", "changed") + broken, ["src/a.ts", "broken.ts"])[0];
    const changed = reviewFiles(patch + broken.replace("invalid hunk", "different hunk"), ["src/a.ts", "broken.ts"])[0];
    expect(first.path).toBe("broken.ts");
    expect(first.error).toBeTruthy();
    expect(first.reviewUnavailable).not.toBe(true);
    expect(unrelated.patchId).toBe(first.patchId);
    expect(changed.patchId).not.toBe(first.patchId);
  });

  it("does not offer reviewed marks for absent patches or size-only binary stubs", () => {
    const stub = "diff --git a/blob.bin b/blob.bin\nnew file\nBinary or large file (900000 bytes)\n";
    const files = reviewFiles(patch + stub, ["src/a.ts", "blob.bin", "missing.png"]);
    expect(files.find((file) => file.path === "blob.bin")?.reviewUnavailable).toBe(true);
    expect(files.find((file) => file.path === "missing.png")?.reviewUnavailable).toBe(true);
    const missing = files.find((file) => file.path === "missing.png")!;
    expect(reviewFiles(patch.replace("newValue", "changed"), ["missing.png"]).find((file) => file.path === "missing.png")?.patchId).toBe(missing.patchId);
  });

  it("retains both ends of a 10,000-row diff for virtual rendering and comment anchors", () => {
    const lines = 5000;
    const text = `diff --git a/large.ts b/large.ts\n--- a/large.ts\n+++ b/large.ts\n@@ -1,${lines} +1,${lines} @@\n` +
      Array.from({ length: lines }, (_, index) => `-const old${index} = ${index};\n`).join("") +
      Array.from({ length: lines }, (_, index) => `+const new${index} = ${index + 1};\n`).join("");
    const file = reviewFiles(text, ["large.ts"])[0];
    expect(file.diff?.deletionLines).toHaveLength(lines);
    expect(file.diff?.additionLines).toHaveLength(lines);
    expect(reviewLineText(file.diff!, "deletions", 1)).toBe("const old0 = 0;");
    expect(reviewLineText(file.diff!, "additions", lines)).toBe("const new4999 = 5000;");
  });

  it("keeps renamed, added and binary files in the ordered review", () => {
    const rename = `diff --git a/old name.ts b/new name.ts
similarity index 100%
rename from old name.ts
rename to new name.ts
`;
    const files = reviewFiles(patch + rename, ["src/a.ts", "new name.ts", "assets/logo.png"]);
    expect(files.map((file) => file.path)).toEqual(["assets/logo.png", "new name.ts", "src/a.ts"]);
    expect(files[0].error).toBeTruthy();
    expect(files[1].diff?.prevName).toBe("old name.ts");
  });

  it("carries the user's comment, original code, side and absolute path through run context", () => {
    const item = { kind: "review" as const, ...comment() };
    expect(groupContextItems([item]).reviewComments).toEqual([item]);
    expect(composerAnnotationPrompt([item])).toBe("Address the attached review comments.");
    const payload = buildRunContextPayload([item]);
    expect(payload.initialContext[0].ref).toBe("/repo/src/a.ts#L11");
    expect(payload.initialContext[0].content).toContain("old version, line 11");
    expect(payload.initialContext[0].content).toContain("Code: oldValue");
    expect(payload.initialContext[0].content).toContain(item.comment);
    expect(readReviewComments([payload.initialContext[0].metadata])).toEqual([comment()]);
    expect(isReviewTab("review")).toBe(true);
    expect(isRunTab("review")).toBe(false);
  });

  it("includes both ends of a range in prompt references and saved metadata", () => {
    const range = comment({ lineNumber: 10, endLineNumber: 12, lineText: "context\noldValue\nend" });
    const payload = buildRunContextPayload([{ kind: "review", ...range }]);
    expect(payload.initialContext[0].ref).toBe("/repo/src/a.ts#L10-12");
    expect(payload.initialContext[0].content).toContain("old version, lines 10-12");
    expect(readReviewComments([payload.initialContext[0].metadata])).toEqual([range]);
  });

  it("rejects malformed saved comment metadata and projects only supported fields", () => {
    expect(readReviewComments([null, {}, { ...comment(), side: "right" }, { ...comment(), lineNumber: 0 },
      { ...comment(), endLineNumber: 10 }, { ...comment(), endLineNumber: 11.5 }])).toEqual([]);
    expect(readReviewComments([{ ...comment(), source: "review", extra: "unrelated" }])).toEqual([comment()]);
  });
});
