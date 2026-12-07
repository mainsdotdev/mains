import { describe, expect, it } from "vitest";
import { PROVIDER_IDS } from "@mains/contracts/provider-ids";
import {
  dedupeModelsByPrettyName,
  formatModelDisplayName,
  getModelPrettyName,
  homeCardGenerationModels,
  resolveModelDisplayName,
  selectableModelNames,
} from "./model-display";

describe("formatModelDisplayName", () => {
  it("removes separators from GPT display names", () => {
    expect(formatModelDisplayName("GPT-5.6-Sol", "codex")).toBe(
      "GPT 5.6 Sol",
    );
    expect(formatModelDisplayName("GPT-5.4-Mini", "codex")).toBe(
      "GPT 5.4 Mini",
    );
  });

  it("removes separators after formatting Cursor GPT models", () => {
    expect(formatModelDisplayName("gpt-5-4-mini", "cursor")).toBe(
      "GPT 5.4 Mini",
    );
  });

  it("leaves non-GPT model names unchanged", () => {
    expect(formatModelDisplayName("Claude Sonnet 4.5", "claude")).toBe(
      "Claude Sonnet 4.5",
    );
  });

  it("formats canonical usage ids with the picker style while preserving different Claude versions", () => {
    expect(formatModelDisplayName("claude-opus-5-5", "claude")).toBe("Opus 5.5");
    expect(formatModelDisplayName("claude-opus-5", "claude")).toBe("Opus 5");
    expect(formatModelDisplayName("claude-haiku-4-5-20251001", "claude")).toBe("Haiku 4.5");
    expect(formatModelDisplayName("claude-sonnet-4-6[1m]", "claude")).toBe("Sonnet 4.6 [1M]");
    expect(formatModelDisplayName("gpt-6.1-sol", "codex")).toBe("GPT 6.1 Sol");
    expect(formatModelDisplayName("gpt-5.4-mini", "codex")).toBe("GPT 5.4 Mini");
    expect(formatModelDisplayName("codex-auto-review", "codex")).toBe("Codex Auto Review");
    expect(formatModelDisplayName("<synthetic>", "claude")).toBe("Synthetic");
    expect(formatModelDisplayName("vendor-mystery-1", "codex")).toBe("vendor-mystery-1");
    expect(formatModelDisplayName("github-copilot/Claude Sonnet 5.5", "opencode")).toBe(
      "GitHub Copilot / Claude Sonnet 5.5",
    );
    expect(formatModelDisplayName("openai/GPT-5.6 Luna", "opencode")).toBe(
      "OpenAI / GPT-5.6 Luna",
    );
  });
});

describe("selectableModelNames", () => {
  // "Auto" is a real, selectable model on Copilot and Cursor. Hiding it emptied
  // the Copilot picker entirely on plans where the CLI offers nothing else,
  // which surfaced as "No models found".
  it("keeps Auto", () => {
    expect(selectableModelNames(["Auto", "GPT-5 mini"], "copilot")).toEqual([
      "Auto",
      "GPT-5 mini",
    ]);
    expect(selectableModelNames(["Auto"], "copilot")).toEqual(["Auto"]);
    expect(selectableModelNames(["auto", "Composer 2.5"], "cursor")).toEqual([
      "auto",
      "Composer 2.5",
    ]);
  });

  it("hides only Cursor's `default` placeholder", () => {
    expect(selectableModelNames(["default", "Auto", "Composer"], "cursor")).toEqual([
      "Auto",
      "Composer",
    ]);
    // The same name on another provider is a real model, so it stays.
    expect(selectableModelNames(["default"], "claude")).toEqual(["default"]);
  });

  it("is whitespace- and case-insensitive for the placeholder", () => {
    expect(selectableModelNames(["  Default  "], "cursor")).toEqual([]);
  });

  it("tolerates a missing or non-array list", () => {
    expect(selectableModelNames([], "copilot")).toEqual([]);
    expect(selectableModelNames(undefined as unknown as string[], "copilot")).toEqual([]);
  });
});

