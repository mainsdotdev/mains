import { execFile, spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import path from "node:path";
import { createInterface } from "node:readline";
import { promisify } from "node:util";
import { app, systemPreferences, type WebContents } from "electron";
import { CHANNELS } from "@mains/contracts/channels";
import type { DictationEvent, DictationStart } from "../../../shared/dictation";
import { DICTATION_TERMS } from "./dictation-terms";

/** What native/dictation-helper.swift prints, one JSON object per line. */
type HelperMessage =
  | { type: "downloading"; language: string; progress: number }
  | { type: "listening" }
  | { type: "transcript" | "done"; text: string }
  | { type: "level"; level: number }
  | { type: "error"; code: string };

type EventBody = DictationEvent extends infer Event ? Event extends { id: string } ? Omit<Event, "id"> : never : never;

interface Attempt {
  id: string;
  contents: WebContents;
  helper?: ChildProcessWithoutNullStreams;
  listening: boolean;
  transcript: string;
  stopTimer?: NodeJS.Timeout;
  /** The page that asked for the microphone is gone. */
  onGone: () => void;
}

const MICROPHONE_DENIED = "Allow Mains to use the microphone in System Settings › Privacy & Security › Microphone.";
const UNAVAILABLE = "Dictation stopped unexpectedly. Try again.";
const ERRORS: Record<string, string> = {
  microphoneDenied: MICROPHONE_DENIED,
  languageUnavailable: "Apple dictation doesn’t support this language. Choose another one in Settings › General.",
  modelUnavailable: "The dictation language couldn’t be loaded. Check your internet connection and try again.",
  audioUnavailable: "Dictation lost the microphone. Check your input device and try again.",
};
/** Finalizing takes about half a second. */
const STOP_TIMEOUT_MS = 5_000;

const execFileAsync = promisify(execFile);
// Executables cannot run from inside the archive; Forge unpacks this one.
const helperPath = () => path.join(__dirname, "dictation-helper").replace(/\bapp\.asar(?=[\\/])/, "app.asar.unpacked");

let active: Attempt | undefined;
let languages: Promise<string[]> | undefined;

/** Ends the attempt once. Killing the helper is what releases the microphone. */
function release(attempt: Attempt): boolean {
  if (active !== attempt) return false;
  active = undefined;
  clearTimeout(attempt.stopTimer);
  attempt.contents.removeListener("destroyed", attempt.onGone);
  attempt.contents.removeListener("did-navigate", attempt.onGone);
  attempt.contents.removeListener("render-process-gone", attempt.onGone);
  attempt.helper?.kill("SIGKILL");
  return true;
}

function send(attempt: Attempt, event: EventBody): void {
  if (!attempt.contents.isDestroyed()) attempt.contents.send(CHANNELS.dictation.event, { id: attempt.id, ...event });
}

function finish(attempt: Attempt, event: EventBody): void {
  if (release(attempt)) send(attempt, event);
}

function receive(attempt: Attempt, line: string): void {
  if (active !== attempt) return;
  let message: HelperMessage;
  try { message = JSON.parse(line) as HelperMessage; }
  catch { return; }
  switch (message.type) {
    case "listening":
      attempt.listening = true;
      send(attempt, { type: "listening" });
      break;
    case "transcript":
      attempt.transcript = message.text;
      send(attempt, { type: "transcript", text: message.text });
      break;
    case "done":
      finish(attempt, { type: "done", text: message.text });
      break;
    case "error":
      finish(attempt, { type: "error", message: ERRORS[message.code] ?? UNAVAILABLE });
      break;
    case "downloading":
      send(attempt, { type: "downloading", language: message.language, progress: message.progress });
      break;
    case "level":
      send(attempt, { type: "level", level: message.level });
      break;
  }
}

export const dictationService = {
  /** Resolves once the helper runs. Everything after that arrives as events. */
  async start(contents: WebContents, { id, language }: DictationStart): Promise<void> {
    if (active) throw new Error("Dictation is already running.");
    const attempt: Attempt = {
      id, contents, listening: false, transcript: "", onGone: () => { release(attempt); },
    };
    active = attempt;
    contents.once("destroyed", attempt.onGone);
    contents.once("did-navigate", attempt.onGone);
    contents.once("render-process-gone", attempt.onGone);
    try {
      const allowed = await systemPreferences.askForMediaAccess("microphone");
      if (active !== attempt) return; // Canceled while the permission prompt was open.
      if (!allowed) throw new Error(MICROPHONE_DENIED);

      const locale = language ?? app.getPreferredSystemLanguages()[0] ?? "en-US";
      const helper = attempt.helper = spawn(helperPath(), ["--locale", locale, ...DICTATION_TERMS]);
      createInterface({ input: helper.stdout }).on("line", (line) => receive(attempt, line));
      helper.stderr.on("data", (data) => console.error("[dictation]", String(data).trim()));
      // The helper may exit before it reads a command; "close" reports that.
      helper.stdin.on("error", () => {});
      helper.on("error", (error) => console.error("[dictation] could not start:", error));
      helper.on("close", () => finish(attempt, { type: "error", message: UNAVAILABLE }));
    } catch (error) {
      release(attempt);
      throw error;
    }
  },

  /** Keeps the words heard so far; `done` follows with the final text. */
  stop(id: string): void {
    const attempt = active;
    if (attempt?.id !== id || attempt.stopTimer) return;
    if (!attempt.listening) return finish(attempt, { type: "done", text: "" });
    attempt.stopTimer = setTimeout(
      () => finish(attempt, { type: "done", text: attempt.transcript }), STOP_TIMEOUT_MS);
    attempt.helper?.stdin.write("stop\n");
  },

  /** Closes the microphone and drops whatever is still pending. */
  cancel(id: string): void {
    if (active?.id === id) release(active);
  },

  getLanguages(): Promise<string[]> {
    languages ??= execFileAsync(helperPath(), ["--locales"], { timeout: 10_000 })
      .then(({ stdout }) => (JSON.parse(stdout) as { locales: string[] }).locales);
    languages.catch(() => { languages = undefined; });
    return languages;
  },

  dispose(): void {
    if (active) release(active);
  },
};
