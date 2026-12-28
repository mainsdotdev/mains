import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { WorkRunRequest } from "../../../../../shared/adapter.types";
import { runsRepo } from "../../../runs/runs.repo";
import * as mainsTools from "../mains-tools.registry";
import { registerEventSink } from "../../../../ipc-kit/event-bus";
import { CHANNELS } from "@mains/contracts/channels";
import type { ProviderConnectorsUpdatedEvent } from "@mains/contracts/provider-connectors";

// Each test spawns the fake codex app-server as a real Node subprocess and
// completes a JSON-RPC handshake. Under full-suite load that spawn can blow
// the default 5s runner timeout even though driver-level timeout behavior
// (e.g. the 40ms turn timeout) is asserted inside the tests themselves — in
// isolation the file passes comfortably. Kill-switch, not a performance target.
vi.setConfig({ testTimeout: 30_000 });

const approvalHarness = vi.hoisted(() => ({
  requests: [] as Array<Record<string, unknown>>,
  formAnswer: undefined as string | undefined,
  commandAnswer: undefined as string | undefined,
}));

vi.mock("../../../runs/user-input-broker", () => ({
  updatePendingRequest: vi.fn(() => true),
  cancelPendingRequest: vi.fn(),
  cancelPendingRequests: vi.fn(),
  requestToolApproval: vi.fn(async (request: Record<string, unknown>) => {
    approvalHarness.requests.push(request);
    return {
      requestId: request.requestId,
      approved: true,
      answer: request.kind === "elicitation" ? approvalHarness.formAnswer ?? "Yes"
        : request.toolName === "Bash" ? approvalHarness.commandAnswer : "Yes",
    };
  }),
}));

import {
  CODEX_APP_SERVER_PROTOCOL_VERSION,
  createCodexDriver,
} from "./codex.driver";
import { PROVIDER_IDLE_MS } from "../provider-idle";

const fixtureBinary = path.resolve(
  __dirname,
  "../../../../../test/fixtures/fake-codex-app-server.mjs",
);

/** One minor above the tested schema — the "forward-compatible" branch. */
const NEWER_THAN_TESTED = CODEX_APP_SERVER_PROTOCOL_VERSION.replace(
  /^(\d+)\.(\d+)\./,
  (_match, major, minor) => `${major}.${Number(minor) + 1}.`,
);

const drivers: Array<ReturnType<typeof createCodexDriver>> = [];
const tempDirs: string[] = [];

function request(runId: string): WorkRunRequest {
  return {
    runId,
    accountId: "account-1",
    execution: {
      workspaceId: "workspace-1",
      cwd: process.cwd(),
    },
    goal: "Return structured output",
  };
}

function readProtocolLog(logPath: string): Array<Record<string, unknown>> {
  if (!fs.existsSync(logPath)) return [];
  return fs
    .readFileSync(logPath, "utf8")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

async function waitForProtocolMessage(
  logPath: string,
  predicate: (message: Record<string, unknown>) => boolean,
  timeoutMs = 500,
): Promise<Record<string, unknown> | undefined> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const match = readProtocolLog(logPath).find(predicate);
    if (match) return match;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  return readProtocolLog(logPath).find(predicate);
}

/**
 * Wait for a driver event, failing loudly on timeout.
 *
 * Notifications only reach the protocol log when the *client* sends them, so
 * server-driven state (a subagent's turn starting, say) can only be observed
 * through the emitted events. Polling with a silent deadline turns a missed
 * signal into a confusing assertion diff further down, so this throws instead.
 */
