import { useCallback, useRef } from "react";
import { stepSentPrompt, type RecallDirection, type SentPrompt } from "../lib/sent-prompts";

interface PromptRecallOptions {
  prompts: readonly SentPrompt[];
  /** Identifies the chat, so a recall in one never continues in another. */
  draftKey: string;
  goal: string;
  enabled: boolean;
  /** Receives null when the user steps past the newest prompt. */
  onRecall: (prompt: SentPrompt | null) => void;
}

/**
 * Steps through the chat's sent prompts. Recall starts only from an empty
 * composer and ends with the first edit, so it never replaces typed text.
 * Returns the text now in the composer, or null when the key is not for recall.
 */
export function usePromptRecall({ prompts, draftKey, goal, enabled, onRecall }: PromptRecallOptions) {
  const position = useRef<{ draftKey: string; id: string; text: string } | null>(null);
  return useCallback((direction: RecallDirection): string | null => {
    if (!enabled) return null;
    const last = position.current;
    const current = last && last.draftKey === draftKey && last.text === goal ? last : null;
    if (!current && goal) return null;
    const next = stepSentPrompt(prompts, current?.id ?? null, direction);
    // Stay on the oldest prompt instead of moving its caret.
    if (next === undefined) return current && current.id === prompts[0]?.id ? goal : null;
    position.current = next && { draftKey, id: next.id, text: next.text };
    onRecall(next);
    return next?.text ?? "";
  }, [prompts, draftKey, goal, enabled, onRecall]);
}
