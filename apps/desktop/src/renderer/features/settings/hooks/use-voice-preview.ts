import { useCallback, useEffect, useRef, useState } from "react";
import { voicePreviewSources } from "../lib/codex-voice-previews";
import { createVoicePreviewAudioMeter, type VoicePreviewAudioMeter } from "../lib/voice-preview-audio";
import { SILENT_VOICE_LEVELS } from "../../workspace/lib/realtime-voice-audio";
import { createVoicePreviewLifecycle, idleVoicePreview, releaseSpeechResources } from "@/lib/speech-lifecycle";

type Playback = { read: VoicePreviewAudioMeter["read"]; play(): Promise<void>; release(): void };
const REMOTE_START_TIMEOUT_MS = 10_000;

export function useVoicePreview() {
  const owner = useRef<ReturnType<typeof createVoicePreviewLifecycle<Playback>> | null>(null);
  const [state, setState] = useState(idleVoicePreview);
  const getAudioLevels = useCallback((timeMs: number) => owner.current?.resource()?.read(timeMs) ?? SILENT_VOICE_LEVELS, []);
  useEffect(() => {
    const lifecycle = createVoicePreviewLifecycle<Playback>({
      change: setState,
      acquire(url, finish) {
        const audio = new Audio();
        const remote = url.startsWith("https://");
        // Set CORS before src. Otherwise Web Audio silences cross-origin media.
        if (remote) audio.crossOrigin = "anonymous";
        audio.src = url;
        const meter = createVoicePreviewAudioMeter(audio);
        const onEnded = () => finish(null);
        const onError = () => finish("Unable to play this voice preview. Try again.");
        let startTimeout: ReturnType<typeof setTimeout> | undefined;
        const clearStartTimeout = () => clearTimeout(startTimeout);
        audio.addEventListener("ended", onEnded);
        audio.addEventListener("error", onError);
        return {
          read: meter.read,
          play() {
            if (!remote) return audio.play();
            // A stalled connection can leave play() pending without a media error.
            startTimeout = setTimeout(onError, REMOTE_START_TIMEOUT_MS);
            return audio.play().finally(clearStartTimeout);
          },
          release() {
            releaseSpeechResources(
              clearStartTimeout,
              () => audio.removeEventListener("ended", onEnded),
              () => audio.removeEventListener("error", onError),
              () => audio.pause(), () => meter.dispose(),
              () => audio.removeAttribute("src"), () => audio.load(),
            );
          },
        };
      },
    });
    owner.current = lifecycle;
    return () => { lifecycle.close(); if (owner.current === lifecycle) owner.current = null; };
  }, []);
  const play = useCallback((voice: string, previewUrl?: string) =>
    owner.current?.play(voice, voicePreviewSources(voice, previewUrl)) ?? (() => {}), []);
  const stop = useCallback(() => owner.current?.stop(), []);
  return { ...state, play, stop, getAudioLevels };
}
