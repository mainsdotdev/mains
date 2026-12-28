import { describe, expect, it } from "vitest";
import { fallbackTitle, mayReplaceTitle, rememberAutomaticTitle } from "./automatic-titles";

const goal = "Fix the login redirect that sends signed-in users back to the start page";

describe("automatic chat titles", () => {
  it("cuts the first line at a word", () => {
    expect(fallbackTitle("Short goal\nmore")).toBe("Short goal");
    expect(fallbackTitle(goal)).toBe("Fix the login redirect that sends signed-in users back to...");
  });

  it("fills an empty title and replaces the first-line fallback", () => {
    for (const title of [null, " ", fallbackTitle(goal)]) expect(mayReplaceTitle("new", { title, goal }, "native")).toBe(true);
  });

  it("never replaces a title it did not write", () => {
    expect(mayReplaceTitle("renamed", { title: "My name", goal }, "chosen")).toBe(false);
    rememberAutomaticTitle("renamed", "Generated", "generated");
    expect(mayReplaceTitle("renamed", { title: "My name", goal }, "native")).toBe(false);
  });

  it("prefers the chosen model over the provider's own name, and that name over a generated one", () => {
    const current = { title: "Automatic", goal };
    rememberAutomaticTitle("run", "Automatic", "generated");
    expect(mayReplaceTitle("run", current, "native")).toBe(true);
    rememberAutomaticTitle("run", "Automatic", "native");
    expect(mayReplaceTitle("run", current, "generated")).toBe(false);
    expect(mayReplaceTitle("run", current, "native")).toBe(true);
    expect(mayReplaceTitle("run", current, "chosen")).toBe(true);
    rememberAutomaticTitle("run", "Automatic", "chosen");
    expect(mayReplaceTitle("run", current, "native")).toBe(false);
  });
});
