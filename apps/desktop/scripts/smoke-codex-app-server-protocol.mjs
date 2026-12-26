#!/usr/bin/env node

import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

const configuredBinary = process.env.CODEX_BINARY || "codex";
const codexBinary = configuredBinary === path.basename(configuredBinary) ? configuredBinary : path.resolve(configuredBinary);
const minimumVersion = "0.153.0";
const temporaryRoot = fs.mkdtempSync(
  path.join(os.tmpdir(), "mains-codex-smoke-"),
);

function numericVersion(version) {
  const match = version.match(/(\d+)\.(\d+)\.(\d+)/);
  if (!match) throw new Error(`Could not parse Codex CLI version: ${version}`);
  return match.slice(1).map(Number);
}

function compareVersions(left, right) {
  const leftParts = numericVersion(left);
  const rightParts = numericVersion(right);
  for (let index = 0; index < leftParts.length; index += 1) {
    if (leftParts[index] !== rightParts[index]) {
      return leftParts[index] < rightParts[index] ? -1 : 1;
    }
  }
  return 0;
}

function supportsAccountVoiceSettings(version) {
  return compareVersions(version, "0.174.0") >= 0 && !version.includes("0.174.0-");
}

function supportsRateLimitSummary(version) {
  return compareVersions(version, "0.167.0") >= 0 && !version.includes("0.167.0-");
}

function supportsMcpServerFilter(version) {
  return compareVersions(version, "0.167.0") >= 0 && !version.includes("0.167.0-");
}

function supportsMcpConnectorFilter(version) {
  return compareVersions(version, "0.174.0") >= 0 && !version.includes("0.174.0-");
}

function supportsVoicePreviews(version) {
  return compareVersions(version, "0.176.0") >= 0 && !version.includes("0.176.0-");
}

function supportsCompactDiscovery(version) {
  return compareVersions(version, "0.180.0") >= 0 && !version.includes("0.180.0-");
}

function readBinding(relativePath) {
  return fs.readFileSync(path.join(temporaryRoot, relativePath), "utf8");
}

function assertContains(relativePath, snippets) {
  const source = readBinding(relativePath);
  for (const snippet of snippets) {
    if (!source.includes(snippet)) {
      throw new Error(
        `${relativePath} no longer contains required protocol shape: ${snippet}`,
      );
    }
  }
}

function assertTurnHistory(version) {
  assertContains("v2/ThreadTurnsListParams.ts", [
    "threadId: string", "cursor?: string | null", "limit?: number | null",
    "sortDirection?: SortDirection | null", "itemsView?: TurnItemsView | null",
  ]);
  assertContains("v2/SortDirection.ts", ['"desc"']);
  assertContains("v2/TurnItemsView.ts", ['"full"']);

  // Follow both array element types. Their names can change independently
  // without changing the wire fields used by getInputStatus.
  const page = readBinding("v2/ThreadTurnsListResponse.ts");
  assert.match(page, /\bnextCursor:\s*string \| null\s*[,;}]/, "thread/turns/list must return nextCursor");
  const turnType = page.match(/\bdata:\s*Array<(\w+)>\s*[,;}]/)?.[1];
  assert.ok(turnType, "thread/turns/list must return data[]");

  const turn = readBinding(`v2/${turnType}.ts`);
  assert.match(turn, /\bid:\s*string\s*[,;}]/, "thread/turns/list must return a string id for each turn");
  assert.match(turn, /\bitemsView:\s*TurnItemsView\b/, "thread/turns/list must report the returned items view");
  const itemType = turn.match(/\bitems:\s*Array<(\w+)>\s*[,;}]/)?.[1];
  assert.ok(itemType, "thread/turns/list must return items[] for each turn");

  const item = readBinding(`v2/${itemType}.ts`);
  assert.match(
    item,
    /"type":\s*"userMessage"[^}]*\bclientId:\s*string \| null\s*[,;}]/,
    "thread/turns/list must expose userMessage.clientId",
  );

  // 0.176 exposes metadata for searches, but not for steering inputs.
  if (compareVersions(version, "0.177.0") >= 0 && !version.includes("0.177.0-")) {
    assertContains("v2/TurnItemsView.ts", ['"summary"']);
    assertContains("v2/TurnStatus.ts", ['"completed"', '"inProgress"']);
    assert.match(turn, /\bmetadata:\s*\w+\s*\| null\b/, "summary turns must expose nullable metadata");
    assertContains("ClientRequest.ts", ['"method": "thread/metadata/list"']);
    assertContains("v2/ThreadMetadataListParams.ts", ["threadId: string", "turnId?: string | null", "cursor?: string | null"]);
    assertContains("v2/ThreadMetadataListResponse.ts", ["nextCursor: string | null", "unavailableTurnIds: Array<string>"]);
    assertContains("v2/ThreadMetadataEntry.ts", ["turnId: string", "record:"]);
    assertContains("v2/ThreadTurnMetadataRecord.ts", ['"type": "steer"', '"type": "steerInlineImage"', "clientId?: string"]);
    assertContains("v2/ThreadTurnMetadataSteer.ts", ["contentIndex: number", "clientId?: string"]);
  }
}

