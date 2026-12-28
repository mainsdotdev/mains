#!/usr/bin/env node

import fs from "node:fs";
import readline from "node:readline";
import process from "node:process";
import { setTimeout } from "node:timers";

const fixtureCliVersion =
  process.env.MAINS_CODEX_FIXTURE_VERSION ?? "0.167.0";

if (process.argv.includes("--version")) {
  const gate = process.env.MAINS_CODEX_FIXTURE_VERSION_GATE;
  if (gate) {
    fs.writeFileSync(`${gate}.waiting`, "waiting");
    while (!fs.existsSync(gate)) await new Promise((resolve) => setTimeout(resolve, 10));
  }
  process.stdout.write(`codex-cli ${fixtureCliVersion}\n`);
  process.exit(0);
}

const logPath = process.env.MAINS_CODEX_FIXTURE_LOG;
let nextThreadId = 1;
const activeThreads = new Set();
const configuredMcpServers = JSON.parse(process.env.MAINS_CODEX_FIXTURE_MCP_SERVERS ?? "{}");
const projectMcp = JSON.parse(process.env.MAINS_CODEX_FIXTURE_PROJECT_MCP ?? "null");
const threadMcpServers = new Map();
const threadApps = new Set();
const githubAppId = "connector_76869538009648d5b282a4bb21c3d157";
const mateGitHub = process.env.MAINS_CODEX_FIXTURE_MATE_GITHUB === "1";
const matePluginPath = process.env.MAINS_CODEX_FIXTURE_MATE_PLUGIN;
let nextDynamicToolId = 1000;
const pendingDynamicTools = new Map();
const memoryConfig = { features: { memories: false }, memories: null };
let selectedAccountVoice = process.env.MAINS_CODEX_FIXTURE_ACCOUNT_VOICE;
const threadGoals = new Map();
let nextOAuthLoginId = 1;
let appRuntimeCallable = false;

function effectiveMcpServers(cwd, overrides) {
  return { ...configuredMcpServers, ...(projectMcp?.cwd === cwd && projectMcp?.servers), ...overrides };
}

function log(message) {
  if (!logPath) return;
  fs.appendFileSync(logPath, `${JSON.stringify(message)}\n`);
}

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

function respond(id, result) {
  send({ jsonrpc: "2.0", id, result });
}

function respondError(id, code, message) {
  send({ jsonrpc: "2.0", id, error: { code, message } });
}

function fixtureResponseModel(params) {
  return params.model ?? "gpt-fixture-codex";
}

function notify(method, params) {
  send({ jsonrpc: "2.0", method, params });
}

function fixturePluginSummary(overrides = {}) {
  const disabledReason =
    process.env.MAINS_CODEX_FIXTURE_PLUGIN_DISABLED_REASON ?? null;
  return {
    id: "fixture-plugin@fixture-remote",
    remotePluginId: "remote-fixture-plugin-id",
    version: "2.0.0",
    localVersion: null,
    name: "fixture-plugin",
    shareContext: null,
    source: matePluginPath ? { type: "local", path: matePluginPath } : { type: "remote", path: "" },
    installed: false,
    installedAt: null,
    enabled: false,
    installPolicy: "AVAILABLE",
    installPolicySource: null,
    mustShowInstallationInterstitial: false,
    authPolicy: "ON_INSTALL",
    availability:
      disabledReason === "disabled_by_admin"
        ? "DISABLED_BY_ADMIN"
        : "AVAILABLE",
    disabledReason,
    eligiblePlanTypes:
      disabledReason === "plan_not_eligible"
        ? ["pro", "business"]
        : null,
    interface: {
      displayName: "Fixture Plugin",
      shortDescription: "Fixture remote plugin",
      longDescription: "A remote plugin served by the app-server fixture.",
      developerName: "Mains",
      category: "testing",
      capabilities: ["apps", "skills"],
      websiteUrl: "https://example.com/fixture-plugin",
      privacyPolicyUrl: null,
      termsOfServiceUrl: null,
      defaultPrompt: ["Use the fixture plugin"],
      brandColor: "#ff8800",
      composerIcon: null,
      composerIconUrl: "https://example.com/fixture-composer.png",
      logo: null,
      logoDark: null,
      logoUrl: "https://example.com/fixture-logo.png",
      logoUrlDark: null,
      screenshots: [],
      screenshotUrls: ["https://example.com/fixture-shot.png"],
    },
    keywords: ["fixture", "test"],
    ...overrides,
  };
}

function fixturePluginCatalog() {
  return {
    marketplaces: [{
      name: "fixture-remote",
      path: matePluginPath ? `${matePluginPath}/marketplace.json` : null,
      interface: { displayName: "Fixture Marketplace" },
      plugins: [fixturePluginSummary()],
    }],
    marketplaceLoadErrors: [],
    featuredPluginIds: ["fixture-plugin@fixture-remote"],
  };
}

const input = readline.createInterface({
  input: process.stdin,
  crlfDelay: Infinity,
});

