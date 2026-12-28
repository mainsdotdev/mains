import { useMemo, useState } from "react";
import type { RunEvent } from "../types";
import { collectSentPrompts, sameSentPrompts, type SentPrompt } from "../lib/sent-prompts";

const NO_PROMPTS: readonly SentPrompt[] = [];

/**
 * The prompts typed in one chat, for recall in its composer. The list keeps its
 * identity while a reply streams, so the composer does not render per token.
 * `historical` events end before the newest prompt; the last live list stays.
 */
export function useSentPrompts(
  events: readonly RunEvent[], runId: string | null, historical = false,
): readonly SentPrompt[] {
  const live = useMemo(() => runId ? collectSentPrompts(events) : NO_PROMPTS, [events, runId]);
  const [kept, setKept] = useState({ runId, prompts: live });
  const known = kept.runId === runId ? kept.prompts : NO_PROMPTS;
  const prompts = historical || sameSentPrompts(known, live) ? known : live;
  if (kept.runId !== runId || kept.prompts !== prompts) setKept({ runId, prompts });
  return prompts;
}
