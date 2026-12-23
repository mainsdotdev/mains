import { expect, it } from "vitest";
import { insertDictation } from "./dictation-text";

it.each([
  ["", "", "Hello.", "Hello."],
  ["Fix", "", "the test", "Fix the test"],
  ["Fix ", "", " the test ", "Fix the test"],
  ["Fix\n", "", "the test", "Fix\nthe test"],
  ["Fix", "now", "the test", "Fix the test now"],
  ["Fix", " now", "the test", "Fix the test now"],
  ["Fix", ", please", "the test", "Fix the test, please"],
])("places speech between %j and %j", (before, after, transcript, expected) => {
  expect(insertDictation({ before, after, original: before + after }, transcript)).toBe(expected);
});

it("restores a selection when nothing was heard", () => {
  const anchor = { before: "Fix ", after: " now", original: "Fix this now" };
  expect(insertDictation(anchor, " ")).toBe("Fix this now");
  expect(insertDictation(anchor, "that")).toBe("Fix that now");
});
