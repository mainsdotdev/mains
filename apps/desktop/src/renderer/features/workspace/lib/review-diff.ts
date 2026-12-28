import { parsePatchFiles, processFile, type BaseDiffOptions, type FileDiffMetadata } from "@pierre/diffs";
import type { ReviewComment } from "@mains/contracts/review-comments";
import type { ReviewSource } from "@mains/contracts/review-diff";

export type ReviewDiffStyle = NonNullable<BaseDiffOptions["diffStyle"]>;

export interface ReviewFile {
  path: string;
  patchId: string;
  diff?: FileDiffMetadata;
  error?: string;
  /** No trustworthy file version is available in this snapshot. */
  reviewUnavailable?: boolean;
}

function fingerprint(value: string): string {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index++) {
    hash = Math.imul(hash ^ value.charCodeAt(index), 16777619);
  }
  return (hash >>> 0).toString(36);
}

/**
 * The part of a patch that identifies its change. Mains writes the patch of an
 * untracked file and git writes it once the file is committed; the two differ in
 * the index line, the one-line hunk header and the final newline. In the Branch
 * view the change itself is the same before and after that commit, so its marks
 * and comments must hold. Binary patches keep the index line, their only version.
 */
function patchIdentity(patch: string): string {
  const text = patch.replace(/\n*$/, "\n");
  return /^--- \/dev\/null\n\+\+\+ .*\n@@ /m.test(text)
    ? text.replace(/^index .*\n/m, "").replace(/^@@ -0,0 \+1,1 @@/m, "@@ -0,0 +1 @@")
    : text;
}

/** One broken/binary patch must not prevent the remaining files from rendering. */
export function reviewFiles(diffText: string, paths: readonly string[]): ReviewFile[] {
  const files: ReviewFile[] = [];
  const parsedPaths = new Set<string>();
  for (const patch of diffText.split(/(?=^diff --git )/m).filter((part) => part.trim())) {
    const patchId = fingerprint(patchIdentity(patch));
    try {
      const parsed = parsePatchFiles(patch, {
        cacheKeyPrefix: `review:${patchId}:${patch.length}`,
        throwOnError: true,
      });
      for (const diff of parsed.flatMap((entry) => entry.files)) {
        files.push({ path: diff.name, patchId, diff,
          // Untracked binary/large-file stubs contain only a size, not content.
          ...(/^Binary or large file /m.test(patch) ? { reviewUnavailable: true } : {}) });
        parsedPaths.add(diff.name);
        if (diff.prevName) parsedPaths.add(diff.prevName);
      }
    } catch {
      // A malformed hunk can still carry a usable per-file patch identity.
      try {
        const header = processFile(patch.split(/^@@ /m, 1)[0], { throwOnError: true });
        if (header?.name) {
          files.push({ path: header.name, patchId, error: "A text diff is unavailable for this file." });
          parsedPaths.add(header.name);
          if (header.prevName) parsedPaths.add(header.prevName);
        }
      } catch {
        // The snapshot's file list below still provides a visible fallback.
      }
    }
  }
  for (const path of paths) {
    if (!parsedPaths.has(path)) {
      files.push({ path, patchId: `unavailable:${fingerprint(path)}`, reviewUnavailable: true,
        error: "A text diff is unavailable for this file." });
      parsedPaths.add(path);
    }
  }
  return files.sort((a, b) => a.path.localeCompare(b.path));
}

export function reviewLineText(diff: FileDiffMetadata, side: ReviewComment["side"], lineNumber: number): string | undefined {
  for (const hunk of diff.hunks) {
    const start = side === "additions" ? hunk.additionStart : hunk.deletionStart;
    const count = side === "additions" ? hunk.additionCount : hunk.deletionCount;
    const index = side === "additions" ? hunk.additionLineIndex : hunk.deletionLineIndex;
    if (lineNumber >= start && lineNumber < start + count) {
      return diff[side === "additions" ? "additionLines" : "deletionLines"][index + lineNumber - start]?.replace(/\r?\n$/, "");
    }
  }
  return undefined;
}

export function reviewLineRangeText(diff: FileDiffMetadata, side: ReviewComment["side"], start: number, end: number): string | undefined {
  if (start < 1 || end < start || end - start >= diff[side === "additions" ? "additionLines" : "deletionLines"].length) return undefined;
  const lines: string[] = [];
  for (let line = start; line <= end; line++) {
    const text = reviewLineText(diff, side, line);
    if (text === undefined) return undefined;
    lines.push(text);
  }
  return lines.join("\n");
}

export function reviewCommentMatches(comment: ReviewComment, workspaceId: string, file: ReviewFile): boolean {
  return comment.workspaceId === workspaceId && comment.filePath === file.path &&
    comment.patchId === file.patchId && !!file.diff &&
    reviewLineRangeText(file.diff, comment.side, comment.lineNumber, comment.endLineNumber ?? comment.lineNumber) === comment.lineText;
}

/** Whether a comment was written on the diff now shown; another source's comments are neither shown nor outdated. */
export function isCommentFromSource(comment: ReviewComment, source: ReviewSource, commitSha?: string): boolean {
  if (source === "commit") return !!commitSha && comment.commitSha === commitSha;
  return !comment.commitSha && !!comment.baseBranch === (source === "branch");
}
