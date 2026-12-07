import { describe, expect, it } from "vitest";
import { decideAcpForm, readAcpForm } from "./acp-elicitation";

const choice = {
  type: "object",
  properties: {
    approach: {
      type: "string",
      title: "Which approach?",
      oneOf: [
        { const: "keep", title: "Keep it" },
        { const: "rewrite", title: "Rewrite it" },
      ],
    },
  },
  required: ["approach"],
};

describe("ACP form elicitation", () => {
  it("reads a form request and ignores other modes", () => {
    expect(readAcpForm({
      mode: "form",
      message: "Which approach?",
      requestedSchema: choice,
    }, "OpenCode")).toEqual({ message: "Which approach?", schema: choice });
    expect(readAcpForm({ mode: "form", requestedSchema: choice }, "Gemini")).toEqual({ message: "Gemini", schema: choice });
    expect(readAcpForm({ mode: "url", message: "Sign in", url: "https://example.test" }, "OpenCode")).toBeNull();
    expect(readAcpForm({ mode: "form" }, "OpenCode")).toBeNull();
  });

  it("returns the chosen value and keeps cancel distinct from decline", () => {
    expect(decideAcpForm(choice, { approved: true, answer: JSON.stringify({ approach: "keep" }) })).toEqual({
      action: "accept",
      content: { approach: "keep" },
    });
    expect(decideAcpForm(choice, { approved: false })).toEqual({ action: "decline" });
    expect(decideAcpForm(choice, { approved: false, answer: "cancel" })).toEqual({ action: "cancel" });
    expect(decideAcpForm(choice, { approved: true, answer: "not-json" })).toEqual({ action: "decline" });
  });
});
