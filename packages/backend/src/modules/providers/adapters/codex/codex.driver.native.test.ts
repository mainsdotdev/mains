import { once } from "node:events";
import fs from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { text } from "node:stream/consumers";
import { expect, it, onTestFinished, vi } from "vitest";
import type { AcquiredSession, CodexAdapterConfig, WorkRunEvent, WorkRunRequest } from "../../../../../shared/adapter.types";
import { CodexAppServer } from "./codex-app-server.client";
import { createCodexDriver } from "./codex.driver";
import { createTestDb } from "../../../../../test/setup-db";
import { createProvider, createSpace, createWorkspace } from "../../../../../test/factories";
import * as client from "../../../../db/client";
import * as adapters from "../index";
import { createWorkRunAdapter } from "../work-run-core";
import { runsService } from "../../../runs/runs.service";
import { runSessionRegistry } from "../../../runs/run-session-registry";
import { runsRepo } from "../../../runs/runs.repo";

// Run with CODEX_BINARY set to the CLI path to exercise the real app server.
const binary = process.env.CODEX_BINARY;
type ResponsesTool = { type: string; external_web_access?: boolean };

/** Local Responses fixture. No model account or user thread is needed. */
async function localCodex({ goals = false, reviewer }: { goals?: boolean; reviewer?: CodexAdapterConfig["approvalsReviewer"] } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mains-native-codex-"));
  const home = path.join(root, "codex");
  const cwd = path.join(root, "workspace");
  const webSearchRequests: ResponsesTool[][] = [];
  const inputs: string[] = [];
  const requests = vi.spyOn(CodexAppServer.prototype, "sendRequest");
  let beforeNextResponse: (() => Promise<void>) | undefined;
  const api = createServer(async (request, response) => {
    const compact = request.url === "/v1/responses/compact";
    if (request.method !== "POST" || (!compact && request.url !== "/v1/responses")) {
      response.writeHead(404).end();
      return;
    }
    try {
      const { tools, input } = JSON.parse(await text(request)) as { tools: ResponsesTool[]; input: unknown };
      inputs.push(JSON.stringify(input));
      webSearchRequests.push(tools.filter((tool) => tool.type === "web_search"));
      const beforeResponse = beforeNextResponse;
      beforeNextResponse = undefined;
      await beforeResponse?.();
      if (compact) {
        response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({
          id: "compact-native-test",
          object: "response.compaction",
          output: [{ type: "compaction", encrypted_content: "fixture-compaction" }],
          usage: { input_tokens: 5, output_tokens: 5, total_tokens: 10 },
        }));
        return;
      }
      const reply = {
        id: `msg_mains_${inputs.length}`, role: "assistant", type: "message", status: "completed",
        content: [{ type: "output_text", text: `answer-number-${inputs.length}`, annotations: [] }],
      };
      const result = {
        id: `resp_mains_smoke_${webSearchRequests.length}`,
        status: "completed",
        output: [reply],
        usage: {
          input_tokens: 5,
          input_tokens_details: { cached_tokens: 0 },
          output_tokens: 0,
          output_tokens_details: { reasoning_tokens: 0 },
          total_tokens: 5,
        },
      };
      const events = [
        { type: "response.created", response: { ...result, output: [], status: "in_progress" } },
        { type: "response.output_item.done", output_index: 0, item: reply },
        { type: "response.completed", response: result },
      ];
      response.writeHead(200, { "Content-Type": "text/event-stream" })
        .end(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""));
    } catch {
      response.writeHead(400).end("Invalid Responses request");
    }
  });
  const config = {
    binary,
    apiKey: "mains-local-test-key",
    defaultModel: "gpt-5.4",
    sandboxMode: "read-only",
    approvalMode: "never",
    timeout: 10_000,
  } satisfies CodexAdapterConfig;
  onTestFinished(async () => {
    const closed = new Promise<void>((resolve) => api.close(() => resolve()));
    api.closeAllConnections();
    await closed;
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    fs.rmSync(root, { recursive: true, force: true });
  });
  api.listen(0, "127.0.0.1");
  await once(api, "listening");
  const apiUrl = `http://127.0.0.1:${(api.address() as AddressInfo).port}/v1`;
  fs.mkdirSync(home);
  fs.mkdirSync(cwd);
  fs.writeFileSync(path.join(home, "config.toml"), [
    `openai_base_url = "${apiUrl}"`,
    `chatgpt_base_url = "${apiUrl}"`,
    "check_for_update_on_startup = false",
    ...(reviewer ? [`approvals_reviewer = "${reviewer}"`] : []),
    'model_provider = "mains-smoke"',
    "[model_providers.mains-smoke]",
    'name = "Mains smoke"',
    `base_url = "${apiUrl}"`,
    'env_key = "OPENAI_API_KEY"',
    "supports_websockets = false",
    "[features]",
    "apps = false",
    "plugins = false",
    ...(goals ? ["goals = true"] : []),
  ].join("\n"));
  vi.stubEnv("CODEX_HOME", home);
  vi.stubEnv("OPENAI_BASE_URL", apiUrl);
  vi.stubEnv("NO_PROXY", "127.0.0.1,localhost");

  return {
    config, cwd, inputs, requests, webSearchRequests,
    holdNextResponse(callback: () => Promise<void>) { beforeNextResponse = callback; },
  };
}

