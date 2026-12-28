import { browserAnnotationPrompt } from "./browser-annotation";
import type { ContextItem } from "./composer-context";

/** The native browser chat has its own renderer and performance clock. */
export function messageSubmissionOrder() {
  return performance.timeOrigin + performance.now();
}

/** Settings and ambient panel context are not a user-authored message. */
export function hasComposerMessage(text: string, attachmentCount: number, items: readonly ContextItem[]): boolean {
  return !!text.trim() || attachmentCount > 0 || items.some((item) => item.kind !== "mcp-app" || !item.hidden);
}

/** Comments can be submitted without a second, redundant instruction. */
export function composerAnnotationPrompt(items: readonly ContextItem[]): string {
  return [
    browserAnnotationPrompt(items),
    ...items.flatMap((item) => item.kind === "presentation" || item.kind === "document" ? [item.comment.trim() || "Review the attached document annotation."] : []),
    items.some((item) => item.kind === "review") ? "Address the attached review comments." : "",
    items.some((item) => item.kind === "chat-selection") ? "Explain the selected text." : "",
    items.some((item) => item.kind === "terminal") ? "Review the selected terminal output." : "",
  ].filter(Boolean).join("\n\n");
}