input.on("line", (line) => {
  if (!line.trim()) return;

  const message = JSON.parse(line);
  log(message);

  if (!("method" in message) || !("id" in message)) {
    const pending = pendingDynamicTools.get(message.id);
    if (pending) {
      pendingDynamicTools.delete(message.id);
      notify("turn/completed", {
        threadId: pending.threadId,
        turn: { id: pending.turnId, items: [], status: "completed", error: null },
      });
    }
    return;
  }

  const { id, method, params = {} } = message;
  const rpcError = process.env.MAINS_CODEX_FIXTURE_RPC_ERROR ? JSON.parse(process.env.MAINS_CODEX_FIXTURE_RPC_ERROR) : null;
  if (rpcError?.method === method) {
    send({ id, error: { code: rpcError.code, message: rpcError.message, ...(rpcError.data !== undefined ? { data: rpcError.data } : {}) } });
    return;
  }
  if (process.env.MAINS_CODEX_FIXTURE_HANG_METHOD === method) return;

  switch (method) {
    case "initialize": {
      const initialize = () => respond(
        id,
        process.env.MAINS_CODEX_FIXTURE_LEGACY_INITIALIZE === "1"
          ? { userAgent: "mains-test-codex-app-server" }
          : {
              userAgent: process.env.MAINS_CODEX_FIXTURE_USER_AGENT ?? "mains-test-codex-app-server",
              codexHome: "/tmp/mains-test-codex-home",
              platformFamily: "unix",
              platformOs: "macos",
            },
      );
      const gate = process.env.MAINS_CODEX_FIXTURE_INITIALIZE_GATE;
      const complete = () => {
        if (gate && !fs.existsSync(gate)) setTimeout(complete, 10).unref();
        else initialize();
      };
      complete();
      break;
    }

    case "thread/metadata/list":
    case "thread/items/list":
    case "thread/turns/list": {
      const pages = JSON.parse(process.env.MAINS_CODEX_FIXTURE_HISTORY_PAGES ?? '[{"cursor":null,"result":{"data":[],"nextCursor":null,"backwardsCursor":null}}]');
      const page = pages.find((page) =>
        (page.method ?? "thread/turns/list") === method &&
        page.cursor === (params.cursor ?? null) &&
        page.turnId === params.turnId &&
        (page.itemsView === undefined || page.itemsView === params.itemsView));
      if (!page) respondError(id, -32602, "Invalid fixture history cursor");
      else if (page.error) respondError(id, page.error.code, page.error.message);
      else respond(id, page.result);
      break;
    }

    case "thread/sample":
      if (Number(fixtureCliVersion.split(".")[1]) < 164) {
        respondError(id, -32600, "Invalid request: unknown variant `thread/sample`, expected `initialize` or `thread/start`");
      } else if (params.expectedTurnId !== `turn-${params.threadId}`) {
        respondError(id, -32602, "Sample source turn must be the latest finished turn");
      } else {
        respond(id, { sourceTurnId: params.expectedTurnId, responseId: "sample-response", text: "Run the focused tests.",
          inputTokens: 100, cachedInputTokens: 90, outputTokens: 5 });
      }
      break;

    case "configRequirements/read":
      respond(id, { requirements: process.env.MAINS_CODEX_FIXTURE_REQUIREMENTS ? JSON.parse(process.env.MAINS_CODEX_FIXTURE_REQUIREMENTS) : null });
      break;
    case "permissionProfile/list":
      respond(id, { data: process.env.MAINS_CODEX_FIXTURE_PROFILES ? JSON.parse(process.env.MAINS_CODEX_FIXTURE_PROFILES) : [], nextCursor: null });
      break;
    case "thread/start": {
      const threadId = `thread-${nextThreadId++}`;
      activeThreads.add(threadId);
      threadMcpServers.set(threadId, effectiveMcpServers(params.cwd, params.config?.mcp_servers));
      if (params.config?.["features.apps"]) threadApps.add(threadId);
      respond(id, {
        model: fixtureResponseModel(params),
        thread: {
          id: threadId,
          preview: "",
          modelProvider: "openai",
          createdAt: 1,
          updatedAt: 1,
          status: { type: "idle" },
          path: null,
          cwd: params.cwd,
          cliVersion: fixtureCliVersion,
          ephemeral: false,
          section: null,
          sectionEnteredAt: null,
          source: "appServer",
          agentNickname: null,
          agentRole: null,
          gitInfo: null,
          name: null,
          turns: [],
        },
      });
      if (process.env.MAINS_CODEX_FIXTURE_SKILLS_CHANGED === "1") notify("skills/changed", {});
      break;
    }

    case "thread/resume":
      if (
        process.env.MAINS_CODEX_FIXTURE_MCP_RESUME_ACTIVE_WRITER === "1" &&
        !activeThreads.has(params.threadId)
      ) {
        respondError(id, -32600, `thread ${params.threadId} already has an active writer`);
        break;
      }
      if (!activeThreads.has(params.threadId)) {
        threadMcpServers.set(params.threadId, effectiveMcpServers(params.cwd, params.config?.mcp_servers));
        if (params.config?.["features.apps"]) threadApps.add(params.threadId);
        else threadApps.delete(params.threadId);
      }
      activeThreads.add(params.threadId);
      respond(id, {
        model: fixtureResponseModel(params),
        thread: {
          id: params.threadId,
          preview: "",
          modelProvider: "openai",
          createdAt: 1,
          updatedAt: 1,
          status: { type: "idle" },
          path: null,
          cwd: params.cwd,
          cliVersion: fixtureCliVersion,
          ephemeral: false,
          section: null,
          sectionEnteredAt: null,
          source: "appServer",
          agentNickname: null,
          agentRole: null,
          gitInfo: null,
          name: null,
          turns: [],
        },
      });
      break;

    case "thread/fork": {
      const threadId = `${params.threadId}-fork`;
      activeThreads.add(threadId);
      threadMcpServers.set(threadId, effectiveMcpServers(params.cwd, params.config?.mcp_servers));
      if (params.config?.["features.apps"]) threadApps.add(threadId);
      // Opt-in scenario: the provider returns an inherited goal on the fork.
      if (process.env.MAINS_CODEX_FIXTURE_FORK_GOAL === "1" && threadGoals.has(params.threadId)) {
        threadGoals.set(threadId, { ...threadGoals.get(params.threadId), threadId });
      }
      respond(id, {
        model: fixtureResponseModel(params),
        thread: {
          id: threadId,
          preview: "",
          modelProvider: "openai",
          createdAt: 1,
          updatedAt: 1,
          status: { type: "idle" },
          path: null,
          cwd: params.cwd,
          cliVersion: fixtureCliVersion,
          ephemeral: false,
          section: null,
          sectionEnteredAt: null,
          source: "appServer",
          agentNickname: null,
          agentRole: null,
          gitInfo: null,
          name: null,
          turns: [],
        },
      });
      break;
    }

    case "turn/start": {
      const turnId = `turn-${params.threadId}`;
      const prompt = Array.isArray(params.input)
        ? params.input.find((item) => item?.type === "text")?.text ?? ""
        : "";
      if (prompt.includes("crash before response")) {
        setTimeout(() => process.exit(17), 10);
        break;
      }
      respond(id, {
        turn: {
          id: turnId,
          items: [],
          status: "inProgress",
          error: null,
        },
      });
      setTimeout(() => {
        notify("turn/started", {
          threadId: params.threadId,
          turn: { id: turnId, items: [], status: "inProgress", error: null },
        });
        if (prompt.startsWith("dynamic tool ")) {
          const toolId = nextDynamicToolId++;
          pendingDynamicTools.set(toolId, { threadId: params.threadId, turnId });
          send({
            jsonrpc: "2.0", id: toolId, method: "item/tool/call",
            params: {
              threadId: params.threadId, turnId, callId: `call-${toolId}`,
              tool: prompt.slice("dynamic tool ".length),
              arguments: { pageId: "page-1", expectedVersion: 3, markdown: "Updated page" },
            },
          });
          return;
        }
        if (prompt.includes("active subagent")) {
          const childThreadId = `${params.threadId}-child`;
          notify("thread/started", {
            thread: {
              id: childThreadId,
              parentThreadId: params.threadId,
              agentNickname: "Scout",
              agentRole: "worker",
            },
          });
          notify("item/completed", {
            threadId: params.threadId,
            turnId,
            item: {
              id: `spawn-${childThreadId}`,
              type: "subAgentActivity",
              kind: "started",
              agentThreadId: childThreadId,
              agentPath: "/root/scout",
            },
          });
          notify("turn/started", {
            threadId: childThreadId,
            turn: {
              id: `turn-${childThreadId}`,
              items: [],
              status: "inProgress",
              error: null,
            },
          });
        }
        if (prompt.includes("<mains_interrupted_subagents>")) {
          const childThreadId = `${params.threadId}-child`;
          const childTurnId = `turn-${childThreadId}-continued`;
          notify("item/completed", {
            threadId: params.threadId,
            turnId,
            item: {
              id: `resume-${childThreadId}`,
              type: "collabAgentToolCall",
              tool: "resumeAgent",
              status: "completed",
              senderThreadId: params.threadId,
              receiverThreadIds: [childThreadId],
              agentsStates: {
                [childThreadId]: { status: "running", message: null },
              },
            },
          });
          notify("turn/started", {
            threadId: childThreadId,
            turn: {
              id: childTurnId,
              items: [],
              status: "inProgress",
              error: null,
            },
          });
          notify("item/completed", {
            threadId: childThreadId,
            turnId: childTurnId,
            item: {
              id: `message-${childThreadId}-continued`,
              type: "agentMessage",
              text: "Continued child result",
            },
          });
          notify("turn/completed", {
            threadId: childThreadId,
            turn: {
              id: childTurnId,
              items: [],
              status: "completed",
              error: null,
            },
          });
        }
        if (prompt.includes("subagent completion")) {
          const childThreadId = `${params.threadId}-child`;
          notify("thread/started", {
            thread: {
              id: childThreadId,
              parentThreadId: params.threadId,
              agentNickname: "Scout",
              agentRole: "worker",
            },
          });
          notify("turn/completed", {
            threadId: childThreadId,
            turn: {
              id: `turn-${childThreadId}`,
              items: [],
              status: "completed",
              error: null,
            },
          });
        }
        if (prompt.includes("duplicate completion")) {
          notify("item/agentMessage/delta", {
            threadId: params.threadId,
            turnId,
            itemId: `message-${params.threadId}`,
            delta: "Final answer",
          });
        }
        if (prompt === "answer display") {
          const threadId = params.threadId;
          const itemId = "withheld-answer";
          notify("item/agentMessage/delta", { threadId, turnId, itemId, delta: "Private test" });
          notify("item/agentMessage/delta", { threadId, turnId, itemId, delta: " draft" });
          notify("item/agentMessage/delta", { threadId, turnId, itemId: "ordinary-answer", delta: "Ordinary draft" });
          notify("item/completed", {
            threadId, turnId,
            item: {
              type: "agentMessage", id: itemId, text: "Private test answer", phase: "final_answer",
              moderation: fixtureCliVersion === "0.169.0"
                ? { moderated: true, display: { action: "futureAction" } }
                : { moderated: true, display: { mode: "block", version: 1, reason: { kind: "protection", protectionType: "test" } } },
            },
          });
          notify("item/agentMessage/delta", { threadId, turnId, itemId, delta: "Late withheld delta" });
          notify("item/completed", {
            threadId, turnId,
            item: { type: "agentMessage", id: "ordinary-answer", text: "Ordinary test answer", moderation: null },
          });
          notify("item/agentMessage/delta", { threadId, turnId, itemId: "unfinished-answer", delta: "Private unfinished draft" });
        }
        if (prompt.includes("parallel")) {
          notify("item/agentMessage/delta", {
            threadId: params.threadId,
            turnId,
            itemId: `message-${params.threadId}`,
            delta: prompt,
          });
        }
        if (prompt.includes("parallel plan")) {
          notify("turn/plan/updated", {
            turnId,
            explanation: `Working on ${prompt}`,
            plan: [{
              step: prompt,
              status: "inProgress",
            }],
          });
        }
        if (prompt.includes("ask user")) {
          send({
            jsonrpc: "2.0",
            id: 900,
            method: "item/tool/requestUserInput",
            params: {
              threadId: params.threadId,
              turnId,
              itemId: "question-1",
              autoResolutionMs: 60_000,
              questions: [{
                id: "confirm",
                header: "Confirm",
                question: "Proceed with the plan?",
                isOther: true,
                isSecret: true,
                options: [{
                  label: "Yes",
                  description: "Continue the plan.",
                }],
              }],
            },
          });
        }
        if (prompt.includes("human command approval")) {
          pendingDynamicTools.set(904, { threadId: params.threadId, turnId });
          send({
            jsonrpc: "2.0",
            id: 904,
            method: "item/commandExecution/requestApproval",
            params: {
              kind: "humanCommand", threadId: params.threadId, turnId,
              itemId: "human-command-1", startedAtMs: Date.now(), environmentId: null,
              command: "deploy production", cwd: "/workspace",
              reason: "This command requires fresh human approval.",
              availableDecisions: ["accept", "decline", "cancel"],
            },
          });
          return;
        }
        if (prompt.includes("network approval")) {
          send({
            jsonrpc: "2.0",
            id: 902,
            method: "item/commandExecution/requestApproval",
            params: {
              threadId: params.threadId,
              turnId,
              itemId: "network-command-1",
              startedAtMs: Date.now(),
              environmentId: null,
              reason: "Network access is required.",
              networkApprovalContext: {
                host: "api.example.com",
                protocol: "https",
              },
              command: null,
              cwd: null,
              commandActions: null,
              proposedExecpolicyAmendment: null,
              proposedNetworkPolicyAmendments: [{
                host: "api.example.com",
                action: "allow",
              }],
            },
          });
        }
        if (prompt.includes("mcp required form")) {
          send({
            jsonrpc: "2.0",
            id: 903,
            method: "mcpServer/elicitation/request",
            params: {
              threadId: params.threadId,
              turnId,
              serverName: "calendar",
              mode: "form",
              _meta: null,
              message: "Choose a calendar.",
              requestedSchema: {
                type: "object",
                properties: {
                  calendarId: { type: "string" },
                },
                required: ["calendarId"],
              },
            },
          });
        }
        if (prompt.includes("current time")) {
          send({
            jsonrpc: "2.0",
            id: 904,
            method: "currentTime/read",
            params: {
              threadId: params.threadId,
              turnId,
            },
          });
        }
        notify("thread/tokenUsage/updated", {
          threadId: params.threadId,
          turnId,
          tokenUsage: {
            total: {
              totalTokens: 15,
              inputTokens: 10,
              cachedInputTokens: 2,
              cacheWriteInputTokens: 1,
              outputTokens: 5,
              reasoningOutputTokens: 1,
            },
            last: {
              totalTokens: 15,
              inputTokens: 10,
              cachedInputTokens: 2,
              cacheWriteInputTokens: 1,
              outputTokens: 5,
              reasoningOutputTokens: 1,
            },
            modelContextWindow: 1000,
          },
        });
        if (
          !prompt.includes("ask user") &&
          !prompt.includes("parallel") &&
          !prompt.includes("timeout turn") &&
          !prompt.includes("active subagent") &&
          !prompt.includes("subagent completion")
        ) {
          notify("turn/completed", {
            threadId: params.threadId,
            turn: { id: turnId, items: [], status: "completed", error: null },
          });
          if (prompt.includes("duplicate completion")) {
            notify("turn/completed", {
              threadId: params.threadId,
              turn: {
                id: turnId,
                items: [],
                status: "completed",
                error: null,
              },
            });
          }
        }
      }, 10);
      if (prompt.includes("ask user")) {
        setTimeout(() => {
          notify("turn/completed", {
            threadId: params.threadId,
            turn: { id: turnId, items: [], status: "completed", error: null },
          });
        }, 30);
      }
      if (prompt.includes("parallel")) {
        setTimeout(() => {
          notify("turn/completed", {
            threadId: params.threadId,
            turn: { id: turnId, items: [], status: "completed", error: null },
          });
        }, prompt.includes("slow") ? 80 : 30);
      }
      if (prompt.includes("subagent completion")) {
        setTimeout(() => {
          notify("turn/completed", {
            threadId: params.threadId,
            turn: {
              id: turnId,
              items: [],
              status: "completed",
              error: null,
            },
          });
        }, 70);
      }
      if (prompt.includes("late permission")) {
        setTimeout(() => {
          send({
            jsonrpc: "2.0",
            id: 901,
            method: "item/permissions/requestApproval",
            params: {
              threadId: params.threadId,
              turnId,
              itemId: "permission-1",
              environmentId: null,
              permissions: { network: { enabled: true } },
              reason: "Late request",
            },
          });
        }, 25);
      }
      break;
    }

    case "turn/interrupt":
      notify("turn/completed", {
        threadId: params.threadId,
        turn: {
          id: params.turnId,
          items: [],
          status: "interrupted",
          error: null,
        },
      });
      respond(id, {});
      break;

    case "turn/steer": {
      const turnId = `turn-${params.threadId}`;
      if (params.expectedTurnId !== turnId) {
        respondError(id, -32600, "expectedTurnId mismatch");
        break;
      }
      notify("item/completed", {
        threadId: params.threadId, turnId,
        item: { type: "userMessage", id: `steer-${params.clientUserMessageId}`, clientId: params.clientUserMessageId, content: params.input },
      });
      notify("turn/completed", {
        threadId: params.threadId,
        turn: { id: turnId, items: [], status: "completed", error: null },
      });
      setTimeout(() => respond(id, { turnId }), 30);
      break;
    }

    case "review/start": {
      const reviewThreadId =
        params.delivery === "detached"
          ? `${params.threadId}-review`
          : params.threadId;
      const turnId = `review-turn-${reviewThreadId}`;
      respond(id, {
        reviewThreadId,
        turn: {
          id: turnId,
          items: [],
          status: "inProgress",
          error: null,
        },
      });
      setTimeout(() => {
        notify("turn/started", {
          threadId: reviewThreadId,
          turn: { id: turnId, items: [], status: "inProgress", error: null },
        });
        notify("item/agentMessage/delta", {
          threadId: reviewThreadId,
          turnId,
          itemId: `review-message-${reviewThreadId}`,
          delta: "Review complete.",
        });
        notify("turn/completed", {
          threadId: reviewThreadId,
          turn: { id: turnId, items: [], status: "completed", error: null },
        });
      }, 10);
      break;
    }

    case "thread/goal/get":
      if (process.env.MAINS_CODEX_FIXTURE_GOAL_GET_ERROR === "1") {
        respondError(id, -32603, "Goal lookup failed");
        break;
      }
      respond(id, { goal: threadGoals.get(params.threadId) ?? null });
      break;

    case "thread/goal/set": {
      const previous = threadGoals.get(params.threadId);
      const goal = {
        threadId: params.threadId,
        objective: params.objective ?? previous?.objective ?? "Fixture goal",
        status: params.status ?? previous?.status ?? "active",
        tokenBudget: params.tokenBudget ?? previous?.tokenBudget ?? null,
        tokensUsed: 0, timeUsedSeconds: 0, createdAt: 1, updatedAt: 1,
      };
      threadGoals.set(params.threadId, goal);
      respond(id, { goal });
      notify("thread/goal/updated", { threadId: params.threadId, goal });
      break;
    }

    case "thread/goal/clear": {
      const cleared = threadGoals.delete(params.threadId);
      respond(id, { cleared });
      if (cleared) notify("thread/goal/cleared", { threadId: params.threadId });
      break;
    }

    case "mcpServer/oauth/login": {
      const loginId = process.env.MAINS_CODEX_FIXTURE_LEGACY_OAUTH === "1"
        ? undefined : `fixture-login-${nextOAuthLoginId++}`;
      const error = process.env.MAINS_CODEX_FIXTURE_OAUTH_ERROR;
      respond(id, { authorizationUrl: `https://example.com/oauth/${params.name}`, ...(loginId ? { loginId } : {}) });
      notify("mcpServer/oauthLogin/completed", {
        name: params.name, threadId: null, ...(loginId ? { loginId } : {}),
        success: !error, ...(error ? { error } : {}),
      });
      break;
    }

    case "account/voiceSettings/read":
      if (selectedAccountVoice === undefined) {
        respondError(id, -32601, "Method not found: account/voiceSettings/read");
      } else if (params.spokenLanguage && process.env.MAINS_CODEX_FIXTURE_REJECT_VOICE_LANGUAGE) {
        respondError(id, -32602, "unknown field `spokenLanguage`");
      } else {
        respond(id, {
          selected: selectedAccountVoice,
          voices: process.env.MAINS_CODEX_FIXTURE_ACCOUNT_VOICES
            ? JSON.parse(process.env.MAINS_CODEX_FIXTURE_ACCOUNT_VOICES)
            : [{ voice: "rio", name: "Rio" }, { voice: "maple", name: "Maple" }],
        });
      }
      break;

    case "account/voiceSettings/write":
      selectedAccountVoice = params.voice;
      respond(id, {});
      break;

    case "thread/realtime/listVoices":
      respond(id, { voices: process.env.MAINS_CODEX_FIXTURE_VOICES
        ? JSON.parse(process.env.MAINS_CODEX_FIXTURE_VOICES) : {
        v1: ["cove", "maple", "juniper"], v2: ["marin", "cedar"],
        v3: ["cove", "maple", "juniper", "aube", "rio", "viola"],
        defaultV1: "cove", defaultV2: "marin",
      } });
      break;

    case "thread/realtime/start":
      respond(id, {});
      setTimeout(() => {
        notify("thread/realtime/started", { threadId: params.threadId, realtimeSessionId: "fixture-voice" });
        notify("thread/realtime/sdp", { threadId: params.threadId, sdp: "fixture-answer" });
        notify("thread/realtime/transcript/delta", { threadId: params.threadId, role: "user", delta: "Calculate this" });
        notify("thread/realtime/itemAdded", { threadId: params.threadId, item: { type: "handoff_request", input_transcript: "Calculate this" } });
        const turnId = `voice-turn-${params.threadId}`;
        notify("turn/started", { threadId: params.threadId, turn: { id: turnId, status: "inProgress",
          ...(process.env.MAINS_CODEX_FIXTURE_LEGACY_TURN_LINEAGE === "1" ? {} : { rootTurnId: `voice-root-${params.threadId}` }),
        } });
        notify("thread/realtime/transcript/done", { threadId: params.threadId, role: "user", text: "Calculate this" });
        notify("item/completed", { threadId: params.threadId, turnId, item: { type: "agentMessage", id: "voice-result", text: "The answer is 1387" } });
        notify("turn/completed", { threadId: params.threadId, turn: { id: turnId, status: "completed" } });
      }, 10);
      break;

    case "thread/realtime/stop":
      notify("thread/realtime/closed", { threadId: params.threadId, reason: "ended" });
      respond(id, {});
      break;

    case "thread/unsubscribe":
      activeThreads.delete(params.threadId);
      respond(id, { status: "unsubscribed" });
      break;

    case "thread/archive":
    case "thread/delete":
      respond(id, {});
      break;

    case "thread/unarchive":
      respond(id, { thread: { id: params.threadId } });
      break;

    case "experimentalFeature/list": {
      const enabled = process.env.MAINS_CODEX_FIXTURE_PLUGINS_ENABLED !== "0";
      if (params.compact) {
        respond(id, { data: [], states: [["plugins", "stable", enabled, true]], nextCursor: null });
        break;
      }
      respond(id, {
        data: [{
          name: "plugins",
          stage: "stable",
          displayName: null,
          description: null,
          announcement: null,
          enabled,
          defaultEnabled: true,
        }],
        nextCursor: null,
      });
      break;
    }

    case "account/read":
      if (["signed-out", "no-openai-auth"].includes(process.env.MAINS_CODEX_FIXTURE_ACCOUNT)) {
        respond(id, { account: null, requiresOpenaiAuth: process.env.MAINS_CODEX_FIXTURE_ACCOUNT === "signed-out" });
        break;
      }
      respond(id, {
        account: process.env.MAINS_CODEX_FIXTURE_ACCOUNT === "bedrock"
          ? {
              type: "amazonBedrock",
              usesCodexManagedCredentials: true,
            }
          : process.env.MAINS_CODEX_FIXTURE_ACCOUNT === "gcp"
            ? { type: "gcp" }
            : {
                type: "chatgpt",
                email: "codex@example.com",
                planType: "pro",
                workspaceName: process.env.MAINS_CODEX_FIXTURE_WORKSPACE_NAME ?? null,
              },
        requiresOpenaiAuth: false,
      });
      break;

    case "account/rateLimits/read":
      if (params.excludeResetCreditDetails && process.env.MAINS_CODEX_FIXTURE_REJECT_RATE_SUMMARY) {
        respondError(id, -32600, "Invalid request: invalid type: map, expected unit");
        break;
      }
      respond(id, {
        ordinaryUsageAllowed: true,
        rateLimits: {
          limitId: "codex",
          limitName: "Codex",
          normalModelSlug: null,
          primary: {
            usedPercent: 10,
            windowDurationMins: 300,
            resetsAt: 1717200000,
          },
          secondary: null,
          credits: null,
          individualLimit: null,
          spendControlReached: false,
          planType: "pro",
          rateLimitReachedType: null,
        },
        rateLimitsByLimitId: {
          codex: {
            limitId: "codex",
            limitName: "Codex",
            normalModelSlug: null,
            primary: {
              usedPercent: 10,
              windowDurationMins: 300,
              resetsAt: 1717200000,
            },
            secondary: null,
            credits: null,
            individualLimit: null,
            spendControlReached: false,
            planType: "pro",
            rateLimitReachedType: null,
          },
          base_model_inference: {
            limitId: "base_model_inference",
            limitName: "gpt-reserve",
            normalModelSlug: "gpt-5.6-luna",
            primary: {
              usedPercent: 2,
              windowDurationMins: 10080,
              resetsAt: 1717800000,
            },
            secondary: null,
            credits: null,
            individualLimit: null,
            spendControlReached: false,
            planType: "pro",
            rateLimitReachedType: null,
          },
        },
        rateLimitResetCredits: {
          availableCount: 1,
          credits: !params.excludeResetCreditDetails && process.env.MAINS_CODEX_FIXTURE_RESET_CREDIT
            ? [{ id: "credit-1", title: "Weekly reset", resetType: "codexRateLimits", status: "available", grantedAt: 100, expiresAt: 200 }]
            : null,
        },
      });
      break;

    case "account/rateLimitResetCredit/consume":
      respond(id, {
        outcome:
          process.env.MAINS_CODEX_FIXTURE_RESET_OUTCOME ?? "reset",
      });
      break;

    case "model/list": {
      const model = {
        id: "gpt-fixture-codex",
        model: "gpt-fixture-codex",
        upgrade: null,
        upgradeInfo: null,
        availabilityNux: null,
        displayName: "GPT Fixture Codex",
        description: "Fixture model for capability integration tests.",
        hidden: false,
        supportedReasoningEfforts: JSON.parse(
          process.env.MAINS_CODEX_FIXTURE_EFFORTS ?? '["medium"]',
        ).map((reasoningEffort) => ({
          reasoningEffort,
          description: `Fixture ${reasoningEffort} reasoning.`,
        })),
        defaultReasoningEffort: "medium",
        inputModalities: ["text", "image"],
        supportsPersonality: true,
        additionalSpeedTiers: [],
        serviceTiers: process.env.MAINS_CODEX_FIXTURE_SERVICE_TIERS ? JSON.parse(process.env.MAINS_CODEX_FIXTURE_SERVICE_TIERS) : [{
          id: "fast",
          name: "Fast",
          description: "Priority fixture service.",
        }],
        defaultServiceTier: null,
        isDefault: true,
      };
      if (process.env.MAINS_CODEX_FIXTURE_MODEL_PAGES) {
        const pages = JSON.parse(process.env.MAINS_CODEX_FIXTURE_MODEL_PAGES);
        const page = pages.find((page) => page.cursor === (params.cursor ?? null));
        if (!page) respondError(id, -32602, "Invalid fixture model cursor");
        else if (page.error) respondError(id, page.error.code, page.error.message);
        else respond(id, { ...page.result, data: page.result.data.map((overrides) => ({ ...model, ...overrides })) });
        break;
      }
      respond(id, {
        data: process.env.MAINS_CODEX_FIXTURE_EMPTY_MODELS === "1" ? [] : [model],
        nextCursor: null,
      });
      break;
    }

    case "skills/list":
      respond(id, {
        data: [{
          cwd: params.cwds?.[0] ?? process.cwd(),
          skills: [{
            name: "fixture-skill",
            description: "Fixture skill description.",
            shortDescription: "Fixture skill",
            interface: {
              displayName: "Fixture Skill",
              shortDescription: "Fixture skill",
              iconSmall: null,
              iconLarge: null,
              brandColor: "#ff8800",
              defaultPrompt: "Use the fixture skill",
            },
            path: "/tmp/fixture-skill/SKILL.md",
            scope: "repo",
            enabled: true,
          }],
          errors: [],
        }],
      });
      break;

    case "mcpServerStatus/list": {
      // Deliberately return all supplied registrations, like older servers
      // that accept unknown filters but ignore them.
      if (process.env.MAINS_CODEX_FIXTURE_MCP_INVENTORY) {
        respond(id, { data: JSON.parse(process.env.MAINS_CODEX_FIXTURE_MCP_INVENTORY), nextCursor: null });
        break;
      }
      const servers = threadMcpServers.get(params.threadId) ?? configuredMcpServers;
      const data = Object.entries(servers).map(([name, server]) => ({ name, tools: {}, runtimeStatus: server.enabled === false ? "disabled" : "connected" }));
      if ((mateGitHub || matePluginPath) && threadApps.has(params.threadId)) data.push({ name: "codex_apps", tools: {}, runtimeStatus: "connected" });
      if (matePluginPath && !params.threadId) data.push({ name: "fixture-mcp", pluginId: "fixture-plugin@fixture-remote",
        runtimeStatus: "connected", tools: { read_record: { name: "read_record", annotations: { readOnlyHint: true } } } });
      respond(id, { data, nextCursor: null });
      break;
    }

    case "app/installed":
      if (matePluginPath) {
        respond(id, { apps: [
          { id: "fixture-app", runtimeName: "Fixture App", enabled: true, callable: true },
          { id: "other-app", runtimeName: "Other App", enabled: true, callable: true },
        ] });
        break;
      }
      if (mateGitHub) {
        respond(id, { apps: [
          { id: githubAppId, runtimeName: "GitHub", enabled: true, callable: true },
          { id: "fixture-linear", runtimeName: "Linear", enabled: true, callable: true },
        ] });
        break;
      }
      if (params.forceRefresh && process.env.MAINS_CODEX_FIXTURE_APP_AUTH_CONNECTED === "1") {
        appRuntimeCallable = true;
      }
      respond(id, { apps: [{
        id: "fixture-app", runtimeName: "Fixture App", enabled: true, callable: appRuntimeCallable,
      }] });
      break;

    case "app/read":
      if (matePluginPath && params.appIds.includes("fixture-app")) {
        respond(id, { apps: [{ id: "fixture-app", toolSummaries: [
          { name: "search", isEnabled: true, isReadOnly: true }, { name: "update-record", isEnabled: true, isReadOnly: false },
        ] }], missingAppIds: [] });
        break;
      }
      respond(id, { apps: mateGitHub && params.appIds.includes(githubAppId) ? [{ id: githubAppId,
        toolSummaries: ["fetch", "get_pr_diff", "fetch_pr_comments", "merge_pull_request"].map(name => ({ name, isEnabled: true, isReadOnly: name !== "merge_pull_request" })),
      }] : [], missingAppIds: [] });
      break;

    case "plugin/list":
      respond(id, {
        ...fixturePluginCatalog(),
        remoteSyncError: null,
      });
      break;

    case "plugin/installed":
      if (process.env.MAINS_CODEX_FIXTURE_PROJECT_PLUGINS === "1") {
        const cwd = params.cwds?.[0];
        respond(id, {
          ...fixturePluginCatalog(),
          marketplaces: cwd ? [{
            name: "workspace-local", path: cwd,
            plugins: [fixturePluginSummary({
              id: "workspace-plugin@workspace-local", name: "workspace-plugin",
              installed: true, enabled: true, source: { type: "local", path: cwd },
            })],
          }] : [],
        });
        break;
      }
      // Real Codex answers this from a registry snapshotted at process start,
      // so a plugin installed mid-session stays missing until a restart. Set
      // the flag to reproduce that blind spot.
      if (process.env.MAINS_CODEX_FIXTURE_STALE_INSTALLED === "1") {
        respond(id, {
          ...fixturePluginCatalog(),
          marketplaces: [],
        });
        break;
      }
      respond(id, {
        ...fixturePluginCatalog(),
        marketplaces: fixturePluginCatalog().marketplaces.map(
          (marketplace) => ({
            ...marketplace,
            plugins: marketplace.plugins.map((plugin) =>
              fixturePluginSummary({
                ...plugin,
                installed: true,
                enabled: true,
                localVersion: "2.0.0",
              })
            ),
          }),
        ),
      });
      break;

    case "plugin/read":
      respond(id, {
        plugin: {
          marketplaceName: "fixture-remote",
          marketplacePath: null,
          summary: fixturePluginSummary(),
          shareUrl: null,
          description: "Fixture plugin detail.",
          skills: [{
            name: "fixture-plugin-skill",
            description: "Fixture plugin skill.",
            shortDescription: "Plugin skill",
            interface: {
              displayName: "Fixture Plugin Skill",
              shortDescription: "Plugin skill",
            },
            path: matePluginPath ? `${matePluginPath}/SKILL.md` : null,
            enabled: true,
          }],
          hooks: [],
          apps: [{
            id: "fixture-app",
            name: "Fixture App",
            description: "Fixture app.",
            installUrl: "https://example.com/install",
            category: "testing",
          }],
          appTemplates: [],
          mcpServers: ["fixture-mcp"],
          scheduledTasks: null,
        },
      });
      break;

    case "plugin/install":
      respond(id, {
        authPolicy: "ON_INSTALL",
        appsNeedingAuth: [],
      });
      break;

    case "plugin/uninstall":
      respond(id, {});
      break;

    case "config/read":
      if (process.env.MAINS_CODEX_FIXTURE_MEMORY_READ_UNSUPPORTED === "1") {
        respondError(id, -32601, "Method not found: config/read");
        break;
      }
      respond(id, { config: { ...memoryConfig, mcp_servers: effectiveMcpServers(params.cwd),
        ...(mateGitHub && { apps: { [githubAppId]: { tools: { merge_pull_request: { enabled: true } } }, "fixture-linear": { enabled: true } } }),
        ...(matePluginPath && { apps: { "fixture-app": { tools: { update_record: { approval_mode: "prompt" } } } } }),
      }, origins: {} });
      break;

    case "config/value/write":
      if (process.env.MAINS_CODEX_FIXTURE_MEMORY_WRITE_UNSUPPORTED === "1" &&
          (params.keyPath === "features.memories" || params.keyPath === "memories.disable_on_external_context")) {
        respondError(id, -32601, "Method not found: config/value/write");
        break;
      }
      if (params.keyPath === "features.memories") {
        memoryConfig.features.memories = params.value;
      } else if (params.keyPath === "memories.disable_on_external_context") {
        memoryConfig.memories = { disable_on_external_context: params.value };
      }
      respond(id, {
        status: "ok",
        version: "1",
        filePath: "/tmp/mains-test-codex-home/config.toml",
        overriddenMetadata: null,
      });
      break;

    case "memory/reset":
      if (process.env.MAINS_CODEX_FIXTURE_MEMORY_RESET_UNSUPPORTED === "1") {
        respondError(id, -32601, "Method not found: memory/reset");
        break;
      }
      respond(id, {});
      break;

    case "mcpServer/resource/read":
      if (!params.originCallId && params.target && (
        params.server !== "codex_apps" || !params.target.connectorId?.trim() ||
        (typeof params.target.linkId === "string" && (!params.target.linkId.trim() || params.target.linkId.startsWith("synthetic_link::")))
      )) {
        respondError(id, -32600, "target requires codex_apps, a connectorId, and a real linkId or null");
        break;
      }
      if (params.originCallId && !params.threadId) {
        respondError(id, -32600, "originCallId requires threadId");
        break;
      }
      if (!params.threadId && !params.target) {
        respondError(id, -32600, "threadId or target is required");
        break;
      }
      if (
        process.env.MAINS_CODEX_FIXTURE_MCP_REQUIRE_ACTIVE_THREAD === "1" &&
        params.threadId && !activeThreads.has(params.threadId)
      ) {
        respondError(id, -32600, `thread not found: ${params.threadId}`);
        break;
      }
      respond(id, {
        contents: [{
          uri: params.uri,
          mimeType: "text/html;profile=mcp-app",
          text: "<!doctype html><html><body>Fixture MCP App</body></html>",
          _meta: {
            ui: {
              csp: { resourceDomains: ["https://cdn.example.com"] },
              prefersBorder: true,
            },
          },
        }],
        originCallId: params.originCallId ?? null,
      });
      break;

    case "mcpServer/tool/call":
      if (
        process.env.MAINS_CODEX_FIXTURE_MCP_REQUIRE_ACTIVE_THREAD === "1" &&
        !activeThreads.has(params.threadId)
      ) {
        respondError(id, -32600, `thread not found: ${params.threadId}`);
        break;
      }
      respond(id, {
        content: [{ type: "text", text: "Fixture tool completed" }],
        structuredContent: { echoed: params.arguments ?? null },
        isError: false,
        _meta: { fixture: true },
      });
      break;

    default:
      respond(id, {});
      break;
  }
});