it.skipIf(!binary)("checks a real Codex connection without sending a prompt", async () => {
  const { config, inputs } = await localCodex();
  const driver = createCodexDriver(config);
  try {
    const report = await driver.testCodexConnection?.();
    expect(report?.steps, JSON.stringify(report)).toEqual([
      { step: "cli", status: "passed", detail: expect.any(String) },
      { step: "appServer", status: "passed", detail: expect.any(String) },
      { step: "account", status: "passed", detail: expect.any(String) },
      { step: "models", status: "passed", detail: expect.any(String) },
    ]);
    expect(inputs).toHaveLength(0);
  } finally {
    await driver.shutdown?.();
  }
}, 35_000);

it.skipIf(!binary)("lets Codex use the thread reviewer on resume and its configured reviewer for new chats", async () => {
  const { config, cwd, requests } = await localCodex({ reviewer: "auto_review" });
  const defaults = { ...config, approvalMode: "on-request", sandboxMode: "workspace-write" } as const;
  const driver = createCodexDriver({ ...defaults, approvalsReviewer: "user" });
  const request = {
    runId: "native-reviewer", accountId: "native-smoke",
    execution: { workspaceId: "native-smoke", cwd }, goal: "Reply in plain text.",
  };
  try {
    const created = await driver.createSession(request);
    await driver.executePrompt(created.session, created.prompt, () => {}, new AbortController().signal);
    driver.updateConfig!(defaults);
    const resumed = await driver.resumeSession!({ ...request, message: "Continue." });
    expect(resumed.sessionId).toBe(created.sessionId);
    await driver.createSession({ ...request, runId: "native-reviewer-new" });

    // Codex persists the thread reviewer even after the caller drops its override.
    const results = requests.mock.calls.flatMap(([method], index) =>
      method === "thread/start" || method === "thread/resume" ? [requests.mock.settledResults[index]] : []);
    expect(results).toMatchObject([
      { value: { approvalsReviewer: "user", approvalPolicy: "on-request" } },
      { value: { approvalsReviewer: "user", approvalPolicy: "on-request" } },
      { value: { approvalsReviewer: "auto_review", approvalPolicy: "on-request" } },
    ]);
  } finally {
    await driver.shutdown?.();
  }
}, 35_000);

it.skipIf(!binary)("keeps a real Codex Goal run open until its automatic follow-up finishes", async () => {
  const { config, cwd, requests, holdNextResponse } = await localCodex({ goals: true });
  const driver = createCodexDriver({ ...config, goalMode: true });
  let releaseFollowUp!: () => void;
  const holdFollowUp = new Promise<void>(resolve => { releaseFollowUp = resolve; });
  let followUpStarted = false;
  holdNextResponse(async () => {
    holdNextResponse(async () => {
      followUpStarted = true;
      await holdFollowUp;
    });
  });
  try {
    const runId = "native-goal-follow-up";
    const acquired = await driver.createSession({
      runId,
      accountId: "native-smoke",
      execution: { workspaceId: "native-smoke", cwd },
      goal: "Continue until the goal is complete.",
    });
    const events: WorkRunEvent[] = [];
    let settled = false;
    const outcome = driver.executePrompt(acquired.session, acquired.prompt, event => {
      events.push(event);
    }, new AbortController().signal).finally(() => { settled = true; });

    await vi.waitFor(() => {
      expect(followUpStarted).toBe(true);
      expect(events).toContainEqual(expect.objectContaining({ type: "artifact", content: "answer-number-1" }));
    }, { timeout: 3500 });
    expect(settled).toBe(false);

    await expect(driver.setGoal!(runId, { status: "complete" })).resolves.toMatchObject({ status: "complete" });
    expect(settled).toBe(false);
    releaseFollowUp();
    await expect(outcome).resolves.toMatchObject({
      status: "succeeded",
      providerTurnId: expect.any(String),
      usage: { inputTokens: 10, numTurns: 2 },
    });
    expect(events).toContainEqual(expect.objectContaining({ type: "artifact", content: "answer-number-2" }));
    expect(requests.mock.calls.filter(([method]) => method === "turn/start")).toHaveLength(1);
  } finally {
    releaseFollowUp();
    await driver.shutdown?.();
  }
});

