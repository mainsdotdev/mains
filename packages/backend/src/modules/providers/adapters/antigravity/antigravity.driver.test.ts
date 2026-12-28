import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Writable } from "node:stream";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkRunEvent, WorkRunRequest } from "../../../../../shared/adapter.types";
import { createAntigravityDriver } from "./antigravity.driver";
import { createWorkRunAdapter } from "../work-run-core";

const mocks = vi.hoisted(() => ({
  execFile: vi.fn(),
  spawn: vi.fn(),
  run: vi.fn(),
  updateRun: vi.fn(),
  input: vi.fn(),
  approval: vi.fn().mockResolvedValue({ approved: true }),
}));

vi.mock("node:child_process", async (original) => ({
  ...(await original<typeof import("node:child_process")>()),
  execFile: mocks.execFile,
}));
vi.mock("../provider-process", () => ({
  spawnProvider: mocks.spawn,
  killProviderProcess: (child: { close(): void }) => child.close(),
}));
vi.mock("../../../runs/runs.repo", () => ({ runsRepo: { findRunById: mocks.run, findInputArtifact: mocks.input, updateRun: mocks.updateRun } }));
vi.mock("../../../runs/user-input-broker", () => ({ requestToolApproval: mocks.approval, cancelPendingRequests: vi.fn() }));
vi.mock("../mains-mcp-server", () => ({
  MainsMcpStdioServer: class {
    mcpConfig = { name: "mains", command: "node", args: [], env: [] };
    async start() {}
    async stop() {}
    setEventHandler() {}
  },
}));

type Rpc = {
  id?: string | number;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
};

function configOptions(model: string, mode: string, permissionModes: readonly string[]) {
  return [
    {
      id: "model",
      category: "model",
      currentValue: model,
      options: [{ name: "Gemini", options: [
        { name: "Gemini 4 Hydrogen", value: "hydrogen" },
        { name: "Gemini 4 Carbon", value: "carbon" },
      ] }],
    },
    {
      id: "thinking",
      category: "thought_level",
      currentValue: "medium",
      options: (model === "hydrogen" ? ["low", "medium", "high", "xhigh"] : ["medium", "high"])
        .map((value) => ({ value })),
    },
    {
      id: "mode",
      category: "mode",
      currentValue: mode,
      options: permissionModes.map((value) => ({ value })),
    },
  ];
}

class FakeAgy extends EventEmitter {
  stdout = new PassThrough();
  stderr = new PassThrough();
  exitCode: number | null = null;
  requests: Rpc[] = [];
  sessionId = "native-session";
  prompt?: Rpc;
  deletesSessions = true;
  supportsFork = false;
  forkSessionId: string | undefined = "native-fork";
  commands?: unknown[];
  private model = "hydrogen";
  private mode = "default";

  constructor(
    private readonly permissionModes: readonly string[],
    private readonly acceptsImages: boolean,
    private readonly manualPrompts: boolean,
  ) { super(); }

  stdin = new Writable({
    write: (chunk, _encoding, done) => {
      const request = JSON.parse(chunk.toString()) as Rpc;
      this.requests.push(request);
      queueMicrotask(() => this.handle(request));
      done();
    },
  });

  close() {
    if (this.exitCode === null) {
      this.exitCode = 0;
      this.emit("close", 0, null);
    }
  }

  private send(message: Rpc) {
    if (this.exitCode === null) this.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
  }

