import { once } from "node:events";
import fs from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { text } from "node:stream/consumers";
import { expect, it, vi } from "vitest";
import type { AcquiredSession, CodexAdapterConfig, WorkRunRequest } from "../../../../../shared/adapter.types";
import { createCodexDriver } from "./codex.driver";

// Run with CODEX_BINARY set to the CLI path to exercise the real app server.
const binary = process.env.CODEX_BINARY;
type ResponsesTool = { type: string; external_web_access?: boolean };

it.skipIf(!binary)("checks input history and Web Search on a real Codex thread, its continuation, and its fork", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mains-native-codex-"));
  const home = path.join(root, "codex");
  const cwd = path.join(root, "workspace");
  const webSearchRequests: ResponsesTool[][] = [];
  const api = createServer(async (request, response) => {
    if (request.method !== "POST" || request.url !== "/v1/responses") {
      response.writeHead(404).end();
      return;
    }
    try {
      const { tools } = JSON.parse(await text(request)) as { tools: ResponsesTool[] };
      webSearchRequests.push(tools.filter((tool) => tool.type === "web_search"));
      const result = {
        id: `resp_mains_smoke_${webSearchRequests.length}`,
        status: "completed",
        output: [],
        usage: {
          input_tokens: 5,
          input_tokens_details: { cached_tokens: 0 },
          output_tokens: 0,
          output_tokens_details: { reasoning_tokens: 0 },
          total_tokens: 5,
        },
      };
      const events = [
        { type: "response.created", response: { ...result, status: "in_progress" } },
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
  const driver = createCodexDriver({ ...config });
  try {
    api.listen(0, "127.0.0.1");
    await once(api, "listening");
    const apiUrl = `http://127.0.0.1:${(api.address() as AddressInfo).port}/v1`;
    fs.mkdirSync(home);
    fs.mkdirSync(cwd);
    fs.writeFileSync(path.join(home, "config.toml"), [
      `openai_base_url = "${apiUrl}"`,
      `chatgpt_base_url = "${apiUrl}"`,
      "check_for_update_on_startup = false",
      'model_provider = "mains-smoke"',
      "[model_providers.mains-smoke]",
      'name = "Mains smoke"',
      `base_url = "${apiUrl}"`,
      'env_key = "OPENAI_API_KEY"',
      "supports_websockets = false",
      "[features]",
      "apps = false",
      "plugins = false",
    ].join("\n"));
    vi.stubEnv("CODEX_HOME", home);
    vi.stubEnv("OPENAI_BASE_URL", apiUrl);
    vi.stubEnv("NO_PROXY", "127.0.0.1,localhost");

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

    await expect(driver.getInputStatus!(request.runId, clientUserMessageId, created.sessionId))
      .resolves.toEqual({ accepted: true, turnId: resumedTurnId });
    await expect(driver.getInputStatus!(request.runId, "never-submitted", created.sessionId))
      .resolves.toEqual({ accepted: false });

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
  } finally {
    try {
      await driver.shutdown?.();
    } finally {
      const closed = new Promise<void>((resolve) => api.close(() => resolve()));
      api.closeAllConnections();
      await closed;
      vi.unstubAllEnvs();
      fs.rmSync(root, { recursive: true, force: true });
    }
  }
}, 35_000);
