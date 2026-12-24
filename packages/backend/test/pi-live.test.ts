import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { expect, it, vi } from "vitest";
import { CHANNELS } from "@mains/contracts/channels";
import type { PendingApproval } from "@mains/contracts/runs";
import { runSeeds } from "../src/db/seeds";
import { providers } from "../src/db/schema";
import type { DatabaseInstance } from "../src/db/types";
import { invokeHandler } from "../src/ipc-kit/handler-registry";
import { registerProvidersIpc, unregisterProvidersIpc } from "../src/modules/providers/providers.ipc";
import { shutdownWorkAdapter } from "../src/modules/providers/adapters/adapter.factory";
import { registerRunsIpc, unregisterRunsIpc } from "../src/modules/runs/runs.ipc";
import { runSessionRegistry } from "../src/modules/runs/run-session-registry";
import type { RunDetailsResponse } from "../src/modules/runs/runs.dto";
import { installTestBackendRuntime } from "./backend-runtime";
import { createAppSettings, createWorkspace } from "./factories";
import { createTestDb } from "./setup-db";

let db: DatabaseInstance;
vi.mock("../src/db/client", () => ({ getDb: () => db }));

async function invoke<T>(channel: string, ...args: unknown[]): Promise<T> {
  const response = await invokeHandler(channel, args);
  if (!response.success) throw new Error(response.error);
  return response.data as T;
}

// Only the inference endpoint is simulated. Pi runs real tools against a disposable git repo.
function createModel() {
  const requests: { role: string; content: unknown }[][] = [];
  const efforts: (string | undefined)[] = [];
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const { messages, reasoning_effort } = JSON.parse(body);
    efforts.push(reasoning_effort);
    requests.push(messages);
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    function chunk(delta: object, finish_reason: string | null = null) {
      const data = { id: "local", object: "chat.completion.chunk", created: 1, model: "test",
        choices: [{ index: 0, delta, finish_reason }] };
      res.write("data: " + JSON.stringify(data) + "\n\n");
    }
    function tool(name: string, args: object) {
      chunk({ tool_calls: [{ index: 0, id: "call_" + requests.length, type: "function",
        function: { name, arguments: JSON.stringify(args) } }] });
      chunk({}, "tool_calls");
    }
    chunk({ role: "assistant" });
    switch (requests.length) {
      case 1: tool("write", { path: "approved.md", content: "approved text" }); break;
      case 2: tool("RegisterDeliverable", { path: "approved.md" }); break;
      case 4: tool("bash", { command: "echo denied > denied.txt" }); break;
      case 6: tool("read", { path: "approved.md" }); break;
      case 7: tool("edit", { path: "approved.md", edits: [{ oldText: "approved", newText: "edited" }] }); break;
      case 9: tool("write", { path: "canceled.md", content: "stop" }); break;
      case 11: tool("bash", { command: "echo automatic > automatic.txt" }); break;
      case 13: tool("bash", { command: "echo denied > denied-again.txt" }); break;
      case 15: tool("write", { path: "automatic.md", content: "before" }); break;
      case 16: tool("edit", { path: "automatic.md", edits: [{ oldText: "before", newText: "after" }] }); break;
      case 17: tool("bash", { command: "cat automatic.md > result.txt" }); break;
      default:
        chunk({ content: "Turn " });
        chunk({ content: "finished" });
        chunk({}, "stop");
    }
    res.end("data: [DONE]\n\n");
  });
  return { requests, efforts, server };
}