async function waitForDriverEvent(
  events: Array<Record<string, unknown>>,
  predicate: (event: Record<string, unknown>) => boolean,
  label: string,
  timeoutMs = 2000,
): Promise<Record<string, unknown>> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const match = events.find(predicate);
    if (match) return match;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(
    `Timed out after ${timeoutMs}ms waiting for ${label}. Saw: ${
      events.map((event) => `${event.type}/${event.phase ?? ""}`).join(", ") ||
      "(no events)"
    }`,
  );
}

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  approvalHarness.requests.length = 0;
  approvalHarness.formAnswer = undefined;
  approvalHarness.commandAnswer = undefined;
  delete process.env.MAINS_CODEX_FIXTURE_LOG;
  delete process.env.MAINS_CODEX_FIXTURE_EFFORTS;
  delete process.env.MAINS_CODEX_FIXTURE_VERSION;
  delete process.env.MAINS_CODEX_FIXTURE_LEGACY_INITIALIZE;
  delete process.env.MAINS_CODEX_FIXTURE_PLUGINS_ENABLED;
  delete process.env.MAINS_CODEX_FIXTURE_ACCOUNT;
  delete process.env.MAINS_CODEX_FIXTURE_EMPTY_MODELS;
  delete process.env.MAINS_CODEX_FIXTURE_MCP_REQUIRE_ACTIVE_THREAD;
  delete process.env.MAINS_CODEX_FIXTURE_MCP_RESUME_ACTIVE_WRITER;
  delete process.env.MAINS_CODEX_FIXTURE_OAUTH_ERROR;
  delete process.env.MAINS_CODEX_FIXTURE_LEGACY_OAUTH;
  delete process.env.MAINS_CODEX_FIXTURE_LEGACY_TURN_LINEAGE;
  delete process.env.MAINS_CODEX_FIXTURE_RPC_ERROR;
  delete process.env.MAINS_CODEX_FIXTURE_PROFILES;
  delete process.env.MAINS_CODEX_FIXTURE_REQUIREMENTS;
  await Promise.all(drivers.splice(0).map((driver) => driver.shutdown?.()));
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("codex.driver / app-server protocol", () => {
  it("retires an idle app-server and resumes the same thread on a fresh process", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mains-codex-idle-")); tempDirs.push(dir);
    const logPath = path.join(dir, "protocol.jsonl");
    vi.stubEnv("MAINS_CODEX_FIXTURE_LOG", logPath);
    const driver = createCodexDriver({ binary: fixtureBinary, timeout: 2000 }); drivers.push(driver);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const initial = request("idle-resume");
      const first = await driver.createSession(initial);
      await vi.advanceTimersByTimeAsync(PROVIDER_IDLE_MS);
      // Preparation owns the native thread even before the prompt RPC starts.
      await expect(driver.executePrompt(first.session, first.prompt, () => {}, new AbortController().signal))
        .resolves.toMatchObject({ status: "succeeded" });
      await driver.cleanup!(first.session);

      await vi.advanceTimersByTimeAsync(PROVIDER_IDLE_MS);
      const resumed = await driver.resumeSession!({ ...initial, message: "Continue the same chat" });
      expect(resumed.sessionId).toBe(first.sessionId);
      await expect(driver.executePrompt(resumed.session, resumed.prompt, () => {}, new AbortController().signal))
        .resolves.toMatchObject({ status: "succeeded" });
      await driver.cleanup!(resumed.session);
      const calls = readProtocolLog(logPath);
      expect(calls.filter(({ method }) => method === "initialize")).toHaveLength(2);
      expect(calls.filter(({ method }) => method === "thread/start")).toHaveLength(1);
      expect(calls.filter(({ method }) => method === "thread/resume"))
        .toEqual([expect.objectContaining({ params: expect.objectContaining({ threadId: first.sessionId }) })]);
    } finally { vi.useRealTimers(); }
  });

  it("wakes an idle app-server for usage without starting an unused server", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mains-codex-idle-usage-"));
    tempDirs.push(dir);
    const logPath = path.join(dir, "protocol.jsonl");
    vi.stubEnv("MAINS_CODEX_FIXTURE_LOG", logPath);
    const driver = createCodexDriver({ binary: fixtureBinary, timeout: 2000 });
    drivers.push(driver);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      await expect(driver.getRateLimits!("summary")).resolves.toBeNull();
      expect(readProtocolLog(logPath)).toEqual([]);

      await driver.listModels!();
      await vi.advanceTimersByTimeAsync(PROVIDER_IDLE_MS);
      await expect(driver.getRateLimits!("summary")).resolves.toMatchObject({
        primary: { usedPercent: 10 },
      });
      expect(readProtocolLog(logPath).filter(({ method }) => method === "initialize")).toHaveLength(2);
    } finally { vi.useRealTimers(); }
  });

  it("reads a saved thread's goal after idle shutdown without taking its writer lock", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mains-codex-idle-goal-"));
    tempDirs.push(dir);
    const logPath = path.join(dir, "protocol.jsonl");
    vi.stubEnv("MAINS_CODEX_FIXTURE_LOG", logPath);
    const driver = createCodexDriver({ binary: fixtureBinary, timeout: 2000 });
    drivers.push(driver);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const initial = request("idle-goal");
      const first = await driver.createSession(initial);
      await driver.cleanup!(first.session);
      vi.spyOn(runsRepo, "findRunById").mockResolvedValue({ sessionId: first.sessionId } as Awaited<ReturnType<typeof runsRepo.findRunById>>);

      await vi.advanceTimersByTimeAsync(PROVIDER_IDLE_MS);
      await expect(driver.getGoal!(initial.runId)).resolves.toBeNull();
      const calls = readProtocolLog(logPath);
      expect(calls.filter(({ method }) => method === "initialize")).toHaveLength(2);
      expect(calls.filter(({ method }) => method === "thread/goal/get"))
        .toEqual([expect.objectContaining({ params: { threadId: first.sessionId } })]);
      expect(calls.filter(({ method }) => method === "thread/resume")).toEqual([]);
    } finally { vi.useRealTimers(); }
  });

  it.each(["0.173.0", "0.153.0"])("requests at most one follow-up per completed turn with Codex %s", async (version) => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "mains-codex-follow-up-"));
    tempDirs.push(tempDir);
    const logPath = path.join(tempDir, "protocol.jsonl");
    vi.stubEnv("MAINS_CODEX_FIXTURE_LOG", logPath);
    vi.stubEnv("MAINS_CODEX_FIXTURE_VERSION", version);
    const driver = createCodexDriver({ binary: fixtureBinary, timeout: 2000 });
    drivers.push(driver);

    const acquired = await driver.createSession(request("follow-up"));
    const result = await driver.executePrompt(acquired.session, acquired.prompt, () => {}, new AbortController().signal);
    await driver.cleanup?.(acquired.session);
    expect(result).toMatchObject({ status: "succeeded", providerTurnId: `turn-${acquired.sessionId}` });

    const expected = version === "0.153.0" ? null : "Run the focused tests.";
    const sample = () => driver.suggestFollowUp!(acquired.sessionId!, result.providerTurnId!);
    await expect(Promise.all([sample(), sample()])).resolves.toEqual([expected, expected]);
    await expect(sample()).resolves.toBe(expected);
    if (expected === null) await expect(driver.suggestFollowUp!("thread-2", "turn-thread-2")).resolves.toBeNull();

    const calls = readProtocolLog(logPath);
    expect(calls.filter(({ method }) => method === "thread/sample")).toEqual([expect.objectContaining({
      params: expect.objectContaining({ threadId: acquired.sessionId, expectedTurnId: result.providerTurnId }),
    })]);
    expect(calls.filter(({ method }) => method === "turn/start")).toHaveLength(1);
  });

  it("grants only GitHub pull request reads to the assigned Mate", async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "mains-codex-mate-github-"));
    tempDirs.push(tempDir);
    const logPath = path.join(tempDir, "protocol.jsonl");
    vi.stubEnv("MAINS_CODEX_FIXTURE_LOG", logPath);
    vi.stubEnv("MAINS_CODEX_FIXTURE_MATE_GITHUB", "1");
    const driver = createCodexDriver({ binary: fixtureBinary, timeout: 2000 });
    drivers.push(driver);
    expect(await driver.listMateIntegrations!()).toContainEqual(expect.objectContaining({ id: "github", status: "connected", readOnly: true, tools: ["fetch", "get_pr_diff", "fetch_pr_comments"] }));
    const assigned = request("github-integration");
    const first = await driver.createSession({ ...assigned, mateMcpServers: [], mateIntegrations: ["github"] });
    await driver.executePrompt(first.session, first.prompt, async () => {}, new AbortController().signal);
    await driver.cleanup?.(first.session);
    await driver.createSession({ ...request("other-mate"), mateMcpServers: [] });
    await driver.resumeSession!({ ...assigned, message: "Continue after revocation", mateMcpServers: [], mateIntegrations: [] });
    const calls = readProtocolLog(logPath);
    const [allowed, other, revoked] = calls.filter(({ method }) => method === "thread/start" || method === "thread/resume").map(({ params }) => params);
    expect(allowed).toMatchObject({ config: { "features.apps": true, "features.plugins": false,
      apps: { _default: { enabled: false }, "fixture-linear": { enabled: false },
        connector_76869538009648d5b282a4bb21c3d157: { enabled: true, default_tools_enabled: false,
          tools: { fetch: { enabled: true }, get_pr_diff: { enabled: true }, fetch_pr_comments: { enabled: true }, merge_pull_request: { enabled: false } },
        },
      },
    } });
    expect(other).toMatchObject({ config: { "features.apps": false } });
    expect(revoked).toMatchObject({ config: { "features.apps": false } });
    const inventories = calls.filter(call => call.method === "mcpServerStatus/list");
    // Only the initial listMateIntegrations overview requires global discovery.
    expect(inventories.filter(call => !(call.params as { threadId?: string }).threadId)).toHaveLength(1);
    expect(calls.some(({ method }) => method === "config/value/write")).toBe(false);
  });

  it("discovers a plugin’s hosted tools and bundled MCP and scopes both to the assigned Mate", async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "mains-codex-mate-plugin-"));
    tempDirs.push(tempDir);
    const logPath = path.join(tempDir, "protocol.jsonl");
    fs.writeFileSync(path.join(tempDir, ".mcp.json"), JSON.stringify({ mcpServers: {
      "fixture-mcp": { command: "node", args: ["${CODEX_PLUGIN_ROOT}/server.js"] },
    } }));
    fs.writeFileSync(path.join(tempDir, "SKILL.md"), "Use the assigned tools to find records.");
    vi.stubEnv("MAINS_CODEX_FIXTURE_LOG", logPath);
    vi.stubEnv("MAINS_CODEX_FIXTURE_MATE_PLUGIN", tempDir);
    const driver = createCodexDriver({ binary: fixtureBinary, timeout: 2000 });
    drivers.push(driver);
    const pluginId = "codex:fixture-plugin@fixture-remote" as const;
    expect(await driver.listMateIntegrations!()).toEqual([expect.objectContaining({ id: pluginId,
      name: "Fixture Plugin", status: "connected", tools: ["read_record", "search", "update-record"], readOnly: false,
    })]);
    expect(await driver.listMatePluginSkills!([pluginId])).toEqual([{ integrationId: pluginId, skills: [
      expect.objectContaining({ name: "fixture-plugin-skill", enabled: true, path: path.join(tempDir, "SKILL.md") }),
    ] }]);
    expect(await driver.listMatePluginSkills!(["codex:other-plugin@fixture-remote"])).toEqual([]);
    const assigned = await driver.createSession({ ...request("plugin-mate"), mateMcpServers: [], mateIntegrations: [pluginId] });
    await driver.executePrompt(assigned.session, assigned.prompt, async () => {}, new AbortController().signal);
    await driver.cleanup?.(assigned.session);
    await driver.createSession({ ...request("other-mate"), mateMcpServers: [] });
    await driver.resumeSession!({ ...request("plugin-mate"), message: "After revocation", mateMcpServers: [], mateIntegrations: [] });
    const [first, other, resumed] = readProtocolLog(logPath).filter(({ method }) => method === "thread/start" || method === "thread/resume");
    expect(first.params).toMatchObject({ config: {
      "features.plugins": false, "features.apps": true,
      mcp_servers: { "fixture-mcp": { command: "node", args: [`${fs.realpathSync(tempDir)}/server.js`] } },
    } });
    expect((first.params as { config: { apps: unknown } }).config.apps).toEqual({
      _default: { enabled: false }, "other-app": { enabled: false },
      "fixture-app": { enabled: true, tools: { update_record: { approval_mode: "prompt" } } },
    });
    for (const unassigned of [other, resumed]) expect(unassigned.params).toMatchObject({ config: { "features.apps": false, mcp_servers: {} } });
    const inventory = readProtocolLog(logPath).filter(call => call.method === "mcpServerStatus/list")
      .map(call => call.params as { serverName?: string; threadId?: string });
    expect(inventory.filter(params => !params.threadId).map(params => params.serverName)).toEqual([undefined, "fixture-mcp"]);
    expect(inventory.filter(params => params.threadId).every(params => !params.serverName)).toBe(true);
  });

  it.each([
    ["0.177.1", "0.153.0", "legacy"],
    ["0.167.0", "0.167.0-alpha.1", "legacy"],
    ["0.167.0", "0.167.0", "server"],
    ["0.177.1", "0.174.0-alpha.1", "server"],
    ["0.153.0", "0.174.0", "connector"],
    ["0.177.1", "0.177.1", "connector"],
  ] as const)("scopes plugin and app discovery to the live server (CLI %s, server %s)", async (cli, version, mode) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mains-mcp-scope-"));
    tempDirs.push(dir);
    const log = path.join(dir, "protocol.jsonl");
    vi.stubEnv("MAINS_CODEX_FIXTURE_LOG", log);
    vi.stubEnv("MAINS_CODEX_FIXTURE_VERSION", cli);
    vi.stubEnv("MAINS_CODEX_FIXTURE_USER_AGENT", `codex/${version}`);
    vi.stubEnv("MAINS_CODEX_FIXTURE_MCP_REQUIRE_ACTIVE_THREAD", "1");
    const registration = mode === "connector" ? { environmentId: "local" } : {};
    const meta = { connector_id: "fixture-app", link_id: "account-1" };
    vi.stubEnv("MAINS_CODEX_FIXTURE_MCP_INVENTORY", JSON.stringify([
      { name: "fixture-mcp", runtimeStatus: "connected", tools: { native: { name: "native" } } },
      ...(mode === "connector" ? [{ name: "codex_apps", environmentId: "remote",
        tools: { leak: { name: "fixture.remote", _meta: meta } } }] : []),
      { name: "codex_apps", ...registration, tools: {
        home: { name: "fixture.home", _meta: { ...meta, ui: { resourceUri: "ui://fixture/home" },
          "openai/ui": { entrypoints: [{ type: "global" }] } } },
        list: { name: "fixture.list", _meta: { connectorId: "fixture-app", link_id: "account-1" } },
        private: { name: "fixture.private", _meta: { ...meta, link_id: "account-2" } },
        other: { name: "fixture.other", _meta: { ...meta, connector_id: "other" } },
        model: { name: "fixture.model", _meta: { ...meta, ui: { visibility: ["model"] } } },
      } },
    ]));
    const driver = createCodexDriver({ binary: fixtureBinary });
    drivers.push(driver);
    await driver.listPlugins!();
    const detail = await driver.readPlugin!("fixture-plugin@fixture-remote", "");
    expect(detail.mcpServerStatuses).toMatchObject([{ name: "fixture-mcp", toolCount: 1 }]);
    const [entry] = await driver.listMcpAppEntrypoints!();
    expect(entry).toMatchObject({ server: "codex_apps", connectorId: "fixture-app", ...registration });
    const session = await driver.openMcpAppSession!(entry.id);
    await driver.callMcpAppSessionTool!(session.id, "list");
    for (const name of ["private", "other", "model", "remote"]) {
      await expect(driver.callMcpAppSessionTool!(session.id, name)).rejects.toThrow("not available");
    }
    await driver.closeMcpAppSession!(session.id);
    const calls = readProtocolLog(log);
    const base = { cursor: null, limit: 100, detail: "toolsAndAuthOnly" };
    const selected = { threadId: "thread-1", serverName: "codex_apps" };
    expect(calls.filter(({ method }) => method === "mcpServerStatus/list").map(call => call.params)).toEqual([
      mode === "legacy" ? base : { ...base, serverName: "fixture-mcp" },
      base,
      mode === "legacy" ? base : { ...base, ...selected,
        ...(mode === "connector" ? { connectorId: "fixture-app", ...registration } : {}) },
    ]);
    const binding = { server: "codex_apps", threadId: "thread-1", ...registration };
    expect(calls.filter(call => call.method === "mcpServer/resource/read").map(c => c.params)).toMatchObject([{
      ...binding, target: { connectorId: "fixture-app", linkId: "account-1" },
    }]);
    expect(calls.filter(call => call.method === "mcpServer/tool/call").map(c => c.params)).toMatchObject([
      { ...binding, tool: "fixture.home" }, { ...binding, tool: "fixture.list" },
    ]);
    expect(calls.filter(call => call.method === "thread/start")).toHaveLength(1);
    expect(calls.filter(call => call.method === "thread/unsubscribe")).toHaveLength(1);
    expect(calls.some(call => call.method === "turn/start")).toBe(false);
  });

  it.each([
    ["0.180.0", "0.153.0", false],
    ["0.180.0", "0.179.0", false],
    ["0.180.0", "0.180.0-alpha.1", false],
    ["0.153.0", "0.180.0", true],
  ] as const)("selects feature and config reads by the live server (CLI %s, server %s)", async (cli, version, compact) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mains-codex-discovery-"));
    tempDirs.push(dir);
    const log = path.join(dir, "protocol.jsonl");
    vi.stubEnv("MAINS_CODEX_FIXTURE_LOG", log);
    vi.stubEnv("MAINS_CODEX_FIXTURE_VERSION", cli);
    vi.stubEnv("MAINS_CODEX_FIXTURE_USER_AGENT", `codex/${version}`);
    vi.stubEnv("MAINS_CODEX_FIXTURE_MCP_SERVERS", JSON.stringify({ github: { command: "github-fixture" } }));
    const driver = createCodexDriver({ binary: fixtureBinary });
    drivers.push(driver);

    await driver.listInstalledPlugins!();
    expect((await driver.listPlugins!()).remoteSyncError).toBeNull();
    expect((await driver.getCodexMemorySettings!()).supported).toBe(true);
    expect(await driver.listMateMcpServers!()).toEqual(["github"]);
    const mate = request("discovery");
    await driver.createSession({ ...mate, mateMcpServers: ["github"] });

    const calls = readProtocolLog(log);
    expect(calls.filter(c => c.method === "experimentalFeature/list").map(c => c.params)).toEqual([
      compact ? { names: ["plugins"], compact: true } : { cursor: null, limit: 100 },
    ]);
    const base = { includeLayers: false, ...(compact && { excludeOrigins: true }) };
    expect(calls.filter(c => c.method === "config/read").map(c => c.params)).toEqual([
      base, { ...base, cwd: os.homedir() }, { ...base, cwd: mate.execution.cwd }, { ...base, cwd: os.homedir() },
    ]);
  });

  it("loads only the Mate’s assigned MCP servers on start, resume, and fork", async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "mains-codex-mate-mcp-"));
    tempDirs.push(tempDir);
    const logPath = path.join(tempDir, "protocol.jsonl");
    vi.stubEnv("MAINS_CODEX_FIXTURE_LOG", logPath);
    const github = { command: "github-fixture", startup_timeout_sec: 5 };
    vi.stubEnv("MAINS_CODEX_FIXTURE_MCP_SERVERS", JSON.stringify({
      github: { ...github, tool_timeout_sec: null }, analytics: { command: "analytics-fixture" }, disabled: { ...github, enabled: false },
    }));
    const allowed = request("github-mate");
    vi.stubEnv("MAINS_CODEX_FIXTURE_PROJECT_MCP", JSON.stringify({ cwd: allowed.execution.cwd, servers: { workspace: { command: "workspace-fixture" } } }));
    const driver = createCodexDriver({ binary: fixtureBinary, timeout: 2000 });
    drivers.push(driver);
    expect(await driver.listMateMcpServers!()).toEqual(["github", "analytics"]);
    const selected = await driver.createSession({ ...allowed, mateMcpServers: ["github"] });
    await driver.executePrompt(selected.session, selected.prompt, async () => {}, new AbortController().signal);
    await driver.cleanup?.(selected.session);
    // A resource panel can leave the native thread subscribed between turns.
    await driver.resumeSession!({ ...allowed, message: "Reload the tools", mateMcpServers: ["github"] });
    await driver.createSession({ ...request("other-mate"), mateMcpServers: [] });
    await driver.createSession(request("ordinary-chat"));
    const resumed = await driver.resumeSession!({ ...allowed, message: "Continue after revoking GitHub", mateMcpServers: [] });
    await driver.cleanup?.(resumed.session);
    await driver.forkSession!({ ...allowed, runId: "mate-fork", sourceRunId: allowed.runId, message: "Fork", mateMcpServers: [] });
    const calls = readProtocolLog(logPath);
    const threads = calls.filter(({ method }) => ["thread/start", "thread/resume", "thread/fork"].includes(String(method)));
    const scopes = threads.map(({ params }) => (params as { config: Record<string, unknown> }).config);
    const disabled = { enabled: false };
    const unassigned = { github: disabled, analytics: disabled, disabled, workspace: disabled };
    const githubOnly = { ...unassigned, github };
    expect(scopes.map(config => config.mcp_servers)).toEqual([githubOnly, githubOnly, unassigned, undefined, unassigned, unassigned]);
    expect(scopes.filter(config => config.mcp_servers).every(config => config["features.apps"] === false && config["features.plugins"] === false)).toBe(true);
    expect(calls.filter(({ method }) => method === "mcpServerStatus/list").map(({ params }) => (params as { threadId: string }).threadId))
      .toEqual(["thread-1", "thread-1", "thread-2", "thread-1", "thread-1-fork"]);
    expect(calls.some(({ method }) => method === "config/value/write")).toBe(false);
  });

  it("explains another client's writer lock without starting a turn or replacing the thread", async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "mains-codex-writer-lock-"));
    tempDirs.push(tempDir);
    const logPath = path.join(tempDir, "protocol.jsonl");
    process.env.MAINS_CODEX_FIXTURE_LOG = logPath;
    vi.stubEnv("MAINS_CODEX_FIXTURE_RPC_ERROR", JSON.stringify({ method: "thread/resume", code: -32600, message: "thread thread-1 already has an active writer" }));
    const driver = createCodexDriver({ binary: fixtureBinary, timeout: 2000 });
    drivers.push(driver);
    const created = await driver.createSession(request("writer-conflict"));
    await driver.cleanup?.(created.session);
    await expect(driver.resumeSession!({
      ...request("writer-conflict"), message: "Continue the existing task", clientUserMessageId: "same-delivery-id",
    })).rejects.toThrow("another Codex application");
    const messages = readProtocolLog(logPath);
    expect(messages.filter(message => message.method === "thread/start")).toHaveLength(1);
    expect(messages.some(message => message.method === "turn/start")).toBe(false);
  });

  it("sends named permissions without legacy sandbox overrides on create, resume, and fork", async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "mains-permission-profiles-"));
    tempDirs.push(tempDir);
    const logPath = path.join(tempDir, "protocol.jsonl");
    process.env.MAINS_CODEX_FIXTURE_LOG = logPath;
    process.env.MAINS_CODEX_FIXTURE_PROFILES = JSON.stringify([{ id: "project-edit", description: "Project only", allowed: true }]);
    process.env.MAINS_CODEX_FIXTURE_REQUIREMENTS = JSON.stringify({ allowedPermissionProfiles: { "project-edit": true } });
    const driver = createCodexDriver({ binary: fixtureBinary, timeout: 1000, sandboxMode: "danger-full-access", permissionProfile: "project-edit", approvalMode: "on-request" });
    drivers.push(driver);
    const acquired = await driver.createSession({ ...request("profile-source"), mateApprovalMode: "untrusted" });
    await driver.executePrompt(acquired.session, acquired.prompt, async () => {}, new AbortController().signal);
    const resumed = await driver.resumeSession!({ runId: "profile-source", accountId: "account-1", execution: request("profile-source").execution, message: "Continue" });
    await driver.executePrompt(resumed.session, resumed.prompt, async () => {}, new AbortController().signal);
    await driver.forkSession!({ runId: "profile-fork", sourceRunId: "profile-source", accountId: "account-1", execution: request("profile-fork").execution, message: "Fork", mateApprovalMode: "never" });
    const requests = readProtocolLog(logPath).filter((entry) => ["thread/start", "thread/resume", "thread/fork"].includes(String(entry.method)));
    expect(requests.map((entry) => entry.method)).toEqual(["thread/start", "thread/resume", "thread/fork"]);
    expect(requests.map(entry => (entry.params as Record<string, unknown>).approvalPolicy)).toEqual(["untrusted", "on-request", "never"]);
    for (const entry of requests) {
      expect(entry.params).toMatchObject({ permissions: "project-edit", config: { model_reasoning_summary: "auto" } });
      expect(entry.params).not.toHaveProperty("sandbox");
      expect((entry.params as any).config).not.toHaveProperty("sandbox_workspace_write");
    }
    expect(readProtocolLog(logPath).find((entry) => entry.method === "permissionProfile/list")?.params).toMatchObject({ cwd: request("profile-source").execution.cwd });
  });

  it("uses the current approval reviewer on start, resume and fork and clears the override on reset", async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "mains-codex-reviewer-"));
    tempDirs.push(tempDir);
    const logPath = path.join(tempDir, "protocol.jsonl");
    vi.stubEnv("MAINS_CODEX_FIXTURE_LOG", logPath);
    const config = { binary: fixtureBinary, timeout: 2000, sandboxMode: "workspace-write" } as const;
    const driver = createCodexDriver({ ...config });
    drivers.push(driver);
    const source = request("reviewer-source");
    const created = await driver.createSession(source);
    await driver.executePrompt(created.session, created.prompt, () => {}, new AbortController().signal);

    driver.updateConfig!({ ...config, approvalsReviewer: "user" });
    const resumed = await driver.resumeSession!({
      ...source, message: "Continue", configSnapshot: { sandboxMode: "danger-full-access" },
    });
    await driver.executePrompt(resumed.session, resumed.prompt, () => {}, new AbortController().signal);
    driver.updateConfig!({ ...config, approvalsReviewer: "auto_review" });
    await driver.forkSession!({ ...request("reviewer-fork"), sourceRunId: source.runId, message: "Fork" });
    driver.updateConfig!({ ...config });
    await driver.resumeSession!({ ...source, message: "Use the native default" });

    const threads = readProtocolLog(logPath).filter(({ method }) =>
      ["thread/start", "thread/resume", "thread/fork"].includes(String(method)));
    expect(threads).toMatchObject([
      { method: "thread/start", params: { sandbox: "workspace-write", approvalPolicy: "on-request" } },
      { method: "thread/resume", params: { threadId: created.sessionId, sandbox: "danger-full-access", approvalPolicy: "on-request", approvalsReviewer: "user" } },
      { method: "thread/fork", params: { threadId: created.sessionId, sandbox: "workspace-write", approvalPolicy: "on-request", approvalsReviewer: "auto_review" } },
      { method: "thread/resume", params: { threadId: created.sessionId, sandbox: "workspace-write", approvalPolicy: "on-request" } },
    ]);
    expect(threads[0].params).not.toHaveProperty("approvalsReviewer");
    expect(threads[3].params).not.toHaveProperty("approvalsReviewer");
  });

  it("checks the managed policy before applying a saved approval reviewer", async () => {
    vi.stubEnv("MAINS_CODEX_FIXTURE_REQUIREMENTS", JSON.stringify({ allowedApprovalsReviewers: ["user"] }));
    const driver = createCodexDriver({ binary: fixtureBinary, approvalsReviewer: "auto_review" });
    drivers.push(driver);
    await expect(driver.createSession(request("blocked-reviewer"))).rejects.toThrow("approval reviewer");
    driver.updateConfig!({ binary: fixtureBinary });
    await expect(driver.createSession(request("default-reviewer"))).resolves.toMatchObject({ sessionId: "thread-1" });
  });

  it("applies the current Web Search preference on start, resume, and fork", async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "mains-codex-web-search-"));
    tempDirs.push(tempDir);
    const logPath = path.join(tempDir, "protocol.jsonl");
    vi.stubEnv("MAINS_CODEX_FIXTURE_LOG", logPath);
    const config = { binary: fixtureBinary, timeout: 2000 };
    const driver = createCodexDriver({ ...config });
    drivers.push(driver);

    const source = request("web-search-source");
    const created = await driver.createSession(source);
    await driver.executePrompt(created.session, created.prompt, async () => {}, new AbortController().signal);
    driver.updateConfig!({ ...config, webSearchMode: "disabled" });
    const resumed = await driver.resumeSession!({ ...source, message: "Continue" });
    expect(resumed.sessionId).toBe(created.sessionId);

    driver.updateConfig!({ ...config, webSearchMode: "cached" });
    await driver.forkSession!({ ...request("web-search-fork"), sourceRunId: source.runId, message: "Fork" });

    const threadMethods = ["thread/start", "thread/unsubscribe", "thread/resume", "thread/fork"];
    const calls = readProtocolLog(logPath).filter((entry) => threadMethods.includes(String(entry.method)));
    expect(calls).toMatchObject([
      { method: "thread/start", params: { config: { web_search: "live" } } },
      { method: "thread/unsubscribe", params: { threadId: created.sessionId } },
      { method: "thread/resume", params: { threadId: created.sessionId, config: { web_search: "disabled" } } },
      { method: "thread/fork", params: { threadId: created.sessionId, config: { web_search: "cached" } } },
    ]);
  });

  it("blocks forbidden permissions before a native thread is created", async () => {
    process.env.MAINS_CODEX_FIXTURE_PROFILES = JSON.stringify([{ id: "forbidden", description: null, allowed: false }]);
    const driver = createCodexDriver({ binary: fixtureBinary, permissionProfile: "forbidden" });
    drivers.push(driver);
    await expect(driver.createSession(request("forbidden-profile"))).rejects.toThrow("does not allow this profile");
    await expect(driver.createSession({ ...request("missing-profile"), configSnapshot: { permissionProfile: "missing" } })).rejects.toThrow("unavailable");
  });

  it("keeps Chat read-only even with a writable default and a managed named-profile requirement", async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "mains-chat-permissions-"));
    tempDirs.push(tempDir);
    const logPath = path.join(tempDir, "protocol.jsonl");
    process.env.MAINS_CODEX_FIXTURE_LOG = logPath;
    process.env.MAINS_CODEX_FIXTURE_PROFILES = JSON.stringify([{ id: ":read-only", description: null, allowed: true }, { id: "project-edit", description: null, allowed: true }]);
    process.env.MAINS_CODEX_FIXTURE_REQUIREMENTS = JSON.stringify({ allowedPermissionProfiles: { ":read-only": true, "project-edit": true } });
    const driver = createCodexDriver({ binary: fixtureBinary, permissionProfile: "project-edit", sandboxMode: "danger-full-access" });
    drivers.push(driver);
    await driver.createSession({ ...request("readonly-profile"), mode: "chat", configSnapshot: { sandboxMode: "read-only", permissionProfile: "" } });
    expect(readProtocolLog(logPath).find((entry) => entry.method === "thread/start")?.params).toMatchObject({ permissions: ":read-only" });
  });

  it("broadcasts watched skill changes without requiring a running turn", async () => {
    vi.stubEnv("MAINS_CODEX_FIXTURE_SKILLS_CHANGED", "1");
    const send = vi.fn();
    const off = registerEventSink({ kind: "test", send });
    const driver = createCodexDriver({ binary: fixtureBinary, timeout: 2000 });
    drivers.push(driver);
    try {
      await driver.createSession(request("idle-skills"));
      await vi.waitFor(() => expect(send).toHaveBeenCalledWith(CHANNELS.providers.skillsUpdated, { providerId: "codex" }, undefined));
    } finally { off(); }
  });

  it.each([
    [{ type: "modelProviderMismatch" }, "different model provider"],
    [{ reason: "serverShuttingDown" }, "shutting down"],
  ])("persists native turn-start error details and explains %j without retrying the turn", async (data, guidance) => {
    vi.stubEnv("MAINS_CODEX_FIXTURE_RPC_ERROR", JSON.stringify({ method: "turn/start", code: -32600, message: "Native rejection", data }));
    const driver = createCodexDriver({ binary: fixtureBinary, timeout: 2000 });
    drivers.push(driver);
    const session = await driver.createSession(request("failed-start"));
    const events: Array<Record<string, unknown>> = [];
    const outcome = await driver.executePrompt(session.session, session.prompt, async (event) => { events.push(event as unknown as Record<string, unknown>); }, new AbortController().signal);
    expect(outcome).toMatchObject({ status: "failed", summary: expect.stringContaining(guidance) });
    expect(events).toContainEqual(expect.objectContaining({ type: "log", level: "error", metadata: expect.objectContaining({ code: -32600, data, rawMessage: "Native rejection" }) }));
  });

  it.each([
    ["0.153.0", false], ["0.162.1", false], ["0.166.0", false], ["0.167.0", true],
  ])("negotiates required human approval with CLI %s (enabled=%s)", async (version, enabled) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mains-codex-human-capability-"));
    tempDirs.push(dir);
    const logPath = path.join(dir, "protocol.jsonl");
    vi.stubEnv("MAINS_CODEX_FIXTURE_LOG", logPath);
    vi.stubEnv("MAINS_CODEX_FIXTURE_VERSION", version);
    const driver = createCodexDriver({ binary: fixtureBinary, timeout: 2000 });
    drivers.push(driver);
    await driver.createSession(request("human-capability"));
    const initialize = readProtocolLog(logPath).find((message) => message.method === "initialize");
    const capabilities = (initialize?.params as { capabilities: Record<string, unknown> }).capabilities;
    expect(capabilities.experimentalApi).toBe(true);
    if (enabled) expect(capabilities.requiredHumanApproval).toBe(true);
    else expect(capabilities).not.toHaveProperty("requiredHumanApproval");
  });

  it.each([
    ["0.169.0", "Codex withheld this response."],
    ["0.170.0", "Codex blocked this response."],
    ["0.171.0", "Codex blocked this response."],
  ])("streams live replies but uses Codex %s display decisions for completed messages", async (version, notice) => {
    vi.stubEnv("MAINS_CODEX_FIXTURE_VERSION", version);
    const driver = createCodexDriver({ binary: fixtureBinary, timeout: 2000 });
    drivers.push(driver);
    const acquired = await driver.createSession({ ...request("answer-display"), goal: "answer display" });
    const events: Array<Record<string, unknown>> = [];
    const outcome = await driver.executePrompt(
      acquired.session, acquired.prompt, async (event) => { events.push({ ...event }); }, new AbortController().signal,
    );
    expect(outcome.status).toBe("succeeded");
    const reports = events.filter((event) => event.type === "artifact" && event.kind === "report");
    expect(reports.map((event) => event.content)).toEqual([
      "Private test", "Private test draft", "Ordinary draft", notice, "Ordinary test answer", "Private unfinished draft",
    ]);
    const previews = reports.filter((event) => event.ephemeral);
    expect(previews).toHaveLength(4);
    expect(previews.every((event) => event.requiresCompletedItem === true)).toBe(true);
    expect(previews[0].streamId).toBe(previews[1].streamId);
    const completed = reports.filter((event) => !event.ephemeral);
    expect(completed.map((event) => [event.content, event.streamId])).toEqual([
      [notice, previews[0].streamId], ["Ordinary test answer", previews[2].streamId],
    ]);
  });

  it("routes a native human command to one-call approval and waits for the response", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mains-codex-human-command-"));
    tempDirs.push(dir);
    const logPath = path.join(dir, "protocol.jsonl");
    vi.stubEnv("MAINS_CODEX_FIXTURE_LOG", logPath);
    approvalHarness.commandAnswer = "acceptForSession";
    const driver = createCodexDriver({ binary: fixtureBinary, timeout: 2000 });
    drivers.push(driver);
    const nativeRequest = { ...request("human-command"), goal: "human command approval" };
    const acquired = await driver.createSession(nativeRequest);
    const outcome = await driver.executePrompt(acquired.session, acquired.prompt, async () => {}, new AbortController().signal);
    expect(outcome.status).toBe("succeeded");
    expect(approvalHarness.requests).toContainEqual(expect.objectContaining({
      runId: "human-command", kind: "tool_approval", toolName: "Bash", suppressAlwaysAllowRule: true,
      toolInput: expect.objectContaining({ command: "deploy production" }),
    }));
    expect(readProtocolLog(logPath)).toContainEqual(expect.objectContaining({ id: 904, result: { decision: "accept" } }));
  });

  it("defers inherited goal continuation without creating or starting a turn", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mains-codex-idle-")); tempDirs.push(dir);
    const logPath = path.join(dir, "protocol.jsonl"); vi.stubEnv("MAINS_CODEX_FIXTURE_LOG", logPath);
    vi.stubEnv("MAINS_CODEX_FIXTURE_FORK_GOAL", "1");
    const driver = createCodexDriver({ binary: fixtureBinary, timeout: 2000, goalMode: true }); drivers.push(driver);
    await driver.createSession(request("source"));
    const start = readProtocolLog(logPath).length;
    const fork = await driver.forkIdleSession!({ ...request("branch"), sourceRunId: "source", lastTurnId: "earlier" });
    expect(fork.sessionId).toBe("thread-1-fork");
    const calls = readProtocolLog(logPath).slice(start);
    expect(calls.find((call) => call.method === "thread/fork")?.params).toMatchObject({
      threadId: "thread-1", lastTurnId: "earlier", deferGoalContinuation: true, excludeTurns: true,
    });
    expect(calls.find((call) => call.method === "thread/unsubscribe")?.params).toEqual({ threadId: fork.sessionId });
    expect(calls.some((call) => ["turn/start", "thread/start", "thread/goal/set"].includes(String(call.method)))).toBe(false);
  });

  it("never retries a rejected boundary as a whole-thread fork", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mains-codex-unavailable-")); tempDirs.push(dir);
    const logPath = path.join(dir, "protocol.jsonl"); vi.stubEnv("MAINS_CODEX_FIXTURE_LOG", logPath);
    vi.stubEnv("MAINS_CODEX_FIXTURE_RPC_ERROR", JSON.stringify({ method: "thread/fork", code: -32602, message: "Invalid lastTurnId" }));
    const driver = createCodexDriver({ binary: fixtureBinary, timeout: 2000 }); drivers.push(driver);
    await driver.createSession(request("source"));
    await expect(driver.forkIdleSession!({ ...request("branch"), sourceRunId: "source", lastTurnId: "missing" }))
      .rejects.toThrow(/lastTurnId/);
    expect(readProtocolLog(logPath).filter((call) => call.method === "thread/fork")).toHaveLength(1);
  });

  it("does not replace unavailable fork context with a blank thread on the first send", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mains-codex-expired-")); tempDirs.push(dir);
    const logPath = path.join(dir, "protocol.jsonl"); vi.stubEnv("MAINS_CODEX_FIXTURE_LOG", logPath);
    vi.stubEnv("MAINS_CODEX_FIXTURE_RPC_ERROR", JSON.stringify({ method: "thread/resume", code: -32600, message: "thread not found" }));
    const driver = createCodexDriver({ binary: fixtureBinary, timeout: 2000 }); drivers.push(driver);
    vi.spyOn(runsRepo, "findRunById").mockResolvedValue({ sessionId: "forked-thread" } as never);
    await expect(driver.resumeSession!({ ...request("branch"), message: "Use my history", hasForkHistory: true }))
      .rejects.toThrow(/thread not found/);
    expect(readProtocolLog(logPath).some((call) => call.method === "thread/start" || call.method === "turn/start")).toBe(false);
  });

  it.each(["active", "paused", "blocked", "usageLimited", "budgetLimited"])("preserves a native %s goal on continuation and an inheriting fork", async (status) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mains-codex-goal-inherit-")); tempDirs.push(dir);
    const logPath = path.join(dir, "protocol.jsonl"); vi.stubEnv("MAINS_CODEX_FIXTURE_LOG", logPath);
    vi.stubEnv("MAINS_CODEX_FIXTURE_FORK_GOAL", "1");
    const driver = createCodexDriver({ binary: fixtureBinary, timeout: 2000, goalMode: true }); drivers.push(driver);
    await driver.createSession(request("goal-source"));
    await driver.setGoal!("goal-source", { status });
    await driver.resumeSession!({ ...request("goal-source"), message: "Follow-up that must not replace the goal" });
    await driver.forkSession!({ ...request("goal-fork"), sourceRunId: "goal-source", message: "Fork follow-up" });
    await expect(driver.getGoal!("goal-source")).resolves.toMatchObject({ objective: "Return structured output", status });
    await expect(driver.getGoal!("goal-fork")).resolves.toMatchObject({ threadId: "thread-1-fork", objective: "Return structured output", status });
    expect(readProtocolLog(logPath).filter((entry) => entry.method === "thread/goal/set")).toHaveLength(2);
  });
  it("renews a native completed goal as active on continuation", async () => {
    const driver = createCodexDriver({ binary: fixtureBinary, timeout: 2000, goalMode: true }); drivers.push(driver);
    await driver.createSession(request("goal-renew"));
    await driver.setGoal!("goal-renew", { status: "complete" });
    await driver.resumeSession!({ ...request("goal-renew"), message: "Next objective" });
    await expect(driver.getGoal!("goal-renew")).resolves.toMatchObject({ objective: "Next objective", status: "active" });
  });
  it("does not automatically clear a goal that is still active on the provider", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mains-codex-goal-clear-")); tempDirs.push(dir);
    const logPath = path.join(dir, "protocol.jsonl"); vi.stubEnv("MAINS_CODEX_FIXTURE_LOG", logPath);
    const driver = createCodexDriver({ binary: fixtureBinary, timeout: 2000, goalMode: true }); drivers.push(driver);
    await driver.createSession(request("run-goal-clear"));
    await expect(driver.clearGoal!("run-goal-clear", "automatic")).resolves.toBe(false);
    expect(readProtocolLog(logPath).some((entry) => entry.method === "thread/goal/clear")).toBe(false);
    await expect(driver.getGoal!("run-goal-clear")).resolves.toMatchObject({ status: "active", objective: "Return structured output" });
  });
  it("preserves an established goal when continuation goal lookup fails", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mains-codex-goal-preserve-")); tempDirs.push(dir);
    const logPath = path.join(dir, "protocol.jsonl");
    vi.stubEnv("MAINS_CODEX_FIXTURE_LOG", logPath);
    vi.stubEnv("MAINS_CODEX_FIXTURE_GOAL_GET_ERROR", "1");
    const driver = createCodexDriver({ binary: fixtureBinary, timeout: 2000, goalMode: true }); drivers.push(driver);
    await driver.createSession(request("run-goal-preserve"));
    await driver.resumeSession!({ ...request("run-goal-preserve"), message: "A small follow-up" });
    const writes = readProtocolLog(logPath).filter((entry) => entry.method === "thread/goal/set");
    expect(writes).toHaveLength(1);
    expect(writes[0].params).toEqual({ threadId: "thread-1", objective: "Return structured output", origin: "automatic" });
  });
  it("cancels startup during the CLI probe without spawning an app-server after shutdown", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mains-codex-probe-"));
    tempDirs.push(dir);
    const gate = path.join(dir, "version-ready");
    const logPath = path.join(dir, "protocol.jsonl");
    vi.stubEnv("MAINS_CODEX_FIXTURE_VERSION_GATE", gate);
    vi.stubEnv("MAINS_CODEX_FIXTURE_LOG", logPath);
    const driver = createCodexDriver({ binary: fixtureBinary, timeout: 2000 });
    drivers.push(driver);
    const opening = driver.createSession(request("startup-probe"));
    const rejected = expect(opening).rejects.toThrow(/canceled/);
    let closing: Promise<void> | undefined;
    try {
      await vi.waitFor(() => expect(fs.existsSync(`${gate}.waiting`)).toBe(true), { timeout: 2000 });
      closing = driver.shutdown?.();
    } finally {
      fs.writeFileSync(gate, "ready");
      await closing;
    }
    await rejected;
    expect(readProtocolLog(logPath)).toEqual([]);
  });

  it("cancels a pending initialize and permits a clean startup after shutdown", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mains-codex-cancel-"));
    tempDirs.push(dir);
    const logPath = path.join(dir, "protocol.jsonl");
    vi.stubEnv("MAINS_CODEX_FIXTURE_LOG", logPath);
    vi.stubEnv("MAINS_CODEX_FIXTURE_HANG_METHOD", "initialize");
    const driver = createCodexDriver({ binary: fixtureBinary, timeout: 2000 });
    drivers.push(driver);
    const opening = driver.createSession(request("startup-cancel"));
    const rejected = expect(opening).rejects.toThrow("App-server stopping");
    expect(await waitForProtocolMessage(logPath, (m) => m.method === "initialize", 2000)).toBeDefined();
    await Promise.all([driver.shutdown?.(), driver.shutdown?.()]);
    await rejected;
    expect(readProtocolLog(logPath).map((m) => m.method)).toEqual(["initialize"]);
    vi.stubEnv("MAINS_CODEX_FIXTURE_HANG_METHOD", "");
    await driver.createSession(request("startup-after-cancel"));
    expect(readProtocolLog(logPath).filter((m) => m.method === "initialize")).toHaveLength(2);
    expect(readProtocolLog(logPath).filter((m) => m.method === "initialized")).toHaveLength(1);
  });

  it("shares startup through the initialize handshake before serving concurrent callers", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mains-codex-startup-"));
    tempDirs.push(dir);
    const logPath = path.join(dir, "protocol.jsonl");
    const gate = path.join(dir, "initialize-ready");
    vi.stubEnv("MAINS_CODEX_FIXTURE_LOG", logPath);
    vi.stubEnv("MAINS_CODEX_FIXTURE_INITIALIZE_GATE", gate);
    const driver = createCodexDriver({ binary: fixtureBinary, timeout: 2000 });
    drivers.push(driver);
    const first = driver.createSession(request("startup-first"));
    const outcomes = Promise.allSettled([first]);
    expect(await waitForProtocolMessage(logPath, (m) => m.method === "initialize", 2000)).toBeDefined();
    const second = driver.createSession(request("startup-second"));
    const both = Promise.allSettled([first, second]);
    try {
      expect(await waitForProtocolMessage(logPath, (m) => m.method !== "initialize", 100)).toBeUndefined();
    } finally {
      fs.writeFileSync(gate, "ready");
      await outcomes;
      await both;
    }
    expect((await both).every((result) => result.status === "fulfilled")).toBe(true);
    expect(readProtocolLog(logPath).filter((m) => m.method === "initialize")).toHaveLength(1);
    expect(readProtocolLog(logPath).slice(0, 2).map((m) => m.method)).toEqual(["initialize", "initialized"]);
  });

  describe("input acceptance history", () => {
    function turn(id: string, clientId: string) {
      return { id, rootTurnId: null, itemsView: "full", status: "completed", error: null,
        startedAt: 1, completedAt: 2, durationMs: 1000,
        items: [{ type: "userMessage", id: `message-${id}`, clientId,
          content: [{ type: "text", text: "The same prompt", text_elements: [] }] }],
      };
    }

    function setup(pages: unknown[]) {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mains-codex-input-history-"));
      tempDirs.push(dir);
      const logPath = path.join(dir, "protocol.jsonl");
      vi.stubEnv("MAINS_CODEX_FIXTURE_LOG", logPath);
      vi.stubEnv("MAINS_CODEX_FIXTURE_HISTORY_PAGES", JSON.stringify(pages));
      const driver = createCodexDriver({ binary: fixtureBinary, timeout: 2000 });
      drivers.push(driver);
      return { driver, logPath };
    }

    function historyRequests(logPath: string) {
      return readProtocolLog(logPath).filter(({ method }) =>
        method === "thread/turns/list" || method === "thread/metadata/list" || method === "thread/items/list");
    }

    function historyViews(logPath: string) {
      return historyRequests(logPath).map(({ method, params }) =>
        method === "thread/turns/list" ? (params as { itemsView: string }).itemsView : method);
    }

    function summary(id: string, clientId: string, data: unknown[] = [], nextCursor: string | null = null) {
      return { ...turn(id, clientId), itemsView: "summary", metadata: { data, nextCursor } };
    }

    function deferredMessage(turnId: string, clientId: string) {
      const item = turn(turnId, clientId).items[0];
      return {
        turnId,
        item: {
          ...item,
          content: [...item.content, {
            type: "image", detail: null,
            imageRef: { turnId, itemId: item.id, index: 1, width: 100, height: 100, sourceKey: null },
          }],
        },
      };
    }

    function steer(turnId: string, type = "steer", contentIndex = 0) {
      return { turnId, sourceItemId: "item-1", firstSeenOrdinal: 1,
        record: { type, contentIndex, clientId: "input-1", input: { type: "text", text: "Another message", text_elements: [] } } };
    }

    it.each(["0.153.0", "0.166.0", "0.176.1", "0.177.0-alpha.1", "unknown"])("finds accepted input by identity on a later page with CLI %s", async (version) => {
      vi.stubEnv("MAINS_CODEX_FIXTURE_VERSION", version);
      const { driver, logPath } = setup([
        { cursor: null, result: { data: [turn("decoy", "another-input")], nextCursor: "empty-page" } },
        { cursor: "empty-page", result: { data: [], nextCursor: "older-page" } },
        { cursor: "older-page", result: { data: [turn("accepted-turn", "input-1")], nextCursor: null } },
      ]);
      await expect(driver.getInputStatus!("run-1", "input-1", "stored-thread"))
        .resolves.toEqual({ accepted: true, turnId: "accepted-turn" });
      expect(historyRequests(logPath).map((message) => message.params))
        .toEqual([undefined, "empty-page", "older-page"].map((cursor) => ({
          threadId: "stored-thread", limit: 50, sortDirection: "desc", itemsView: "full",
          ...(cursor ? { cursor } : {}),
        })));
      expect(readProtocolLog(logPath).some((message) => message.method === "thread/read")).toBe(false);
    });

    it.each([
      { version: "0.177.0", deferImages: false },
      { version: "0.177.1", deferImages: false },
      { version: "0.178.0-alpha.1", deferImages: false },
      { version: "0.178.0", deferImages: true },
      { version: NEWER_THAN_TESTED, deferImages: true },
    ])("confirms a queued message from summaries alone with CLI $version", async ({ version, deferImages }) => {
      vi.stubEnv("MAINS_CODEX_FIXTURE_VERSION", version);
      const accepted = summary("accepted-turn", "input-1");
      const { driver, logPath } = setup([
        { itemsView: "summary", cursor: null, result: { data: [summary("decoy", "another-input")], nextCursor: "empty" } },
        { itemsView: "summary", cursor: "empty", result: { data: [], nextCursor: "older" } },
        { itemsView: "summary", cursor: "older", result: {
          data: [deferImages ? { ...accepted, items: [deferredMessage("accepted-turn", "input-1").item] } : accepted],
          nextCursor: "unused",
        } },
      ]);
      await expect(driver.getInputStatus!("run-1", "input-1", "stored-thread"))
        .resolves.toEqual({ accepted: true, turnId: "accepted-turn" });
      expect(historyRequests(logPath).map(({ params }) => params)).toEqual([undefined, "empty", "older"].map((cursor) => ({
        threadId: "stored-thread", limit: 50, sortDirection: "desc", itemsView: "summary",
        ...(deferImages ? { deferImages: true } : {}), ...(cursor ? { cursor } : {}),
      })));
    });

    it.each(["steer", "steerInlineImage"])("confirms a %s from the matching turn's embedded metadata", async (type) => {
      vi.stubEnv("MAINS_CODEX_FIXTURE_VERSION", CODEX_APP_SERVER_PROTOCOL_VERSION);
      const { driver, logPath } = setup([{ itemsView: "summary", cursor: null, result: {
        data: [
          summary("unrelated", "input-2", [steer("other-turn", type)], "unused-metadata"),
          summary("accepted-turn", "input-3", [steer("accepted-turn", type)]),
        ],
        nextCursor: "unused-turns",
      } }]);
      await expect(driver.getInputStatus!("run-1", "input-1", "stored-thread"))
        .resolves.toEqual({ accepted: true, turnId: "accepted-turn" });
      expect(historyRequests(logPath)).toHaveLength(1);
    });

    it("follows empty metadata pages in the same turn scope and keeps cursor sets separate", async () => {
      vi.stubEnv("MAINS_CODEX_FIXTURE_VERSION", CODEX_APP_SERVER_PROTOCOL_VERSION);
      const turnId = "accepted-turn";
      const method = "thread/metadata/list";
      const { driver, logPath } = setup([
        { itemsView: "summary", cursor: null, result: { data: [], nextCursor: "cursor-1" } },
        { itemsView: "summary", cursor: "cursor-1", result: { data: [summary(turnId, "other", [], "cursor-1")], nextCursor: "unused" } },
        { method, turnId, cursor: "cursor-1", result: { data: [], nextCursor: "cursor-2", unavailableTurnIds: [] } },
        { method, turnId, cursor: "cursor-2", result: { data: [steer(turnId)], nextCursor: "unused", unavailableTurnIds: [] } },
      ]);
      await expect(driver.getInputStatus!("run-1", "input-1", "stored-thread")).resolves.toEqual({ accepted: true, turnId });
      const requests = historyRequests(logPath);
      expect(requests).toHaveLength(4);
      expect(requests.slice(2)).toMatchObject(["cursor-1", "cursor-2"].map((cursor) => ({
        method, params: { threadId: "stored-thread", turnId, cursor },
      })));
    });

    it.each([
      { probe: "0.177.1", running: "0.176.1", view: "full", deferImages: false },
      { probe: "0.178.0", running: "0.177.1", view: "summary", deferImages: false },
      { probe: "0.177.1", running: "0.178.0", view: "summary", deferImages: true },
    ])("uses the running server's version $running if it differs from $probe", async ({ probe, running, view, deferImages }) => {
      vi.stubEnv("MAINS_CODEX_FIXTURE_VERSION", probe);
      vi.stubEnv("MAINS_CODEX_FIXTURE_USER_AGENT", `mains/${running} (macOS)`);
      const { driver, logPath } = setup([{
        cursor: null, itemsView: view, result: { data: [view === "full" ? turn("t", "input-1") : summary("t", "input-1")], nextCursor: null },
      }]);
      await expect(driver.getInputStatus!("run-1", "input-1", "stored-thread")).resolves.toEqual({ accepted: true, turnId: "t" });
      expect(historyRequests(logPath).map(({ params }) => params)).toEqual([{
        threadId: "stored-thread", limit: 50, sortDirection: "desc", itemsView: view,
        ...(deferImages ? { deferImages: true } : {}),
      }]);
    });

    it.each([
      { reason: "no matching entry", data: [summary("t", "other")] },
      { reason: "unavailable metadata", data: [{ ...summary("t", "other"), metadata: null }] },
      { reason: "a live turn", data: [{ ...summary("t", "other", [steer("t")]), status: "inProgress" }] },
      { reason: "an interrupted turn", data: [{ ...summary("t", "other", [steer("t")]), status: "interrupted" }] },
      { reason: "an empty summary", data: [] },
    ])("recovers a steer from full user messages after $reason", async ({ data }) => {
      vi.stubEnv("MAINS_CODEX_FIXTURE_VERSION", "0.177.1");
      const full = turn("t", "other");
      full.items.push({ ...full.items[0], id: "second-message", clientId: "input-1" });
      const { driver, logPath } = setup([
        { itemsView: "summary", cursor: null, result: { data, nextCursor: null } },
        { itemsView: "full", cursor: null, result: { data: [full], nextCursor: "unneeded" } },
      ]);
      await expect(driver.getInputStatus!("run-1", "input-1", "stored-thread")).resolves.toEqual({ accepted: true, turnId: "t" });
      expect(historyRequests(logPath).map(({ params }) => params)).toEqual(["summary", "full"].map(itemsView => ({
        threadId: "stored-thread", limit: 50, sortDirection: "desc", itemsView,
      })));
    });

    it("checks paginated items with deferred images when a live steer is absent from its summary", async () => {
      vi.stubEnv("MAINS_CODEX_FIXTURE_VERSION", "0.178.0");
      const method = "thread/items/list";
      const { driver, logPath } = setup([
        { itemsView: "summary", cursor: null, result: {
          data: [{ ...summary("live-turn", "original-input"), status: "inProgress" }], nextCursor: null,
        } },
        { method, cursor: null, result: { data: [deferredMessage("live-turn", "original-input")], nextCursor: "older" } },
        { method, cursor: "older", result: { data: [deferredMessage("live-turn", "input-1")], nextCursor: "unused" } },
      ]);
      await expect(driver.getInputStatus!("run-1", "input-1", "stored-thread")).resolves.toEqual({
        accepted: true, turnId: "live-turn",
      });
      expect(historyRequests(logPath)).toEqual([
        expect.objectContaining({ method: "thread/turns/list", params: {
          threadId: "stored-thread", limit: 50, sortDirection: "desc", itemsView: "summary", deferImages: true,
        } }),
        ...[undefined, "older"].map(cursor => expect.objectContaining({ method, params: {
          threadId: "stored-thread", limit: 100, sortDirection: "desc", deferImages: true, ...(cursor ? { cursor } : {}),
        } })),
      ]);
    });

    it("retains full turn history on a current CLI when the store does not support item pagination", async () => {
      vi.stubEnv("MAINS_CODEX_FIXTURE_VERSION", "0.178.0");
      const { driver, logPath } = setup([
        { itemsView: "summary", cursor: null, result: { data: [], nextCursor: null } },
        { method: "thread/items/list", cursor: null, error: { code: -32601, message: "thread/items/list is not supported yet" } },
        { itemsView: "full", cursor: null, result: { data: [turn("legacy-turn", "input-1")], nextCursor: null } },
      ]);
      await expect(driver.getInputStatus!("run-1", "input-1", "stored-thread")).resolves.toEqual({
        accepted: true, turnId: "legacy-turn",
      });
      expect(historyViews(logPath)).toEqual(["summary", "thread/items/list", "full"]);
      expect(historyRequests(logPath).at(-1)?.params).toEqual({
        threadId: "stored-thread", limit: 50, sortDirection: "desc", itemsView: "full",
      });
    });

    it.each([
      { reply: { error: { code: -32603, message: "Item history unavailable" } }, message: "Item history unavailable" },
      { reply: { result: { data: [{ turnId: "t", item: { type: "userMessage" } }], nextCursor: null } }, message: "incomplete item history" },
      { reply: { result: { data: [], nextCursor: "next" } }, message: "repeated pagination cursor" },
    ])("keeps delivery unknown on item history failure: $message", async ({ reply, message }) => {
      vi.stubEnv("MAINS_CODEX_FIXTURE_VERSION", "0.178.0");
      const method = "thread/items/list";
      const { driver, logPath } = setup([
        { itemsView: "summary", cursor: null, result: { data: [], nextCursor: null } },
        { method, cursor: null, result: { data: [], nextCursor: "next" } },
        { method, cursor: "next", ...reply },
      ]);
      await expect(driver.getInputStatus!("run-1", "input-1", "stored-thread")).rejects.toThrow(message);
      expect(historyViews(logPath)).toEqual(["summary", method, method]);
    });

    it.each([
      { reason: "unsupported", reply: { error: { code: -32601, message: "Method not found" } } },
      { reason: "a repeated cursor", reply: { result: { data: [], nextCursor: "next", unavailableTurnIds: [] } } },
      { reason: "an unavailable turn", reply: { result: { data: [steer("t")], nextCursor: null, unavailableTurnIds: ["t"] } } },
      { reason: "a foreign turn", reply: { result: { data: [steer("foreign")], nextCursor: null, unavailableTurnIds: [] } } },
    ])("restarts item history when metadata reports $reason", async ({ reply }) => {
      vi.stubEnv("MAINS_CODEX_FIXTURE_VERSION", CODEX_APP_SERVER_PROTOCOL_VERSION);
      const { driver, logPath } = setup([
        { itemsView: "summary", cursor: null, result: { data: [summary("t", "other", [], "next")], nextCursor: null } },
        { method: "thread/metadata/list", turnId: "t", cursor: "next", ...reply },
        { method: "thread/items/list", cursor: null, result: { data: [], nextCursor: "next" } },
        { method: "thread/items/list", cursor: "next", result: { data: [deferredMessage("real", "input-1")], nextCursor: null } },
      ]);
      await expect(driver.getInputStatus!("run-1", "input-1", "stored-thread")).resolves.toEqual({ accepted: true, turnId: "real" });
      expect(historyViews(logPath)).toEqual(["summary", "thread/metadata/list", "thread/items/list", "thread/items/list"]);
    });

    it("rejects lookalike IDs and checks all original pages before reporting absence", async () => {
      vi.stubEnv("MAINS_CODEX_FIXTURE_VERSION", CODEX_APP_SERVER_PROTOCOL_VERSION);
      const decoy = { ...summary("t", "other", [
        steer("foreign"), steer("t", "attachment"), steer("t", "webSearch"), steer("t", "steer", 1),
      ]), clientTurnId: "input-1" };
      const { driver, logPath } = setup([
        { itemsView: "summary", cursor: null, result: { data: [decoy], nextCursor: null } },
        { method: "thread/items/list", cursor: null, result: { data: [deferredMessage("t", "other")], nextCursor: "last" } },
        { method: "thread/items/list", cursor: "last", result: { data: [], nextCursor: null } },
      ]);
      await expect(driver.getInputStatus!("run-1", "input-1", "stored-thread")).resolves.toEqual({ accepted: false });
      expect(historyViews(logPath)).toEqual(["summary", "thread/items/list", "thread/items/list"]);
      expect(readProtocolLog(logPath).map(({ method }) => method)).toEqual([
        "initialize", "initialized", "thread/turns/list", "thread/items/list", "thread/items/list",
      ]);
    });

    it("keeps delivery unknown if full history fails after a summary cursor loop", async () => {
      vi.stubEnv("MAINS_CODEX_FIXTURE_VERSION", "0.177.1");
      const { driver, logPath } = setup([
        { itemsView: "summary", cursor: null, result: { data: [], nextCursor: "loop" } },
        { itemsView: "summary", cursor: "loop", result: { data: [], nextCursor: "loop" } },
        { itemsView: "full", cursor: null, error: { code: -32603, message: "Full history unavailable" } },
      ]);
      await expect(driver.getInputStatus!("run-1", "input-1", "stored-thread")).rejects.toThrow("Full history unavailable");
      expect(historyViews(logPath)).toEqual(["summary", "summary", "full"]);
    });

    it.each([
      { data: [summary("partial", "other")], nextCursor: null },
      { data: [], nextCursor: "" },
      { data: [] },
    ])("never treats partial full history as proof of absence (%#)", async (result) => {
      vi.stubEnv("MAINS_CODEX_FIXTURE_VERSION", "0.177.1");
      const { driver, logPath } = setup([
        { itemsView: "summary", cursor: null, error: { code: -32602, message: "Unsupported view" } },
        { itemsView: "full", cursor: null, result },
      ]);
      await expect(driver.getInputStatus!("run-1", "input-1", "stored-thread")).rejects.toThrow(/incomplete|invalid pagination/);
      expect(historyViews(logPath)).toEqual(["summary", "full"]);
    });

    it("reports unaccepted input only after the last history page", async () => {
      const { driver, logPath } = setup([
        { cursor: null, result: { data: [turn("decoy", "another-input")], nextCursor: "last-page" } },
        { cursor: "last-page", result: { data: [], nextCursor: null } },
      ]);
      await expect(driver.getInputStatus!("run-1", "input-1", "stored-thread")).resolves.toEqual({ accepted: false });
      expect(readProtocolLog(logPath).filter((message) => message.method === "thread/turns/list")).toHaveLength(2);
    });

    it("uses the user message ID even when a different turn has that clientTurnId", async () => {
      vi.stubEnv("MAINS_CODEX_FIXTURE_VERSION", CODEX_APP_SERVER_PROTOCOL_VERSION);
      const { driver } = setup([{
        cursor: null,
        result: {
          data: [
            { ...summary("decoy", "other-input"), clientTurnId: "input-1" },
            { ...summary("accepted-turn", "input-1"), clientTurnId: null },
          ],
          nextCursor: null,
          backwardsCursor: null,
        },
      }]);
      await expect(driver.getInputStatus!("run-1", "input-1", "stored-thread"))
        .resolves.toEqual({ accepted: true, turnId: "accepted-turn" });
    });

    it("stops reading as soon as acceptance is confirmed", async () => {
      const { driver, logPath } = setup([
        { cursor: null, result: { data: [turn("accepted-turn", "input-1")], nextCursor: "unneeded-page" } },
        { cursor: "unneeded-page", error: { code: -32603, message: "History unavailable" } },
      ]);
      await expect(driver.getInputStatus!("run-1", "input-1", "stored-thread"))
        .resolves.toEqual({ accepted: true, turnId: "accepted-turn" });
      expect(readProtocolLog(logPath).filter((message) => message.method === "thread/turns/list")).toHaveLength(1);
    });

    it.each(["error", "repeated cursor"])("keeps acceptance unknown on a later history page's %s", async (failure) => {
      const { driver } = setup([
        { cursor: null, result: { data: [], nextCursor: "next-page" } },
        failure === "error"
          ? { cursor: "next-page", error: { code: -32603, message: "History unavailable" } }
          : { cursor: "next-page", result: { data: [], nextCursor: "next-page" } },
      ]);
      await expect(driver.getInputStatus!("run-1", "input-1", "stored-thread"))
        .rejects.toThrow(failure === "error" ? "History unavailable" : "repeated pagination cursor");
    });
  });

  it("distinguishes explicit goal controls from automatic goal lifecycle mutations", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mains-codex-goal-origin-"));
    tempDirs.push(dir);
    const logPath = path.join(dir, "protocol.jsonl");
    process.env.MAINS_CODEX_FIXTURE_LOG = logPath;
    const driver = createCodexDriver({ binary: fixtureBinary, timeout: 2000, goalMode: true });
    drivers.push(driver);
    await driver.createSession(request("run-goal-origin"));
    await expect(driver.setGoal?.("run-goal-origin", { objective: "Updated objective" })).resolves.toMatchObject({ objective: "Updated objective" });
    await expect(driver.setGoal?.("run-goal-origin", { status: "paused" })).resolves.toMatchObject({ status: "paused" });
    await expect(driver.setGoal?.("run-goal-origin", { status: "active" })).resolves.toMatchObject({ status: "active" });
    await expect(driver.clearGoal?.("run-goal-origin")).resolves.toBe(true);
    await driver.setGoal?.("run-goal-origin", { objective: "Next objective" });
    await driver.setGoal?.("run-goal-origin", { status: "complete" });
    await expect(driver.clearGoal?.("run-goal-origin", "automatic")).resolves.toBe(true);
    const mutations = readProtocolLog(logPath).filter((entry) => entry.method === "thread/goal/set" || entry.method === "thread/goal/clear");
    expect(mutations.map((entry) => entry.params)).toEqual([
      { threadId: "thread-1", objective: "Return structured output", origin: "automatic" },
      { threadId: "thread-1", objective: "Updated objective", origin: "user" },
      { threadId: "thread-1", status: "paused", origin: "user" },
      { threadId: "thread-1", status: "active", origin: "user" },
      { threadId: "thread-1", origin: "user" },
      { threadId: "thread-1", objective: "Next objective", origin: "user" },
      { threadId: "thread-1", status: "complete", origin: "user" },
      { threadId: "thread-1", origin: "automatic" },
    ]);
  });

  it.each([
    { label: "current success", legacy: false, error: undefined },
    { label: "current failure", legacy: false, error: "Login canceled" },
    { label: "legacy success", legacy: true, error: undefined },
  ])("forwards native OAuth identity and completion outcome ($label)", async ({ legacy, error }) => {
    if (error) process.env.MAINS_CODEX_FIXTURE_OAUTH_ERROR = error;
    if (legacy) process.env.MAINS_CODEX_FIXTURE_LEGACY_OAUTH = "1";
    const updates: ProviderConnectorsUpdatedEvent[] = [];
    const off = registerEventSink({ kind: "oauth-test", send(channel, payload) {
      if (channel === CHANNELS.providers.connectorsUpdated) updates.push(payload as ProviderConnectorsUpdatedEvent);
    } });
    try {
      const driver = createCodexDriver({ binary: fixtureBinary, timeout: 2000 });
      drivers.push(driver);
      const result = await driver.startConnectorOAuth?.("gmail");
      expect(result).toEqual({ authorizationUrl: "https://example.com/oauth/gmail", ...(!legacy ? { loginId: "fixture-login-1" } : {}) });
      await vi.waitFor(() => expect(updates).toContainEqual({
        providerId: "codex",
        oauthLogin: { serverName: "gmail", ...(result?.loginId ? { loginId: result.loginId } : {}), success: !error, ...(error ? { error } : {}) },
      }));
    } finally {
      off();
    }
  });

  it.each(["work", "chat"] as const)("uses %s tool availability on start, resume, and fork", async (mode) => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "mains-codex-atlas-tools-"));
    tempDirs.push(tempDir);
    const logPath = path.join(tempDir, "protocol.jsonl");
    process.env.MAINS_CODEX_FIXTURE_LOG = logPath;
    const dispatch = vi.spyOn(mainsTools, "dispatchMainsTool").mockResolvedValue({
      content: [{ type: "text", text: JSON.stringify({ item: { id: "page-1", version: 4 } }) }],
    });
    const driver = createCodexDriver({ binary: fixtureBinary, timeout: 2000 });
    drivers.push(driver);
    const runId = `atlas-tools-${mode}`;
    const base = request(runId);
    const message = "dynamic tool AtlasUpdatePage";
    const execute = async (acquired: Awaited<ReturnType<typeof driver.createSession>>, expectedRunId: string) => {
      const outcome = await driver.executePrompt(
        acquired.session, acquired.prompt, async () => undefined, new AbortController().signal,
      );
      expect(outcome.status).toBe("succeeded");
      const reply = readProtocolLog(logPath).filter((entry) =>
        typeof entry.id === "number" && entry.id >= 1000 && !entry.method,
      ).at(-1);
      if (mode === "work") {
        expect(reply?.result).toMatchObject({
          success: true,
          contentItems: [{ type: "inputText", text: JSON.stringify({ item: { id: "page-1", version: 4 } }) }],
        });
        expect(dispatch).toHaveBeenLastCalledWith("AtlasUpdatePage", {
          pageId: "page-1", expectedVersion: 3, markdown: "Updated page",
        }, { workspaceId: base.execution.workspaceId, rootPath: base.execution.cwd, runId: expectedRunId });
      } else {
        expect(reply?.result).toMatchObject({
          success: false,
          contentItems: [{ type: "inputText", text: "Unknown dynamic tool: AtlasUpdatePage" }],
        });
        expect(dispatch).not.toHaveBeenCalled();
      }
    };

    await execute(await driver.createSession({ ...base, mode, goal: message }), runId);
    await execute(await driver.resumeSession!({ ...base, mode, message }), runId);
    await execute(await driver.forkSession!({ ...base, runId: `${runId}-fork`, sourceRunId: runId, mode, message }), `${runId}-fork`);
    expect(dispatch).toHaveBeenCalledTimes(mode === "work" ? 3 : 0);
  });

  it.each((["work", "developer"] as const).flatMap(mode => ["ReportAssistantTask", "CreateAssistantRoutine"].map(tool => ({ mode, tool }))))("routes $mode assistant $tool through start, resume and fork", async ({ mode, tool }) => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "mains-codex-assistant-tools-"));
    tempDirs.push(tempDir);
    const logPath = path.join(tempDir, "protocol.jsonl");
    process.env.MAINS_CODEX_FIXTURE_LOG = logPath;
    const dispatch = vi.spyOn(mainsTools, "dispatchMainsTool").mockResolvedValue({ content: [{ type: "text", text: "assistant-result" }] });
    const driver = createCodexDriver({ binary: fixtureBinary, timeout: 2000 });
    drivers.push(driver);
    const base = { ...request("assistant-tools"), mode, configSnapshot: { assistantId: "assistant-1" } };
    const execute = async (acquired: Awaited<ReturnType<typeof driver.createSession>>, tool: string, runId: string) => {
      const outcome = await driver.executePrompt(acquired.session, acquired.prompt, async () => undefined, new AbortController().signal);
      expect(outcome.status).toBe("succeeded");
      const reply = readProtocolLog(logPath).filter(entry => typeof entry.id === "number" && entry.id >= 1000 && !entry.method).at(-1);
      expect(reply?.error).toBeUndefined();
      expect(reply?.result).toEqual({ success: true, contentItems: [{ type: "inputText", text: "assistant-result" }] });
      expect(dispatch).toHaveBeenLastCalledWith(tool, expect.any(Object), { workspaceId: base.execution.workspaceId, rootPath: base.execution.cwd, runId });
    };
    await execute(await driver.createSession({ ...base, goal: `dynamic tool ${tool}` }), tool, base.runId);
    await execute(await driver.resumeSession!({ ...base, message: `dynamic tool ${tool}` }), tool, base.runId);
    await execute(await driver.forkSession!({ ...base, runId: "assistant-tools-fork", sourceRunId: base.runId, message: `dynamic tool ${tool}` }), tool, "assistant-tools-fork");
    const started = readProtocolLog(logPath).find(entry => entry.method === "thread/start");
    expect(started?.params).toMatchObject({ dynamicTools: expect.arrayContaining([
      expect.objectContaining({ name: "ListAssistants" }), expect.objectContaining({ name: "ListAssistantTasks" }), expect.objectContaining({ name: "RecallAssistantMemory" }),
      expect.objectContaining({ name: "ReportAssistantTask" }),
      expect.objectContaining({ name: "CreateAssistantRoutine" }), expect.objectContaining({ name: "ListAssistantRoutines" }),
    ]) });
    expect(dispatch).toHaveBeenCalledTimes(3);
  });

  it("starts fresh voice on an empty thread without a synthetic text turn or goal", async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "mains-codex-fresh-voice-"));
    tempDirs.push(tempDir);
    const logPath = path.join(tempDir, "protocol.jsonl");
    process.env.MAINS_CODEX_FIXTURE_LOG = logPath;
    const driver = createCodexDriver({ binary: fixtureBinary, timeout: 2000 });
    drivers.push(driver);
    const base = request("fresh-voice-run");
    vi.spyOn(runsRepo, "findRunById").mockResolvedValue(null);
    vi.spyOn(runsRepo, "findToolCallsByRun").mockResolvedValue([]);
    const persist = vi.spyOn(runsRepo, "updateRun").mockResolvedValue(null);
    const onCompleted = vi.fn().mockResolvedValue(undefined);
    const events: Array<Record<string, unknown>> = [];
    await driver.startRealtime!({
      runId: base.runId, accountId: base.accountId, execution: base.execution,
      connectionId: "fresh-voice-attempt", sdp: "fixture-offer", model: "selected-model", mode: "developer",
      configSnapshot: { sandboxMode: "read-only", modelReasoningEffort: "ultra", serviceTier: "fast" },
      extraInstructions: "Use the selected workspace.",
    }, (event) => { events.push(event as unknown as Record<string, unknown>); }, {
      onTurnStarted: vi.fn().mockResolvedValue(undefined), onCompleted, onEvent: vi.fn().mockResolvedValue(undefined),
    });
    await vi.waitFor(() => expect(onCompleted).toHaveBeenCalledOnce());
    const log = readProtocolLog(logPath);
    const starts = log.filter((message) => message.method === "thread/start");
    expect(starts).toHaveLength(1);
    expect(persist).toHaveBeenCalledWith(base.runId, { sessionId: expect.any(String) });
    expect(starts[0].params).toMatchObject({
      cwd: base.execution.cwd, model: "selected-model", sandbox: "read-only",
      developerInstructions: "Use the selected workspace.",
      config: { model_reasoning_effort: "ultra", service_tier: "fast" },
    });
    expect(log.filter((message) => message.method === "thread/resume" || message.method === "turn/start" || String(message.method).startsWith("thread/goal/"))).toHaveLength(0);
    expect(events).toContainEqual(expect.objectContaining({ type: "transcript", role: "user", text: "Calculate this", final: true }));
    await driver.stopRealtime!(base.runId, "fresh-voice-attempt");
    expect(events).toContainEqual(expect.objectContaining({ type: "closed", reason: "ended" }));
  });

  it.each([false, true])("resumes native voice and routes server-owned work without an extra turn/start (legacy lineage=%s)", async (legacyLineage) => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "mains-codex-voice-"));
    tempDirs.push(tempDir);
    const logPath = path.join(tempDir, "protocol.jsonl");
    process.env.MAINS_CODEX_FIXTURE_LOG = logPath;
    if (legacyLineage) process.env.MAINS_CODEX_FIXTURE_LEGACY_TURN_LINEAGE = "1";
    const config = { binary: fixtureBinary, sandboxMode: "danger-full-access" as const, timeout: 2000, realtimeVoice: "cove" };
    const driver = createCodexDriver(config);
    drivers.push(driver);
    const base = request("voice-run");
    const acquired = await driver.createSession(base);
    await driver.cleanup?.(acquired.session);
    const goalsBefore = readProtocolLog(logPath).filter((message) => String(message.method).startsWith("thread/goal/"));
    const events: Array<Record<string, unknown>> = [];
    const onTurnStarted = vi.fn().mockResolvedValue(undefined);
    const onCompleted = vi.fn().mockResolvedValue(undefined);
    const voiceTools = { start: vi.fn(), list: vi.fn(), read: vi.fn(), wait: vi.fn(), send: vi.fn(), cancel: vi.fn(), end: vi.fn() };
    // Settings refreshes the existing driver without replacing its live server.
    driver.updateConfig?.({ ...config, realtimeVoice: "maple" });
    await driver.startRealtime!({
      runId: base.runId, accountId: base.accountId, execution: base.execution,
      connectionId: "voice-attempt", sdp: "fixture-offer", model: "native-work-model",
      configSnapshot: { sandboxMode: "read-only", modelReasoningEffort: "ultra", serviceTier: "fast" },
      extraInstructions: "Stay within this conversation's permissions.",
      voiceTools, voiceInstructions: "Delegate lengthy work to separate chats with mains_voice tools.",
      voiceInitialInstructions: "You are Kitchen Mate. Use metric measurements.",
    }, (event) => { events.push(event as unknown as Record<string, unknown>); }, {
      onTurnStarted, onCompleted,
      onEvent: async (event) => { events.push(event as unknown as Record<string, unknown>); },
    });
    await vi.waitFor(() => expect(onCompleted).toHaveBeenCalledOnce());
    if (legacyLineage) expect(onTurnStarted).toHaveBeenCalledExactlyOnceWith(`voice-turn-${acquired.sessionId}`, "Calculate this", "native-work-model");
    else expect(onTurnStarted).toHaveBeenCalledExactlyOnceWith(`voice-turn-${acquired.sessionId}`, "Calculate this", "native-work-model",
      { rootTurnId: `voice-root-${acquired.sessionId}` });
    expect(onCompleted).toHaveBeenCalledWith(expect.objectContaining({ status: "succeeded" }));
    expect(events).toContainEqual(expect.objectContaining({ type: "sdp", sdp: "fixture-answer", connectionId: "voice-attempt" }));
    expect(events).toContainEqual(expect.objectContaining({ type: "transcript", text: "Calculate this", final: true }));
    const log = readProtocolLog(logPath);
    expect(log.find((message) => message.method === "thread/resume")?.params).toMatchObject({
      threadId: acquired.sessionId, model: "native-work-model", sandbox: "read-only",
      developerInstructions: "Stay within this conversation's permissions.",
      config: { model_reasoning_effort: "ultra", service_tier: "fast", "mcp_servers.mains_voice": {
        command: expect.any(String), args: [expect.any(String)],
        env: { MAINS_IPC_SOCKET: expect.any(String) }, enabled: true,
        default_tools_approval_mode: "approve",
      } },
    });
    expect(log.find((message) => message.method === "thread/realtime/start")?.params).toMatchObject({
      voice: "maple",
      realtimeStartInstructions: "Delegate lengthy work to separate chats with mains_voice tools.",
      initialItems: [{ role: "developer" }, { role: "developer", text: "You are Kitchen Mate. Use metric measurements." }],
    });
    const bridgeScript = (log.find((message) => message.method === "thread/resume")!.params as any).config["mcp_servers.mains_voice"].args[0];
    expect(fs.existsSync(bridgeScript)).toBe(true);
    expect(log.filter((message) => message.method === "turn/start")).toHaveLength(0);
    expect(log.filter((message) => String(message.method).startsWith("thread/goal/"))).toEqual(goalsBefore);
    await driver.stopRealtime!(base.runId, "old-attempt");
    expect(readProtocolLog(logPath).filter((message) => message.method === "thread/realtime/stop")).toHaveLength(0);
    await driver.stopRealtime!(base.runId, "voice-attempt");
    expect(fs.existsSync(bridgeScript)).toBe(false);
    expect(events).toContainEqual(expect.objectContaining({ type: "closed", reason: "ended" }));
  });

  it.each(["0.174.0", "0.175.0", "0.176.0-alpha.1", "0.176.0", CODEX_APP_SERVER_PROTOCOL_VERSION])("uses the Codex %s account voice without a per-call override", async (version) => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "mains-codex-account-voice-"));
    tempDirs.push(tempDir);
    const logPath = path.join(tempDir, "protocol.jsonl");
    vi.stubEnv("MAINS_CODEX_FIXTURE_LOG", logPath);
    vi.stubEnv("MAINS_CODEX_FIXTURE_VERSION", version);
    vi.stubEnv("MAINS_CODEX_FIXTURE_ACCOUNT_VOICE", "rio");

    const driver = createCodexDriver({ binary: fixtureBinary, realtimeVoice: "cove" });
    drivers.push(driver);
    await expect(driver.listRealtimeVoices!()).resolves.toEqual({
      voices: ["rio", "maple"], defaultVoice: "rio",
      accountPreference: { selectedVoice: "rio", voiceNames: { rio: "Rio", maple: "Maple" } },
    });
    expect(readProtocolLog(logPath).map(({ method }) => method)).not.toContain("account/voiceSettings/write");
    await expect(driver.selectRealtimeVoice!("maple")).resolves.toBe("account");
    const preferenceRequests = readProtocolLog(logPath).filter(({ method }) => String(method).startsWith("account/voiceSettings/"));
    expect(preferenceRequests.map(({ method }) => method)).toEqual([
      "account/voiceSettings/read", "account/voiceSettings/read",
      "account/voiceSettings/write", "account/voiceSettings/read",
    ]);
    expect(preferenceRequests[2].params).toEqual({ voice: "maple" });
    const supportsPreviews = version === "0.176.0" || version === CODEX_APP_SERVER_PROTOCOL_VERSION;
    for (const read of preferenceRequests.filter(({ method }) => method === "account/voiceSettings/read")) {
      if (supportsPreviews) expect(read.params).toEqual({ spokenLanguage: "en" });
      else expect(read).not.toHaveProperty("params");
    }

    const base = request("account-voice-run");
    const acquired = await driver.createSession(base);
    await driver.cleanup?.(acquired.session);
    await driver.startRealtime!({
      runId: base.runId, accountId: base.accountId, execution: base.execution,
      connectionId: "account-voice-attempt", sdp: "fixture-offer",
    }, vi.fn(), { onTurnStarted: async () => {}, onEvent: vi.fn(), onCompleted: async () => {} });
    const started = readProtocolLog(logPath).find(({ method }) => method === "thread/realtime/start");
    expect(started?.params).toMatchObject({ version: "v3", transport: { type: "webrtc" } });
    expect(started?.params).not.toHaveProperty("voice");
    await driver.stopRealtime!(base.runId, "account-voice-attempt");
  });

  it("reads English preview metadata for every advertised account voice in a single read", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mains-voice-previews-"));
    tempDirs.push(dir);
    const log = path.join(dir, "protocol.jsonl");
    vi.stubEnv("MAINS_CODEX_FIXTURE_LOG", log);
    vi.stubEnv("MAINS_CODEX_FIXTURE_VERSION", "0.175.0");
    vi.stubEnv("MAINS_CODEX_FIXTURE_USER_AGENT", "codex/0.177.1");
    vi.stubEnv("MAINS_CODEX_FIXTURE_ACCOUNT_VOICE", "fathom");
    const ids = ["fathom", "vale", "maple", "cove", "glimmer", "bubbie", "orbit", "ember", "juniper", "breeze",
      "aube", "rivage", "sonna", "miko", "neer", "leher", "himari", "rindo", "haetsal", "hanul", "viola",
      "rio", "tonada", "faro", "arrullo", "tinta"];
    const voices = ids.map((voice) => ({
      voice, name: voice === "fathom" ? "Arbor" : voice,
      accent: voice === "aube" ? "French" : null, description: voice === "fathom" ? "Easygoing" : null,
      previewUrl: `https://persistent.oaistatic.com/voice/previews/${voice}.en.12345678.m4a`,
    }));
    vi.stubEnv("MAINS_CODEX_FIXTURE_ACCOUNT_VOICES", JSON.stringify(voices));
    const driver = createCodexDriver({ binary: fixtureBinary });
    drivers.push(driver);
    const catalog = await driver.listRealtimeVoices!();
    expect(catalog.voices).toEqual(ids);
    expect(catalog.accountPreference?.voiceNames.fathom).toBe("Arbor");
    const details = catalog.accountPreference?.voiceDetails;
    expect(details?.fathom.description).toBe("Easygoing");
    expect(details?.aube.accent).toBe("French");
    expect(ids.map((id) => details?.[id].previewUrl)).toEqual(voices.map((v) => v.previewUrl));
    const reads = readProtocolLog(log).filter(({ method }) => String(method).startsWith("account/voiceSettings/"));
    expect(reads).toEqual([expect.objectContaining({ method: "account/voiceSettings/read", params: { spokenLanguage: "en" } })]);
  });

  it("remembers a legacy voice read after a language rejection and drops unsafe or non-English previews", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mains-voice-legacy-"));
    tempDirs.push(dir);
    const log = path.join(dir, "protocol.jsonl");
    vi.stubEnv("MAINS_CODEX_FIXTURE_LOG", log);
    vi.stubEnv("MAINS_CODEX_FIXTURE_VERSION", "0.177.1");
    vi.stubEnv("MAINS_CODEX_FIXTURE_REJECT_VOICE_LANGUAGE", "1");
    vi.stubEnv("MAINS_CODEX_FIXTURE_ACCOUNT_VOICE", "cove");
    vi.stubEnv("MAINS_CODEX_FIXTURE_ACCOUNT_VOICES", JSON.stringify([
      { voice: "cove", name: "Cove", previewUrl: "https://persistent.oaistatic.com/voice/previews/cove.tr.test.m4a" },
      { voice: "new", name: "Future", previewUrl: "https://example.org/voice/previews/new.en.test.m4a" },
      { voice: "unknown", name: "Unknown", previewUrl: null },
    ]));
    const driver = createCodexDriver({ binary: fixtureBinary });
    drivers.push(driver);
    for (let attempt = 0; attempt < 2; attempt++) {
      const catalog = await driver.listRealtimeVoices!();
      expect(catalog.voices).toEqual(["cove", "new", "unknown"]);
      expect(catalog.accountPreference?.voiceDetails).toBeUndefined();
    }
    const reads = readProtocolLog(log).filter(({ method }) => method === "account/voiceSettings/read");
    expect(reads.map(({ params }) => params)).toEqual([{ spokenLanguage: "en" }, undefined, undefined]);
  });

  it.each([
    { version: "0.173.0", readError: null },
    { version: "0.174.0-alpha.1", readError: "Invalid request: unknown variant `account/voiceSettings/read`" },
  ])("keeps local voice selection on $version when the account RPC is unavailable", async ({ version, readError }) => {
    vi.stubEnv("MAINS_CODEX_FIXTURE_VERSION", version);
    if (readError) vi.stubEnv("MAINS_CODEX_FIXTURE_RPC_ERROR", JSON.stringify({
      method: "account/voiceSettings/read", code: -32600, message: readError,
    }));
    const driver = createCodexDriver({ binary: fixtureBinary });
    drivers.push(driver);

    await expect(driver.listRealtimeVoices!()).resolves.toMatchObject({ defaultVoice: "cove" });
    await expect(driver.selectRealtimeVoice!("maple")).resolves.toBe("local");
  });

  it("requires ChatGPT sign-in for an account voice instead of accepting a local selection", async () => {
    vi.stubEnv("MAINS_CODEX_FIXTURE_VERSION", "0.174.0");
    vi.stubEnv("MAINS_CODEX_FIXTURE_RPC_ERROR", JSON.stringify({
      method: "account/voiceSettings/read", code: -32600, message: "ChatGPT authentication required for voice settings",
    }));
    const driver = createCodexDriver({ binary: fixtureBinary });
    drivers.push(driver);
    await expect(driver.selectRealtimeVoice!("maple")).rejects.toThrow("Sign in to Codex with your ChatGPT account");
  });

  it("reports an unavailable account voice RPC on released builds where the local override was removed", async () => {
    vi.stubEnv("MAINS_CODEX_FIXTURE_VERSION", "0.174.0");
    const driver = createCodexDriver({ binary: fixtureBinary });
    drivers.push(driver);
    await expect(driver.selectRealtimeVoice!("maple")).rejects.toThrow("This Codex build cannot load ChatGPT voice settings.");
  });

  it("steers the parent with typed input and projects a single prompt before a delayed ACK/completion", async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "mains-codex-steer-"));
    tempDirs.push(tempDir);
    const logPath = path.join(tempDir, "protocol.jsonl");
    process.env.MAINS_CODEX_FIXTURE_LOG = logPath;
    const driver = createCodexDriver({ binary: fixtureBinary, timeout: 2000 });
    drivers.push(driver);
    const acquired = await driver.createSession({ ...request("steer-run"), goal: "timeout turn" });
    const events: Array<Record<string, unknown>> = [];
    const execution = driver.executePrompt(acquired.session, acquired.prompt, async (event) => { events.push(event as unknown as Record<string, unknown>); }, new AbortController().signal);
    await waitForDriverEvent(events, (event) => event.type === "context_usage", "live parent turn");
    const asyncQuestionReply = { artifactId: 12, answers: ["Staging"] };
    const result = await driver.steerRun!({ runId: "steer-run", clientUserMessageId: "input-1", message: "change direction",
      asyncQuestionReply, skills: [{ name: "skill", path: "/tmp/skill/SKILL.md" }] });
    expect(await execution).toMatchObject({ status: "succeeded" });
    const requests = readProtocolLog(logPath);
    const steer = requests.find((message) => message.method === "turn/steer");
    expect(steer?.params).toMatchObject({ threadId: acquired.sessionId, expectedTurnId: `turn-${acquired.sessionId}`, clientUserMessageId: "input-1",
      input: [{ type: "text", text: "change direction", text_elements: [] }, { type: "skill", name: "skill", path: "/tmp/skill/SKILL.md" }] });
    expect(result.turnId).toBe(`turn-${acquired.sessionId}`);
    expect(requests.filter((message) => message.method === "turn/start")).toHaveLength(1);
    expect(events.filter((event) => event.type === "artifact" && event.kind === "user-prompt")).toHaveLength(1);
    expect(events.find((event) => event.type === "artifact" && event.kind === "user-prompt")?.metadata)
      .toMatchObject({ asyncQuestionReply });
  });

  // First test in the file pays the cold start (fixture process spawn + first
  // handshake), which can exceed the default 5s when the full suite saturates
  // the CPU — it passes alone. Explicit timeout like the app-server exit test.
  it("identifies the real Mains version during initialization", async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "mains-codex-driver-"));
    tempDirs.push(tempDir);
    const logPath = path.join(tempDir, "protocol.jsonl");
    process.env.MAINS_CODEX_FIXTURE_LOG = logPath;

    const driver = createCodexDriver({
      binary: fixtureBinary,
      timeout: 2000,
    });
    drivers.push(driver);

    await driver.createSession(request("run-client-version"));

    const initialize = readProtocolLog(logPath).find(
      (message) => message.method === "initialize",
    );
    expect(initialize?.params).toMatchObject({
      clientInfo: {
        name: "mains",
        title: "Mains Desktop",
        version: "0.4.2",
      },
      capabilities: { mcpServerOpenaiFormElicitation: true, extensions: { "openai/form": {} } },
    });
  }, 15_000);

  it("sends selected plugins as structured app-server mentions", async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "mains-codex-driver-"));
    tempDirs.push(tempDir);
    const logPath = path.join(tempDir, "protocol.jsonl");
    process.env.MAINS_CODEX_FIXTURE_LOG = logPath;

    const driver = createCodexDriver({
      binary: fixtureBinary,
      timeout: 2000,
    });
    drivers.push(driver);

    const acquired = await driver.createSession({
      ...request("run-plugin-mention"),
      goal: "$app-694546cd042881919bb746a8dc300f38 Find the cheapest flight",
      skills: [{
        name: "app-694546cd042881919bb746a8dc300f38",
        displayName: "Skyscanner",
        scope: "plugin",
        mentionPath:
          "plugin://app-694546cd042881919bb746a8dc300f38@openai-curated-remote",
      }, {
        name: "flight-helper",
        path: "/tmp/flight-helper/SKILL.md",
      }],
    });
    await driver.executePrompt(
      acquired.session,
      acquired.prompt,
      async () => undefined,
      new AbortController().signal,
    );

    const turnStart = readProtocolLog(logPath).find(
      (message) => message.method === "turn/start",
    );
    expect(turnStart?.params).toMatchObject({
      input: [
        {
          type: "text",
          text: "$app-694546cd042881919bb746a8dc300f38 Find the cheapest flight",
          text_elements: [],
        },
        {
          type: "mention",
          name: "Skyscanner",
          path: "plugin://app-694546cd042881919bb746a8dc300f38@openai-curated-remote",
        },
        {
          type: "skill",
          name: "flight-helper",
          path: "/tmp/flight-helper/SKILL.md",
        },
      ],
    });
  });

  it("includes attached documents alongside images in the Codex turn", async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "mains-codex-driver-"));
    tempDirs.push(tempDir);
    const logPath = path.join(tempDir, "protocol.jsonl");
    process.env.MAINS_CODEX_FIXTURE_LOG = logPath;
    const runId = "run-file-attachments";
    const uploadDir = path.join(tempDir, "attachments");
    fs.mkdirSync(uploadDir);
    fs.writeFileSync(path.join(uploadDir, "spec.pdf"), "%PDF-1.4\nfixture");
    fs.writeFileSync(path.join(uploadDir, "notes.txt"), "Important note");
    fs.writeFileSync(path.join(uploadDir, "screen.png"), "fixture-image");

    const driver = createCodexDriver({
      binary: fixtureBinary,
      timeout: 2000,
    });
    drivers.push(driver);

    const acquired = await driver.createSession({
      ...request(runId),
      goal: "Read the attached files",
      attachments: [
        {
          name: "spec.pdf",
          type: "document",
          mimeType: "application/pdf",
          attachmentId: "spec.pdf-id",
          sourcePath: path.join(uploadDir, "spec.pdf"),
          byteSize: fs.statSync(path.join(uploadDir, "spec.pdf")).size,
        },
        {
          name: "notes.txt",
          type: "document",
          mimeType: "text/plain",
          attachmentId: "notes.txt-id",
          sourcePath: path.join(uploadDir, "notes.txt"),
          byteSize: fs.statSync(path.join(uploadDir, "notes.txt")).size,
        },
        {
          name: "screen.png",
          type: "image",
          mimeType: "image/png",
          attachmentId: "screen.png-id",
          sourcePath: path.join(uploadDir, "screen.png"),
          byteSize: fs.statSync(path.join(uploadDir, "screen.png")).size,
        },
      ],
    });
    await driver.executePrompt(
      acquired.session,
      acquired.prompt,
      async () => undefined,
      new AbortController().signal,
    );

    const turnStart = readProtocolLog(logPath).find(
      (message) => message.method === "turn/start",
    );
    expect(turnStart?.params).toMatchObject({
      input: [
        {
          type: "text",
          text: expect.stringContaining(
            `Attached files:\n- ${path.join(uploadDir, "spec.pdf")}`,
          ),
        },
        {
          type: "localImage",
          path: path.join(uploadDir, "screen.png"),
        },
      ],
    });
    const input = (turnStart?.params as { input: Array<{ text?: string }> })?.input;
    expect(input[0].text).toContain("[Attached document: notes.txt]\nImportant note");
    expect(fs.readFileSync(path.join(uploadDir, "spec.pdf"), "utf8")).toBe("%PDF-1.4\nfixture");
  });

  it("sends Codex thread archive, unarchive, and delete lifecycle requests", async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "mains-codex-driver-"));
    tempDirs.push(tempDir);
    const logPath = path.join(tempDir, "protocol.jsonl");
    process.env.MAINS_CODEX_FIXTURE_LOG = logPath;

    const driver = createCodexDriver({
      binary: fixtureBinary,
      timeout: 2000,
    });
    drivers.push(driver);

    await driver.createSession(request("run-archive"));
    await driver.archiveSession?.("run-archive");
    await driver.createSession(request("run-unarchive"));
    await driver.unarchiveSession?.("run-unarchive");
    await driver.createSession(request("run-delete"));
    await driver.deleteSession?.("run-delete");

    const messages = readProtocolLog(logPath);
    expect(messages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          method: "thread/archive",
          params: { threadId: "thread-1" },
        }),
        expect.objectContaining({
          method: "thread/unarchive",
          params: { threadId: "thread-2" },
        }),
        expect.objectContaining({
          method: "thread/delete",
          params: { threadId: "thread-3" },
        }),
      ]),
    );
  });

  it("reads MCP App resources and calls their tools on the run's existing thread", async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "mains-codex-driver-"));
    tempDirs.push(tempDir);
    const logPath = path.join(tempDir, "protocol.jsonl");
    process.env.MAINS_CODEX_FIXTURE_LOG = logPath;

    const driver = createCodexDriver({
      binary: fixtureBinary,
      timeout: 2000,
    });
    drivers.push(driver);

    await driver.createSession(request("run-mcp-app"));
    const resource = await driver.readMcpAppResource?.({
      runId: "run-mcp-app",
      server: "fixture-mcp",
      uri: "ui://fixture/card.html",
      originCallId: "call-1",
      connectorId: "connector-1",
      linkId: "legacy-account",
    });
    const result = await driver.callMcpAppTool?.({
      runId: "run-mcp-app",
      server: "fixture-mcp",
      tool: "select-flight",
      arguments: { itineraryId: "flight-1" },
      meta: { source: "fixture-card" },
    });

    expect(resource).toMatchObject({
      originCallId: "call-1",
      contents: [{
        uri: "ui://fixture/card.html",
        mimeType: "text/html;profile=mcp-app",
        text: expect.stringContaining("Fixture MCP App"),
      }],
    });
    expect(result).toMatchObject({
      structuredContent: { echoed: { itineraryId: "flight-1" } },
      isError: false,
    });
    expect(readProtocolLog(logPath)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          method: "mcpServer/resource/read",
          params: {
            threadId: "thread-1",
            server: "fixture-mcp",
            uri: "ui://fixture/card.html",
            originCallId: "call-1",
            connectorId: "connector-1",
          },
        }),
        expect.objectContaining({
          method: "mcpServer/tool/call",
          params: {
            threadId: "thread-1",
            server: "fixture-mcp",
            tool: "select-flight",
            arguments: { itineraryId: "flight-1" },
            _meta: { source: "fixture-card" },
          },
        }),
      ]),
    );
  });

  it.each(["0.153.0", "0.177.1"])("keeps a saved MCP App bound to its registration with Codex %s", async version => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mains-mcp-registration-"));
    tempDirs.push(dir);
    const log = path.join(dir, "protocol.jsonl");
    vi.stubEnv("MAINS_CODEX_FIXTURE_LOG", log);
    vi.stubEnv("MAINS_CODEX_FIXTURE_VERSION", version);
    const driver = createCodexDriver({ binary: fixtureBinary });
    drivers.push(driver);
    const scope = { runId: "run-mcp-env", server: "canvas", environmentId: "remote" };
    await driver.createSession(request(scope.runId));
    const read = () => driver.readMcpAppResource!({ ...scope, uri: "ui://canvas/board" });
    const call = () => driver.callMcpAppTool!({ ...scope, tool: "list" });
    if (version === "0.153.0") {
      await expect(read()).rejects.toThrow("MCP environments");
      await expect(call()).rejects.toThrow("MCP environments");
      expect(readProtocolLog(log).some(({ method }) => String(method).startsWith("mcpServer/"))).toBe(false);
    } else {
      await read();
      await call();
      const registration = { threadId: "thread-1", server: "canvas", environmentId: "remote" };
      expect(readProtocolLog(log).filter(({ method }) => String(method).startsWith("mcpServer/")).map(c => c.params))
        .toEqual([{ ...registration, uri: "ui://canvas/board" }, { ...registration, tool: "list" }]);
    }
  });

  it("targets the selected MCP App account on the tested Codex protocol", async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "mains-codex-driver-"));
    tempDirs.push(tempDir);
    const logPath = path.join(tempDir, "protocol.jsonl");
    process.env.MAINS_CODEX_FIXTURE_LOG = logPath;
    process.env.MAINS_CODEX_FIXTURE_VERSION = CODEX_APP_SERVER_PROTOCOL_VERSION;

    const driver = createCodexDriver({ binary: fixtureBinary, timeout: 2000 });
    drivers.push(driver);
    await driver.createSession(request("run-mcp-target"));
    await driver.readMcpAppResource?.({
      runId: "run-mcp-target",
      server: "codex_apps",
      uri: "ui://fixture/card.html",
      connectorId: "connector-1",
      linkId: "linked-account-2",
    });
    await driver.readMcpAppResource?.({
      runId: "run-mcp-target",
      server: "codex_apps",
      uri: "ui://fixture/card.html",
      connectorId: "connector-1",
      linkId: null,
    });

    const log = readProtocolLog(logPath);
    expect(log).toContainEqual(expect.objectContaining({
      method: "mcpServer/resource/read",
      params: expect.objectContaining({
        target: { connectorId: "connector-1", linkId: "linked-account-2" },
      }),
    }));
    expect(log).toContainEqual(expect.objectContaining({
      method: "mcpServer/resource/read",
      params: expect.objectContaining({
        target: { connectorId: "connector-1", linkId: null },
      }),
    }));
  });

  it("uses no-auth targets for synthetic links and legacy discovery for independent MCP servers", async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "mains-codex-driver-"));
    tempDirs.push(tempDir);
    const logPath = path.join(tempDir, "protocol.jsonl");
    process.env.MAINS_CODEX_FIXTURE_LOG = logPath;
    process.env.MAINS_CODEX_FIXTURE_VERSION = CODEX_APP_SERVER_PROTOCOL_VERSION;
    const driver = createCodexDriver({ binary: fixtureBinary, timeout: 2000 });
    drivers.push(driver);
    await driver.createSession(request("run-mcp-legacy-target"));
    await driver.readMcpAppResource?.({
      runId: "run-mcp-legacy-target", server: "fixture-mcp", uri: "ui://fixture/card.html",
      connectorId: "connector-1", linkId: "linked-account-2",
    });
    await driver.readMcpAppResource?.({
      runId: "run-mcp-legacy-target", server: "codex_apps", uri: "ui://fixture/card.html",
      connectorId: "connector-1", linkId: "synthetic_link::connector-1",
    });
    const reads = readProtocolLog(logPath).filter((message) => message.method === "mcpServer/resource/read");
    expect(reads).toHaveLength(2);
    expect(reads[0].params).not.toHaveProperty("target");
    expect(reads[1].params).toMatchObject({ target: { connectorId: "connector-1", linkId: null } });
  });

  it("resumes an unsubscribed thread before retrying MCP App operations", async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "mains-codex-driver-"));
    tempDirs.push(tempDir);
    const logPath = path.join(tempDir, "protocol.jsonl");
    process.env.MAINS_CODEX_FIXTURE_LOG = logPath;
    process.env.MAINS_CODEX_FIXTURE_MCP_REQUIRE_ACTIVE_THREAD = "1";

    const driver = createCodexDriver({
      binary: fixtureBinary,
      timeout: 2000,
    });
    drivers.push(driver);

    const resourceSession = await driver.createSession(request("run-mcp-resource-remount"));
    await driver.cleanup?.(resourceSession.session);
    const resource = await driver.readMcpAppResource?.({
      runId: "run-mcp-resource-remount",
      server: "fixture-mcp",
      uri: "ui://fixture/card.html",
      originCallId: "call-remount",
    });

    const toolSession = await driver.createSession(request("run-mcp-tool-remount"));
    await driver.cleanup?.(toolSession.session);
    const result = await driver.callMcpAppTool?.({
      runId: "run-mcp-tool-remount",
      server: "fixture-mcp",
      tool: "select-flight",
      arguments: { itineraryId: "flight-remount" },
    });

    expect(resource?.contents[0]).toMatchObject({
      uri: "ui://fixture/card.html",
      text: expect.stringContaining("Fixture MCP App"),
    });
    expect(result).toMatchObject({
      structuredContent: { echoed: { itineraryId: "flight-remount" } },
      isError: false,
    });

    const log = readProtocolLog(logPath);
    expect(
      log.filter((message) => message.method === "thread/resume").map(
        (message) => message.params,
      ),
    ).toEqual([
      expect.objectContaining({ threadId: "thread-1", excludeTurns: true }),
      expect.objectContaining({ threadId: "thread-2", excludeTurns: true }),
    ]);
    expect(
      log.filter((message) => message.method === "mcpServer/resource/read"),
    ).toHaveLength(2);
    expect(
      log.filter((message) => message.method === "mcpServer/tool/call"),
    ).toHaveLength(2);
  });

  it("rehydrates an MCP App from its explicit target when another client owns the thread writer", async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "mains-codex-driver-"));
    tempDirs.push(tempDir);
    const logPath = path.join(tempDir, "protocol.jsonl");
    process.env.MAINS_CODEX_FIXTURE_LOG = logPath;
    process.env.MAINS_CODEX_FIXTURE_VERSION = CODEX_APP_SERVER_PROTOCOL_VERSION;
    process.env.MAINS_CODEX_FIXTURE_MCP_REQUIRE_ACTIVE_THREAD = "1";
    process.env.MAINS_CODEX_FIXTURE_MCP_RESUME_ACTIVE_WRITER = "1";

    const driver = createCodexDriver({ binary: fixtureBinary, timeout: 2000 });
    drivers.push(driver);
    const session = await driver.createSession(request("run-mcp-shared-thread"));
    await driver.cleanup?.(session.session);

    const resource = await driver.readMcpAppResource?.({
      runId: "run-mcp-shared-thread",
      server: "codex_apps",
      uri: "ui://fixture/card.html",
      originCallId: "call-1",
      connectorId: "connector-1",
      linkId: "linked-account-2",
    });

    expect(resource?.contents[0]?.text).toContain("Fixture MCP App");
    const log = readProtocolLog(logPath);
    expect(log.filter((message) => message.method === "mcpServer/resource/read"))
      .toEqual([
        expect.objectContaining({ params: expect.objectContaining({
          threadId: "thread-1",
          originCallId: "call-1",
        }) }),
        expect.objectContaining({ params: {
          server: "codex_apps",
          uri: "ui://fixture/card.html",
          connectorId: "connector-1",
          target: { connectorId: "connector-1", linkId: "linked-account-2" },
        } }),
      ]);
    expect(log.some((message) => message.method === "thread/resume")).toBe(false);
  });

  it("rejects Codex CLI versions older than the supported protocol", async () => {
    process.env.MAINS_CODEX_FIXTURE_VERSION = "0.152.9";

    const driver = createCodexDriver({
      binary: fixtureBinary,
      timeout: 2000,
    });
    drivers.push(driver);

    await expect(
      driver.createSession(request("run-old-codex")),
    ).rejects.toThrow(
      "Codex CLI 0.152.9 is not supported. Mains requires 0.153.0 or newer.",
    );
  });

  it("reports an unsupported Codex CLI in account health metadata", async () => {
    process.env.MAINS_CODEX_FIXTURE_VERSION = "0.152.9";

    const driver = createCodexDriver({
      binary: fixtureBinary,
      timeout: 2000,
    });
    drivers.push(driver);

    const accountInfo = await driver.getAccountInfo?.();

    expect(accountInfo?.cli).toMatchObject({
      version: "0.152.9",
      outdated: true,
      compatibility: "unsupported",
      minimumVersion: "0.153.0",
      testedProtocolVersion: CODEX_APP_SERVER_PROTOCOL_VERSION,
    });
  });

  it("tests the initialized App Server, account and catalog without starting a conversation", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mains-codex-connection-"));
    tempDirs.push(dir);
    const logPath = path.join(dir, "rpc.log");
    vi.stubEnv("MAINS_CODEX_FIXTURE_LOG", logPath);
    vi.stubEnv("MAINS_CODEX_FIXTURE_ACCOUNT", "no-openai-auth");
    const driver = createCodexDriver({ binary: fixtureBinary });
    drivers.push(driver);

    const report = await driver.testCodexConnection!();
    expect(report.steps.map(({ step, status }) => [step, status])).toEqual([
      ["cli", "passed"], ["appServer", "passed"], ["account", "passed"], ["models", "passed"],
    ]);
    expect(report.steps[2].detail).toContain("does not require OpenAI sign-in");
    const requests = readProtocolLog(logPath);
    expect(requests.map(({ method }) => method)).toEqual(["initialize", "initialized", "account/read", "model/list"]);
    expect(requests[2].params).toEqual({ refreshToken: false });
    expect(requests[3].params).toEqual({ limit: 1 });
  });

  it("stops at the CLI when Codex is missing or too old", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mains-codex-connection-"));
    tempDirs.push(dir);
    const absent = createCodexDriver({ binary: path.join(dir, "missing") });
    drivers.push(absent);
    expect((await absent.testCodexConnection!()).steps).toEqual([
      { step: "cli", status: "failed", detail: expect.stringContaining("executable was not found") },
    ]);

    vi.stubEnv("MAINS_CODEX_FIXTURE_VERSION", "0.152.9");
    const old = createCodexDriver({ binary: fixtureBinary });
    drivers.push(old);
    expect((await old.testCodexConnection!()).steps).toEqual([
      { step: "cli", status: "failed", detail: expect.stringContaining("0.153.0 or newer") },
    ]);
  });

  it.each([
    { method: "initialize", step: "appServer", preceding: ["cli"] },
    { method: "account/read", step: "account", preceding: ["cli", "appServer"] },
    { method: "model/list", step: "models", preceding: ["cli", "appServer", "account"] },
  ])("reports a $method failure against its step and redacts credentials", async ({ method, step, preceding }) => {
    const apiKey = "fixture-configured-key";
    vi.stubEnv("MAINS_CODEX_FIXTURE_RPC_ERROR", JSON.stringify({
      method, code: -32603, message: `Fixture failure for ${apiKey}`, data: "unrelated details",
    }));
    const driver = createCodexDriver({ binary: fixtureBinary, apiKey });
    drivers.push(driver);

    const { steps } = await driver.testCodexConnection!();
    expect(steps.slice(0, -1).map(({ step, status }) => [step, status])).toEqual(preceding.map((id) => [id, "passed"]));
    expect(steps.at(-1)).toEqual({
      step, status: "failed", detail: expect.stringContaining("Fixture failure for [redacted]"),
    });
    expect(JSON.stringify(steps)).not.toContain(apiKey);
  });

  it("asks for sign-in before reading the models when the configured account requires it", async () => {
    vi.stubEnv("MAINS_CODEX_FIXTURE_ACCOUNT", "signed-out");
    const driver = createCodexDriver({ binary: fixtureBinary });
    drivers.push(driver);
    expect((await driver.testCodexConnection!()).steps).toEqual([
      { step: "cli", status: "passed", detail: expect.any(String) },
      { step: "appServer", status: "passed", detail: expect.any(String) },
      { step: "account", status: "failed", detail: "Sign in to Codex, then test the connection again." },
    ]);
  });

  it("reports a catalog with no selectable models as a model step failure", async () => {
    vi.stubEnv("MAINS_CODEX_FIXTURE_EMPTY_MODELS", "1");
    const driver = createCodexDriver({ binary: fixtureBinary });
    drivers.push(driver);
    expect((await driver.testCodexConnection!()).steps.at(-1)).toEqual({
      step: "models", status: "failed", detail: "Codex returned no selectable models.",
    });
  });

  it.each(["0.153.0", "0.173.0", "0.176.0", CODEX_APP_SERVER_PROTOCOL_VERSION])("reports Codex %s as supported", async (version) => {
    vi.stubEnv("MAINS_CODEX_FIXTURE_VERSION", version);

    const driver = createCodexDriver({
      binary: fixtureBinary,
      timeout: 2000,
    });
    drivers.push(driver);

    const accountInfo = await driver.getAccountInfo?.();

    expect(accountInfo?.cli).toMatchObject({
      version,
      outdated: false,
      compatibility: "supported",
      minimumVersion: "0.153.0",
      testedProtocolVersion: CODEX_APP_SERVER_PROTOCOL_VERSION,
    });
  });

  it("reads the version of a CLI installed after Mains first looked for it", async () => {
    process.env.MAINS_CODEX_FIXTURE_VERSION = CODEX_APP_SERVER_PROTOCOL_VERSION;
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "mains-codex-install-"));
    tempDirs.push(directory);
    const binary = path.join(directory, path.basename(fixtureBinary));

    const driver = createCodexDriver({ binary, timeout: 2000 });
    drivers.push(driver);

    expect((await driver.getAccountInfo?.())?.cli).toMatchObject({
      version: null,
      compatibility: "unknown",
    });

    fs.copyFileSync(fixtureBinary, binary);
    fs.chmodSync(binary, 0o755);
    expect((await driver.getAccountInfo?.())?.cli).toMatchObject({
      version: CODEX_APP_SERVER_PROTOCOL_VERSION,
      compatibility: "supported",
    });
  });

  it("allows a newer CLI in forward-compatible mode and reports a warning", async () => {
    process.env.MAINS_CODEX_FIXTURE_VERSION = NEWER_THAN_TESTED;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    const driver = createCodexDriver({
      binary: fixtureBinary,
      timeout: 2000,
    });
    drivers.push(driver);

    const accountInfo = await driver.getAccountInfo?.();

    expect(accountInfo?.cli).toMatchObject({
      version: NEWER_THAN_TESTED,
      outdated: false,
      compatibility: "newer",
      testedProtocolVersion: CODEX_APP_SERVER_PROTOCOL_VERSION,
    });
    expect(warn).toHaveBeenCalledWith(
      "[CodexDriver]",
      expect.stringContaining(
        `newer than Mains' tested app-server schema ${CODEX_APP_SERVER_PROTOCOL_VERSION}`,
      ),
    );
    warn.mockRestore();
  });

  it.each([
    ["0.153.0", "0.153.0", false],
    ["0.177.1", "0.166.0", false],
    ["0.167.0", "0.167.0-alpha.1", false],
    ["0.167.0", "0.167.0", true],
    ["0.153.0", "0.177.1", true],
  ] as const)("uses the running server for rate limits with CLI %s and server %s", async (cli, server, summaries) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mains-rate-limits-"));
    tempDirs.push(dir);
    const log = path.join(dir, "protocol.jsonl");
    vi.stubEnv("MAINS_CODEX_FIXTURE_LOG", log);
    vi.stubEnv("MAINS_CODEX_FIXTURE_VERSION", cli);
    vi.stubEnv("MAINS_CODEX_FIXTURE_USER_AGENT", `codex/${server}`);
    vi.stubEnv("MAINS_CODEX_FIXTURE_RESET_CREDIT", "1");
    const driver = createCodexDriver({ binary: fixtureBinary });
    drivers.push(driver);
    // A usage poll alone must not spawn the CLI.
    await expect(driver.getRateLimits!("summary")).resolves.toBeNull();
    expect(readProtocolLog(log)).toEqual([]);
    await driver.listModels!();
    const summary = await driver.getRateLimits!("summary");
    expect(summary?.rateLimitResetCredits).toMatchObject({ availableCount: 1 });
    if (summaries) expect(summary?.rateLimitResetCredits).toEqual({ availableCount: 1, detailsSkipped: true });
    else expect(summary?.rateLimitResetCredits?.credits?.[0]?.id).toBe("credit-1");
    expect(summary?.ordinaryUsageAllowed).toBe(true);
    expect(summary?.rateLimitsByLimitId?.base_model_inference.normalModelSlug).toBe("gpt-5.6-luna");
    await driver.createSession(request("run-usage-check"));
    const full = await driver.getRateLimits!();
    expect(full?.rateLimitResetCredits?.credits?.[0]).toMatchObject({ id: "credit-1", title: "Weekly reset", expiresAt: 200 });
    expect(full?.rateLimitResetCredits).not.toHaveProperty("detailsSkipped");
    const calls = readProtocolLog(log);
    const reads = calls.filter(({ method }) => method === "account/rateLimits/read");
    expect(reads.length).toBeGreaterThanOrEqual(4);
    for (const read of reads.slice(0, -1)) {
      if (summaries) expect(read.params).toEqual({ excludeResetCreditDetails: true });
      else expect(read).not.toHaveProperty("params");
    }
    expect(reads.at(-1)).not.toHaveProperty("params");
    expect(calls.some(({ method }) => method === "account/rateLimitResetCredit/consume")).toBe(false);
  });

  it("retries a rejected rate-limit summary once and remembers the parameterless form", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mains-rate-retry-"));
    tempDirs.push(dir);
    const log = path.join(dir, "protocol.jsonl");
    vi.stubEnv("MAINS_CODEX_FIXTURE_LOG", log);
    vi.stubEnv("MAINS_CODEX_FIXTURE_VERSION", "0.177.1");
    vi.stubEnv("MAINS_CODEX_FIXTURE_REJECT_RATE_SUMMARY", "1");
    const driver = createCodexDriver({ binary: fixtureBinary });
    drivers.push(driver);
    await driver.getAccountInfo!();
    for (let i = 0; i < 2; i++) {
      const result = await driver.getRateLimits!("summary");
      expect(result?.rateLimitResetCredits).toEqual({ availableCount: 1 });
    }
    const reads = readProtocolLog(log).filter(({ method }) => method === "account/rateLimits/read");
    expect(reads.map(({ params }) => params)).toEqual([{ excludeResetCreditDetails: true }, undefined, undefined]);
  });

  it("maps current account variants and complete rate-limit responses", async () => {
    process.env.MAINS_CODEX_FIXTURE_ACCOUNT = "bedrock";
    const driver = createCodexDriver({
      binary: fixtureBinary,
      timeout: 2000,
    });
    drivers.push(driver);

    const accountInfo = await driver.getAccountInfo?.();
    const rateLimits = await driver.getRateLimits?.();

    expect(accountInfo?.account).toEqual({
      type: "amazonBedrock",
      usesCodexManagedCredentials: true,
    });
    expect(rateLimits).toMatchObject({
      ordinaryUsageAllowed: true,
      limitId: "codex",
      primary: { usedPercent: 10 },
      rateLimitsByLimitId: {
        codex: {
          limitId: "codex",
          primary: { usedPercent: 10 },
        },
        base_model_inference: {
          limitId: "base_model_inference",
          normalModelSlug: "gpt-5.6-luna",
          primary: { usedPercent: 2 },
        },
      },
      rateLimitResetCredits: {
        availableCount: 1,
      },
    });
  });

  it("rolls back an incompatible initialize and can retry with a compatible process", async () => {
    process.env.MAINS_CODEX_FIXTURE_LEGACY_INITIALIZE = "1";

    const driver = createCodexDriver({
      binary: fixtureBinary,
      timeout: 2000,
    });
    drivers.push(driver);

    await expect(
      driver.createSession(request("run-legacy-initialize")),
    ).rejects.toThrow(
      `Codex app-server initialize response is incompatible with protocol ${CODEX_APP_SERVER_PROTOCOL_VERSION}`,
    );
    delete process.env.MAINS_CODEX_FIXTURE_LEGACY_INITIALIZE;
    await expect(driver.createSession(request("run-initialize-retry"))).resolves.toBeDefined();
  });

  it("scopes skill discovery to the requested workspace", async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "mains-codex-driver-"));
    tempDirs.push(tempDir);
    const logPath = path.join(tempDir, "protocol.jsonl");
    process.env.MAINS_CODEX_FIXTURE_LOG = logPath;

    const driver = createCodexDriver({
      binary: fixtureBinary,
      timeout: 2000,
    });
    drivers.push(driver);

    await driver.listSkills?.(tempDir);

    const skillsList = readProtocolLog(logPath).find(
      (message) => message.method === "skills/list",
    );
    expect(skillsList?.params).toEqual({
      cwds: [tempDir],
      forceReload: true,
    });
  });

  it("does not call plugin RPCs when the Codex plugins feature is disabled", async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "mains-codex-driver-"));
    tempDirs.push(tempDir);
    const logPath = path.join(tempDir, "protocol.jsonl");
    process.env.MAINS_CODEX_FIXTURE_LOG = logPath;
    process.env.MAINS_CODEX_FIXTURE_PLUGINS_ENABLED = "0";

    const driver = createCodexDriver({
      binary: fixtureBinary,
      timeout: 2000,
    });
    drivers.push(driver);

    const result = await driver.listPlugins?.();

    expect(result).toMatchObject({
      marketplaces: [],
      remoteSyncError: "Codex plugins feature is disabled or unavailable.",
    });
    expect(readProtocolLog(logPath)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ method: "experimentalFeature/list" }),
      ]),
    );
    expect(readProtocolLog(logPath)).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ method: "plugin/list" }),
      ]),
    );
  });

  it("forwards the selected structured-output schema as outputSchema", async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "mains-codex-driver-"));
    tempDirs.push(tempDir);
    const logPath = path.join(tempDir, "protocol.jsonl");
    process.env.MAINS_CODEX_FIXTURE_LOG = logPath;

    const schema = {
      type: "object",
      properties: { answer: { type: "string" } },
      required: ["answer"],
    };
    const driver = createCodexDriver({
      binary: fixtureBinary,
      timeout: 2000,
      structuredOutputs: {
        result: {
          id: "result",
          name: "Result",
          schema,
          createdAt: 1,
          updatedAt: 1,
        },
      },
      structuredOutputsSelectedId: "result",
    });
    drivers.push(driver);

    const acquired = await driver.createSession(request("run-output-schema"));
    const outcome = await driver.executePrompt(
      acquired.session,
      acquired.prompt,
      async () => undefined,
      new AbortController().signal,
    );

    expect(outcome.status).toBe("succeeded");
    const turnStart = readProtocolLog(logPath).find(
      (message) => message.method === "turn/start",
    );
    expect(turnStart?.params).toMatchObject({ outputSchema: schema });
    expect(turnStart?.params).not.toHaveProperty("output_schema");
  });

  it("reports usage from thread/tokenUsage/updated", async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "mains-codex-driver-"));
    tempDirs.push(tempDir);
    process.env.MAINS_CODEX_FIXTURE_LOG = path.join(tempDir, "protocol.jsonl");

    const driver = createCodexDriver({
      binary: fixtureBinary,
      defaultModel: "gpt-5.4",
      timeout: 2000,
    });
    drivers.push(driver);

    const acquired = await driver.createSession(request("run-token-usage"));
    const outcome = await driver.executePrompt(
      acquired.session,
      acquired.prompt,
      async () => undefined,
      new AbortController().signal,
    );

    expect(outcome).toMatchObject({
      status: "succeeded",
      usage: {
        inputTokens: 10,
        outputTokens: 5,
        cacheReadTokens: 2,
        cacheWriteTokens: 1,
        numTurns: 1,
        model: "gpt-5.4",
      },
    });
  });

  it("maps the current request_user_input question shape", async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "mains-codex-driver-"));
    tempDirs.push(tempDir);
    const logPath = path.join(tempDir, "protocol.jsonl");
    process.env.MAINS_CODEX_FIXTURE_LOG = logPath;

    const driver = createCodexDriver({
      binary: fixtureBinary,
      timeout: 2000,
    });
    drivers.push(driver);

    const userInputRequest = request("run-user-input");
    userInputRequest.goal = "ask user";
    const acquired = await driver.createSession(userInputRequest);
    const outcome = await driver.executePrompt(
      acquired.session,
      acquired.prompt,
      async () => undefined,
      new AbortController().signal,
    );

    expect(outcome.status).toBe("succeeded");
    expect(approvalHarness.requests).toContainEqual(
      expect.objectContaining({
        runId: "run-user-input",
        kind: "ask_user",
        header: "Confirm",
        question: "Proceed with the plan?",
        isOther: true,
        isSecret: true,
        autoResolutionMs: 60_000,
        options: [{
          label: "Yes",
          description: "Continue the plan.",
        }],
      }),
    );
    const response = await waitForProtocolMessage(
      logPath,
      (message) => message.id === 900 && !("method" in message),
    );
    expect(response).toMatchObject({
      result: {
        answers: {
          confirm: { answers: ["Yes"] },
        },
      },
    });
  });

  it("runs a review inline on its dedicated review thread", async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "mains-codex-driver-"));
    tempDirs.push(tempDir);
    const logPath = path.join(tempDir, "protocol.jsonl");
    process.env.MAINS_CODEX_FIXTURE_LOG = logPath;

    const driver = createCodexDriver({
      binary: fixtureBinary,
      defaultModel: "gpt-5.4",
      timeout: 500,
    });
    drivers.push(driver);

    const acquired = await driver.reviewSession?.({
      runId: "run-detached-review",
      accountId: "account-1",
      execution: {
        workspaceId: "workspace-1",
        cwd: process.cwd(),
      },
      target: { type: "uncommittedChanges" },
      model: "gpt-5.4",
    });
    expect(acquired).toBeDefined();

    const events: unknown[] = [];
    const outcome = await driver.executePrompt(
      acquired!.session,
      acquired!.prompt,
      async (event) => {
        events.push(event);
      },
      new AbortController().signal,
    );

    expect(outcome.status).toBe("succeeded");
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "artifact",
        content: "Review complete.",
      }),
    );
    await driver.cleanup?.(acquired!.session);
    const reviewStart = readProtocolLog(logPath).find(
      (message) => message.method === "review/start",
    );
    expect(reviewStart?.params).not.toHaveProperty("model");
    expect(reviewStart?.params).toMatchObject({
      threadId: "thread-1",
      delivery: "inline",
    });
    const unsubscribedThreadIds = readProtocolLog(logPath)
      .filter((message) => message.method === "thread/unsubscribe")
      .map((message) => (
        message.params as { threadId?: string } | undefined
      )?.threadId);
    expect(unsubscribedThreadIds).toEqual(["thread-1"]);
  });

  it("ignores legacy personality settings on a new thread", async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "mains-codex-driver-"));
    tempDirs.push(tempDir);
    const logPath = path.join(tempDir, "protocol.jsonl");
    process.env.MAINS_CODEX_FIXTURE_LOG = logPath;

    const legacyConfig = {
      binary: fixtureBinary,
      timeout: 500,
      personality: "pragmatic",
      sandboxMode: "workspace-write",
    } as const;
    const driver = createCodexDriver(legacyConfig);
    drivers.push(driver);

    const acquired = await driver.createSession({
      ...request("run-legacy-personality"),
      mode: "chat",
      configSnapshot: {
        personality: "friendly",
        sandboxMode: "read-only",
      },
    });

    const threadStart = readProtocolLog(logPath).find(
      (message) => message.method === "thread/start",
    );
    expect(threadStart?.params).toMatchObject({ sandbox: "read-only" });
    expect(threadStart?.params).not.toHaveProperty("personality");
    await driver.cleanup?.(acquired.session);
  });

  it("passes per-chat extra writable roots to the app server", async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "mains-codex-driver-"));
    tempDirs.push(tempDir);
    const logPath = path.join(tempDir, "protocol.jsonl");
    process.env.MAINS_CODEX_FIXTURE_LOG = logPath;
    const extraRoot = path.join(tempDir, "extra");
    fs.mkdirSync(extraRoot);

    const driver = createCodexDriver({ binary: fixtureBinary, timeout: 500 });
    drivers.push(driver);
    const acquired = await driver.createSession({
      ...request("run-extra-root"),
      configSnapshot: { additionalDirectories: [extraRoot] },
    });
    const threadStart = readProtocolLog(logPath).find(
      (message) => message.method === "thread/start",
    );
    expect(threadStart?.params).toMatchObject({
      config: { sandbox_workspace_write: { writable_roots: [extraRoot] } },
    });
    await driver.cleanup?.(acquired.session);
    const resumed = await driver.resumeSession?.({
      runId: "run-extra-root",
      accountId: "account-1",
      execution: { workspaceId: "workspace-1", cwd: process.cwd() },
      message: "Continue without the extra folder",
      configSnapshot: { additionalDirectories: [] },
    });
    expect(resumed).toBeDefined();
    const threadResume = readProtocolLog(logPath).find(
      (message) => message.method === "thread/resume",
    );
    expect(threadResume?.params).toMatchObject({
      config: { sandbox_workspace_write: { writable_roots: [] } },
    });
    await driver.cleanup?.(resumed!.session);
  });

  it("ignores legacy personality settings when resuming a thread", async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "mains-codex-driver-"));
    tempDirs.push(tempDir);
    const logPath = path.join(tempDir, "protocol.jsonl");
    process.env.MAINS_CODEX_FIXTURE_LOG = logPath;

    const legacyConfig = {
      binary: fixtureBinary,
      timeout: 500,
      personality: "pragmatic",
    } as const;
    const driver = createCodexDriver(legacyConfig);
    drivers.push(driver);

    const acquired = await driver.createSession(request("run-legacy-personality-resume"));
    await driver.cleanup?.(acquired.session);
    const resumed = await driver.resumeSession?.({
      runId: "run-legacy-personality-resume",
      accountId: "account-1",
      execution: { workspaceId: "workspace-1", cwd: process.cwd() },
      message: "Continue without legacy personality",
      configSnapshot: { personality: "friendly", sandboxMode: "read-only" },
    });
    expect(resumed).toBeDefined();

    const threadResume = readProtocolLog(logPath).find(
      (message) => message.method === "thread/resume",
    );
    expect(threadResume?.params).toMatchObject({ sandbox: "read-only" });
    expect(threadResume?.params).not.toHaveProperty("personality");
    await driver.cleanup?.(resumed!.session);
  });

  it("lets the run snapshot turn plan mode off on a new thread", async () => {
    // The provider row is shared by every space on this provider; a Code
    // space leaving `planMode` on must not plan a Work/Chat run, and the
    // harness says so through the snapshot.
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "mains-codex-driver-"));
    tempDirs.push(tempDir);
    const logPath = path.join(tempDir, "protocol.jsonl");
    process.env.MAINS_CODEX_FIXTURE_LOG = logPath;

    const driver = createCodexDriver({
      binary: fixtureBinary,
      timeout: 500,
      planMode: true,
      goalMode: true,
    });
    drivers.push(driver);

    const acquired = await driver.createSession({
      ...request("run-plan-pinned-off"),
      mode: "work",
      configSnapshot: { planMode: false, goalMode: false },
    });
    await driver.executePrompt(
      acquired.session,
      acquired.prompt,
      async () => undefined,
      new AbortController().signal,
    );

    const log = readProtocolLog(logPath);
    const turnStart = log.find((message) => message.method === "turn/start");
    expect(turnStart).toBeDefined();
    expect(
      (turnStart?.params as { collaborationMode?: unknown }).collaborationMode,
    ).toBeUndefined();
    expect(log.some((message) => message.method === "thread/goal/set")).toBe(false);
  });

  it("keeps the provider's plan and goal when the run pins neither", async () => {
    // Control for the test above: a developer run carries no snapshot and
    // the provider row decides.
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "mains-codex-driver-"));
    tempDirs.push(tempDir);
    const logPath = path.join(tempDir, "protocol.jsonl");
    process.env.MAINS_CODEX_FIXTURE_LOG = logPath;

    const driver = createCodexDriver({
      binary: fixtureBinary,
      timeout: 500,
      planMode: true,
      goalMode: true,
    });
    drivers.push(driver);

    const acquired = await driver.createSession(request("run-plan-provider"));
    await driver.executePrompt(
      acquired.session,
      acquired.prompt,
      async () => undefined,
      new AbortController().signal,
    );

    const log = readProtocolLog(logPath);
    const turnStart = log.find((message) => message.method === "turn/start");
    expect(turnStart?.params).toMatchObject({
      collaborationMode: { mode: "plan" },
    });
    expect(log.some((message) => message.method === "thread/goal/set")).toBe(true);
  });

  it("uses the app-server response model to pin create, resume, and fork modes when the catalog is empty", async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "mains-codex-driver-"));
    tempDirs.push(tempDir);
    const logPath = path.join(tempDir, "protocol.jsonl");
    process.env.MAINS_CODEX_FIXTURE_LOG = logPath;
    process.env.MAINS_CODEX_FIXTURE_EMPTY_MODELS = "1";

    const driver = createCodexDriver({
      binary: fixtureBinary,
      timeout: 500,
      planMode: true,
    });
    drivers.push(driver);

    const created = await driver.createSession(
      request("run-response-model-source"),
    );
    await driver.executePrompt(
      created.session,
      created.prompt,
      async () => undefined,
      new AbortController().signal,
    );
    expect(
      readProtocolLog(logPath)
        .filter((message) => message.method === "turn/start")
        .at(-1)?.params,
    ).toMatchObject({
      model: "gpt-fixture-codex",
      collaborationMode: {
        mode: "plan",
        settings: { model: "gpt-fixture-codex" },
      },
    });

    const resumed = await driver.resumeSession?.({
      runId: "run-response-model-source",
      accountId: "account-1",
      execution: { workspaceId: "workspace-1", cwd: process.cwd() },
      message: "Resume outside plan mode",
      mode: "work",
      configSnapshot: { planMode: false },
    });
    expect(resumed).toBeDefined();
    await driver.executePrompt(
      resumed!.session,
      resumed!.prompt,
      async () => undefined,
      new AbortController().signal,
    );
    expect(
      readProtocolLog(logPath)
        .filter((message) => message.method === "turn/start")
        .at(-1)?.params,
    ).toMatchObject({
      model: "gpt-fixture-codex",
      collaborationMode: {
        mode: "default",
        settings: { model: "gpt-fixture-codex" },
      },
    });

    const forked = await driver.forkSession?.({
      runId: "run-response-model-fork",
      sourceRunId: "run-response-model-source",
      accountId: "account-1",
      execution: { workspaceId: "workspace-1", cwd: process.cwd() },
      message: "Fork outside plan mode",
      mode: "work",
      configSnapshot: { planMode: false },
    });
    expect(forked).toBeDefined();
    await driver.executePrompt(
      forked!.session,
      forked!.prompt,
      async () => undefined,
      new AbortController().signal,
    );
    expect(
      readProtocolLog(logPath)
        .filter((message) => message.method === "turn/start")
        .at(-1)?.params,
    ).toMatchObject({
      model: "gpt-fixture-codex",
      collaborationMode: {
        mode: "default",
        settings: { model: "gpt-fixture-codex" },
      },
    });
  });

  it("keeps a resumed run out of plan mode when its snapshot says so", async () => {
    // Resume used to read `config.planMode` straight off the provider row,
    // so the pin only held for the first turn of a Work/Chat run.
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "mains-codex-driver-"));
    tempDirs.push(tempDir);
    const logPath = path.join(tempDir, "protocol.jsonl");
    process.env.MAINS_CODEX_FIXTURE_LOG = logPath;

    const driver = createCodexDriver({
      binary: fixtureBinary,
      timeout: 500,
      planMode: true,
      goalMode: true,
    });
    drivers.push(driver);
    await driver.createSession({
      ...request("run-resume-plan-pinned"),
      mode: "work",
      configSnapshot: { planMode: false, goalMode: false },
    });

    const acquired = await driver.resumeSession?.({
      runId: "run-resume-plan-pinned",
      accountId: "account-1",
      execution: { workspaceId: "workspace-1", cwd: process.cwd() },
      message: "Keep going",
      mode: "work",
      configSnapshot: { planMode: false, goalMode: false },
    });
    expect(acquired).toBeDefined();
    await driver.executePrompt(
      acquired!.session,
      acquired!.prompt,
      async () => undefined,
      new AbortController().signal,
    );

    const log = readProtocolLog(logPath);
    const resumeRequest = log.find(
      (message) => message.method === "thread/resume",
    );
    expect(resumeRequest?.params).toMatchObject({
      threadId: "thread-1",
      excludeTurns: true,
    });
    const turnStart = log.find((message) => message.method === "turn/start");
    // forceReset on continue: an explicit "default", never "plan".
    expect(turnStart?.params).toMatchObject({
      collaborationMode: { mode: "default" },
    });
    expect(log.some((message) => message.method === "thread/goal/set")).toBe(false);
  });

  it("uses chat-specific effort, sandbox, and fast mode with reasoning summaries on start, resume, and fork", async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "mains-codex-settings-"));
    tempDirs.push(tempDir);
    const logPath = path.join(tempDir, "protocol.jsonl");
    process.env.MAINS_CODEX_FIXTURE_LOG = logPath;
    const driver = createCodexDriver({ binary: fixtureBinary, timeout: 500,
      sandboxMode: "danger-full-access", modelReasoningEffort: "high", serviceTier: "fast" });
    drivers.push(driver);
    const configSnapshot = { sandboxMode: "read-only", modelReasoningEffort: "low", serviceTier: "" };
    const created = await driver.createSession({ ...request("settings-source"), configSnapshot });
    await driver.executePrompt(created.session, created.prompt, async () => undefined, new AbortController().signal);
    expect(readProtocolLog(logPath).find((entry) => entry.method === "thread/start")?.params)
      .toMatchObject({ sandbox: "read-only", config: { model_reasoning_summary: "auto" } });
    expect(readProtocolLog(logPath).filter((entry) => entry.method === "turn/start").at(-1)?.params)
      .toMatchObject({ effort: "low", serviceTier: null });

    const resumed = await driver.resumeSession!({ runId: "settings-source", accountId: "account-1",
      execution: request("settings-source").execution, message: "Reasoning off", configSnapshot: { ...configSnapshot, modelReasoningEffort: "" } });
    await driver.executePrompt(resumed.session, resumed.prompt, async () => undefined, new AbortController().signal);
    expect(readProtocolLog(logPath).find((entry) => entry.method === "thread/resume")?.params)
      .toMatchObject({ sandbox: "read-only", config: { model_reasoning_summary: "auto" } });
    expect(readProtocolLog(logPath).filter((entry) => entry.method === "turn/start").at(-1)?.params)
      .toMatchObject({ effort: null, serviceTier: null, collaborationMode: { settings: { reasoning_effort: null } } });

    const forked = await driver.forkSession!({ runId: "settings-fork", sourceRunId: "settings-source", accountId: "account-1",
      execution: request("settings-fork").execution, message: "Fork", configSnapshot });
    await driver.executePrompt(forked.session, forked.prompt, async () => undefined, new AbortController().signal);
    expect(readProtocolLog(logPath).find((entry) => entry.method === "thread/fork")?.params)
      .toMatchObject({ sandbox: "read-only", config: { model_reasoning_summary: "auto" } });
    expect(readProtocolLog(logPath).filter((entry) => entry.method === "turn/start").at(-1)?.params)
      .toMatchObject({ effort: "low", serviceTier: null });
  });

  it.each(["ultra", "FutureEffort"])(
    "discovers and forwards app-server effort %j on start, resume, and fork",
    async (effort) => {
      const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "mains-codex-effort-"));
      tempDirs.push(tempDir);
      const logPath = path.join(tempDir, "protocol.jsonl");
      process.env.MAINS_CODEX_FIXTURE_LOG = logPath;
      const levels = ["medium", "ultra", "FutureEffort"];
      process.env.MAINS_CODEX_FIXTURE_EFFORTS = JSON.stringify(levels);
      const driver = createCodexDriver({ binary: fixtureBinary, timeout: 500, modelReasoningEffort: effort });
      drivers.push(driver);
      await expect(driver.listModels!()).resolves.toEqual([
        expect.objectContaining({ supportedEffortLevels: levels }),
      ]);

      const created = await driver.createSession({ ...request("effort-source"), configSnapshot: { planMode: false } });
      await driver.executePrompt(created.session, created.prompt, async () => undefined, new AbortController().signal);
      const configSnapshot = { modelReasoningEffort: effort, planMode: true };
      const resumed = await driver.resumeSession!({
        runId: "effort-source", accountId: "account-1", execution: request("effort-source").execution,
        message: "Continue", configSnapshot,
      });
      await driver.executePrompt(resumed.session, resumed.prompt, async () => undefined, new AbortController().signal);
      const forked = await driver.forkSession!({
        runId: "effort-fork", sourceRunId: "effort-source", accountId: "account-1",
        execution: request("effort-fork").execution, message: "Fork", configSnapshot,
      });
      await driver.executePrompt(forked.session, forked.prompt, async () => undefined, new AbortController().signal);

      const turns = readProtocolLog(logPath).filter((entry) => entry.method === "turn/start");
      expect(turns).toHaveLength(3);
      expect(turns[0].params).toMatchObject({ effort });
      for (const turn of turns.slice(1)) {
        expect(turn.params).toMatchObject({
          effort,
          collaborationMode: { mode: "plan", settings: { reasoning_effort: effort } },
        });
      }
    },
  );

  it.each(["ultrafast", "future-speed"])("forwards advertised speed %j and delegated turn lineage on start and resume", async (serviceTier) => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "mains-codex-lineage-"));
    tempDirs.push(tempDir);
    const logPath = path.join(tempDir, "protocol.jsonl");
    process.env.MAINS_CODEX_FIXTURE_LOG = logPath;
    const driver = createCodexDriver({ binary: fixtureBinary, timeout: 1000 });
    drivers.push(driver);
    const base = request("delegated-worker");
    const acquired = await driver.createSession({ ...base, configSnapshot: { serviceTier },
      providerTurnLineage: { parentTurnId: "voice-parent", rootTurnId: "voice-root" } });
    await driver.executePrompt(acquired.session, acquired.prompt, async () => {}, new AbortController().signal);
    const resumed = await driver.resumeSession!({ ...base, message: "Continue", configSnapshot: { serviceTier },
      providerTurnLineage: { parentTurnId: "later-parent", rootTurnId: "later-root" } });
    await driver.executePrompt(resumed.session, resumed.prompt, async () => {}, new AbortController().signal);
    const direct = await driver.resumeSession!({ ...base, message: "User request", configSnapshot: { serviceTier: "default" } });
    await driver.executePrompt(direct.session, direct.prompt, async () => {}, new AbortController().signal);
    const turns = readProtocolLog(logPath).filter((entry) => entry.method === "turn/start");
    expect(turns[0].params).toMatchObject({ serviceTier, parentTurnId: "voice-parent", rootTurnId: "voice-root" });
    expect(turns[1].params).toMatchObject({ serviceTier, parentTurnId: "later-parent", rootTurnId: "later-root" });
    expect(turns[2].params).toMatchObject({ serviceTier: "default" });
    expect(turns[2].params).not.toHaveProperty("parentTurnId");
    expect(turns[2].params).not.toHaveProperty("rootTurnId");
  });

  it("keeps a forked run out of plan mode when its snapshot says so", async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "mains-codex-driver-"));
    tempDirs.push(tempDir);
    const logPath = path.join(tempDir, "protocol.jsonl");
    process.env.MAINS_CODEX_FIXTURE_LOG = logPath;

    const driver = createCodexDriver({
      binary: fixtureBinary,
      timeout: 500,
      planMode: true,
      goalMode: true,
    });
    drivers.push(driver);
    await driver.createSession({
      ...request("run-fork-plan-source"),
      mode: "work",
      configSnapshot: { planMode: false, goalMode: false },
    });

    const acquired = await driver.forkSession?.({
      runId: "run-fork-plan-target",
      sourceRunId: "run-fork-plan-source",
      accountId: "account-1",
      execution: { workspaceId: "workspace-1", cwd: process.cwd() },
      message: "Branch off here",
      mode: "work",
      configSnapshot: { planMode: false, goalMode: false },
    });
    expect(acquired).toBeDefined();
    await driver.executePrompt(
      acquired!.session,
      acquired!.prompt,
      async () => undefined,
      new AbortController().signal,
    );

    const log = readProtocolLog(logPath);
    const turnStart = log.find(
      (message) =>
        message.method === "turn/start" &&
        (message.params as { threadId?: string } | undefined)?.threadId ===
          "thread-1-fork",
    );
    expect(turnStart?.params).toMatchObject({
      collaborationMode: { mode: "default" },
    });
    expect(log.some((message) => message.method === "thread/goal/set")).toBe(false);
  });

  it("uses the generated thread/fork contract without obsolete fields", async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "mains-codex-driver-"));
    tempDirs.push(tempDir);
    const logPath = path.join(tempDir, "protocol.jsonl");
    process.env.MAINS_CODEX_FIXTURE_LOG = logPath;

    const driver = createCodexDriver({
      binary: fixtureBinary,
      timeout: 500,
    });
    drivers.push(driver);

    await driver.createSession(request("run-fork-source"));
    const acquired = await driver.forkSession?.({
      runId: "run-fork-target",
      sourceRunId: "run-fork-source",
      accountId: "account-1",
      execution: {
        workspaceId: "workspace-1",
        cwd: process.cwd(),
      },
      message: "continue from the fork",
      model: "gpt-5.4",
    });
    expect(acquired).toBeDefined();

    const outcome = await driver.executePrompt(
      acquired!.session,
      acquired!.prompt,
      async () => undefined,
      new AbortController().signal,
    );

    expect(outcome.status).toBe("succeeded");
    const forkRequest = readProtocolLog(logPath).find(
      (message) => message.method === "thread/fork",
    );
    expect(forkRequest?.params).toMatchObject({
      threadId: "thread-1",
      model: "gpt-5.4",
      excludeTurns: true,
    });
    expect(forkRequest?.params).not.toHaveProperty("personality");

    const turnStart = readProtocolLog(logPath).find(
      (message) =>
        message.method === "turn/start" &&
        (message.params as { threadId?: string } | undefined)?.threadId ===
          "thread-1-fork",
    );
    expect(turnStart?.params).toMatchObject({
      input: [
        expect.objectContaining({
          type: "text",
          text_elements: [],
        }),
      ],
    });
  });

  it("preserves general context when continuing a session", async () => {
    const tempDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "mains-codex-driver-"),
    );
    tempDirs.push(tempDir);
    const logPath = path.join(tempDir, "protocol.jsonl");
    process.env.MAINS_CODEX_FIXTURE_LOG = logPath;

    const driver = createCodexDriver({
      binary: fixtureBinary,
      timeout: 500,
    });
    drivers.push(driver);
    await driver.createSession(request("run-continue-context"));

    const acquired = await driver.resumeSession?.({
      runId: "run-continue-context",
      accountId: "account-1",
      execution: {
        workspaceId: "workspace-1",
        cwd: process.cwd(),
      },
      message: "Continue with this evidence",
      context: [{
        kind: "file",
        ref: "src/auth.ts",
        content: "export const authEnabled = true;",
      }],
    });
    expect(acquired).toBeDefined();
    await driver.executePrompt(
      acquired!.session,
      acquired!.prompt,
      async () => undefined,
      new AbortController().signal,
    );

    const turnStart = readProtocolLog(logPath).find(
      (message) => message.method === "turn/start",
    );
    const input = (
      turnStart?.params as {
        input?: Array<{ type?: string; text?: string }>;
      } | undefined
    )?.input;
    expect(input?.[0]?.text).toContain(
      "[file: src/auth.ts]\nexport const authEnabled = true;",
    );
    expect(input?.[0]?.text).toContain(
      "Continue with this evidence",
    );
  });

  it("preserves general context when forking a session", async () => {
    const tempDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "mains-codex-driver-"),
    );
    tempDirs.push(tempDir);
    const logPath = path.join(tempDir, "protocol.jsonl");
    process.env.MAINS_CODEX_FIXTURE_LOG = logPath;

    const driver = createCodexDriver({
      binary: fixtureBinary,
      timeout: 500,
    });
    drivers.push(driver);
    await driver.createSession(request("run-fork-context-source"));

    const acquired = await driver.forkSession?.({
      runId: "run-fork-context-target",
      sourceRunId: "run-fork-context-source",
      accountId: "account-1",
      execution: {
        workspaceId: "workspace-1",
        cwd: process.cwd(),
      },
      message: "Fork with this evidence",
      context: [{
        kind: "diff",
        ref: "HEAD~1",
        content: "+ const enabled = true;",
      }],
    });
    expect(acquired).toBeDefined();
    await driver.executePrompt(
      acquired!.session,
      acquired!.prompt,
      async () => undefined,
      new AbortController().signal,
    );

    const turnStart = readProtocolLog(logPath).find(
      (message) =>
        message.method === "turn/start" &&
        (
          message.params as { threadId?: string } | undefined
        )?.threadId === "thread-1-fork",
    );
    const input = (
      turnStart?.params as {
        input?: Array<{ type?: string; text?: string }>;
      } | undefined
    )?.input;
    expect(input?.[0]?.text).toContain(
      "[diff: HEAD~1]\n+ const enabled = true;",
    );
    expect(input?.[0]?.text).toContain(
      "Fork with this evidence",
    );
  });

  it("routes concurrent run events by thread without handler interference", async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "mains-codex-driver-"));
    tempDirs.push(tempDir);
    process.env.MAINS_CODEX_FIXTURE_LOG = path.join(tempDir, "protocol.jsonl");

    const driver = createCodexDriver({
      binary: fixtureBinary,
      timeout: 500,
    });
    drivers.push(driver);

    const requestA = request("run-parallel-a");
    requestA.goal = "parallel plan slow A";
    const requestB = request("run-parallel-b");
    requestB.goal = "parallel plan fast B";
    const [acquiredA, acquiredB] = await Promise.all([
      driver.createSession(requestA),
      driver.createSession(requestB),
    ]);
    const eventsA: unknown[] = [];
    const eventsB: unknown[] = [];

    const [outcomeA, outcomeB] = await Promise.all([
      driver.executePrompt(
        acquiredA.session,
        acquiredA.prompt,
        async (event) => {
          eventsA.push(event);
        },
        new AbortController().signal,
      ),
      driver.executePrompt(
        acquiredB.session,
        acquiredB.prompt,
        async (event) => {
          eventsB.push(event);
        },
        new AbortController().signal,
      ),
    ]);

    expect(outcomeA.status).toBe("succeeded");
    expect(outcomeB.status).toBe("succeeded");
    expect(eventsA.some((event) => (
      event as { content?: string }
    ).content === "parallel plan slow A")).toBe(true);
    expect(eventsA.some((event) => (
      event as { content?: string }
    ).content === "parallel plan fast B")).toBe(false);
    expect(eventsB.some((event) => (
      event as { content?: string }
    ).content === "parallel plan fast B")).toBe(true);
    expect(eventsB.some((event) => (
      event as { content?: string }
    ).content === "parallel plan slow A")).toBe(false);
    expect(eventsA).toContainEqual({
      type: "plan_update",
      providerTurnId: "turn-thread-1",
      explanation: "Working on parallel plan slow A",
      steps: [{
        step: "parallel plan slow A",
        status: "in_progress",
      }],
    });
    expect(eventsA).not.toContainEqual(
      expect.objectContaining({
        type: "plan_update",
        providerTurnId: "turn-thread-2",
      }),
    );
    expect(eventsB).toContainEqual({
      type: "plan_update",
      providerTurnId: "turn-thread-2",
      explanation: "Working on parallel plan fast B",
      steps: [{
        step: "parallel plan fast B",
        status: "in_progress",
      }],
    });
    expect(eventsB).not.toContainEqual(
      expect.objectContaining({
        type: "plan_update",
        providerTurnId: "turn-thread-1",
      }),
    );
  });

  it("waits for the parent turn after a subagent turn completes", async () => {
    const tempDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "mains-codex-driver-"),
    );
    tempDirs.push(tempDir);
    process.env.MAINS_CODEX_FIXTURE_LOG = path.join(
      tempDir,
      "protocol.jsonl",
    );

    const driver = createCodexDriver({
      binary: fixtureBinary,
      timeout: 500,
    });
    drivers.push(driver);
    const subagentRequest = request("run-subagent-completion");
    subagentRequest.goal = "subagent completion";
    const acquired = await driver.createSession(subagentRequest);
    let settled = false;
    const outcomePromise = driver
      .executePrompt(
        acquired.session,
        acquired.prompt,
        async () => undefined,
        new AbortController().signal,
      )
      .finally(() => {
        settled = true;
      });

    await new Promise((resolve) => setTimeout(resolve, 35));
    expect(settled).toBe(false);
    await expect(outcomePromise).resolves.toMatchObject({
      status: "succeeded",
    });
  });

  it("finalizes duplicate parent completion notifications once", async () => {
    const tempDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "mains-codex-driver-"),
    );
    tempDirs.push(tempDir);
    process.env.MAINS_CODEX_FIXTURE_LOG = path.join(
      tempDir,
      "protocol.jsonl",
    );

    const driver = createCodexDriver({
      binary: fixtureBinary,
      timeout: 500,
    });
    drivers.push(driver);
    const duplicateRequest = request("run-duplicate-completion");
    duplicateRequest.goal = "duplicate completion";
    const acquired = await driver.createSession(duplicateRequest);
    const events: Array<Record<string, unknown>> = [];

    const outcome = await driver.executePrompt(
      acquired.session,
      acquired.prompt,
      async (event) => {
        events.push(event as unknown as Record<string, unknown>);
      },
      new AbortController().signal,
    );

    expect(outcome.status).toBe("succeeded");
    expect(
      events.filter(
        (event) =>
          event.content === "Final answer" &&
          event.ephemeral !== true,
      ),
    ).toHaveLength(1);
  });

  it("keeps a replacement driver session alive when the previous driver shuts down", async () => {
    const tempDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "mains-codex-driver-"),
    );
    tempDirs.push(tempDir);
    process.env.MAINS_CODEX_FIXTURE_LOG = path.join(
      tempDir,
      "protocol.jsonl",
    );

    const previousDriver = createCodexDriver({
      binary: fixtureBinary,
      timeout: 500,
    });
    const replacementDriver = createCodexDriver({
      binary: fixtureBinary,
      timeout: 500,
    });
    drivers.push(previousDriver, replacementDriver);

    await previousDriver.createSession(
      request("run-previous-driver"),
    );
    await replacementDriver.createSession(
      request("run-replacement-driver"),
    );

    await previousDriver.shutdown?.();

    await expect(
      replacementDriver.canResumeSession?.(
        "run-replacement-driver",
      ),
    ).resolves.toBe(true);
  });

  it("does not start a turn when execution is already aborted", async () => {
    const tempDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "mains-codex-driver-"),
    );
    tempDirs.push(tempDir);
    const logPath = path.join(tempDir, "protocol.jsonl");
    process.env.MAINS_CODEX_FIXTURE_LOG = logPath;

    const driver = createCodexDriver({
      binary: fixtureBinary,
      timeout: 500,
    });
    drivers.push(driver);

    const acquired = await driver.createSession(
      request("run-already-aborted"),
    );
    const abortController = new AbortController();
    abortController.abort();

    const outcome = await driver.executePrompt(
      acquired.session,
      acquired.prompt,
      async () => undefined,
      abortController.signal,
    );

    expect(outcome.status).toBe("canceled");
    expect(
      readProtocolLog(logPath).filter(
        (message) => message.method === "turn/start",
      ),
    ).toHaveLength(0);
  });

  it("interrupts the Codex turn when execution times out", async () => {
    const tempDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "mains-codex-driver-"),
    );
    tempDirs.push(tempDir);
    const logPath = path.join(tempDir, "protocol.jsonl");
    process.env.MAINS_CODEX_FIXTURE_LOG = logPath;

    const driver = createCodexDriver({
      binary: fixtureBinary,
      timeout: 40,
    });
    drivers.push(driver);
    const timeoutRequest = request("run-timeout-interrupt");
    timeoutRequest.goal = "timeout turn";
    const acquired = await driver.createSession(timeoutRequest);

    const outcome = await driver.executePrompt(
      acquired.session,
      acquired.prompt,
      async () => undefined,
      new AbortController().signal,
    );

    expect(outcome).toMatchObject({
      status: "failed",
      summary: "Codex run timed out after 40ms",
    });
    expect(
      readProtocolLog(logPath).find(
        (message) => message.method === "turn/interrupt",
      )?.params,
    ).toEqual({
      threadId: "thread-1",
      turnId: "turn-thread-1",
    });
  });

  it("keeps the app-server open for the last interrupt acknowledgement during shutdown", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const driver = createCodexDriver({ binary: fixtureBinary, timeout: 2000 });
    drivers.push(driver);
    const acquired = await driver.createSession({ ...request("shutdown-abort"), goal: "timeout turn" });
    const controller = new AbortController();
    const events: Array<Record<string, unknown>> = [];
    const execution = driver.executePrompt(acquired.session, acquired.prompt, async (event) => {
      events.push(event as unknown as Record<string, unknown>);
    }, controller.signal);
    await waitForDriverEvent(events, (event) => event.type === "context_usage", "live turn");
    controller.abort();
    await driver.shutdown!();
    await expect(execution).resolves.toMatchObject({ status: "canceled" });
    expect(warn).not.toHaveBeenCalledWith("[CodexDriver]", expect.stringContaining("Failed to interrupt turn"), expect.anything());
  });

  it("finalizes an aborted active turn without waiting for timeout", async () => {
    const tempDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "mains-codex-driver-"),
    );
    tempDirs.push(tempDir);
    const logPath = path.join(tempDir, "protocol.jsonl");
    process.env.MAINS_CODEX_FIXTURE_LOG = logPath;

    const driver = createCodexDriver({
      binary: fixtureBinary,
      timeout: 500,
    });
    drivers.push(driver);
    const abortRequest = request("run-active-abort");
    abortRequest.goal = "timeout turn";
    const acquired = await driver.createSession(abortRequest);
    const abortController = new AbortController();
    const startedAt = Date.now();
    const outcomePromise = driver.executePrompt(
      acquired.session,
      acquired.prompt,
      async () => undefined,
      abortController.signal,
    );

    await waitForProtocolMessage(
      logPath,
      (message) => message.method === "turn/start",
    );
    await new Promise((resolve) => setTimeout(resolve, 25));
    abortController.abort();
    const outcome = await outcomePromise;

    expect(outcome.status).toBe("canceled");
    expect(Date.now() - startedAt).toBeLessThan(300);
    expect(
      readProtocolLog(logPath).some(
        (message) => message.method === "turn/interrupt",
      ),
    ).toBe(true);
  });

  it("interrupts active subagents and gives Luna an explicit resume path on continue", async () => {
    const tempDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "mains-codex-driver-"),
    );
    tempDirs.push(tempDir);
    const logPath = path.join(tempDir, "protocol.jsonl");
    process.env.MAINS_CODEX_FIXTURE_LOG = logPath;

    const driver = createCodexDriver({
      binary: fixtureBinary,
      timeout: 500,
    });
    drivers.push(driver);
    const runId = "run-subagent-abort-continue";
    const abortRequest = request(runId);
    abortRequest.goal = "active subagent timeout turn";
    const acquired = await driver.createSession(abortRequest);
    const firstEvents: Array<Record<string, unknown>> = [];
    const abortController = new AbortController();
    const outcomePromise = driver.executePrompt(
      acquired.session,
      acquired.prompt,
      async (event) => {
        firstEvents.push(event as unknown as Record<string, unknown>);
      },
      abortController.signal,
    );

    await waitForProtocolMessage(
      logPath,
      (message) => message.method === "turn/start",
    );
    // Wait for "running", not "invoked". The spawn item that produces
    // "invoked" arrives one notification *before* the child's turn/started,
    // and it is that turn/started which records the child's activeTurnId —
    // the field interruptRunTurns needs to target it. Aborting on "invoked"
    // races the two, and loses whenever the notifications land in separate
    // stdin chunks.
    await waitForDriverEvent(
      firstEvents,
      (event) =>
        event.type === "subagent" &&
        event.phase === "running" &&
        event.agentId === "thread-1-child",
      "the child subagent's turn to start",
    );

    abortController.abort();
    await expect(outcomePromise).resolves.toMatchObject({ status: "canceled" });

    // The outcome resolving does NOT mean both interrupts are on disk. The
    // fixture answers the parent's turn/interrupt by emitting the parent's
    // turn/completed, which finalizes the run — it can do that before it has
    // even read the child's interrupt off stdin, and the log is written by
    // that separate process. Reading once here saw only the parent on ubuntu
    // CI while the child's line landed microseconds later. Wait for it.
    await waitForProtocolMessage(
      logPath,
      (message) =>
        message.method === "turn/interrupt" &&
        (message.params as { threadId?: string } | undefined)?.threadId ===
          "thread-1-child",
      2000,
    );

    const interruptedTurns = readProtocolLog(logPath)
      .filter((message) => message.method === "turn/interrupt")
      .map((message) => message.params);
    expect(interruptedTurns).toEqual(
      expect.arrayContaining([
        {
          threadId: "thread-1",
          turnId: "turn-thread-1",
        },
        {
          threadId: "thread-1-child",
          turnId: "turn-thread-1-child",
        },
      ]),
    );

    await driver.cleanup?.(acquired.session);
    const continued = await driver.resumeSession?.({
      runId,
      accountId: "account-1",
      execution: {
        workspaceId: "workspace-1",
        cwd: process.cwd(),
      },
      message: "continue interrupted subagent",
    });
    expect(continued).toBeDefined();

    const continuedEvents: Array<Record<string, unknown>> = [];
    const continuedOutcome = await driver.executePrompt(
      continued!.session,
      continued!.prompt,
      async (event) => {
        continuedEvents.push(event as unknown as Record<string, unknown>);
      },
      new AbortController().signal,
    );

    const continuedTurnStart = readProtocolLog(logPath)
      .filter((message) => message.method === "turn/start")
      .at(-1);
    const continuedInput = (
      continuedTurnStart?.params as
        | { input?: Array<{ type?: string; text?: string }> }
        | undefined
    )?.input;
    const continuedPrompt = continuedInput?.find(
      (item) => item.type === "text",
    )?.text;
    expect(continuedPrompt).toContain("<mains_interrupted_subagents>");
    expect(continuedPrompt).toContain("thread-1-child");
    expect(continuedPrompt).toContain("resume_agent");
    expect(continuedPrompt).toContain("send_input");

    expect(continuedOutcome.status).toBe("succeeded");
    expect(continuedEvents).toContainEqual(
      expect.objectContaining({
        type: "tool_call",
        toolName: "resumeCollabAgent",
      }),
    );
    expect(continuedEvents).toContainEqual(
      expect.objectContaining({
        type: "subagent",
        phase: "running",
        agentId: "thread-1-child",
        parentToolUseId: "spawn-thread-1-child",
      }),
    );
    expect(continuedEvents).toContainEqual(
      expect.objectContaining({
        type: "subagent",
        phase: "completed",
        agentId: "thread-1-child",
        parentToolUseId: "spawn-thread-1-child",
        result: "Continued child result",
      }),
    );
    expect(
      readProtocolLog(logPath).filter(
        (message) => message.method === "thread/resume",
      ).at(-1)?.params,
    ).toMatchObject({ threadId: "thread-1" });
    expect(
      readProtocolLog(logPath).some(
        (message) =>
          message.method === "thread/delete" ||
          message.method === "thread/archive",
      ),
    ).toBe(false);
  });

  it(
    "fails pending RPCs on exit and can acquire a replacement server",
    async () => {
      const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "mains-codex-driver-"));
      tempDirs.push(tempDir);
      const logPath = path.join(tempDir, "protocol.jsonl");
      process.env.MAINS_CODEX_FIXTURE_LOG = logPath;

      const driver = createCodexDriver({
        binary: fixtureBinary,
        timeout: 500,
      });
      drivers.push(driver);

      const crashRequest = request("run-crash");
      crashRequest.goal = "crash before response";
      const acquired = await driver.createSession(crashRequest);
      const startedAt = Date.now();
      const outcome = await driver.executePrompt(
        acquired.session,
        acquired.prompt,
        async () => undefined,
        new AbortController().signal,
      );

      expect(outcome.status).toBe("failed");
      expect(outcome.summary).toMatch(/app-server.*(?:exit|close)/i);
      expect(Date.now() - startedAt).toBeLessThan(1000);
      const gate = path.join(tempDir, "replacement-ready");
      vi.stubEnv("MAINS_CODEX_FIXTURE_INITIALIZE_GATE", gate);
      const replacement = driver.createSession(request("run-after-crash"));
      const settled = Promise.allSettled([replacement]);
      try {
        await vi.waitFor(() => expect(readProtocolLog(logPath).filter((m) => m.method === "initialize")).toHaveLength(2), { timeout: 2000 });
        await expect(driver.getGoal?.("run-crash")).resolves.toBeNull();
        expect(readProtocolLog(logPath).filter((m) => m.method === "thread/goal/get")).toHaveLength(0);
      } finally {
        fs.writeFileSync(gate, "ready");
        await settled;
      }
      await expect(replacement).resolves.toBeDefined();
    },
    35_000,
  );

  it("surfaces managed-network context in command approvals", async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "mains-codex-driver-"));
    tempDirs.push(tempDir);
    process.env.MAINS_CODEX_FIXTURE_LOG = path.join(tempDir, "protocol.jsonl");

    const driver = createCodexDriver({
      binary: fixtureBinary,
      timeout: 500,
    });
    drivers.push(driver);

    const networkRequest = request("run-network-approval");
    networkRequest.goal = "network approval";
    const acquired = await driver.createSession(networkRequest);
    const outcome = await driver.executePrompt(
      acquired.session,
      acquired.prompt,
      async () => undefined,
      new AbortController().signal,
    );

    expect(outcome.status).toBe("succeeded");
    expect(approvalHarness.requests).toContainEqual(
      expect.objectContaining({
        runId: "run-network-approval",
        toolName: "Bash",
        toolInput: expect.objectContaining({
          command: "Network access: https://api.example.com",
          networkApprovalContext: {
            host: "api.example.com",
            protocol: "https",
          },
          proposedNetworkPolicyAmendments: [{
            host: "api.example.com",
            action: "allow",
          }],
        }),
      }),
    );
  });

  it("declines a late permission request with the permission response shape", async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "mains-codex-driver-"));
    tempDirs.push(tempDir);
    const logPath = path.join(tempDir, "protocol.jsonl");
    process.env.MAINS_CODEX_FIXTURE_LOG = logPath;

    const driver = createCodexDriver({
      binary: fixtureBinary,
      timeout: 500,
    });
    drivers.push(driver);

    const lateRequest = request("run-late-permission");
    lateRequest.goal = "late permission";
    const acquired = await driver.createSession(lateRequest);
    const outcome = await driver.executePrompt(
      acquired.session,
      acquired.prompt,
      async () => undefined,
      new AbortController().signal,
    );
    expect(outcome.status).toBe("succeeded");

    const response = await waitForProtocolMessage(
      logPath,
      (message) => message.id === 901 && !("method" in message),
    );
    expect(response).toMatchObject({
      result: {
        permissions: {},
        scope: "turn",
      },
    });
    expect(response?.result).not.toHaveProperty("decision");
  });

  it.each([
    [undefined, "decline", null],
    ['{"calendarId":"work"}', "accept", { calendarId: "work" }],
    ["cancel", "cancel", null],
  ])("responds to a native MCP form with %s as %s", async (answer, action, content) => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "mains-codex-driver-"));
    tempDirs.push(tempDir);
    const logPath = path.join(tempDir, "protocol.jsonl");
    process.env.MAINS_CODEX_FIXTURE_LOG = logPath;
    approvalHarness.formAnswer = answer;

    const driver = createCodexDriver({
      binary: fixtureBinary,
      timeout: 500,
    });
    drivers.push(driver);

    const mcpRequest = request("run-mcp-form");
    mcpRequest.goal = "mcp required form";
    const acquired = await driver.createSession(mcpRequest);
    const outcome = await driver.executePrompt(
      acquired.session,
      acquired.prompt,
      async () => undefined,
      new AbortController().signal,
    );
    expect(outcome.status).toBe("succeeded");

    const response = await waitForProtocolMessage(
      logPath,
      (message) => message.id === 903 && !("method" in message),
    );
    expect(response).toMatchObject({
      result: {
        action,
        content,
        _meta: null,
      },
    });
    expect(approvalHarness.requests).toContainEqual(expect.objectContaining({
      kind: "elicitation", serverName: "calendar", elicitationMode: "form",
      question: "Choose a calendar.",
      requestedSchema: expect.objectContaining({ required: ["calendarId"] }),
    }));
  });

  it("answers currentTime/read with epoch seconds", async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "mains-codex-driver-"));
    tempDirs.push(tempDir);
    const logPath = path.join(tempDir, "protocol.jsonl");
    process.env.MAINS_CODEX_FIXTURE_LOG = logPath;

    const driver = createCodexDriver({
      binary: fixtureBinary,
      timeout: 500,
    });
    drivers.push(driver);

    const timeRequest = request("run-current-time");
    timeRequest.goal = "current time";
    const acquired = await driver.createSession(timeRequest);
    const outcome = await driver.executePrompt(
      acquired.session,
      acquired.prompt,
      async () => undefined,
      new AbortController().signal,
    );
    expect(outcome.status).toBe("succeeded");

    const response = await waitForProtocolMessage(
      logPath,
      (message) => message.id === 904 && !("method" in message),
    );
    expect(response?.result).toEqual({
      currentTimeAt: expect.any(Number),
    });
  });
});