describe("Home Cards generation models", () => {
  it("offers available Haiku and Sonnet models for Home Cards with a catalogue fallback", () => {
    const opus = { id: "opus[1m]", displayName: "Opus 5.5" };
    const fable = { id: "claude-fable-5-2[1m]", displayName: "Fable 5.2" };
    const sonnet = { id: "claude-sonnet-5-5[1m]", displayName: "Sonnet 5.5" };
    const haiku = { id: "custom-small-model", displayName: "Claude Haiku 5.5" };
    expect(homeCardGenerationModels([opus, sonnet, fable, haiku], PROVIDER_IDS.claude)).toEqual([sonnet, haiku]);
    expect(homeCardGenerationModels([opus, haiku, fable], PROVIDER_IDS.claude)).toEqual([haiku]);
    expect(homeCardGenerationModels([fable, opus], PROVIDER_IDS.claude)).toEqual([fable, opus]);
  });

  it("offers available Luna and Terra models with a Codex catalogue fallback", () => {
    const sol = { id: "gpt-5.6-sol", displayName: "GPT-5.6-Sol" };
    const mini = { id: "gpt-5.4-mini", displayName: "GPT-5.4-Mini" };
    const luna = { id: "gpt-5.6-luna", displayName: "GPT-5.6-Luna" };
    const terra = { id: "catalogue-model", displayName: "GPT 5.6 Terra" };
    expect(homeCardGenerationModels([sol, terra, mini, luna], PROVIDER_IDS.codex)).toEqual([terra, luna]);
    expect(homeCardGenerationModels([sol, luna, mini], PROVIDER_IDS.codex)).toEqual([luna]);
    expect(homeCardGenerationModels([sol, mini], PROVIDER_IDS.codex)).toEqual([sol, mini]);
  });
});

describe("Claude model labels", () => {
  it("shows the same name for both Claude catalogue formats", () => {
    expect(
      getModelPrettyName(
        { displayName: "Opus", description: "Opus 5.5 · Best for everyday, complex tasks" },
        "claude",
      ),
    ).toBe("Opus 5.5");
    expect(
      getModelPrettyName(
        { displayName: "Opus 5.5", description: "Most capable for ambitious work" },
        "claude",
      ),
    ).toBe("Opus 5.5");
    expect(
      getModelPrettyName(
        { displayName: "Opus 5.5", description: "Opus 5.5 for ambitious work" },
        "claude",
      ),
    ).toBe("Opus 5.5");
  });

  it("keeps distinct models that share a description", () => {
    const models = [
      { id: "claude-opus-5", displayName: "Opus 5", description: "Best for everyday, complex tasks" },
      { id: "claude-opus-4-8", displayName: "Opus 4.8", description: "Best for everyday, complex tasks" },
    ];

    expect(dedupeModelsByPrettyName(models, "claude")).toEqual(models);
  });
});

describe("resolveModelDisplayName", () => {
  const claudeModels = [
    {
      id: "sonnet",
      displayName: "Claude Sonnet",
      description: "Claude Sonnet 5 · Best for everyday work",
    },
    {
      id: "haiku",
      displayName: "Claude Haiku",
      description: "Claude Haiku 4.5 · Fastest",
    },
    {
      id: "opus[1m]",
      displayName: "Claude Opus [1M]",
    },
  ];

  it("uses the same catalogue label as the model dropdown", () => {
    expect(resolveModelDisplayName("sonnet", claudeModels, "claude")).toBe(
      "Claude Sonnet 5",
    );
  });

  it("maps Claude canonical usage ids back to their picker aliases", () => {
    expect(
      resolveModelDisplayName(
        "claude-haiku-4-5-20251001",
        claudeModels,
        "claude",
      ),
    ).toBe("Claude Haiku 4.5");
    expect(
      resolveModelDisplayName("claude-sonnet-5", claudeModels, "claude"),
    ).toBe("Claude Sonnet 5");
  });

  it("falls back to the existing formatter when the model is absent", () => {
    expect(resolveModelDisplayName("GPT-5.6-Sol", [], "codex")).toBe(
      "GPT 5.6 Sol",
    );
  });
});
