import { expect, it } from "vitest";
import { voicePreviewSources } from "./codex-voice-previews";

const cdn = "https://persistent.oaistatic.com/voice/previews";

it.each([
  `${cdn}/aube.tr.test.m4a`, `${cdn}/aube.fr.test.m4a`, `${cdn}/aube.m4a`,
  `${cdn}/aube.en.test.m4a?redirect=1`, `${cdn}/../aube.en.test.m4a`, `${cdn}/aube.en.test.m4a#other`,
  "https://persistent.oaistatic.com.invalid/voice/previews/aube.en.test.m4a",
  "https://persistent.oaistatic.com@invalid.test/voice/previews/aube.en.test.m4a",
  "http://persistent.oaistatic.com/voice/previews/aube.en.test.m4a",
  "https://persistent.oaistatic.com/other/aube.en.test.m4a", "file:///tmp/aube.en.test.m4a", "data:audio/mp3,abc",
])("ignores untrusted or non-English preview URL %s", (url) => {
  expect(voicePreviewSources("aube", url)).toEqual([]);
  expect(voicePreviewSources("cove", url)).toEqual([expect.stringContaining("cove.en.wav")]);
});

it("keeps older local catalogs usable and does not treat inherited keys as bundled assets", () => {
  for (const voice of ["arbor", "breeze", "cove", "ember", "juniper", "maple", "sol", "spruce", "vale"]) {
    expect(voicePreviewSources(voice)).toEqual([expect.stringContaining(`${voice}.en.wav`)]);
  }
  expect(voicePreviewSources("constructor")).toEqual([]);
  expect(voicePreviewSources("__proto__")).toEqual([]);
});