it.skipIf(!binary)("checks input history and Web Search on a real Codex thread, its continuation, and its fork", async () => {
  const { config, cwd, requests, webSearchRequests, holdNextResponse } = await localCodex();
  const historyReads = () => requests.mock.calls
    .filter(([method]) => method === "thread/turns/list" || method === "thread/items/list")
    .map(([method, params]) => ({ method, params }));
  let driver = createCodexDriver({ ...config });
  try {
    await driver.getCodexPermissions!(cwd);
    const request: WorkRunRequest = {
      runId: "native-search-source",
      accountId: "native-smoke",
      execution: { workspaceId: "native-smoke", cwd },
      goal: "Reply in plain text.",
    };
    const execute = async (acquired: AcquiredSession) => {
      const result = await driver.executePrompt(acquired.session, acquired.prompt, () => {}, new AbortController().signal);
      expect(result).toMatchObject({ status: "succeeded", providerTurnId: expect.any(String) });
      return result.providerTurnId;
    };

    const created = await driver.createSession(request);
    await execute(created);

    driver.updateConfig!({ ...config, webSearchMode: "disabled" });
    const clientUserMessageId = "native-continuation";
    const resumed = await driver.resumeSession!({ ...request, message: "Continue.", clientUserMessageId });
    expect(resumed.sessionId).toBe(created.sessionId);
    const resumedTurnId = await execute(resumed);

    const version = (await driver.getAccountInfo!())?.cli?.version ?? "";
    const [major, minor] = version.split(".").map(Number);
    const expectsSummary = major > 0 || (major === 0 && minor >= 177 && !version.startsWith("0.177.0-"));
    const expectsDeferral = major > 0 || (major === 0 && minor >= 178 && !version.startsWith("0.178.0-"));
    const turnRead = (itemsView: "summary" | "full") => ({
      method: "thread/turns/list",
      params: {
        threadId: created.sessionId, limit: 50, sortDirection: "desc", itemsView,
        ...(expectsDeferral && itemsView === "summary" ? { deferImages: true } : {}),
      },
    });
    const firstRead = turnRead(expectsSummary ? "summary" : "full");
    const fullRead = expectsDeferral ? {
      method: "thread/items/list",
      params: { threadId: created.sessionId, limit: 100, sortDirection: "desc", deferImages: true },
    } : turnRead("full");
    const fallbackReads = expectsSummary ? [firstRead, fullRead] : [fullRead];

    requests.mockClear();
    await expect(driver.getInputStatus!(request.runId, clientUserMessageId, created.sessionId))
      .resolves.toEqual({ accepted: true, turnId: resumedTurnId });
    expect(historyReads()).toEqual([firstRead]);
    requests.mockClear();
    await expect(driver.getInputStatus!(request.runId, "never-submitted", created.sessionId))
      .resolves.toEqual({ accepted: false });
    expect(historyReads()).toEqual(fallbackReads);

    driver.updateConfig!({ ...config, webSearchMode: "cached" });
    const forked = await driver.forkSession!({
      ...request,
      runId: "native-search-fork",
      sourceRunId: request.runId,
      message: "Continue on the fork.",
    });
    expect(forked.sessionId).not.toBe(created.sessionId);
    await execute(forked);

    expect(webSearchRequests).toMatchObject([
      [{ type: "web_search", external_web_access: true }],
      [],
      [{ type: "web_search", external_web_access: false }],
    ]);

    // Hold the local model response so the steer is definitely sent to a live turn.
    const steered = await driver.resumeSession!({ ...request, message: "Start another turn." });
    const steerId = "native-steer";
    let release!: () => void;
    const modelRequested = new Promise<void>((ready) => {
      holdNextResponse(() => new Promise<void>((resolve) => { release = resolve; ready(); }));
    });
    const running = execute(steered);
    await Promise.race([modelRequested, running.then(() => { throw new Error("Turn finished before the steer"); })]);
    let receipt: { turnId: string };
    try {
      receipt = await driver.steerRun!({ runId: request.runId, message: "Change direction.", clientUserMessageId: steerId });
      requests.mockClear();
      // An acknowledged steer can still be pending in the live history.
      const live = await driver.getInputStatus!(request.runId, steerId, created.sessionId);
      if (live.accepted) expect(live.turnId).toBe(receipt.turnId);
      expect(historyReads()).toEqual(fallbackReads);
    } finally {
      release();
    }
    expect(await running).toBe(receipt.turnId);

    // Reconcile after reconnect with only the persisted thread ID, without replaying the input.
    await driver.shutdown?.();
    driver = createCodexDriver({ ...config });
    requests.mockClear();
    await expect(driver.getInputStatus!(request.runId, steerId, created.sessionId))
      .resolves.toEqual({ accepted: true, turnId: receipt.turnId });
    expect(historyReads()).toEqual([firstRead]);
    expect(requests.mock.calls.map(([method]) => method)).toEqual(["initialize", "thread/turns/list"]);
  } finally {
    await driver.shutdown?.();
  }
}, 35_000);

