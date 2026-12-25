export interface VoicePreviewState { playingVoice: string | null; error: string | null }
export const idleVoicePreview: VoicePreviewState = { playingVoice: null, error: null };
const playbackError = "Unable to play this voice preview. Try again.";

/** One failed native release must not prevent the remaining cleanup attempts. */
export function releaseSpeechResources(...effects: Array<() => void | Promise<unknown>>): void {
  for (const effect of effects) {
    try { void Promise.resolve(effect()).catch(() => {}); }
    catch { /* continue releasing independent resources */ }
  }
}

/** The playback attempt owns acquisition, terminal receipts and scoped cancellation. */
export function createVoicePreviewLifecycle<Resource extends { play(): Promise<void>; release(): void }>(effects: {
  acquire(source: string, finish: (error: string | null) => void): Resource;
  change(state: VoicePreviewState): void;
}) {
  type Attempt = { resource: Resource | null };
  let active = true, revision = 0;
  let owned: Attempt | null = null;
  const release = (resource: Resource | null) => { try { resource?.release(); } catch { /* adapter cleanup is best-effort */ } };
  const retire = () => { const previous = owned; owned = null; release(previous?.resource ?? null); };
  const stop = () => { revision++; retire(); if (active) effects.change(idleVoicePreview); };
  return {
    resource: () => owned?.resource ?? null,
    stop,
    close() { if (!active) return; active = false; revision++; retire(); },
    play(voice: string, sources: readonly string[]): () => void {
      if (!active) return () => {};
      const ticket = ++revision;
      retire();
      const cancel = () => { if (active && revision === ticket) stop(); };
      // The selection owns one cancellation ticket. A fallback owns fresh
      // media, so a late error or play rejection from its predecessor is inert.
      const start = (index: number) => {
        if (!active || revision !== ticket) return;
        if (!sources[index]) {
          effects.change({ playingVoice: null, error: "No preview is available for this voice." });
          return;
        }
        const attempt: Attempt = { resource: null }; owned = attempt;
        const finish = (error: string | null) => {
          if (!active || owned !== attempt) return;
          retire();
          if (!active || revision !== ticket) return;
          if (error && sources[index + 1]) start(index + 1);
          else effects.change({ playingVoice: null, error });
        };
        try {
          const resource = effects.acquire(sources[index], finish);
          if (!active || owned !== attempt || revision !== ticket) { release(resource); return; }
          attempt.resource = resource;
          effects.change({ playingVoice: voice, error: null });
          // Start playback synchronously inside the user's gesture.
          void resource.play().catch(() => finish(playbackError));
        } catch { finish(playbackError); }
      };
      start(0);
      return cancel;
    },
  };
}