  chunk(text: string) {
    this.send({ method: "session/update", params: {
      sessionId: this.sessionId,
      update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } },
    } });
  }

  title(title: string) {
    this.send({ method: "session/update", params: { sessionId: this.sessionId, update: { sessionUpdate: "session_info_update", title } } });
  }

  finishPrompt(request: Rpc) {
    this.send({ id: request.id, result: { stopReason: "end_turn" } });
  }

  requestForm(schema: Record<string, unknown>) {
    this.send({ id: "question-form", method: "elicitation/create", params: {
      sessionId: this.sessionId, toolCallId: "ask-question", mode: "form",
      message: "The agent has 2 questions.", requestedSchema: schema,
    } });
  }

  private handle(request: Rpc) {
    switch (request.method) {
      case "initialize":
        this.send({ id: request.id, result: {
          protocolVersion: 2,
          agentInfo: { name: "antigravity-acp", version: "1.5.22" },
          agentCapabilities: { sessionCapabilities: {
            resume: {}, ...(this.deletesSessions ? { delete: {} } : {}), ...(this.supportsFork ? { fork: {}, close: {} } : {}),
          }, promptCapabilities: { image: this.acceptsImages } },
        } });
        break;
      case "session/new":
      case "session/resume":
        if (typeof request.params?.sessionId === "string") this.sessionId = request.params.sessionId;
        if (this.commands) this.send({ method: "session/update", params: {
          sessionId: this.sessionId,
          update: { sessionUpdate: "available_commands_update", availableCommands: this.commands },
        } });
        this.send({ id: request.id, result: { sessionId: this.sessionId, configOptions: configOptions(this.model, this.mode, this.permissionModes) } });
        break;
      case "session/fork":
        if (this.forkSessionId) this.sessionId = this.forkSessionId;
        this.send({ id: request.id, result: { sessionId: this.forkSessionId, configOptions: configOptions(this.model, this.mode, this.permissionModes) } });
        break;
      case "session/set_config_option":
        if (request.params?.configId === "model") this.model = String(request.params.value);
        if (request.params?.configId === "mode") this.mode = String(request.params.value);
        this.send({ id: request.id, result: { configOptions: configOptions(this.model, this.mode, this.permissionModes) } });
        break;
      case "session/prompt":
        this.prompt = request;
        if (this.manualPrompts) break;
        this.send({ id: "permission", method: "session/request_permission", params: {
          sessionId: this.sessionId,
          toolCall: { title: "Edit worktree file", rawInput: { path: "sample.txt" } },
          options: [{ kind: "allow_once", optionId: "allow-once-from-agy" }, { kind: "reject_once", optionId: "no" }],
        } });
        break;
      default:
        if (request.id === "permission") {
          this.chunk("File updated.");
          if (this.prompt) this.finishPrompt(this.prompt);
        } else if (request.method && request.id !== undefined) {
          this.send({ id: request.id, result: {} });
        }
    }
  }
}

