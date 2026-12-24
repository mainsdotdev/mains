import { expect, it, vi } from "vitest";
import { piModelCatalog, setPiThinkingLevel } from "./pi-models";
import { PiCommandError, type PiModel } from "./pi-rpc";

const model = (id: string): PiModel => ({
  provider: "example", id, name: "Shared name", input: ["text"], reasoning: true, contextWindow: 4096,
});

it("reads the CLI's own levels for each selected model, even with duplicate names and a rejected model", async () => {
  const models = [model("first"), model("locked"), model("group/last"), model("plain")];
  const command = vi.fn()
    .mockResolvedValueOnce(models[0]).mockResolvedValueOnce({ levels: ["off", "FutureLevel", "FutureLevel"] })
    .mockRejectedValueOnce(new PiCommandError("set_model", "No credentials"))
    .mockResolvedValueOnce(models[2]).mockResolvedValueOnce({ levels: ["low", "max"] })
    .mockResolvedValueOnce(models[3]).mockResolvedValueOnce({ levels: ["off"] });
  const catalog = await piModelCatalog({ command, signal: new AbortController().signal }, models, "example/first");
  expect(command.mock.calls).toEqual([
    ["set_model", { provider: "example", modelId: "first" }], ["get_available_thinking_levels"],
    ["set_model", { provider: "example", modelId: "locked" }],
    ["set_model", { provider: "example", modelId: "group/last" }], ["get_available_thinking_levels"],
    ["set_model", { provider: "example", modelId: "plain" }], ["get_available_thinking_levels"],
  ]);
  expect(new Set(catalog.map(row => row.displayName)).size).toBe(4);
  expect(catalog.map(row => row.supportedEffortLevels)).toEqual([["off", "FutureLevel"], undefined, ["low", "max"], []]);
  expect(catalog.filter(row => row.isDefault).map(row => row.id)).toEqual(["example/first"]);
});

it("keeps model discovery usable with an older CLI and propagates transport failures", async () => {
  const models = [model("one"), model("two")];
  const command = vi.fn().mockResolvedValueOnce(models[0])
    .mockRejectedValueOnce(new PiCommandError("get_available_thinking_levels", "Unknown command"));
  const rpc = { command, signal: new AbortController().signal };
  expect((await piModelCatalog(rpc, models)).map(row => row.supportedEffortLevels)).toEqual([undefined, undefined]);
  expect(command).toHaveBeenCalledTimes(2);
  command.mockRejectedValueOnce(new Error("Transport closed"));
  await expect(piModelCatalog(rpc, models)).rejects.toThrow("Transport closed");
});

it("preserves native defaults, sends opaque choices exactly and refuses stale levels before prompting", async () => {
  const command = vi.fn().mockResolvedValue({ levels: ["FutureLevel"] });
  const rpc = { command, signal: new AbortController().signal };
  await setPiThinkingLevel(rpc, "example/test", undefined);
  await setPiThinkingLevel(rpc, "example/test", "");
  expect(command).not.toHaveBeenCalled();
  await setPiThinkingLevel(rpc, "example/test", "FutureLevel");
  expect(command).toHaveBeenLastCalledWith("set_thinking_level", { level: "FutureLevel" });
  command.mockClear();
  await expect(setPiThinkingLevel(rpc, "example/test", "off")).rejects.toThrow("unavailable");
  expect(command.mock.calls).toEqual([["get_available_thinking_levels"]]);
});
