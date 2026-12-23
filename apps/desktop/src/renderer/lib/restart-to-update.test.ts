import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { registerUnsavedDraft, restartToUpdate } from "./restart-to-update";

const install = vi.fn();
const unregister: Array<() => void> = [];
const draft = (save: () => Promise<boolean>) => { unregister.push(registerUnsavedDraft(save)); };

beforeEach(() => {
  install.mockReset().mockResolvedValue({ success: true, data: null });
  vi.stubGlobal("window", { api: { updates: { quitAndInstall: install } } });
});
afterEach(() => {
  for (const off of unregister.splice(0)) off();
  vi.useRealTimers(); vi.unstubAllGlobals();
});

it("restarts only after every open draft is saved", async () => {
  let saved!: (value: boolean) => void;
  draft(() => new Promise((resolve) => { saved = resolve; }));
  draft(async () => true);
  const restarting = restartToUpdate();
  await Promise.resolve();
  expect(install).not.toHaveBeenCalled();
  saved(true);
  await restarting;
  expect(install).toHaveBeenCalledOnce();
});

it.each([
  ["reports failure", async () => false],
  ["rejects", async () => { throw new Error("Offline"); }],
])("does not restart when a save %s", async (_case, save) => {
  draft(async () => true);
  draft(save);
  await expect(restartToUpdate()).rejects.toThrow("Couldn't save your open page");
  expect(install).not.toHaveBeenCalled();
});

it("gives up on a save that never settles", async () => {
  vi.useFakeTimers();
  draft(() => new Promise(() => {}));
  const outcome = expect(restartToUpdate()).rejects.toThrow("Couldn't save your open page");
  await vi.advanceTimersByTimeAsync(10_000);
  await outcome;
  expect(install).not.toHaveBeenCalled();
});

it("passes on why the shell refused to restart", async () => {
  install.mockResolvedValueOnce({ success: false, error: "Update service has shut down" });
  await expect(restartToUpdate()).rejects.toThrow("Update service has shut down");
});
