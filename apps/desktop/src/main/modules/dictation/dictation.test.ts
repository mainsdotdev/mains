import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CHANNELS } from "@mains/contracts/channels";

const mock = vi.hoisted(() => ({
  handle: vi.fn(), remove: vi.fn(), getWindow: vi.fn(), spawn: vi.fn(), execFile: vi.fn(),
  ask: vi.fn(), languages: vi.fn(() => ["tr-US", "en-US"]),
}));
vi.mock("electron", () => ({
  app: { getPreferredSystemLanguages: mock.languages },
  ipcMain: { handle: mock.handle, removeHandler: mock.remove },
  systemPreferences: { askForMediaAccess: mock.ask },
}));
vi.mock("../../windows/mainWindow", () => ({ getMainWindow: mock.getWindow }));
vi.mock("node:child_process", () => ({ spawn: mock.spawn, execFile: mock.execFile }));

import { registerDictationIpc, unregisterDictationIpc } from "./index";

class Helper extends EventEmitter {
  stdin = new PassThrough(); stdout = new PassThrough(); stderr = new PassThrough(); kill = vi.fn();
  commands = "";
  constructor() { super(); this.stdin.on("data", (data) => { this.commands += data; }); }
  async say(...messages: object[]) {
    for (const message of messages) this.stdout.write(`${JSON.stringify(message)}\n`);
    await new Promise((resolve) => setImmediate(resolve));
  }
}
const contents = Object.assign(new EventEmitter(), { mainFrame: {}, send: vi.fn(), isDestroyed: () => false });
const event = { sender: contents, senderFrame: contents.mainFrame };
const call = (channel: string, ...args: unknown[]) =>
  mock.handle.mock.calls.find(([name]) => name === channel)![1](event, ...args);
const start = (id = "a", language: string | null = null) => call(CHANNELS.dictation.start, { id, language });
const sent = () => contents.send.mock.calls.map(([, payload]) => payload);
let helper: Helper;
let version = "26.1";

beforeEach(() => {
  version = "26.1";
  vi.stubGlobal("process", Object.create(process, {
    platform: { value: "darwin" }, getSystemVersion: { value: () => version },
  }));
  mock.getWindow.mockReturnValue({ isDestroyed: () => false, webContents: contents });
  mock.ask.mockResolvedValue(true);
  mock.spawn.mockImplementation(() => helper = new Helper());
  registerDictationIpc();
});
afterEach(() => {
  unregisterDictationIpc();
  vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.clearAllMocks();
});

describe("dictation", () => {
  it("streams the transcript and ends with the final text after a stop", async () => {
    await expect(start()).resolves.toMatchObject({ success: true });
    expect(mock.spawn.mock.calls[0][1].slice(0, 2)).toEqual(["--locale", "tr-US"]);
    await helper.say({ type: "listening" }, { type: "transcript", text: "Hello" });
    await call(CHANNELS.dictation.stop, "a");
    expect(helper.commands).toBe("stop\n");
    await helper.say({ type: "done", text: "Hello there." });
    helper.emit("close");
    expect(sent()).toEqual([
      { id: "a", type: "listening" }, { id: "a", type: "transcript", text: "Hello" },
      { id: "a", type: "done", text: "Hello there." },
    ]);
  });

  it("passes on the language model's download progress", async () => {
    await start();
    await helper.say({ type: "downloading", language: "tr-TR", progress: 0 }, { type: "downloading", language: "tr-TR", progress: 0.4 });
    expect(sent()).toEqual([0, 0.4].map((progress) => ({ id: "a", type: "downloading", language: "tr-TR", progress })));
  });

  it("uses the chosen language", async () => {
    await start("a", "de-DE");
    expect(mock.spawn.mock.calls[0][1][1]).toBe("de-DE");
  });

  it("releases the microphone on cancel and sends nothing more", async () => {
    await start(); const canceled = helper;
    await call(CHANNELS.dictation.cancel, "a");
    expect(canceled.kill).toHaveBeenCalledOnce();
    await canceled.say({ type: "transcript", text: "late" }); canceled.emit("close");
    expect(sent()).toEqual([]);
    await expect(start("b")).resolves.toMatchObject({ success: true });
  });

  it("never opens the microphone when canceled at the permission prompt", async () => {
    let allow = (_allowed: boolean) => {};
    mock.ask.mockReturnValueOnce(new Promise<boolean>((resolve) => { allow = resolve; }));
    const pending = start();
    await call(CHANNELS.dictation.cancel, "a");
    allow(true); await pending;
    expect(mock.spawn).not.toHaveBeenCalled();
  });

  it("explains a denied microphone and stays available", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    mock.ask.mockResolvedValueOnce(false);
    await expect(start()).resolves.toMatchObject({ success: false, error: expect.stringContaining("System Settings") });
    await expect(start("b")).resolves.toMatchObject({ success: true });
  });

  it("allows one dictation at a time and ignores another attempt's stop", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await start(); await helper.say({ type: "listening" });
    await expect(start("b")).resolves.toMatchObject({ success: false });
    await call(CHANNELS.dictation.stop, "b"); await call(CHANNELS.dictation.cancel, "b");
    expect(helper.commands).toBe(""); expect(helper.kill).not.toHaveBeenCalled();
  });

  it("reports a crashed helper and a known failure once", async () => {
    await start(); helper.emit("close");
    await start("b"); await helper.say({ type: "error", code: "languageUnavailable" }); helper.emit("close");
    expect(sent()).toEqual([
      { id: "a", type: "error", message: expect.stringContaining("unexpectedly") },
      { id: "b", type: "error", message: expect.stringContaining("language") },
    ]);
  });

  it("keeps the words heard so far when finalizing hangs", async () => {
    await start(); await helper.say({ type: "listening" }, { type: "transcript", text: "Almost done" });
    vi.useFakeTimers();
    await call(CHANNELS.dictation.stop, "a");
    vi.advanceTimersByTime(5_000);
    expect(sent().at(-1)).toEqual({ id: "a", type: "done", text: "Almost done" });
    expect(helper.kill).toHaveBeenCalledOnce();
  });

  it.each(["destroyed", "did-navigate", "render-process-gone"])("releases the microphone on %s", async (gone) => {
    await start(); contents.emit(gone);
    expect(helper.kill).toHaveBeenCalledOnce(); expect(contents.listenerCount("destroyed")).toBe(0);
  });

  it("rejects older systems, subframes, other windows and malformed requests", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const handler = mock.handle.mock.calls.find(([name]) => name === CHANNELS.dictation.start)![1];
    const request = { id: "a", language: null };
    expect(await handler({ ...event, senderFrame: {} }, request)).toMatchObject({ success: false });
    expect(await handler({ ...event, sender: {} }, request)).toMatchObject({ success: false });
    expect(await start("a", "--locales")).toMatchObject({ success: false });
    expect(await call(CHANNELS.dictation.start, null)).toMatchObject({ success: false });
    version = "15.6";
    expect(await start()).toMatchObject({ success: false });
    expect(mock.ask).not.toHaveBeenCalled(); expect(mock.spawn).not.toHaveBeenCalled();
  });
});
