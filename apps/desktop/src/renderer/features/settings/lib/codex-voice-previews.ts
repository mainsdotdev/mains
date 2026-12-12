import { codexEnglishPreviewUrl } from "@mains/contracts/realtime";
import arbor from "../assets/voice-previews/arbor.en.wav";
import breeze from "../assets/voice-previews/breeze.en.wav";
import cove from "../assets/voice-previews/cove.en.wav";
import ember from "../assets/voice-previews/ember.en.wav";
import juniper from "../assets/voice-previews/juniper.en.wav";
import maple from "../assets/voice-previews/maple.en.wav";
import sol from "../assets/voice-previews/sol.en.wav";
import spruce from "../assets/voice-previews/spruce.en.wav";
import vale from "../assets/voice-previews/vale.en.wav";

const bundled: Record<string, string | undefined> = {
  arbor, breeze, cove, ember, juniper, maple, sol, spruce, vale,
  // Account catalogs use native IDs for these three display names.
  fathom: arbor, glimmer: sol, orbit: spruce,
};

export function voicePreviewSources(voice: string, previewUrl?: string): string[] {
  // A paired backend may be running a different build. Validate at playback too.
  const remote = codexEnglishPreviewUrl(previewUrl);
  const local = Object.prototype.hasOwnProperty.call(bundled, voice) ? bundled[voice] : undefined;
  return [remote, local].filter((src): src is string => !!src);
}
