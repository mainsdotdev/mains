import { expect, it, vi } from "vitest";
import type { AcpConfigOption } from "./acp-events";
import { selectAcpTextModel } from "./acp-text-generation";

function session(current: string, ids: string[], locked: string[] = []) {
  let model = current;
  const configOptions = (): AcpConfigOption[] => [
    { id: "model", category: "model", currentValue: model, options: ids.map((value) => ({ value, name: value })) },
    { id: "effort", category: "thought_level", currentValue: "high", options: [{ value: "low" }, { value: "high" }] },
  ];
  const sendRequest = vi.fn(async (_method: string, params: unknown) => {
    const { configId, value } = params as { configId: string; value: string };
    if (locked.includes(value)) throw new Error("Not on your plan");
    if (configId === "model") model = value;
    return { configOptions: configOptions() };
  });
  const select = async (choice: Parameters<typeof selectAcpTextModel>[3]) => {
    await selectAcpTextModel("Test", { sendRequest, respond: vi.fn(), respondError: vi.fn() },
      { sessionId: "one-shot", configOptions: configOptions() }, choice, new AbortController().signal);
    return sendRequest.mock.calls.map(([, params]) => { const { configId, value } = params as { configId: string; value: string }; return [configId, value]; });
  };
  return { select };
}

it("moves off a CLI's own default to a light model with low effort", async () => {
  const offered = ["opencode/big-pickle", "openai/gpt-6.2-sol", "openai/gpt-6-luna"];
  expect(await session("opencode/big-pickle", offered).select({})).toEqual([["model", "openai/gpt-6-luna"], ["effort", "low"]]);
  expect(await session("gemini-helium", ["gemini-helium", "gemini-4-hydrogen"]).select({}))
    .toEqual([["model", "gemini-4-hydrogen"], ["effort", "low"]]);
});

it("keeps the chosen model, and the CLI's default when it offers no light one", async () => {
  expect(await session("gemini-helium", ["gemini-helium", "gemini-4-hydrogen"]).select({ model: "gemini-helium", effort: "high" })).toEqual([]);
  expect(await session("ollama/qwen", ["ollama/qwen", "openai/gpt-6-luna"]).select({})).toEqual([["effort", "low"]]);
});

it("falls back to the CLI's own model when an automatic one is rejected, but never swaps a chosen one", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  const offered = ["gemini-helium", "gemini-4-hydrogen"];
  expect(await session("gemini-helium", offered, ["gemini-4-hydrogen"]).select({})).toEqual([["model", "gemini-4-hydrogen"], ["effort", "low"]]);
  expect(warn).toHaveBeenCalledOnce();
  await expect(session("gemini-helium", offered, ["gemini-4-hydrogen"]).select({ model: "gemini-4-hydrogen" })).rejects.toThrow("Not on your plan");
  warn.mockRestore();
});
