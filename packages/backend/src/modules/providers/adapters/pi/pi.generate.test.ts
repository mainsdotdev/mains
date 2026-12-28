import { EventEmitter } from "node:events";
import fs from "node:fs";
import { PassThrough, Writable } from "node:stream";
import { beforeEach, expect, it, vi } from "vitest";
import { createPiDriver } from "./pi.driver";

const spawn = vi.hoisted(() => vi.fn());
vi.mock("../provider-process", () => ({
  spawnProvider: spawn, killProviderProcess: (child: { close(): void }) => child.close(),
}));

type Command = { id: string; type: string; [key: string]: unknown };
const model = { id: "small", name: "Small", provider: "example", contextWindow: 4096, reasoning: true, input: ["text"] };

let offered: string[];

/** Speaks Pi's line-delimited RPC through the production reader. */
class PiFixture extends EventEmitter {
  stdout = new PassThrough();
  stderr = new PassThrough();
  commands: Command[] = [];
  cwd = "";
  args: string[] = [];
  reply: "ok" | "error" | "hang" = "ok";
  private closed = false;
  stdin = new Writable({
    write: (chunk, _encoding, done) => {
      for (const line of String(chunk).split("\n").filter(Boolean)) queueMicrotask(() => this.handle(JSON.parse(line)));
      done();
    },
    final: (done) => { done(); queueMicrotask(() => this.close()); },
  });
  close() {
    if (this.closed) return;
    this.closed = true;
    this.stdout.end(); this.stderr.end();
    this.emit("exit", 0); this.emit("close", 0);
  }
  private send(record: object) { if (!this.closed) this.stdout.write(JSON.stringify(record) + "\n"); }
  private handle(command: Command) {
    if (!command.id) return;
    this.commands.push(command);
    const data = command.type === "get_state" ? { sessionId: "one-shot", messageCount: 0, model }
      : command.type === "set_model" ? { ...model, id: command.modelId, provider: command.provider }
      : command.type === "get_available_models" ? { models: offered.map((id) => ({ ...model, id })) }
      : command.type === "get_available_thinking_levels" ? { levels: ["off", "low", "high"] }
      : command.type === "prompt" ? { disposition: "started" } : {};
    this.send({ type: "response", id: command.id, success: true, data });
    if (command.type !== "prompt" || this.reply === "hang") return;
    this.send({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "fix: " } });
    this.send({ type: "message_end", message: this.reply === "ok"
      ? { role: "assistant", stopReason: "stop", content: [{ type: "text", text: " fix: keep signed-in users\n" }] }
      : { role: "assistant", stopReason: "error", errorMessage: "No credits left", content: [] } });
    this.send({ type: "agent_settled", aborted: false });
  }
}

const children: PiFixture[] = [];
let reply: PiFixture["reply"];
beforeEach(() => {
  children.length = 0; reply = "ok"; offered = ["small", "default"];
  spawn.mockReset().mockImplementation((_binary: string, args: string[], options: { cwd: string }) => {
    const child = new PiFixture();
    Object.assign(child, { args, cwd: options.cwd, reply });
    children.push(child);
    return child;
  });
});
const sent = (child: PiFixture, type: string) => child.commands.filter((command) => command.type === type);

it("writes one reply without a session, tools or project files", async () => {
  const driver = createPiDriver({ binary: "/test/pi", defaultModel: "example/default" });
  await expect(driver.generateText!("The diff", { system: "Commit rules" })).resolves.toBe("fix: keep signed-in users");
  const [child] = children;
  for (const flag of ["--no-session", "--no-tools", "--no-context-files"]) expect(child.args).toContain(flag);
  expect(child.args.join(" ")).not.toContain("The diff");
  expect(sent(child, "set_model")[0]).toMatchObject({ provider: "example", modelId: "default" });
  expect(sent(child, "set_thinking_level")[0]).toMatchObject({ level: "low" });
  expect(sent(child, "prompt")[0]).toMatchObject({ message: "Commit rules\n\nThe diff" });
  expect(fs.existsSync(child.cwd)).toBe(false);
  await driver.shutdown?.();
});

it("writes with the vendor's light model instead of Pi's own large default", async () => {
  offered = ["small", "gpt-6-luna"];
  const driver = createPiDriver({ binary: "/test/pi" });
  await driver.generateText!("The diff");
  expect(sent(children[0], "set_model")).toMatchObject([{ provider: "example", modelId: "gpt-6-luna" }]);
  await driver.shutdown?.();
});

it("applies the chosen model and level, and refuses one the model lacks", async () => {
  const driver = createPiDriver({ binary: "/test/pi" });
  await driver.generateText!("The diff", { model: "example/big", effort: "high" });
  expect(sent(children[0], "set_model")[0]).toMatchObject({ modelId: "big" });
  expect(sent(children[0], "set_thinking_level")[0]).toMatchObject({ level: "high" });
  await expect(driver.generateText!("The diff", { model: "example/big", effort: "max" })).rejects.toThrow("unavailable for example/big");
  expect(sent(children[1], "prompt")).toEqual([]);
  await driver.shutdown?.();
});

it("reports a provider failure, a cancellation and a timeout, always removing its folder", async () => {
  const driver = createPiDriver({ binary: "/test/pi" });
  reply = "error";
  await expect(driver.generateText!("The diff")).rejects.toThrow("No credits left");
  reply = "hang";
  const controller = new AbortController();
  const canceled = expect(driver.generateText!("The diff", { signal: controller.signal })).rejects.toThrow("Text generation canceled");
  await vi.waitFor(() => expect(sent(children[1], "prompt")).toHaveLength(1));
  controller.abort();
  await canceled;
  await expect(driver.generateText!("The diff", { timeoutMs: 50 })).rejects.toThrow("Pi text generation timed out");
  expect(children.map(({ cwd }) => fs.existsSync(cwd))).toEqual([false, false, false]);
  await driver.shutdown?.();
});