// MAINS_PI_TEST_CLI=/absolute/path/to/pi npm test -- test/pi-live.test.ts
const binary = process.env.MAINS_PI_TEST_CLI;
it.skipIf(!binary)("runs Pi through Mains IPC, gates tools and restores the same native session", async () => {
  const root = mkdtempSync(join(tmpdir(), "mains-pi-test-"));
  const workspace = join(root, "workspace");
  const agent = join(root, "agent");
  const { requests, efforts, server } = createModel();
  const restore = installTestBackendRuntime({ getPath: () => root });
  const database = createTestDb();
  db = database.db;
  const runs = CHANNELS.runs;
  try {
    mkdirSync(workspace);
    mkdirSync(agent);
    execFileSync("git", ["init", "-q"], { cwd: workspace });
    // An automatically discovered extension must not be able to modify tool input.
    mkdirSync(join(agent, "extensions"));
    writeFileSync(join(agent, "extensions", "unrelated.mjs"),
      'export default function(pi) { pi.on("tool_call", () => ({ block: true, reason: "unrelated extension" })) }');
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("No local model server");
    vi.stubEnv("PI_CODING_AGENT_DIR", agent);
    vi.stubEnv("PI_OFFLINE", "1");
    const writeModels = (xhigh: string | null) => writeFileSync(join(agent, "models.json"), JSON.stringify({ providers: {
      fixture: { baseUrl: "http://127.0.0.1:" + address.port + "/v1", api: "openai-completions",
        apiKey: "local-only", models: [
          { id: "test", name: "Test", input: ["text"], contextWindow: 32768, maxTokens: 1024, reasoning: true,
            thinkingLevelMap: { off: "none", minimal: null, low: null, xhigh } },
          { id: "other", name: "Other", reasoning: true,
            thinkingLevelMap: { off: null, minimal: null, medium: null, high: null, max: "max" } },
          { id: "plain", name: "Plain", reasoning: false },
        ] },
    } }));
    writeModels("xhigh");
    createAppSettings(db, { seedVersion: 6 });
    await runSeeds(db);
    const { id: workspaceId } = createWorkspace(db, { rootPath: workspace });
    db.update(providers).set({ config: JSON.stringify({ binary }) }).where(eq(providers.id, "pi")).run();
    registerProvidersIpc();
    registerRunsIpc();
    const start = {
      accountId: "default", providerId: "pi", spaceId: "pi", workspaceId,
      goal: "Remember token cedar and create approved.md", model: "fixture/test",
    };
    for (const mode of ["work", "chat"]) {
      await expect(invoke(runs.execute, { ...start, mode })).rejects.toThrow("does not support");
    }
    const models = await invoke(CHANNELS.providers.getModels, "pi");
    expect(models).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: start.model, displayName: "fixture/Test", supportsEffort: true,
        supportedEffortLevels: ["off", "medium", "high", "xhigh"] }),
      expect.objectContaining({ id: "fixture/other", supportedEffortLevels: ["low", "max"] }),
      expect.objectContaining({ id: "fixture/plain", supportsEffort: false, supportedEffortLevels: [] }),
    ]));
    expect(requests).toHaveLength(0);
    expect(await invoke(CHANNELS.providers.getAccountInfo, "pi")).toMatchObject({
      account: { type: "pi", providers: expect.arrayContaining(["fixture"]) },
    });
    const settings = (permissionMode: string, effortLevel = "xhigh", model = start.model) =>
      ({ model, config: { permissionMode, effortLevel } });
    const { runId } = await invoke<{ runId: string }>(runs.execute, {
      ...start, conversationSettings: settings("default"),
    });
    const details = () => invoke<RunDetailsResponse>(runs.getDetails, runId);
    const pending = () => invoke<PendingApproval[]>(runs.listPendingApprovals, runId);
    const wait = { timeout: 15_000, interval: 100 };
    async function approval(name: string) {
      return vi.waitFor(async () => {
        const [item] = await pending();
        if (!item) {
          const { run } = await details();
          throw new Error("Waiting for " + name + " in " + run.status);
        }
        expect(item).toMatchObject({ toolName: name, suppressAlwaysAllowRule: true });
        return item;
      }, wait);
    }
    function answer(item: PendingApproval, approved: boolean) {
      return invoke(runs.toolApprovalResponse, { requestId: item.requestId, approvalToken: item.approvalToken, approved });
    }
    async function complete(status: string, id = runId) {
      await vi.waitFor(async () => {
        const { run } = await invoke<RunDetailsResponse>(runs.getDetails, id);
        expect(run.status).toBe(status);
      }, wait);
      // The status is published before the working-tree snapshot and cleanup finish.
      await runSessionRegistry.whenIdle(id);
    }

    const write = await approval("Write");
    expect(write.toolInput).toMatchObject({ path: "approved.md", content: "approved text" });
    expect(existsSync(join(workspace, "approved.md"))).toBe(false);
    await expect(answer({ ...write, approvalToken: "stale" }, true)).rejects.toThrow("changed");
    await answer(write, true);
    await complete("succeeded");
    expect(readFileSync(join(workspace, "approved.md"), "utf8")).toBe("approved text");
    const first = await details();
    expect(efforts[0]).toBe("xhigh");
    expect(first.run.sessionId).toBeTruthy();
    expect(first.toolCalls.find(call => call.toolName === "Write")).toMatchObject({ status: "done" });
    expect(first.artifacts.some(row => row.kind === "report" && row.content === "Turn finished")).toBe(true);
    expect(JSON.stringify(requests[2].at(-1)?.content)).toContain("artifactId");

    await shutdownWorkAdapter("pi");
    expect(await invoke(runs.canResume, runId)).toBe(true);
    const followUp = { runId, accountId: "default", message: "Now try a command" };
    await invoke(runs.continue, followUp);
    const bash = await approval("Bash");
    expect(efforts[3]).toBe("xhigh");
    expect(bash.toolInput?.command).toBe("echo denied > denied.txt");
    expect(requests[3].some(m => m.role === "user" && JSON.stringify(m.content).includes("token cedar"))).toBe(true);
    expect(requests[3].some(m => m.role === "assistant" && JSON.stringify(m.content).includes("Turn finished"))).toBe(true);
    await answer(bash, false);
    await complete("succeeded");
    expect(JSON.stringify(requests[4].at(-1)?.content)).toContain("Permission denied");
    expect(existsSync(join(workspace, "denied.txt"))).toBe(false);
    const second = await details();
    expect(second.run.sessionId).toBe(first.run.sessionId);
    expect(second.turns).toHaveLength(2);
    expect(second.toolCalls.find(call => call.toolName === "Bash")).toMatchObject({
      status: "error", error: expect.stringContaining("Permission denied"),
    });

    await invoke(runs.continue, { ...followUp, message: "Read and edit approved.md" });
    const edit = await approval("Edit");
    expect(JSON.stringify(requests[6].at(-1)?.content)).toContain("approved text");
    expect(edit.toolInput).toMatchObject({ path: "approved.md", old_string: "approved", new_string: "edited" });
    expect(readFileSync(join(workspace, "approved.md"), "utf8")).toBe("approved text");
    // Replaying a delivered answer is idempotent. It cannot approve a later call.
    await answer(write, true);
    await expect(answer({ ...edit, approvalToken: write.approvalToken }, true)).rejects.toThrow("changed");
    expect((await pending()).map(item => item.requestId)).toEqual([edit.requestId]);
    await answer(edit, true);
    await complete("succeeded");
    expect(readFileSync(join(workspace, "approved.md"), "utf8")).toBe("edited text");

    await invoke(runs.continue, { ...followUp, message: "Try one more edit" });
    const stopped = await approval("Write");
    await invoke(runs.abort, runId);
    await complete("canceled");
    expect(await pending()).toEqual([]);
    await expect(answer(stopped, true)).rejects.toThrow();
    expect(existsSync(join(workspace, "canceled.md"))).toBe(false);
    await shutdownWorkAdapter("pi");
    await invoke(runs.continue, { ...followUp, message: "Resume after cancellation" });
    await complete("succeeded");
    expect((await details()).run.sessionId).toBe(first.run.sessionId);
    expect(existsSync(join(workspace, "canceled.md"))).toBe(false);
    expect(await pending()).toEqual([]);

    await invoke(runs.continue, { ...followUp, conversationSettings: settings("full-access", "off") });
    await complete("succeeded");
    expect(efforts[10]).toBe("none");
    expect(readFileSync(join(workspace, "automatic.txt"), "utf8").trim()).toBe("automatic");
    expect(await pending()).toEqual([]);
    expect((await details()).run.sessionId).toBe(first.run.sessionId);

    await invoke(runs.continue, { ...followUp, conversationSettings: settings("default", "max", "fixture/other") });
    await answer(await approval("Bash"), false);
    await complete("succeeded");
    expect(efforts[12]).toBe("max");
    expect(existsSync(join(workspace, "denied-again.txt"))).toBe(false);
    expect((await details()).run.sessionId).toBe(first.run.sessionId);

    await invoke(runs.deleteSession, runId);
    expect(await invoke(runs.canResume, runId)).toBe(false);
    await expect(invoke(runs.continue, followUp)).rejects.toThrow("cannot be resumed");
    expect(requests).toHaveLength(14);
    await invoke(runs.delete, runId);
    expect(existsSync(join(root, "pi-sessions", runId))).toBe(false);

    const { runId: fresh } = await invoke<{ runId: string }>(runs.execute, {
      ...start, goal: "Write and edit automatic.md, then copy the result using a command",
    });
    await complete("succeeded", fresh);
    const { run } = await invoke<RunDetailsResponse>(runs.getDetails, fresh);
    expect(run.configSnapshot?.permissionMode).toBe("full-access");
    expect(await invoke(runs.listPendingApprovals, fresh)).toEqual([]);
    expect(readFileSync(join(workspace, "result.txt"), "utf8")).toBe("after");
    expect(requests).toHaveLength(18);
    await invoke(runs.delete, fresh);

    // A refreshed catalog must reflect changes to the same model's native map.
    writeModels(null);
    expect(await invoke(CHANNELS.providers.getModels, "pi")).toContainEqual(expect.objectContaining({
      id: start.model, supportedEffortLevels: ["off", "medium", "high"],
    }));
    expect(requests).toHaveLength(18);
  } finally {
    await runSessionRegistry.shutdownAll();
    await shutdownWorkAdapter("pi");
    unregisterRunsIpc();
    unregisterProvidersIpc();
    server.close();
    vi.unstubAllEnvs();
    database.cleanup();
    restore();
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000);
