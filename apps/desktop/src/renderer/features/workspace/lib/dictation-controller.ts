import type { ServiceResponse } from "@mains/contracts/service-response";
import type { DictationEvent, DictationStart } from "../../../../shared/dictation";

export type DictationPhase = "idle" | "preparing" | "downloading" | "listening" | "finishing";

export interface DictationState {
  phase: DictationPhase;
  /** The composer that owns the microphone. */
  owner: string | null;
  /** Share of the language model downloaded so far, from 0 to 1. */
  progress: number;
}

export interface DictationApi {
  start(request: DictationStart): Promise<ServiceResponse<void>>;
  stop(id: string): Promise<ServiceResponse<void>>;
  cancel(id: string): Promise<ServiceResponse<void>>;
  onEvent(callback: (event: DictationEvent) => void): () => void;
}

export interface DictationSink {
  /** Called once, when the language model has to be downloaded first. */
  onDownload(language: string): void;
  /** The whole transcript so far; each call replaces the previous one. */
  onText(text: string): void;
  /** Called once, unless the dictation is canceled. Text already delivered stays. */
  onEnd(error: string | null): void;
}

const IDLE: DictationState = { phase: "idle", owner: null, progress: 0 };

/** One microphone for every composer. Each attempt has its own id, so late events are inert. */
export function createDictationController({ api, createId }: { api: () => DictationApi; createId: () => string }) {
  type Attempt = { id: string; owner: string; sink: DictationSink; off: () => void };
  let state = IDLE;
  let owned: Attempt | null = null;
  const listeners = new Set<() => void>();
  const levelListeners = new Set<(level: number) => void>();

  const change = (next: DictationState) => { state = next; for (const listener of listeners) listener(); };
  const enter = (attempt: Attempt, phase: DictationPhase) => change({ phase, owner: attempt.owner, progress: 0 });
  const release = (attempt: Attempt) => {
    if (owned !== attempt) return false;
    owned = null;
    attempt.off();
    change(IDLE);
    return true;
  };
  const fail = (attempt: Attempt, error: unknown) => {
    if (release(attempt)) attempt.sink.onEnd(error instanceof Error ? error.message : String(error));
  };
  const receive = (attempt: Attempt, event: DictationEvent) => {
    if (owned !== attempt || event.id !== attempt.id) return;
    switch (event.type) {
      case "downloading": {
        if (state.phase === "finishing") break;
        const first = state.phase !== "downloading";
        change({ phase: "downloading", owner: attempt.owner, progress: event.progress });
        if (first) attempt.sink.onDownload(event.language);
        break;
      }
      case "listening":
        if (state.phase !== "finishing") enter(attempt, "listening");
        break;
      case "transcript":
        attempt.sink.onText(event.text);
        break;
      case "level":
        for (const listener of levelListeners) listener(event.level);
        break;
      case "done":
        attempt.sink.onText(event.text);
        if (release(attempt)) attempt.sink.onEnd(null);
        break;
      case "error":
        fail(attempt, event.message);
        break;
    }
  };

  return {
    getSnapshot: () => state,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    /** Loudness from 0 to 1, about 16 times a second. Kept out of the snapshot so it never renders React. */
    onLevel(listener: (level: number) => void) {
      levelListeners.add(listener);
      return () => { levelListeners.delete(listener); };
    },
    start(owner: string, language: string | null, sink: DictationSink): boolean {
      if (owned) return false;
      const attempt: Attempt = { id: createId(), owner, sink, off: () => {} };
      owned = attempt;
      attempt.off = api().onEvent((event) => receive(attempt, event));
      enter(attempt, "preparing");
      api().start({ id: attempt.id, language }).then(
        (response) => { if (!response.success) fail(attempt, response.error); },
        (error) => fail(attempt, error),
      );
      return true;
    },
    /** Keep what was said. The final text still arrives through the sink. */
    stop(owner: string) {
      const attempt = owned;
      if (attempt?.owner !== owner || state.phase === "finishing") return;
      enter(attempt, "finishing");
      api().stop(attempt.id).then(
        (response) => { if (!response.success) fail(attempt, response.error); },
        (error) => fail(attempt, error),
      );
    },
    /** Close the microphone now. The sink hears nothing more. */
    cancel(owner: string) {
      const attempt = owned;
      if (attempt?.owner !== owner || !release(attempt)) return;
      void api().cancel(attempt.id).catch(() => { /* The main process also releases it with this page. */ });
    },
  };
}

export type DictationController = ReturnType<typeof createDictationController>;