async function smokeRuntime(cliVersion) {
  const codexHome = path.join(temporaryRoot, "codex-home");
  const cwd = path.join(temporaryRoot, "workspace");
  fs.mkdirSync(codexHome);
  fs.mkdirSync(cwd);
  const peer = fileURLToPath(new URL("../../../packages/backend/test/fixtures/mcp-scope-server.mjs", import.meta.url));
  const servers = ["mains_scope_a", "mains_scope_b"];
  fs.writeFileSync(path.join(codexHome, "config.toml"), servers.map(name => [
    `[mcp_servers.${name}]`, `command = ${JSON.stringify(process.execPath)}`, `args = ${JSON.stringify([peer])}`,
  ].join("\n")).join("\n"));
  const child = spawn(codexBinary, ["app-server", "-c", "check_for_update_on_startup=false"], {
    cwd,
    env: { ...process.env, CODEX_HOME: codexHome, OPENAI_API_KEY: "", CODEX_API_KEY: "" },
    stdio: ["pipe", "pipe", "pipe"],
  });
  const exited = new Promise((resolve) => child.once("close", resolve));
  const output = readline.createInterface({
    input: child.stdout,
    crlfDelay: Infinity,
  });
  const pending = new Map();
  let nextId = 1;
  let stderr = "";
  child.stderr.on("data", (chunk) => {
    stderr += chunk.toString();
  });
  output.on("line", (line) => {
    if (!line.trim()) return;
    const message = JSON.parse(line);
    if (!("id" in message) || "method" in message) return;
    const waiter = pending.get(String(message.id));
    if (!waiter) return;
    pending.delete(String(message.id));
    if (message.error) {
      waiter.reject(
        Object.assign(new Error(
          `${message.error.message} (code: ${message.error.code ?? "unknown"})`,
        ), { code: message.error.code }),
      );
    } else {
      waiter.resolve(message.result);
    }
  });

  const request = (method, params) => {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(String(id));
        reject(new Error(`Timed out waiting for ${method}. ${stderr}`));
      }, 10_000);
      pending.set(String(id), {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
      child.stdin.write(
        `${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`,
      );
    });
  };

  try {
    const initialized = await request("initialize", {
      clientInfo: {
        name: "mains-ci-smoke",
        title: "Mains CI smoke",
        version: "0.4.2",
      },
      capabilities: {
        experimentalApi: true,
        requestAttestation: false,
        ...(compareVersions(cliVersion, "0.167.0") >= 0 ? { requiredHumanApproval: true } : {}),
      },
    });
    for (const field of [
      "userAgent",
      "codexHome",
      "platformFamily",
      "platformOs",
    ]) {
      if (typeof initialized?.[field] !== "string") {
        throw new Error(`initialize response is missing ${field}`);
      }
    }
    child.stdin.write(
      `${JSON.stringify({ jsonrpc: "2.0", method: "initialized" })}\n`,
    );

    const compact = supportsCompactDiscovery(cliVersion);
    const features = await request("experimentalFeature/list", compact ? { names: ["plugins"], compact: true } : { limit: 100 });
    if (!Array.isArray(features?.data)) {
      throw new Error("experimentalFeature/list did not return data[]");
    }
    if (compact) {
      assert.equal(features.data.length, 0);
      assert.equal(features.states?.length, 1);
      const [feature] = features.states;
      assert.equal(Array.isArray(feature) ? feature[0] : feature.name, "plugins");
      assert.equal(typeof (Array.isArray(feature) ? feature[2] : feature.enabled), "boolean");
      assert.equal(features.nextCursor, null);
    }
    const settings = await request("config/read", { cwd, includeLayers: false, ...(compact && { excludeOrigins: true }) });
    for (const name of servers) assert.equal(settings.config.mcp_servers[name].command, process.execPath);
    if (compact) assert.deepEqual(settings.origins, {});

    const skills = await request("skills/list", {
      cwds: [cwd],
      forceReload: false,
    });
    if (!Array.isArray(skills?.data)) {
      throw new Error("skills/list did not return data[]");
    }

    const models = await request("model/list", {});
    if (!Array.isArray(models?.data)) {
      throw new Error("model/list did not return data[]");
    }

    const hooks = await request("hooks/list", { cwds: [cwd] });
    const inventory = hooks?.data?.[0];
    if (!Array.isArray(inventory?.hooks) || !Array.isArray(inventory?.warnings) || !Array.isArray(inventory?.errors)) {
      throw new Error("hooks/list did not return a hook inventory");
    }

    // A signed-out server must reach the authentication check for both forms.
    const usageAuth = /authentication required to read rate limits/i;
    await assert.rejects(request("account/rateLimits/read"), usageAuth);
    if (supportsRateLimitSummary(cliVersion)) {
      await assert.rejects(request("account/rateLimits/read", { excludeResetCreditDetails: true }), usageAuth);
    }
    if (supportsAccountVoiceSettings(cliVersion)) {
      const params = supportsVoicePreviews(cliVersion) ? { spokenLanguage: "en" } : undefined;
      await assert.rejects(request("account/voiceSettings/read", params), /ChatGPT authentication required for voice settings/);
    } else {
      const { voices } = await request("thread/realtime/listVoices", {});
      const available = voices?.v3?.length ? voices.v3 : voices?.v1;
      assert.ok(Array.isArray(available) && available.length > 0, "thread/realtime/listVoices did not return a voice catalog");
    }

    try {
      const requirements = await request("configRequirements/read", undefined);
      if (!requirements || !("requirements" in requirements)) throw new Error("configRequirements/read did not return requirements");
    } catch (error) {
      if (error.code !== -32601) throw error;
    }
    try {
      const profiles = await request("permissionProfile/list", { cwd, limit: 100 });
      if (!Array.isArray(profiles?.data) || profiles.data.some((profile) => typeof profile.id !== "string" || typeof profile.allowed !== "boolean")) {
        throw new Error("permissionProfile/list did not return permission summaries");
      }
    } catch (error) {
      if (error.code !== -32601) throw error;
    }

    const started = await request("thread/start", {
      cwd,
      ephemeral: true,
      dynamicTools: [{
        type: "function",
        name: "mains_ci_smoke",
        description: "Validates the experimental dynamic-tool contract.",
        inputSchema: {
          type: "object",
          properties: {},
          additionalProperties: false,
        },
      }],
    });
    if (
      typeof started?.thread?.id !== "string" ||
      typeof started?.model !== "string"
    ) {
      throw new Error("thread/start did not return thread.id and model");
    }
    const filter = {
      threadId: started.thread.id, detail: "toolsAndAuthOnly", limit: 100,
      ...(supportsMcpServerFilter(cliVersion) ? { serverName: servers[0] } : {}),
      ...(supportsMcpConnectorFilter(cliVersion) ? { connectorId: "canvas" } : {}),
    };
    const statuses = await request("mcpServerStatus/list", filter);
    const fixtures = statuses.data.filter(({ name }) => servers.includes(name));
    assert.deepEqual(fixtures.map(({ name }) => name).sort(), filter.serverName ? [filter.serverName] : servers);
    for (const server of fixtures) {
      assert.deepEqual(Object.keys(server.tools).sort(), filter.connectorId ? ["canvas"] : ["calendar", "canvas"]);
    }
    if (filter.connectorId) {
      const missing = await request("mcpServerStatus/list", { ...filter, connectorId: "absent" });
      assert.deepEqual(missing.data.map(({ name, tools }) => [name, Object.keys(tools)]), [[filter.serverName, []]]);
    }
  } finally {
    output.close();
    child.kill("SIGTERM");
    const killTimer = setTimeout(() => child.kill("SIGKILL"), 3_000);
    await exited;
    clearTimeout(killTimer);
  }
}

