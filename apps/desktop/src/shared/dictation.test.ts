import { expect, it } from "vitest";
import { isDictationSupported } from "./dictation";

it.each([
  ["darwin", "26.0", true], ["darwin", "26.4.1", true], ["darwin", "27.3", true],
  ["darwin", "15.7.2", false], ["darwin", "13.0", false], ["darwin", "", false],
  ["win32", "10.0.26100", false], ["linux", "26.04", false],
])("on %s %s dictation support is %s", (platform, version, supported) => {
  expect(isDictationSupported(platform, version)).toBe(supported);
});