describe("Antigravity ACP Code provider", () => {
  const children: FakeAgy[] = [];
  let permissionModes: readonly string[];
  let acceptsImages: boolean;
  let manualPrompts: boolean;
  beforeEach(() => {
    children.length = 0;
    permissionModes = ["default", "accept-edits", "auto", "plan"];
    acceptsImages = true;
    manualPrompts = false;
    vi.clearAllMocks();
    mocks.spawn.mockImplementation(() => {
      const child = new FakeAgy(permissionModes, acceptsImages, manualPrompts);
      children.push(child);
      queueMicrotask(() => child.emit("spawn"));
      return child;
    });
    mocks.run.mockResolvedValue({ sessionId: "native-session" });
    mocks.input.mockResolvedValue(null);
  });

  it("discovers models, thought levels and permission modes from ACP options", async () => {
    permissionModes = ["default", "accept-edits", "plan"];
    const driver = createAntigravityDriver({ binary: "/test/agy" });
    try {
      await expect(driver.listModels?.()).resolves.toEqual([
        expect.objectContaining({ id: "hydrogen", displayName: "Gemini 4 Hydrogen", isDefault: true, supportedEffortLevels: ["low", "medium", "high", "xhigh"] }),
        expect.objectContaining({ id: "carbon", displayName: "Gemini 4 Carbon", isDefault: false, supportedEffortLevels: ["medium", "high"] }),
      ]);
      await expect(driver.getAccountInfo?.()).resolves.toMatchObject({
        account: { type: "antigravity" },
        antigravityPermissionModes: ["default", "accept-edits", "plan"],
      });
      expect(mocks.spawn).toHaveBeenCalledOnce();
      expect(children[0]?.exitCode).toBe(0);
    } finally {
      await driver.shutdown?.();
    }
  });

  it("leaves no empty conversation behind after listing models with a CLI that cannot delete it over ACP", async () => {
    mocks.execFile.mockImplementation((_binary, _args, _options, callback) => callback(null, "", ""));
    mocks.spawn.mockImplementationOnce(() => {
      const child = Object.assign(new FakeAgy(permissionModes, acceptsImages, manualPrompts), { deletesSessions: false });
      children.push(child);
      queueMicrotask(() => child.emit("spawn"));
      return child;
    });
    const driver = createAntigravityDriver({ binary: "/test/agy" });
    try {
      await expect(driver.listModels?.()).resolves.toHaveLength(2);
      expect(mocks.execFile.mock.calls.map(([binary, args]) => [binary, args])).toEqual(
        [["/test/agy", ["conversations", "clean", "--yes", "native-session"]]]);
    } finally { await driver.shutdown?.(); }
  });

  describe("native slash commands and quota", () => {
    const execution = { workspaceId: "workspace-1", cwd: "/test/checkout" };

    function advertise(commands: unknown[]) {
      mocks.spawn.mockImplementationOnce(() => {
        const child = Object.assign(new FakeAgy(permissionModes, acceptsImages, manualPrompts), { commands });
        children.push(child);
        queueMicrotask(() => child.emit("spawn"));
        return child;
      });
    }

    it("discovers early ACP command snapshots per workspace without sending a prompt", async () => {
      advertise([{ name: "usage", description: "Usage" }, { name: "usage" }, { name: "compact", input: { hint: "[message]" } }]);
      advertise([{ name: "custom" }]);
      const driver = createAntigravityDriver({ binary: "/test/agy" });
      try {
        const expected = [{ name: "usage", description: "Usage", userFacing: true }, { name: "compact", argumentHint: "[message]", userFacing: true }];
        await expect(driver.listCommands!(execution.cwd)).resolves.toEqual(expected);
        await expect(driver.listCommands!(execution.cwd)).resolves.toEqual(expected);
        await expect(driver.listCommands!("/test/other")).resolves.toEqual([{ name: "custom", userFacing: true }]);
        expect(children).toHaveLength(2);
        expect(children[0]?.requests.map(({ method }) => method)).toEqual(["initialize", "session/new", "session/delete"]);
        expect(children[1]?.requests[1]?.params).toMatchObject({ cwd: "/test/other", mcpServers: [] });
      } finally { await driver.shutdown?.(); }
    });

    it("sends bare /usage in the saved session and projects the returned context usage", async () => {
      manualPrompts = true;
      advertise([{ name: "usage" }]);
      const driver = createAntigravityDriver({ binary: "/test/agy" });
      try {
        const session = await driver.resumeSession!({ runId: "run", accountId: "account", execution,
          message: "/usage ", extraInstructions: "Standing instructions", model: "carbon" });
        const events: WorkRunEvent[] = [];
        const done = driver.executePrompt(session.session, session.prompt, (event) => { events.push(event); }, new AbortController().signal);
        const child = children[0]!;
        await vi.waitFor(() => expect(child.prompt?.params).toEqual({
          sessionId: "native-session", prompt: [{ type: "text", text: "/usage" }],
        }));
        expect(child.requests.some(({ method }) => method === "session/set_config_option")).toBe(false);
        child.stdout.write(JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: {
          sessionId: "native-session", update: { sessionUpdate: "usage_update", used: 25, size: 100 },
        } }) + "\n");
        child.chunk("### Quota\n25% left");
        child.finishPrompt(child.prompt!);
        await expect(done).resolves.toMatchObject({ status: "succeeded" });
        expect(events).toContainEqual({ type: "context_usage", totalTokens: 25, maxTokens: 100, percentage: 25 });
        expect(events).toContainEqual(expect.objectContaining({ type: "artifact", kind: "report", content: "### Quota\n25% left" }));
        await driver.cleanup!(session.session);
      } finally { await driver.shutdown?.(); }
    });

    it("does not send /usage as a model prompt on a CLI that does not advertise it", async () => {
      advertise([{ name: "compact" }]);
      const driver = createAntigravityDriver({ binary: "/test/agy" });
      try {
        await expect(driver.createSession({ runId: "run", accountId: "account", execution, goal: "/usage" }))
          .rejects.toThrow("does not offer /usage over ACP");
        expect(children[0]?.requests.map(({ method }) => method)).toEqual(["initialize", "session/new", "session/delete"]);
      } finally { await driver.shutdown?.(); }
    });

    it("keeps the selected slash command first and attaches instructions separately", async () => {
      const driver = createAntigravityDriver({ binary: "/test/agy" });
      try {
        const session = await driver.createSession({ runId: "run", accountId: "account", execution,
          goal: "/plan Update the tests", extraInstructions: "Use the project test runner." });
        await driver.executePrompt(session.session, session.prompt, () => {}, new AbortController().signal);
        expect(children[0]?.prompt?.params?.prompt).toEqual([
          { type: "text", text: "/plan Update the tests" },
          { type: "text", text: expect.stringContaining("Use the project test runner."), annotations: { audience: ["assistant"] } },
        ]);
        await driver.cleanup!(session.session);
      } finally { await driver.shutdown?.(); }
    });

    it("reads account quota from the CLI without creating an ACP session", async () => {
      const stdout = JSON.stringify({ status: "SUCCESS", command: { name: "usage", data: { groups: [{ name: "Gemini Models", buckets: [
        { id: "gemini-weekly", name: "Weekly Limit Remaining", remaining_fraction: 0.75, reset_time: "2027-01-02T09:52:49Z" },
        { id: "gemini-daily", name: "Daily", remaining_fraction: 0 },
        { id: "unknown", remaining_fraction: null },
      ] }] } } });
      mocks.execFile.mockImplementationOnce((_binary, _args, _options, callback) => callback(null, stdout, ""));
      const driver = createAntigravityDriver({ binary: "/test/agy" });
      try {
        await expect(driver.getRateLimits!()).resolves.toEqual({ limitId: "antigravity", rateLimitsByLimitId: {
          "gemini-weekly": { limitId: "gemini-weekly", limitName: "Gemini Models", primary: {
            label: "Weekly Limit Remaining", usedPercent: 25, resetsAt: Date.parse("2027-01-02T09:52:49Z") / 1000,
          } },
          "gemini-daily": { limitId: "gemini-daily", limitName: "Gemini Models", primary: { label: "Daily", usedPercent: 100 } },
        } });
        expect(mocks.execFile).toHaveBeenCalledExactlyOnceWith("/test/agy", ["usage", "--json"], expect.any(Object), expect.any(Function));
        expect(mocks.spawn).not.toHaveBeenCalled();
      } finally { await driver.shutdown?.(); }
    });
  });

  describe("native forks", () => {
    const execution = { workspaceId: "workspace-1", cwd: "/test/checkout" };
    const request = { runId: "fork", sourceRunId: "source", accountId: "account", execution };

    function forkCli(forkSessionId: string | undefined) {
      mocks.spawn.mockImplementationOnce(() => {
        const child = Object.assign(new FakeAgy(permissionModes, acceptsImages, manualPrompts), { supportsFork: true, forkSessionId });
        children.push(child);
        queueMicrotask(() => child.emit("spawn"));
        return child;
      });
    }

    it("creates an idle fork in the same checkout and resumes it with its own Mains tools", async () => {
      forkCli("native-fork");
      const driver = createAntigravityDriver({ binary: "/test/agy" });
      try {
        await expect(driver.forkIdleSession!(request)).resolves.toEqual({ sessionId: "native-fork" });
        expect(mocks.run).toHaveBeenCalledWith("source");
        expect(children[0]?.requests).toMatchObject([
          { method: "initialize" },
          { method: "session/fork", params: { sessionId: "native-session", cwd: execution.cwd, mcpServers: [] } },
          { method: "session/close", params: { sessionId: "native-fork" } },
        ]);
        expect(children[0]?.exitCode).toBe(0);

        mocks.run.mockResolvedValueOnce({ sessionId: "native-fork" });
        const resumed = await driver.resumeSession!({ ...request, message: "Try a different approach" });
        expect(resumed.sessionId).toBe("native-fork");
        expect(children[1]?.requests).toContainEqual(expect.objectContaining({
          method: "session/resume", params: { sessionId: "native-fork", cwd: execution.cwd, mcpServers: [expect.objectContaining({ name: "mains" })] },
        }));
        await driver.cleanup!(resumed.session);
      } finally { await driver.shutdown?.(); }
    });

    it("sends an explicit first message to the new fork, never the source", async () => {
      forkCli("native-fork");
      const driver = createAntigravityDriver({ binary: "/test/agy" });
      try {
        const session = await driver.forkSession!({ ...request, message: "Fix it", model: "carbon" });
        await expect(driver.executePrompt(session.session, session.prompt, () => {}, new AbortController().signal))
          .resolves.toMatchObject({ status: "succeeded" });
        expect(children[0]?.prompt?.params?.sessionId).toBe("native-fork");
        expect(children[0]?.requests).toContainEqual(expect.objectContaining({
          method: "session/set_config_option", params: { sessionId: "native-fork", configId: "model", value: "carbon" },
        }));
        await driver.cleanup!(session.session);
      } finally { await driver.shutdown?.(); }
    });

    it.each([undefined, "native-session"])("rejects a fork with no independent native session (%s)", async (id) => {
      forkCli(id);
      const driver = createAntigravityDriver({ binary: "/test/agy" });
      try {
        await expect(driver.forkIdleSession!(request)).rejects.toThrow("did not return a new forked session");
        expect(children[0]?.requests.map((rpc) => rpc.method)).toEqual(["initialize", "session/fork"]);
      } finally { await driver.shutdown?.(); }
    });

    it("requires fork capability without blocking ordinary chat on older CLIs", async () => {
      const driver = createAntigravityDriver({ binary: "/test/agy" });
      try {
        await expect(driver.forkIdleSession!(request)).rejects.toThrow("1.5.23 or later");
        expect(children[0]?.requests.map((rpc) => rpc.method)).toEqual(["initialize"]);
        const session = await driver.resumeSession!({ ...request, message: "Continue" });
        expect(session.sessionId).toBe("native-session");
        await driver.cleanup!(session.session);
      } finally { await driver.shutdown?.(); }
    });
  });

  it("adopts the name Antigravity gives a chat", async () => {
    manualPrompts = true;
    const driver = createAntigravityDriver({ binary: "/test/agy" });
    try {
      const session = await driver.createSession({
        runId: "run-1", accountId: "account-1", execution: { workspaceId: "workspace-1", cwd: "/test/worktree" }, goal: "Fix it",
      });
      const events: WorkRunEvent[] = [];
      const completion = driver.executePrompt(session.session, session.prompt, (event) => { events.push(event); }, new AbortController().signal);
      const child = children[0]!;
      await vi.waitFor(() => expect(child.prompt).toBeDefined());
      child.title(" Fix Login Redirect ");
      child.chunk("Done.");
      child.finishPrompt(child.prompt!);
      await expect(completion).resolves.toMatchObject({ status: "succeeded" });
      expect(mocks.updateRun).toHaveBeenCalledExactlyOnceWith("run-1", { title: "Fix Login Redirect" }, { automaticTitle: "native" });
      expect(JSON.stringify(events)).not.toContain("Fix Login Redirect");
      await driver.cleanup?.(session.session);
    } finally {
      await driver.shutdown?.();
    }
  });

  describe("generateText", () => {
    const selected = (child: FakeAgy) => child.requests.filter(({ method }) => method === "session/set_config_option")
      .map(({ params }) => [params?.configId, params?.value]);
    beforeEach(() => {
      manualPrompts = true;
      mocks.execFile.mockImplementation((_binary, _args, _options, callback) => callback(null, "", ""));
    });

    async function answer(index: number, text: string) {
      await vi.waitFor(() => expect(children[index]?.prompt).toBeDefined());
      children[index].chunk(text);
      children[index].finishPrompt(children[index].prompt!);
    }

    it("writes one read-only reply with the chosen model and deletes the conversation", async () => {
      const driver = createAntigravityDriver({ binary: "/test/agy", defaultModel: "hydrogen" });
      try {
        const automatic = createWorkRunAdapter(driver).generateText!("The diff", { system: "Commit rules" });
        await answer(0, " fix: automatic\n");
        await expect(automatic).resolves.toBe("fix: automatic");
        // Automatic keeps the saved default model with a light effort.
        expect(selected(children[0])).toEqual([["thinking", "low"], ["mode", "plan"]]);
        const prompt = JSON.stringify(children[0].prompt?.params);
        expect(prompt).toContain("Commit rules");
        expect(prompt).toContain("The diff");

        const chosen = driver.generateText!("The diff", { model: "carbon", effort: "high" });
        await answer(1, "fix: chosen");
        await expect(chosen).resolves.toBe("fix: chosen");
        expect(selected(children[1])).toEqual([["model", "carbon"], ["thinking", "high"], ["mode", "plan"]]);

        expect(mocks.execFile.mock.calls.map(([binary, args]) => [binary, args])).toEqual(Array(2).fill(
          ["/test/agy", ["conversations", "clean", "--yes", "native-session"]],
        ));
        expect(children.map(({ exitCode }) => exitCode)).toEqual([0, 0]);
      } finally { await driver.shutdown?.(); }
    });

    it.each([
      ["1fffa982-a3de-413d-b1cd-4eb9a8927661", ["real-chat"]],
      ["../brain", ["1fffa982-a3de-413d-b1cd-4eb9a8927661", "real-chat"]],
    ])("removes the transcript the CLI leaves behind only for its own conversation (%s)", async (sessionId, kept) => {
      const home = await mkdtemp(join(tmpdir(), "mains-agy-home-"));
      vi.stubEnv("HOME", home);
      vi.stubEnv("USERPROFILE", home);
      const brain = join(home, ".gemini", "antigravity-cli", "brain");
      for (const id of ["1fffa982-a3de-413d-b1cd-4eb9a8927661", "real-chat"]) await mkdir(join(brain, id), { recursive: true });
      const driver = createAntigravityDriver({ binary: "/test/agy" });
      try {
        mocks.spawn.mockImplementationOnce(() => {
          const child = new FakeAgy(permissionModes, acceptsImages, manualPrompts);
          child.sessionId = sessionId;
          children.push(child);
          queueMicrotask(() => child.emit("spawn"));
          return child;
        });
        const generated = driver.generateText!("The diff");
        await answer(0, "fix: done");
        await expect(generated).resolves.toBe("fix: done");
        expect((await readdir(brain)).sort()).toEqual(kept);
      } finally {
        await driver.shutdown?.();
        vi.unstubAllEnvs();
        await rm(home, { recursive: true, force: true });
      }
    });

    it("refuses an unavailable effort or a missing read-only mode before sending the prompt", async () => {
      const driver = createAntigravityDriver({ binary: "/test/agy" });
      try {
        await expect(driver.generateText!("The diff", { model: "carbon", effort: "xhigh" })).rejects.toThrow('"xhigh" effort is unavailable');
        permissionModes = ["default", "auto"];
        await expect(driver.generateText!("The diff")).rejects.toThrow("read-only");
        expect(children.every(({ prompt }) => prompt === undefined)).toBe(true);
        expect(mocks.execFile).toHaveBeenCalledTimes(2);
      } finally { await driver.shutdown?.(); }
    });

    it("cancels a pending reply and keeps a finished one when deletion fails", async () => {
      const driver = createAntigravityDriver({ binary: "/test/agy" });
      const controller = new AbortController();
      try {
        const canceled = expect(driver.generateText!("The diff", { signal: controller.signal })).rejects.toThrow("canceled");
        await vi.waitFor(() => expect(children[0]?.prompt).toBeDefined());
        controller.abort();
        await canceled;
        expect(mocks.execFile).toHaveBeenCalledOnce();
        mocks.execFile.mockImplementation((_binary, _args, _options, callback) => callback(new Error("unknown command"), "", ""));
        const kept = driver.generateText!("The diff");
        await answer(1, "fix: kept");
        await expect(kept).resolves.toBe("fix: kept");
      } finally { await driver.shutdown?.(); }
    });
  });

  it("updates the configured CLI without opening an ACP session", async () => {
    const driver = createAntigravityDriver({ binary: "/test/agy" });
    mocks.execFile.mockImplementationOnce((_binary, _args, _options, callback) => {
      callback(null, "Already up to date.\n", "");
    });
    try {
      await expect(driver.updateCli?.()).resolves.toEqual({ success: true, output: "Already up to date." });
      expect(mocks.execFile).toHaveBeenCalledExactlyOnceWith(
        "/test/agy", ["update"], expect.objectContaining({ timeout: 120_000 }), expect.any(Function),
      );
      expect(mocks.spawn).not.toHaveBeenCalled();
    } finally {
      await driver.shutdown?.();
    }
  });

  it.each([true, false])("uses ACP image content when the CLI advertises it: %s", async (supportsImages) => {
    acceptsImages = supportsImages;
    const cwd = await mkdtemp(join(tmpdir(), "mains-gemini-image-"));
    const driver = createAntigravityDriver({ binary: "/test/agy" });
    try {
      const data = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jP2cAAAAASUVORK5CYII=", "base64");
      const sourcePath = join(cwd, "screen.png");
      await writeFile(sourcePath, data);
      const session = await driver.createSession({
        runId: "run-1", accountId: "account-1", mode: "developer",
        execution: { workspaceId: "workspace-1", cwd },
        goal: "Describe this screenshot",
        attachments: [{ attachmentId: "screen", type: "image", name: "screen.png", mimeType: "image/png", sourcePath, byteSize: data.length }],
      });
      await driver.executePrompt(session.session, session.prompt, () => {}, new AbortController().signal);
      const blocks = children[0]?.prompt?.params?.prompt as { type: string; text?: string }[];
      if (supportsImages) {
        expect(blocks).toHaveLength(2);
        expect(blocks[0]?.text).not.toContain(sourcePath);
        expect(blocks[1]).toEqual({ type: "image", mimeType: "image/png", data: data.toString("base64") });
      } else {
        expect(blocks).toHaveLength(1);
        expect(blocks[0]?.text).toContain(sourcePath);
      }
      await driver.cleanup?.(session.session);
    } finally {
      await driver.shutdown?.();
      await rm(cwd, { recursive: true, force: true });
    }
  });

  it("advertises forms and returns a Gemini question's single and multiple selections to the same ACP prompt", async () => {
    manualPrompts = true;
    const driver = createAntigravityDriver({ binary: "/test/agy" });
    const abort = new AbortController();
    const schema = {
      type: "object",
      properties: {
        q1: { type: "string", title: "Choose a color", oneOf: [{ const: "1", title: "Red" }, { const: "2", title: "Blue" }] },
        q2: { type: "array", title: "Choose toppings", items: { anyOf: [{ const: "1", title: "Cheese" }, { const: "2", title: "Olives" }] } },
      },
    };
    const answers = { q1: "2", q2: ["1", "2"] };
    let answer!: (result: { approved: boolean; answer: string }) => void;
    mocks.approval.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    try {
      const session = await driver.createSession({
        runId: "run-1", accountId: "account-1", execution: { workspaceId: "workspace-1", cwd: "/test/worktree" }, goal: "Ask for preferences",
        configSnapshot: { mode: "plan" },
      });
      const child = children[0]!;
      expect(child.requests.find(({ method }) => method === "initialize")?.params?.clientCapabilities).toMatchObject({ elicitation: { form: {} } });
      const completion = driver.executePrompt(session.session, session.prompt, () => {}, abort.signal);
      await vi.waitFor(() => expect(child.prompt).toBeDefined());
      child.requestForm(schema);
      await vi.waitFor(() => expect(mocks.approval).toHaveBeenCalledWith(expect.objectContaining({
        runId: "run-1", kind: "elicitation", elicitationMode: "form", serverName: "Antigravity", requestedSchema: schema,
      })));
      expect(child.requests.some(({ id }) => id === "question-form")).toBe(false);

      answer({ approved: true, answer: JSON.stringify(answers) });
      await vi.waitFor(() => expect(child.requests).toContainEqual(expect.objectContaining({
        id: "question-form", result: { action: "accept", content: answers },
      })));
      child.finishPrompt(child.prompt!);
      await expect(completion).resolves.toMatchObject({ status: "succeeded" });
      await driver.cleanup?.(session.session);
    } finally {
      abort.abort();
      await driver.shutdown?.();
    }
  });

  it("keeps the turn alive after the primary prompt ends and records each accepted steer once", async () => {
    manualPrompts = true;
    const driver = createAntigravityDriver({ binary: "/test/agy" });
    const request = { runId: "run-1", accountId: "account-1", execution: { workspaceId: "workspace-1", cwd: "/test/worktree" } };
    const abort = new AbortController();
    try {
      const session = await driver.createSession({ ...request, goal: "Start a response" });
      const events: WorkRunEvent[] = [];
      const onEvent = (event: WorkRunEvent) => { events.push(event); };
      let finished = false;
      const completion = driver.executePrompt(session.session, session.prompt, onEvent, abort.signal).finally(() => { finished = true; });
      const child = children[0]!;
      await vi.waitFor(() => expect(child.prompt).toBeDefined());
      const original = child.prompt!;
      child.chunk("Original response. ");
      const input = { runId: request.runId, clientUserMessageId: "steer-1", message: "Use the new instruction" };
      const steer = driver.steerRun!(input);
      const retry = driver.steerRun!(input);
      await vi.waitFor(() => expect(child.prompt).not.toBe(original));
      const updated = child.prompt!;
      expect(updated.params?.sessionId).toBe(original.params?.sessionId);
      child.finishPrompt(original);
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(finished).toBe(false);
      await expect(driver.getInputStatus!(request.runId, input.clientUserMessageId)).resolves.toEqual({ accepted: false });
      child.chunk("Updated response.");
      child.finishPrompt(updated);
      const receipt = await steer;
      await expect(retry).resolves.toEqual(receipt);
      await expect(completion).resolves.toMatchObject({ status: "succeeded" });
      await expect(driver.getInputStatus!(request.runId, input.clientUserMessageId)).resolves.toEqual({
        accepted: true, delivery: "steer", turnId: receipt.turnId,
      });
      expect(child.requests.filter((rpc) => rpc.method === "session/prompt")).toHaveLength(2);
      expect(events.filter((event) => event.type === "artifact" && !event.ephemeral))
        .toEqual([
          expect.objectContaining({ kind: "report", content: "Original response. ", metadata: expect.objectContaining({ messagePhase: "commentary" }) }),
          expect.objectContaining({ kind: "user-prompt", content: input.message, metadata: expect.objectContaining({ clientUserMessageId: input.clientUserMessageId, delivery: "steer" }) }),
          expect.objectContaining({ kind: "report", content: "Updated response.", metadata: expect.objectContaining({ messagePhase: "final_answer" }) }),
        ]);
      await driver.cleanup?.(session.session);
    } finally {
      abort.abort();
      await driver.shutdown?.();
    }
  });

  it("acknowledges resumed queued input on the first live response, before the native reply", async () => {
    manualPrompts = true;
    const driver = createAntigravityDriver({ binary: "/test/agy" });
    const abort = new AbortController();
    const onInputAccepted = vi.fn().mockResolvedValue(undefined);
    try {
      const session = await driver.resumeSession!({
        runId: "run-1", accountId: "account-1", message: "Continue",
        execution: { workspaceId: "workspace-1", cwd: "/test/worktree" },
        clientUserMessageId: "queued-1", onInputAccepted,
      });
      const completion = driver.executePrompt(session.session, session.prompt, () => {}, abort.signal);
      const child = children[0]!;
      await vi.waitFor(() => expect(child.prompt).toBeDefined());
      child.chunk("Working");
      await vi.waitFor(() => expect(onInputAccepted).toHaveBeenCalledOnce());
      child.finishPrompt(child.prompt!);
      await expect(completion).resolves.toMatchObject({ status: "succeeded" });
      expect(onInputAccepted).toHaveBeenCalledOnce();
      await driver.cleanup?.(session.session);
    } finally {
      abort.abort();
      await driver.shutdown?.();
    }
  });

  it("cancels both pending prompts on Stop without marking an unconfirmed steer accepted", async () => {
    manualPrompts = true;
    const driver = createAntigravityDriver({ binary: "/test/agy" });
    const abort = new AbortController();
    try {
      const runId = "run-1";
      const session = await driver.createSession({
        runId, accountId: "account-1", execution: { workspaceId: "workspace-1", cwd: "/test/worktree" }, goal: "Start a response",
      });
      const completion = driver.executePrompt(session.session, session.prompt, () => {}, abort.signal);
      const child = children[0]!;
      await vi.waitFor(() => expect(child.prompt).toBeDefined());
      const input = driver.steerRun!({ runId, clientUserMessageId: "pending-1", message: "New instruction" });
      const rejected = expect(input).rejects.toThrow("delivery is unknown");
      await vi.waitFor(() => expect(child.requests.filter((rpc) => rpc.method === "session/prompt")).toHaveLength(2));
      abort.abort();
      await rejected;
      await expect(completion).resolves.toMatchObject({ status: "canceled" });
      expect(child.requests).toContainEqual(expect.objectContaining({ method: "session/cancel" }));
      await expect(driver.getInputStatus!(runId, "pending-1")).resolves.toEqual({ accepted: false });
      await driver.cleanup?.(session.session);
    } finally {
      abort.abort();
      await driver.shutdown?.();
    }
  });

  it("applies Accept edits on creation and Auto when continuing the same Gemini chat", async () => {
    const driver = createAntigravityDriver({ binary: "/test/agy", mode: "plan" });
    const request: WorkRunRequest = {
      runId: "run-1",
      accountId: "account-1",
      execution: { workspaceId: "workspace-1", cwd: "/test/worktree" },
      goal: "Edit a file",
      model: "hydrogen",
      mode: "developer",
      configSnapshot: { mode: "accept-edits" },
    };
    try {
      const session = await driver.createSession(request);
      expect(children[0]?.requests).toContainEqual(expect.objectContaining({
        method: "session/set_config_option",
        params: { sessionId: session.sessionId, configId: "mode", value: "accept-edits" },
      }));
      await driver.cleanup?.(session.session);

      const resumed = await driver.resumeSession!({ ...request, message: "Continue", configSnapshot: { mode: "auto" } });
      expect(children[1]?.requests).toContainEqual(expect.objectContaining({
        method: "session/set_config_option",
        params: { sessionId: session.sessionId, configId: "mode", value: "auto" },
      }));
      await driver.cleanup?.(resumed.session);
    } finally {
      await driver.shutdown?.();
    }
  });

  it.each([true, false])("chooses a usable default when the CLI advertises Auto: %s", async (supportsAuto) => {
    if (!supportsAuto) permissionModes = ["default", "accept-edits", "plan"];
    const driver = createAntigravityDriver({ binary: "/test/agy" });
    try {
      const session = await driver.createSession({
        runId: "run-1", accountId: "account-1", mode: "developer",
        execution: { workspaceId: "workspace-1", cwd: "/test/worktree" },
        goal: "Reply OK",
      });
      const modeUpdates = children[0]?.requests.filter((rpc) =>
        rpc.method === "session/set_config_option" && rpc.params?.configId === "mode",
      );
      expect(modeUpdates?.map((rpc) => rpc.params?.value)).toEqual(supportsAuto ? ["auto"] : []);
      const events: WorkRunEvent[] = [];
      await expect(driver.executePrompt(session.session, session.prompt, (event) => { events.push(event); }, new AbortController().signal))
        .resolves.toMatchObject({ status: "succeeded" });
      expect(events.some((event) => event.type === "log" && event.message.includes("using Ask"))).toBe(!supportsAuto);
      await driver.cleanup?.(session.session);
    } finally {
      await driver.shutdown?.();
    }
  });

  it("starts in Ask in the worktree, forwards permission decisions and resumes the saved native session", async () => {
    const driver = createAntigravityDriver({ binary: "/test/agy" });
    const request: WorkRunRequest = {
      runId: "run-1",
      accountId: "account-1",
      execution: { workspaceId: "workspace-1", cwd: "/test/worktree" },
      goal: "Edit a file",
      model: "carbon",
      mode: "developer",
      configSnapshot: { mode: "default" },
    };
    try {
      const session = await driver.createSession(request);
      expect(mocks.spawn).toHaveBeenCalledWith("/test/agy", ["acp"], expect.objectContaining({ cwd: request.execution.cwd }));
      expect(session).toMatchObject({ sessionId: "native-session", model: "carbon" });
      expect(children[0]?.requests.some((rpc) => rpc.method === "session/set_config_option" && rpc.params?.configId === "mode")).toBe(false);
      const events: WorkRunEvent[] = [];
      await expect(driver.executePrompt(session.session, session.prompt, (event) => { events.push(event); }, new AbortController().signal))
        .resolves.toMatchObject({ status: "succeeded" });
      expect(mocks.approval).toHaveBeenCalledWith(expect.objectContaining({ runId: request.runId, suppressAlwaysAllowRule: true }));
      expect(children[0]?.requests).toContainEqual(expect.objectContaining({
        id: "permission",
        result: { outcome: { outcome: "selected", optionId: "allow-once-from-agy" } },
      }));
      expect(events).toContainEqual(expect.objectContaining({
        type: "artifact", content: "File updated.", metadata: expect.objectContaining({ messagePhase: "final_answer" }),
      }));
      await driver.cleanup?.(session.session);

      const resumed = await driver.resumeSession!({ ...request, message: "Continue" });
      expect(children[1]?.requests).toContainEqual(expect.objectContaining({
        method: "session/resume",
        params: expect.objectContaining({ sessionId: "native-session", cwd: request.execution.cwd }),
      }));
      await driver.cleanup?.(resumed.session);
    } finally {
      await driver.shutdown?.();
    }
  });
});
