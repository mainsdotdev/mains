/** Apple's on-device DictationTranscriber first shipped in macOS 26. */
export function isDictationSupported(platform: string, systemVersion: string): boolean {
  return platform === "darwin" && parseInt(systemVersion, 10) >= 26;
}

/** "tr-TR" becomes "Turkish (Türkiye)". */
export function dictationLanguageLabel(tag: string): string {
  return new Intl.DisplayNames(["en"], { type: "language", languageDisplay: "standard" }).of(tag) ?? tag;
}

export interface DictationStart {
  /** Chosen by the renderer, so events of an earlier attempt can never reach a new one. */
  id: string;
  /** BCP 47 tag. Null follows the Mac's preferred language. */
  language: string | null;
}

/** `text` is always the whole transcript so far. `done` and `error` end the attempt. */
export type DictationEvent = { id: string } & (
  /** The language model is downloading. `progress` runs from 0 to 1. */
  | { type: "downloading"; language: string; progress: number }
  | { type: "listening" }
  | { type: "transcript"; text: string }
  | { type: "level"; level: number }
  | { type: "done"; text: string }
  | { type: "error"; message: string }
);