it.skipIf(!binary)("projects native manual compaction into the existing transcript without adding a prompt", async () => {
  const { config, cwd, requests, holdNextResponse } = await localCodex();
  const { db, cleanup } = createTestDb();
  vi.spyOn(client, "getDb").mockReturnValue(db);
  const adapter = createWorkRunAdapter(createCodexDriver(config));
  adapter.generateText = undefined;
  vi.spyOn(adapters, "createWorkAdapter").mockReturnValue(adapter);
  const providerId = "codex";
  createProvider(db, { id: providerId });
  const workspace = createWorkspace(db, { rootPath: cwd });
  const space = createSpace(db, { providerId, mode: "developer" });
  let releaseCompaction!: () => void;
  const waitForRelease = new Promise<void>((resolve) => { releaseCompaction = resolve; });
  try {
    const accountId = "default";
    const { runId } = await runsService.executeRun({
      accountId, providerId, workspaceId: workspace.id, spaceId: space.id,
      goal: "Context to compact", model: config.defaultModel,
    });
    const settled = async () => {
      const run = await runsRepo.findRunById(runId);
      expect(run?.status, run?.lastError ?? undefined).toBe("succeeded");
      expect(runSessionRegistry.get(runId)).toBeUndefined();
    };
    await vi.waitFor(settled, { timeout: 7000 });
    const originalThread = (await runsRepo.findRunById(runId))?.sessionId;
    expect(originalThread).toBeTruthy();
    const conversationArtifacts = async () => (await runsRepo.findArtifactsByRun(runId))
      .filter(({ kind }) => kind !== "log");
    const originalArtifacts = await conversationArtifacts();
    expect(originalArtifacts.map(({ content }) => content)).toContain("Context to compact");
    const compactionPhases = async () => (await runsRepo.findArtifactsByRun(runId))
      .filter((artifact) => artifact.metadata?.source === "context_compaction")
      .map((artifact) => artifact.metadata?.phase);
    holdNextResponse(() => waitForRelease);
    requests.mockClear();
    const payload = { runId, accountId, expectedTarget: { providerId, spaceId: space.id } };
    await runsService.compactContext(payload);
    await vi.waitFor(async () => expect(await compactionPhases()).toEqual(["start"]), { timeout: 7000 });
    expect((await runsRepo.findRunById(runId))?.status).toBe("running");
    await expect(runsService.compactContext(payload)).rejects.toThrow();
    await expect(runsService.steerRun({
      ...payload, message: "Keep this queued", clientUserMessageId: "during-compaction",
    })).rejects.toThrow("Wait for context compaction to finish.");
    expect(requests.mock.calls.filter(([method]) => method === "thread/compact/start")).toEqual([
      ["thread/compact/start", { threadId: originalThread }],
    ]);
    expect(requests.mock.calls.map(([method]) => method)).not.toContain("turn/start");
    expect(requests.mock.calls.map(([method]) => method)).not.toContain("turn/steer");
    expect(requests.mock.calls.map(([method]) => method)).not.toContain("thread/start");
    releaseCompaction();
    await vi.waitFor(settled, { timeout: 7000 });
    expect(await compactionPhases()).toEqual(["start", "complete"]);
    expect(await runsRepo.findTurnsByRun(runId)).toHaveLength(1);
    expect(await conversationArtifacts()).toEqual(originalArtifacts);
    expect((await runsRepo.findRunById(runId))?.sessionId).toBe(originalThread);
  } finally {
    releaseCompaction();
    await adapter.shutdown?.();
    cleanup();
  }
}, 35_000);