try {
  const versionOutput = execFileSync(codexBinary, ["--version"], {
    encoding: "utf8",
  }).trim();
  if (compareVersions(versionOutput, minimumVersion) < 0) {
    throw new Error(
      `Codex CLI is below the Mains minimum ${minimumVersion}: ${versionOutput}`,
    );
  }

  execFileSync(
    codexBinary,
    [
      "app-server",
      "generate-ts",
      "--experimental",
      "--out",
      temporaryRoot,
    ],
    { stdio: "inherit" },
  );
  assertContains("InitializeCapabilities.ts", [
    "experimentalApi: boolean",
    "requestAttestation: boolean",
  ]);
  assertContains("ClientRequest.ts", [
    '"method": "initialize"',
    '"method": "thread/start"',
    '"method": "thread/resume"',
    '"method": "thread/fork"',
    '"method": "thread/unsubscribe"',
    '"method": "thread/turns/list"',
    '"method": "turn/start"',
    '"method": "turn/steer"',
    '"method": "skills/list"',
    '"method": "account/rateLimits/read"',
    '"method": "plugin/list"',
  ]);
  assertTurnHistory(versionOutput);
  assertContains("v2/ModelListParams.ts", ["cursor?: string | null"]);
  assertContains("v2/SkillsListParams.ts", [
    "cwds?: Array<string>",
    "forceReload?: boolean",
  ]);
  assertContains("v2/GetAccountRateLimitsResponse.ts", [
    "rateLimitsByLimitId:",
    "rateLimitResetCredits:",
  ]);
  if (supportsRateLimitSummary(versionOutput)) {
    assertContains("v2/GetAccountRateLimitsParams.ts", ["excludeResetCreditDetails?: boolean"]);
  }
  if (supportsCompactDiscovery(versionOutput)) {
    assertContains("v2/ExperimentalFeatureListParams.ts", ["names?: Array<string>", "compact?: boolean"]);
    assertContains("v2/ExperimentalFeatureListResponse.ts", ["states?: Array<ExperimentalFeatureState>"]);
    assertContains("v2/ConfigReadParams.ts", ["excludeOrigins?: boolean"]);
  }
  if (compareVersions(versionOutput, "0.175.0") >= 0 && !versionOutput.includes("0.175.0-")) {
    assertContains("v2/SpendControlLimitSnapshot.ts", ["unit: SpendControlUnit"]);
    assertContains("v2/SpendControlUnit.ts", ['"credit"', '"usd"']);
  }
  assertContains("v2/ThreadStartParams.ts", [
    "dynamicTools?: Array<DynamicToolSpec>",
  ]);
  assertContains("v2/DynamicToolSpec.ts", ['"type": "function"']);
  assertContains("v2/TurnStartParams.ts", [
    "collaborationMode?: CollaborationMode",
    "clientUserMessageId?: string | null",
  ]);
  assertContains("v2/TurnSteerParams.ts", [
    "threadId: string",
    "expectedTurnId: string",
    "clientUserMessageId?: string | null",
    "input: Array<UserInput>",
  ]);
  assertContains("v2/TurnSteerResponse.ts", ["turnId: string"]);
  // Voice is an experimental capability validated against the tested 0.160
  // snapshot, while ordinary text runs still support the older minimum CLI.
  if (compareVersions(versionOutput, "0.160.0") >= 0) {
    assertContains("ClientRequest.ts", [
      '"method": "thread/realtime/start"',
      '"method": "thread/realtime/stop"',
    ]);
    assertContains("v2/ThreadRealtimeStartParams.ts", [
      "outputModality: RealtimeOutputModality", "version?: RealtimeConversationVersion",
      "transport?: ThreadRealtimeStartTransport", "clientManagedHandoffs?: boolean",
    ]);
    assertContains("v2/ThreadRealtimeStartTransport.ts", ['"type": "webrtc"', "sdp: string"]);
    assertContains("RealtimeConversationVersion.ts", ['"v3"']);
  }
  if (compareVersions(versionOutput, "0.161.0") >= 0) {
    assertContains("v2/ThreadGoalSetParams.ts", ["origin?: ThreadGoalMutationOrigin | null"]);
    assertContains("v2/ThreadGoalClearParams.ts", ["origin?: ThreadGoalMutationOrigin | null"]);
    assertContains("v2/ThreadGoalMutationOrigin.ts", ['"user"', '"automatic"']);
    assertContains("v2/McpServerOauthLoginResponse.ts", ["loginId?: string"]);
    assertContains("v2/McpServerOauthLoginCompletedNotification.ts", ["loginId?: string | null"]);
  }
  if (compareVersions(versionOutput, "0.162.0") >= 0) {
    assertContains("MessagePhase.ts", ['"partial_answer"']);
    assertContains("v2/Turn.ts", ["rootTurnId: string | null"]);
    assertContains("v2/TurnStartParams.ts", ["parentTurnId?: string | null", "rootTurnId?: string | null"]);
    assertContains("v2/ThreadItem.ts", ['"type": "subAgentActivity"', "model: string | null", "reasoningEffort: ReasoningEffort | null"]);
  }
  if (compareVersions(versionOutput, "0.166.0") >= 0) {
    assertContains("ImageGenerationItem.ts", [
      "fileId: string", "result: string", "generationId: string | null",
      "inputImages?: Array<ImageGenerationInputImage>",
    ]);
    assertContains("v2/Account.ts", ['"type": "gcp"', "workspaceName: string | null"]);
  }
  if (compareVersions(versionOutput, "0.167.0") >= 0) {
    assertContains("ServerNotification.ts", [
      '"method": "item/fileChange/patchUpdated"', '"method": "skills/changed"',
      '"method": "model/safetyBuffering/updated"', '"method": "model/verification"',
      '"method": "item/autoApprovalReview/started"', '"method": "item/autoApprovalReview/completed"',
      '"method": "autoApprovalReview/strictReviewRequired"', '"method": "hook/started"', '"method": "hook/completed"',
    ]);
    assertContains("InitializeCapabilities.ts", ["requiredHumanApproval?: boolean"]);
    assertContains("v2/CommandExecutionApprovalKind.ts", ['"humanCommand"']);
    assertContains("v2/CommandExecutionRequestApprovalParams.ts", [
      "kind: CommandExecutionApprovalKind", "availableDecisions?: Array<CommandExecutionApprovalDecision>",
    ]);
    assertContains("v2/UserInput.ts", ['"type": "audio", } & ({ url: string, } | { fileId: string, })']);
    assertContains("ContentItem.ts", ['"type": "input_audio", } & ({ audio_url: string, } | { file_id: string, })']);
  }
  if (compareVersions(versionOutput, "0.169.0") >= 0) {
    assertContains("v2/ThreadItem.ts", ['"type": "agentMessage", moderation: AgentMessageModeration | null']);
  }
  if (compareVersions(versionOutput, "0.170.0") >= 0) {
    assertContains("v2/AgentMessageDisplay.ts", [
      '"mode": "show", version: 1', '"mode": "hide", version: 1', '"mode": "block", version: 1',
    ]);
  }
  if (compareVersions(versionOutput, "0.171.0") >= 0) {
    assertContains("ClientRequest.ts", ['"method": "thread/realtime/list"']);
    assertContains("v2/ThreadRealtimeListResponse.ts", ["nextCursor: string | null", "coverage: ThreadRealtimeCoverage"]);
    assertContains("v2/ThreadRealtimeItem.ts", ['"type": "frame"', "observedAtMs?: number"]);
  }
  if (supportsAccountVoiceSettings(versionOutput)) {
    assertContains("ClientRequest.ts", ['"method": "account/voiceSettings/read"', '"method": "account/voiceSettings/write"']);
    assertContains("v2/AccountVoiceSettingsReadResponse.ts", ["selected: string", "voices: Array<AccountVoiceOption>"]);
    assertContains("v2/AccountVoiceSettingsWriteParams.ts", ["voice: string"]);
    if (supportsVoicePreviews(versionOutput)) {
      assertContains("v2/AccountVoiceSettingsReadParams.ts", ["spokenLanguage?: string | null"]);
      assertContains("v2/AccountVoiceOption.ts", ["accent: string | null", "description: string | null", "previewUrl: string | null"]);
    }
  }
  assertContains("v2/ListMcpServerStatusParams.ts", [
    "threadId?: string | null", "detail?: McpServerStatusDetail",
    ...(supportsMcpServerFilter(versionOutput) ? ["serverName?: string | null"] : []),
    ...(supportsMcpConnectorFilter(versionOutput) ? ["connectorId?: string | null", "environmentId?: string | null"] : []),
  ]);
  if (supportsMcpConnectorFilter(versionOutput)) {
    for (const binding of ["McpServerStatus", "McpResourceReadParams", "McpServerToolCallParams"]) {
      assertContains(`v2/${binding}.ts`, ["environmentId?: string | null"]);
    }
  }
  assertContains("v2/McpResourceReadParams.ts", [
    "threadId?: string | null",
    "originCallId?: string | null",
    "server: string",
    "uri: string",
  ]);
  assertContains("ServerNotification.ts", ['"method": "item/mcpToolCall/progress"']);
  assertContains("v2/McpToolCallProgressNotification.ts", [
    "threadId: string", "turnId: string", "itemId: string", "message: string",
  ]);
  assertContains("v2/McpServerToolCallParams.ts", [
    "threadId: string",
    "server: string",
    "tool: string",
  ]);
  assertContains("Settings.ts", [
    "model: string",
    "reasoning_effort: ReasoningEffort | null",
    "developer_instructions: string | null",
  ]);

  await smokeRuntime(versionOutput);
  process.stdout.write(`Codex app-server smoke passed for ${versionOutput}.\n`);
} finally {
  fs.rmSync(temporaryRoot, { recursive: true, force: true });
}
