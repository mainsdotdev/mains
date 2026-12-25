export interface DictationAnchor {
  before: string;
  after: string;
  /** Restored when nothing was heard, including a selection that would have been replaced. */
  original: string;
}

/** Place a transcript at the anchor, adding only the spaces that are missing around it. */
export function insertDictation({ before, after, original }: DictationAnchor, transcript: string): string {
  const text = transcript.trim();
  if (!text) return original;
  const lead = before && !/\s$/.test(before) ? " " : "";
  const trail = after && !/^[\s.,;:!?)\]}]/.test(after) ? " " : "";
  return before + lead + text + trail + after;
}