it.skipIf(!binary)("forks at a saved reply, resumes after a restart and isolates message receipts", async () => {
  const { config, cwd, requests, inputs } = await localCodex();
  const { db, cleanup } = createTestDb();
  vi.spyOn(client, "getDb").mockReturnValue(db);
  let adapter = createWorkRunAdapter(createCodexDriver({ ...config }));
  adapter.generateText = undefined;
  const factory = vi.spyOn(adapters, "createWorkAdapter").mockReturnValue(adapter);
  const accountId = "default";
  const providerId = "codex";
  createProvider(db, { id: providerId });
  const ws = createWorkspace(db, { rootPath: cwd });
  const space = createSpace(db, { providerId, mode: "developer" });
  const completed = async (runId: string) => {
    await vi.waitFor(async () => {
      const run = await runsRepo.findRunById(runId);
      expect(run?.status, run?.lastError ?? undefined).toBe("succeeded");
      expect(runSessionRegistry.get(runId)).toBeUndefined();
    }, { timeout: 5500, interval: 50 });
  };
  try {
    const { runId } = await runsService.executeRun({
      accountId, providerId, workspaceId: ws.id, spaceId: space.id, goal: "Question number one", model: config.defaultModel,
    });
    await completed(runId);
    await runsService.continueRun({ runId, accountId, message: "Question number two", clientUserMessageId: "parent-only" });
    await completed(runId);
    await runsService.continueRun({ runId, accountId, message: "Should be excluded", clientUserMessageId: "excluded" });
    await completed(runId);
    const turns = await runsRepo.findTurnsByRun(runId);
    const lastTurnId = turns[1].metadata?.providerTurnId;
    if (typeof lastTurnId !== "string") throw new Error("Missing saved provider turn");
    expect(inputs).toHaveLength(3);
    requests.mockClear();
    const branch = await runsService.forkRun({ accountId, sourceRunId: runId, lastTurnId });
    expect(inputs).toHaveLength(3);
    expect(requests.mock.calls.filter(([method]) => method === "turn/start")).toHaveLength(0);
    const source = await runsRepo.findRunById(runId);
    const idle = await runsRepo.findRunById(branch.runId);
    expect(idle?.sessionId).toBeTruthy();
    expect(idle?.sessionId).not.toBe(source?.sessionId);
    expect(requests.mock.calls.find(([method]) => method === "thread/fork")?.[1]).toMatchObject({
      threadId: source?.sessionId, lastTurnId, deferGoalContinuation: true, excludeTurns: true,
    });
    expect(requests.mock.calls.some(([method]) => method === "thread/goal/set")).toBe(false);
    const page = runsRepo.findHistoryPage({ runId: branch.runId, profile: "mobile" });
    expect(page.artifacts.map((item) => item.content)).toEqual([
      "Question number one", "answer-number-1", "Question number two", "answer-number-2",
    ]);
    expect(page.turns).toEqual([]);
    // Only the saved session ID and the read-only history survive a restart.
    await adapter.shutdown?.();
    adapter = createWorkRunAdapter(createCodexDriver({ ...config }));
    factory.mockReturnValue(adapter);
    expect(await runsService.canResumeRun(branch.runId)).toBe(true);
    const own = { runId: branch.runId, accountId, clientUserMessageId: "new-branch-input" };
    await runsService.continueRun({ ...own, message: "My own question" });
    await completed(branch.runId);
    expect(inputs).toHaveLength(4);
    expect(inputs[3]).toContain("Question number one");
    expect(inputs[3]).toContain("answer-number-2");
    expect(inputs[3]).not.toContain("Should be excluded");
    expect(inputs[3]).not.toContain("answer-number-3");
    expect(inputs[3]).toContain("My own question");
    expect((await runsService.getInputStatus(own)).accepted).toBe(true);
    expect((await runsService.getInputStatus({ ...own, runId })).accepted).toBe(false);
    expect((await runsService.getInputStatus({ ...own, clientUserMessageId: "parent-only" })).accepted).toBe(false);
    expect(await runsRepo.findTurnsByRun(branch.runId)).toHaveLength(1);
    expect(await runsRepo.findTurnsByRun(runId)).toHaveLength(3);
    expect((await runsRepo.findRunById(branch.runId))?.sessionId).toBe(idle?.sessionId);
    const nested = await runsService.forkRun({ accountId, sourceRunId: branch.runId, lastTurnId });
    expect((await runsRepo.findRunById(nested.runId))?.sessionId).not.toBe(idle?.sessionId);
    expect(requests.mock.calls.filter(([method]) => method === "turn/start")).toHaveLength(1);
    expect(inputs).toHaveLength(4);
  } finally {
    await adapter.shutdown?.();
    cleanup();
  }
}, 35_000);
