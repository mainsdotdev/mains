import { expect, it } from "vitest";
import { automaticTextModel } from "./automatic-text-model";

it.each([
  ["a light model from the CLI default's vendor", ["anthropic/claude-haiku-4-5", "openai-codex/gpt-6-luna", "openai-codex/gpt-6.2-sol"], "openai-codex/gpt-6.2-sol", "openai-codex/gpt-6-luna"],
  ["the newer Haiku when both are offered", ["anthropic/claude-haiku-4-5", "anthropic/claude-haiku-5-5", "anthropic/claude-opus-5-6"], "anthropic/claude-opus-5-6", "anthropic/claude-haiku-5-5"],
  ["Hydrogen on Antigravity, whose ids have no vendor", ["gemini-helium", "gemini-4-hydrogen"], "gemini-helium", "gemini-4-hydrogen"],
  ["a gateway's own spelling of the name", ["openrouter/anthropic/claude-haiku-4.5", "openrouter/anthropic/claude-opus-5.6"], "openrouter/anthropic/claude-opus-5.6", "openrouter/anthropic/claude-haiku-4.5"],
  ["a connected account over OpenCode's unconfigured fallback", ["openai/gpt-6-luna", "opencode/big-pickle"], "opencode/big-pickle", "openai/gpt-6-luna"],
  ["the CLI default rather than sending the text to another vendor", ["ollama/qwen", "openai/gpt-6-luna"], "ollama/qwen", "ollama/qwen"],
  ["the CLI default when no light model is offered", ["opencode/big-pickle"], "opencode/big-pickle", "opencode/big-pickle"],
  ["nothing when the CLI offers nothing", [], undefined, undefined],
])("picks %s", (_label, ids, cliDefault, expected) => {
  expect(automaticTextModel(ids, cliDefault)).toBe(expected);
});
