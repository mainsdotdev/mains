import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installTestBackendRuntime } from "../../../../../test/backend-runtime";
import {
  clearClaudeCliCache,
  detectInstalledClis,
  resolveClaudeRuntime,
} from "../../providers.utils";
import { claudeMcpServersDelivery, createClaudeDriver, mapSDKMessage } from "./claude.driver";
import {
  createWorkAdapter,
  getAccountInfoForProvider,
  listSkillsForProvider,
  shutdownWorkAdapter,
} from "../adapter.factory";
import type { ProviderResponse } from "../../providers.dto";
import { runsRepo } from "../../../runs/runs.repo";
import { appSettingsService } from "../../../appSettings";
import { clearAllPendingRequests, handleToolApprovalResponse, listPendingApprovals } from "../../../runs/user-input-broker";
import type { WorkRunEvent } from "../../../../../shared/adapter.types";

const sdk = vi.hoisted(() => ({
  query: vi.fn(),
  supportedModels: vi.fn(),
  initializationResult: vi.fn(),
  accountInfo: vi.fn(),
  usage: vi.fn(),
  close: vi.fn(),
  getSessionMessages: vi.fn(),
  importSessionToStore: vi.fn(),
  forkSession: vi.fn(),
  deleteSession: vi.fn(),
  getSessionInfo: undefined as ReturnType<typeof vi.fn> | undefined,
  createSdkMcpServer: undefined as ReturnType<typeof vi.fn> | undefined,
  tool: undefined as ReturnType<typeof vi.fn> | undefined,
}));

vi.mock("@anthropic-ai/claude-agent-sdk", () => ({
  query: sdk.query,
  get createSdkMcpServer() { return sdk.createSdkMcpServer; },
  get tool() { return sdk.tool; },
  get getSessionInfo() { return sdk.getSessionInfo; },
  deleteSession: sdk.deleteSession,
  getSessionMessages: sdk.getSessionMessages,
  importSessionToStore: sdk.importSessionToStore,
  forkSession: sdk.forkSession,
}));

describe("Claude runtime without a system CLI", () => {
  let fixture: string;
  let bundled: string;
  let configured: string;
  let statusFile: string;
  let callsFile: string;
  let restoreRuntime: () => void;

  function cliCalls(): string {
    return fs.existsSync(callsFile) ? fs.readFileSync(callsFile, "utf8") : "";
  }

  beforeEach(() => {
    vi.clearAllMocks();
    sdk.deleteSession.mockReset().mockResolvedValue(undefined);
    sdk.getSessionInfo = undefined;
    sdk.createSdkMcpServer = undefined;
    sdk.tool = undefined;
    vi.spyOn(runsRepo, "findClaudeTaskAnchorsByRun").mockResolvedValue([]);
    clearClaudeCliCache();
    fixture = fs.mkdtempSync(path.join(os.tmpdir(), "mains-claude-runtime-"));
    const appPath = path.join(fixture, "Okan's Mains.app", "app.asar");
    bundled = path.join(
      appPath + ".unpacked", ".vite", "build", "node_modules",
      `@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}`, "claude",
    );
    configured = path.join(fixture, "custom", "claude");
    statusFile = path.join(fixture, "status.json");
    callsFile = path.join(fixture, "calls.txt");
    fs.writeFileSync(statusFile, JSON.stringify({
      loggedIn: true,
      email: "account@example.test",
      subscriptionType: "Pro",
    }));
    const script = `#!/bin/sh
if [ -n "$ANTHROPIC_API_KEY$ANTHROPIC_AUTH_TOKEN" ]; then exit 2; fi
printf '%s\\n' "$*" >> '${callsFile}'
case "$1" in
  --version) printf '2.1.283 (Claude Code)\\n';;
  auth)
    if [ "$2" = status ]; then /bin/cat '${statusFile}';
    else printf 'login started\\n'; fi;;
  update) printf 'updated\\n';;
esac
`;
    for (const binary of [bundled, configured]) {
      fs.mkdirSync(path.dirname(binary), { recursive: true });
      fs.writeFileSync(binary, script, { mode: 0o755 });
    }
    restoreRuntime = installTestBackendRuntime({
      isPackaged: () => true,
      getAppPath: () => appPath,
      getPath: () => fixture,
    });
    vi.stubEnv("ANTHROPIC_API_KEY", "unused-api-key");
    vi.stubEnv("ANTHROPIC_AUTH_TOKEN", "unused-auth-token");
    sdk.supportedModels.mockResolvedValue([
      { value: "default", description: "Use the default model (currently Claude Sonnet)" },
      { value: "sonnet", displayName: "Claude Sonnet", description: "Claude Sonnet 5 · Live catalogue" },
    ]);
    sdk.initializationResult.mockResolvedValue({
      capabilities: ["mcp_call_check_permissions_v1"],
      commands: [{ name: "help", description: "Live command", argumentHint: "" }],
    });
    sdk.accountInfo.mockResolvedValue({ email: "legacy@example.test", subscriptionType: "Pro" });
    sdk.usage.mockResolvedValue({ rate_limits_available: false, rate_limits: null });
    sdk.getSessionMessages.mockResolvedValue([]);
    sdk.importSessionToStore.mockReset();
    sdk.query.mockImplementation(() => ({
      supportedModels: sdk.supportedModels,
      initializationResult: sdk.initializationResult,
      accountInfo: sdk.accountInfo,
      usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET: sdk.usage,
      close: sdk.close,
      async *[Symbol.asyncIterator]() {
        yield { type: "assistant", message: { content: [{ type: "text", text: "ok" }] } };
      },
    }));
  });

  afterEach(() => {
    clearAllPendingRequests();
    restoreRuntime();
    clearClaudeCliCache();
    vi.unstubAllEnvs();
    fs.rmSync(fixture, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  it("reads selected Home Card sources through an idle permission-checked Claude query", async () => {
    const linear = { name: "plugin:linear:linear", status: "connected", source: "plugin",
      config: { type: "http", url: "https://mcp.linear.app/mcp" }, tools: [{ name: "list_issues" }] };
    const github = { name: "github", status: "connected", source: "user",
      config: { type: "http", url: "https://api.githubcopilot.com/mcp/" },
      tools: ["search_issues", "search_pull_requests"].map(name => ({ name, annotations: { readOnly: true } })) };
    const request = vi.fn();
    const mcpServers = [
      linear, github,
      { ...linear, name: "lookalike", config: { type: "http", url: "https://mcp.linear.app.example.test/mcp" } },
      { ...linear, name: "project", scope: "project" },
      { ...github, name: "write-only", tools: [{ name: "search_issues", annotations: { destructive: true } }] },
      { ...linear, name: "clash:one" }, { ...linear, name: "clash_one" },
    ];
    sdk.query.mockImplementation(({ options }) => ({
      close: sdk.close,
      initializationResult: sdk.initializationResult,
      reloadPlugins: async () => ({ mcpServers }),
      async request(input: { tool: string; arguments: Record<string, unknown> }) {
        request(input);
        expect(await options.canUseTool(input.tool, { ...input.arguments, limit: 900 })).toMatchObject({ behavior: "deny" });
        expect(await options.canUseTool(input.tool, input.arguments)).toMatchObject({ behavior: "allow" });
        if (input.tool === "mcp__github__search_issues") {
          return { response: { content: [{ type: "text", text: JSON.stringify({ items: [
            { id: 42, title: "Check the pull request", body: "Review the related patch.", html_url: "https://github.com/mains/fixture/issues/42" },
          ] }) }] } };
        }
        if (input.tool === "mcp__github__search_pull_requests") {
          return { response: { structuredContent: { items: [
            { id: 43, title: "Clean up settings", body: "Check the new layout.", html_url: "https://github.com/mains/fixture/pull/43" },
          ] }, content: [] } };
        }
        return { response: { structuredContent: { issues: [
          { id: "one", title: "Ship cards", status: "Todo", url: "https://linear.app/team/issue/QA-1" },
          { id: "two", title: "Closed", completedAt: "2026-10-01", url: "https://linear.app/team/issue/QA-2" },
        ] }, content: [] } };
      },
    }));
    const driver = createClaudeDriver({});
    const choices = await driver.listHomeCardSources!();
    expect(choices.map(option => option.name)).toEqual(["GitHub", "Linear"]);
    const linearID = choices.find(option => option.name === "Linear")!.id;
    const result = await driver.readMobileHomeCards!(() => true, [linearID]);
    expect(result[linearID]).toMatchObject({ available: true, plugin: "linear",
      cards: [{ id: "one", title: "Ship cards", summary: "Todo" }],
    });
    expect(request).toHaveBeenCalledExactlyOnceWith({
      subtype: "mcp_call", tool: "mcp__plugin_linear_linear__list_issues",
      arguments: { assignee: "me", limit: 15, includeArchived: false, orderBy: "updatedAt" },
      result_not_for_model: true, check_permissions: true,
    });
    expect(sdk.query.mock.lastCall?.[0]).toMatchObject({
      prompt: expect.any(Object), options: { persistSession: false, tools: [], permissionMode: "default" },
    });
    const githubID = choices.find(option => option.name === "GitHub")!.id;
    const refill = await driver.readMobileHomeCards!(() => true, [githubID], "refill");
    expect(refill[githubID]).toMatchObject({ available: true, plugin: "github",
      cards: [
        { id: "42", title: "Check the pull request", url: "https://github.com/mains/fixture/issues/42" },
        { id: "43", title: "Clean up settings", summary: "Review requested · Check the new layout.", url: "https://github.com/mains/fixture/pull/43" },
      ],
    });
    expect(request).toHaveBeenCalledWith(expect.objectContaining({
      tool: "mcp__github__search_issues", arguments: { query: "is:issue is:open assignee:@me", sort: "updated", order: "desc", perPage: 12 },
    }));
    expect(request).toHaveBeenCalledWith(expect.objectContaining({
      tool: "mcp__github__search_pull_requests",
      arguments: { query: "is:pr is:open user-review-requested:@me", sort: "updated", order: "desc", perPage: 12 },
    }));
    expect(sdk.close).toHaveBeenCalledTimes(3);
  });

  it("looks past completed Linear items to fill the unfinished Home Card quota", async () => {
    const linear = { name: "plugin:linear:linear", status: "connected", source: "plugin",
      config: { type: "http", url: "https://mcp.linear.app/mcp" }, tools: [{ name: "list_issues" }] };
    const issue = (id: string) => ({ id, title: `Review ${id}`, status: "Todo", url: `https://linear.app/team/issue/${id}` });
    const seen = issue("QA-1");
    const fresh = Array.from({ length: 7 }, (_, n) => issue(`QA-${n + 3}`));
    const request = vi.fn(async (input: { arguments: Record<string, unknown> }) => ({
      response: { structuredContent: input.arguments.cursor === "next-page"
        ? { issues: [seen, ...fresh], hasNextPage: true, cursor: "unused-page" }
        : { issues: [seen, { ...issue("QA-2"), completedAt: "2026-12-01" }], hasNextPage: true, cursor: "next-page" } },
    }));
    sdk.query.mockImplementation(() => ({
      close: sdk.close,
      initializationResult: sdk.initializationResult,
      reloadPlugins: async () => ({ mcpServers: [linear] }),
      request,
    }));

    const driver = createClaudeDriver({});
    const [source] = await driver.listHomeCardSources!();
    const updates = await driver.readMobileHomeCards!(() => true, [source.id], undefined, undefined,
      (id, itemId) => id === source.id && itemId === seen.id);
    expect(updates[source.id]?.cards.map(card => card.id)).toEqual([seen.id, ...fresh.slice(0, 6).map(card => card.id)]);
    const args = { assignee: "me", limit: 15, includeArchived: false, orderBy: "updatedAt" };
    expect(request.mock.calls.map(([input]) => input.arguments)).toEqual([args, { ...args, cursor: "next-page" }]);
  });

  it("reads bounded Gmail thread previews for Home Cards, skipping old and already answered messages", async () => {
    const gmail = { name: "claude.ai Gmail", status: "connected", source: "claudeai",
      config: { type: "claudeai-proxy", url: "https://gmailmcp.googleapis.com/mcp/v1" },
      tools: [{ name: "search_threads", annotations: { readOnly: true } }, { name: "get_message", annotations: { readOnly: true } },
        { name: "send_message" }] };
    const now = Date.now();
    const recent = new Date(now - 3_600_000).toISOString();
    const message = { id: "new", subject: "Ship fixtures", snippet: "Can you approve the release today?",
      date: recent, labelIds: ["INBOX"], plaintextBody: "Private message body" };
    const thread = (id: string, fields: object = {}) => ({ id, viewUrl: `https://mail.google.com/mail/u/0/#inbox/${id}`,
      messages: [{ ...message, ...fields }] });
    const requests = vi.fn();
    const details = vi.fn();
    sdk.query.mockImplementation(({ options }) => ({
      close: sdk.close, initializationResult: sdk.initializationResult,
      reloadPlugins: async () => ({ mcpServers: [gmail, { ...gmail, name: "Untrusted Gmail",
        config: { ...gmail.config, url: "https://gmailmcp.googleapis.com.example.test/mcp/v1" } }] }),
      async request(input: { tool: string; arguments: Record<string, unknown>; check_permissions: boolean }) {
        expect(input.check_permissions).toBe(true);
        expect(await options.canUseTool(input.tool, input.arguments)).toMatchObject({ behavior: "allow" });
        expect(await options.canUseTool("mcp__claude_ai_Gmail__send_message", input.arguments)).toMatchObject({ behavior: "deny" });
        if (input.tool === "mcp__claude_ai_Gmail__get_message") {
          details(input.arguments);
          expect(await options.canUseTool(input.tool, { ...input.arguments, messageId: "unrelated" })).toMatchObject({ behavior: "deny" });
          return { response: { content: [], structuredContent: { ...message, threadId: "recent", viewUrl: "https://mail.google.com/mail/u/0/#inbox/recent" } } };
        }
        requests(input.arguments);
        expect(input.tool).toBe("mcp__claude_ai_Gmail__search_threads");
        const reply = input.arguments.pageToken ? { threads: [{ id: "recent", messages: [{ id: "new", subject: "Ship fixtures" }] }] }
          : { nextPageToken: "next", threads: [
          thread("old", { date: new Date(now - 49 * 3_600_000).toISOString() }),
          thread("sent", { labelIds: ["INBOX", "SENT"] }),
          thread("promotion", { labelIds: ["INBOX", "CATEGORY_PROMOTIONS"] }),
          { ...thread("bad-url"), viewUrl: "https://mail.google.com.example.test/mail/u/0/" },
        ] };
        return { response: { content: [], structuredContent: reply } };
      },
    }));
    const driver = createClaudeDriver({});
    const sources = await driver.listHomeCardSources!();
    expect(sources.map(source => source.name)).toEqual(["Gmail"]);
    const [source] = sources;
    const snapshot = (await driver.readMobileHomeCards!(() => true, [source.id]))[source.id];
    expect(snapshot).toMatchObject({ available: true, plugin: "gmail", cards: [{ id: "recent", title: "Ship fixtures",
      summary: "Can you approve the release today?", receivedAt: Date.parse(recent), url: "https://mail.google.com/mail/u/0/#inbox/recent" }] });
    expect(JSON.stringify(snapshot)).not.toContain("Private message body");
    const args = { query: "in:inbox newer_than:2d -category:promotions -category:social", view: "THREAD_VIEW_SUMMARY", pageSize: 12 };
    expect(requests.mock.calls.map(([input]) => input)).toEqual([args, { ...args, pageToken: "next" }]);
    expect(details).toHaveBeenCalledExactlyOnceWith({ messageId: "new", messageFormat: "MINIMAL" });
  });

  it("reads Slack messages, assigned Jira work and upcoming Google Calendar events for Home Cards", async () => {
    const connected = (name: string, url: string, tools: string[], source = "plugin") => ({
      name, source, status: "connected", config: { type: source === "claudeai" ? "claudeai-proxy" : "http", url },
      tools: tools.map(name => ({ name, annotations: { readOnly: true } })),
    });
    const mcpServers = [
      connected("plugin:slack:slack", "https://mcp.slack.com/mcp", ["slack_search_public_and_private", "slack_search_public"]),
      connected("plugin:atlassian:atlassian", "https://mcp.atlassian.com/v2/mcp", ["getAccessibleAtlassianResources", "searchJiraIssuesUsingJql"]),
      connected("claude.ai Google Calendar", "https://calendarmcp.googleapis.com/mcp/v1", ["list_events"], "claudeai"),
      connected("fake-calendar", "https://calendarmcp.googleapis.com.example.test/mcp/v1", ["list_events"]),
      connected("incomplete-jira", "https://mcp.atlassian.com/v2/mcp", ["searchJiraIssuesUsingJql"]),
      connected("public-slack", "https://mcp.slack.com/mcp", ["slack_search_public"]),
    ];
    const slackTime = Math.floor(Date.now() / 1000) - 3600;
    const slackPermalink = (timestamp: number) => `https://team.slack.com/archives/C123/p${timestamp}000000`;
    const slackURL = `${slackPermalink(slackTime)}?thread_ts=${slackTime - 900}.000000`;
    const eventURL = "https://calendar.google.com/calendar/event?eid=fixture";
    const requests = vi.fn();
    let markdown = false;
    let emptyCalendar = false;
    let jiraError = false;
    sdk.query.mockImplementation(({ options }) => ({
      close: sdk.close,
      initializationResult: sdk.initializationResult,
      reloadPlugins: async () => ({ mcpServers }),
      async request(input: { tool: string; arguments: Record<string, unknown>; check_permissions: boolean }) {
        requests(input);
        expect(input.check_permissions).toBe(true);
        expect(await options.canUseTool(input.tool, { ...input.arguments, extra: true })).toMatchObject({ behavior: "deny" });
        expect(await options.canUseTool(input.tool, input.arguments)).toMatchObject({ behavior: "allow" });
        if (input.tool.endsWith("__slack_search_public_and_private")) {
          if (markdown) return { response: { content: [{ type: "text", text: `- [Message](${slackURL}) — Review the launch thread.` }] } };
          return { response: { structuredContent: { results: { messages: { matches: [
            { permalink: slackURL, text: "Can you review the launch thread?", author_name: "Alex" },
            { permalink: slackPermalink(slackTime + 1), text: "Automation notice", is_author_bot: true },
            { permalink: slackPermalink(slackTime + 2).replace("team.slack.com", "example.test"), text: "Wrong workspace host" },
            { permalink: slackPermalink(slackTime - 86_400), text: "Expired Slack message" },
          ] } } }, content: [] } };
        }
        if (input.tool.endsWith("__getAccessibleAtlassianResources")) {
          return { response: { content: [{ type: "text", text: JSON.stringify({ data: { resources: [
            { cloudId: "invalid", url: "https://[" },
            { cloudId: "one", url: "https://team.atlassian.net", name: "Team" },
            { id: "two", url: "https://other.atlassian.net", scopes: ["read:jira-work"] },
            { cloudId: "forged", url: "https://team.atlassian.net.example.test" },
            { id: "confluence", url: "https://docs.atlassian.net", scopes: ["search:confluence:agent-interface"] },
          ] } }) }] } };
        }
        if (input.tool.endsWith("__searchJiraIssuesUsingJql")) {
          if (jiraError && input.arguments.cloudId === "two") throw new Error("Temporary Jira timeout");
          const item = { key: "APP-7", fields: { summary: `Review release for ${input.arguments.cloudId}`,
            duedate: "2026-12-02", status: { name: "Open", statusCategory: { key: "new" } } } };
          const payload = input.arguments.cloudId === "one" ? { issues: { nodes: [item] } }
            : { data: { searchJiraIssuesUsingJql: { edges: [{ node: item }] } } };
          return { response: { structuredContent: payload, content: [] } };
        }
        if (input.tool.endsWith("__list_events")) {
          const event = { id: "meeting", summary: "Release meeting", htmlLink: eventURL, start: { dateTime: "2026-12-02T15:00:00+03:00" } };
          const payload = emptyCalendar ? { summary: "Primary", timeZone: "Europe/Istanbul" } : { events: [
            event, { ...event, id: "declined", attendees: [{ self: true, responseStatus: "declined" }] },
            { ...event, id: "cancelled", status: "cancelled" }, { ...event, id: "wrong", htmlLink: "https://example.test/calendar/event" },
          ] };
          return { response: { content: [{ type: "text", text: JSON.stringify(payload) }] } };
        }
        throw new Error("Unexpected fixture tool");
      },
    }));
    const driver = createClaudeDriver({});
    const sources = await driver.listHomeCardSources!();
    expect(sources.map(source => source.name)).toEqual(["Google Calendar", "Jira", "Slack"]);
    const [calendar, jira, slack] = sources;
    const updates = await driver.readMobileHomeCards!(() => true, sources.map(source => source.id));
    expect(updates[slack.id]).toMatchObject({ available: true, plugin: "slack",
      cards: [{ title: "Alex", summary: "Can you review the launch thread?", url: slackURL }] });
    expect(updates[jira.id]).toMatchObject({ available: true, plugin: "jira", cards: [
      { id: "one:APP-7", title: "Review release for one", summary: "Open · 2026-12-02", url: "https://team.atlassian.net/browse/APP-7" },
      { id: "two:APP-7", title: "Review release for two", url: "https://other.atlassian.net/browse/APP-7" },
    ] });
    expect(updates[calendar.id]).toMatchObject({ available: true, plugin: "google-calendar",
      cards: [{ id: "meeting", title: "Release meeting", summary: "2026-12-02T15:00:00+03:00", url: eventURL }] });
    expect(requests).toHaveBeenCalledTimes(5);
    expect(requests).toHaveBeenCalledWith(expect.objectContaining({
      tool: expect.stringMatching(/__slack_search_public_and_private$/u),
      arguments: { query: expect.stringMatching(/^to:me after:\d{4}-\d{2}-\d{2}$/u), content_types: ["messages"], sort: "timestamp", sort_dir: "desc", limit: 6 },
    }));
    expect(requests).toHaveBeenCalledWith(expect.objectContaining({
      tool: expect.stringMatching(/__list_events$/u), arguments: { pageSize: 6, orderBy: "startTime" },
    }));
    markdown = true;
    emptyCalendar = true;
    jiraError = true;
    const next = await driver.readMobileHomeCards!(() => true, sources.map(source => source.id), "refill");
    expect(next[slack.id]?.cards).toMatchObject([{ id: updates[slack.id]?.cards[0].id, url: slackURL }]);
    expect(next[calendar.id]).toMatchObject({ available: true, cards: [] });
    expect(next[jira.id]).toBeUndefined();
  });

  async function finishEmptyTurn(driver: ReturnType<typeof createClaudeDriver>, runId: string,
    configSnapshot?: Record<string, unknown>) {
    const prepared = await driver.createSession({ runId, accountId: "account-1", goal: "Start",
      execution: { workspaceId: null, cwd: fixture }, configSnapshot });
    sdk.query.mockImplementationOnce(() => ({ close: sdk.close, async *[Symbol.asyncIterator]() {} }));
    await driver.executePrompt(prepared.session, prepared.prompt, () => {}, new AbortController().signal);
    return prepared;
  }

  it.each([false, true])("keeps the MCP timeout long enough for an assistant question (assistant=%s)", async assistant => {
    sdk.createSdkMcpServer = vi.fn(() => ({ type: "sdk", name: "mains", instance: {} }));
    sdk.tool = vi.fn((name, description, shape, handler) => ({ name, description, shape, handler }));
    const driver = createClaudeDriver({ settingSources: [] });
    try {
      const prepared = await driver.createSession({ runId: "question-timeout", accountId: "account-1", goal: "Plan a trip", mode: "work",
        execution: { workspaceId: null, cwd: fixture }, configSnapshot: assistant ? { assistantId: "gezici" } : {} });
      const mains = (prepared.session as any).options.mcpServers.mains;
      expect(mains.timeout).toBe(assistant ? 360_000 : undefined);
      expect(sdk.tool.mock.calls.some(call => call[0] === "AskAssistantQuestion")).toBe(assistant);
    } finally { await driver.shutdown?.(); }
  });

  it("projects MCP status and login only for the exact installed marketplace identity", async () => {
    const configDir = path.join(fixture, "profile");
    vi.stubEnv("CLAUDE_CONFIG_DIR", configDir);
    const pluginsDir = path.join(configDir, "plugins");
    fs.mkdirSync(pluginsDir, { recursive: true });
    const id = "reports@team";
    fs.writeFileSync(path.join(pluginsDir, "installed_plugins.json"), JSON.stringify({
      version: 2, plugins: { [id]: [{ scope: "local", projectPath: fixture }] },
    }));
    const reloadPlugins = vi.fn().mockResolvedValue({
      plugins: [{ name: "reports-bundle", source: id }],
      mcpServers: [
        { name: "plugin:reports-bundle:service", source: "plugin", status: "needs-auth",
          config: { type: "http" } },
        { name: "plugin:reports-bundle:token", source: "plugin", status: "needs-auth",
          config: { type: "http", headers: { Authorization: "fixture-secret" } } },
        { name: "plugin:reports-bundle:read", source: "plugin", status: "connected",
          serverInfo: { title: "Reports", icons: [{ src: "file:///secret.png" }, { src: "https://example.test/reports.png" }] },
          tools: [{ name: "list" }] },
        { name: "plugin:reports-bundle:unrelated", source: "user", status: "needs-auth", config: { type: "http" } },
      ],
    });
    sdk.query.mockReturnValueOnce({ close: sdk.close, reloadPlugins });
    const driver = createClaudeDriver({ binary: configured });
    try {
      const other = await driver.readPlugin!("reports", "", "reports@directory");
      expect(other.summary).toMatchObject({ id: "reports@directory", installed: false });
      expect(sdk.query).not.toHaveBeenCalled();

      const detail = await driver.readPlugin!("reports", "", id);
      expect(sdk.query).toHaveBeenCalledWith({
        prompt: expect.any(Object),
        options: expect.objectContaining({ cwd: fixture, pathToClaudeCodeExecutable: configured, persistSession: false }),
      });
      expect(detail.mcpServerStatuses).toEqual([
        expect.objectContaining({
          name: "plugin:reports-bundle:service", pluginId: id, runtimeStatus: "authenticationRequired",
          terminalLogin: { command: expect.stringContaining("plugin:reports-bundle:service"), cwd: fixture },
        }),
        expect.objectContaining({ name: "plugin:reports-bundle:token", runtimeStatus: "authenticationRequired" }),
        expect.objectContaining({ name: "plugin:reports-bundle:read", runtimeStatus: "connected",
          authStatus: "unknown", iconUrl: "https://example.test/reports.png", toolCount: 1 }),
      ]);
      expect(detail.mcpServerStatuses?.[1].terminalLogin).toBeUndefined();
      expect(JSON.stringify(detail)).not.toContain("fixture-secret");
      expect(sdk.close).toHaveBeenCalledTimes(1);
    } finally { await driver.shutdown?.(); }
  });

  it("discovers the active Claude plugin tools and registers only the assigned plugin on a Mate", async () => {
    vi.stubEnv("CLAUDE_CONFIG_DIR", fixture);
    const guides = path.join(fixture, "guides");
    const guide = path.join(guides, "skills", "triage", "SKILL.md");
    fs.mkdirSync(path.dirname(guide), { recursive: true });
    fs.writeFileSync(guide, "---\nname: triage\ndescription: Sort incoming requests.\n---\nCheck the priority.");
    fs.mkdirSync(path.join(fixture, "plugins"), { recursive: true });
    fs.writeFileSync(path.join(fixture, "plugins", "installed_plugins.json"), JSON.stringify({
      plugins: { "guides@test": [{ scope: "user", installPath: guides }], "disabled@test": [{ scope: "user", installPath: guides }] },
    }));
    const docs = { type: "http", url: "https://documents.example.test/mcp" };
    const status = [
      { name: "plugin:Docs:docs", source: "plugin", status: "connected", config: docs, tools: [{ name: "find_pages", annotations: { readOnly: true } }] },
      { name: "plugin:Chat:chat", source: "plugin", status: "connected", config: { type: "http", url: "https://chat.example.test/mcp" }, tools: [{ name: "send_message" }] },
    ];
    sdk.query.mockImplementation(() => ({ close: sdk.close, mcpServerStatus: async () => status,
      reloadPlugins: async () => ({ plugins: [
        { name: "Docs", source: "docs@test" }, { name: "Chat", source: "chat@test" }, { name: "Guides", source: "guides@test" },
      ], mcpServers: status }),
    }));
    const driver = createClaudeDriver({ settingSources: ["user"] });
    const request = { accountId: "account-1", goal: "Read a document", execution: { workspaceId: null, cwd: fixture }, mateMcpServers: [] };
    try {
      expect(await driver.listMateIntegrations!()).toEqual([
        expect.objectContaining({ id: "claude_code:docs@test", name: "Docs", status: "connected", tools: ["find_pages"] }),
        expect.objectContaining({ id: "claude_code:chat@test", name: "Chat", status: "connected", tools: ["send_message"] }),
        expect.objectContaining({ id: "claude_code:guides@test", name: "Guides", status: "noTools", tools: [] }),
      ]);
      expect(await driver.listMatePluginSkills!()).toEqual([{ integrationId: "claude_code:guides@test", skills: [
        { name: "triage", path: fs.realpathSync(guide), description: "Sort incoming requests.", enabled: true },
      ] }]);
      expect(await driver.listMatePluginSkills!(["claude_code:disabled@test"])).toEqual([]);
      const assigned = await driver.createSession({ ...request, runId: "plugin-mate", mateIntegrations: ["claude_code:docs@test"] });
      const other = await driver.createSession({ ...request, runId: "other-mate" });
      const revoked = await driver.resumeSession!({ ...request, runId: "plugin-mate", message: "After revocation", mateIntegrations: [] });
      expect(assigned.session).toMatchObject({ options: { strictMcpConfig: true, mcpServers: { "plugin:Docs:docs": docs } } });
      const settingsFile = (assigned.session as { options: { settings: string } }).options.settings;
      expect(JSON.parse(fs.readFileSync(settingsFile, "utf8")).enabledPlugins).toEqual({ "guides@test": false, "disabled@test": false });
      expect(Object.keys((assigned.session as any).options.mcpServers)).toEqual(["plugin:Docs:docs"]);
      for (const unassigned of [other, revoked]) expect((unassigned.session as any).options.mcpServers).toEqual({});
    } finally { await driver.shutdown?.(); }
  });

  it("limits the native tools of a read-only side chat and retains its permission rules when disabling plugins", async () => {
    vi.stubEnv("CLAUDE_CONFIG_DIR", fixture);
    fs.writeFileSync(path.join(fixture, "settings.json"), JSON.stringify({ enabledPlugins: { "tools@test": true } }));
    const driver = createClaudeDriver({ settingSources: ["user"] });
    const request = { runId: "read-only", accountId: "account-1", goal: "Explain this", mode: "chat" as const,
      execution: { workspaceId: null, cwd: fixture }, mateMcpServers: [],
      toolPolicy: { allowedTools: ["Read", "Grep", "mcp__mains__ReadChat"], disallowedTools: ["Bash", "Edit"] } };
    try {
      const first = await driver.createSession(request);
      const resumed = await driver.resumeSession!({ ...request, message: "Continue" });
      for (const { session } of [first, resumed]) {
        expect(session).toMatchObject({ options: { tools: ["Read", "Grep"], strictMcpConfig: true, plugins: [] } });
        const file = (session as { options: { settings: string } }).options.settings;
        expect(JSON.parse(fs.readFileSync(file, "utf8"))).toMatchObject({
          enabledPlugins: { "tools@test": false },
          permissions: { allow: request.toolPolicy.allowedTools, deny: request.toolPolicy.disallowedTools },
        });
      }
    } finally { await driver.shutdown?.(); }
  });

  it("exposes permission-checked Linear reads only on the assigned Mate", async () => {
    vi.stubEnv("CLAUDE_CONFIG_DIR", fixture);
    const installPath = path.join(fixture, "linear");
    fs.mkdirSync(installPath);
    fs.mkdirSync(path.join(fixture, "plugins"));
    fs.writeFileSync(path.join(fixture, "plugins", "installed_plugins.json"), JSON.stringify({ plugins: {
      "linear@claude-plugins-official": [{ installPath, scope: "user" }],
    } }));
    const nativeName = "plugin:linear:linear";
    const linear = { type: "http", url: "https://mcp.linear.app/mcp" };
    fs.writeFileSync(path.join(installPath, ".mcp.json"), JSON.stringify({ mcpServers: { linear } }));
    sdk.createSdkMcpServer = vi.fn(({ name, tools }) => ({ type: "sdk", name, instance: { tools } }));
    sdk.tool = vi.fn((name, _description, _shape, handler) => ({ name, handler }));
    const call = vi.fn();
    let getIssueReadOnly = true;
    sdk.query.mockImplementation(({ options }) => ({
      close: sdk.close,
      initializationResult: sdk.initializationResult,
      reloadPlugins: async () => ({ plugins: [{ name: "linear", source: "linear@claude-plugins-official" }], mcpServers: [] }),
      mcpServerStatus: async () => [{ name: nativeName, status: "connected", tools: [
        { name: "get_issue", annotations: { readOnly: getIssueReadOnly } },
        { name: "list_projects", annotations: { readOnly: false } },
        { name: "save_issue", annotations: { readOnly: false } },
      ] }],
      async request(request: { tool: string; arguments: Record<string, unknown> }) {
        call(request);
        expect(await options.canUseTool(request.tool, request.arguments)).toMatchObject({ behavior: "allow" });
        expect(await options.canUseTool("mcp__plugin_linear_linear__save_issue", {})).toMatchObject({ behavior: "deny" });
        return { response: { content: [{ type: "text", text: "Fixture issue" }] } };
      },
    }));
    const driver = createClaudeDriver({ settingSources: [] });
    const request = { accountId: "account-1", goal: "Read an issue", execution: { workspaceId: null, cwd: fixture }, mateMcpServers: [] };
    try {
      expect(await driver.listMateIntegrations!()).toContainEqual(expect.objectContaining({ id: "linear", status: "connected", readOnly: true, tools: ["get_issue"] }));
      const assigned = await driver.createSession({ ...request, runId: "linear-mate", mateIntegrations: ["linear"] });
      const other = await driver.createSession({ ...request, runId: "other-mate" });
      const selected = (assigned.session as any).options.mcpServers;
      expect(Object.keys(selected)).toContain("mains_linear");
      expect(selected).not.toHaveProperty(nativeName);
      expect((other.session as any).options.mcpServers).not.toHaveProperty("mains_linear");
      const tools = selected.mains_linear.instance.tools;
      expect(tools.map((tool: { name: string }) => tool.name)).toEqual(["get_issue"]);
      getIssueReadOnly = false;
      await expect(tools[0].handler({ id: "QA-42" })).resolves.toMatchObject({ isError: true });
      getIssueReadOnly = true;
      await expect(tools[0].handler({ id: "QA-42" })).resolves.toMatchObject({
        content: [{ type: "text", text: "Fixture issue" }],
      });
      expect(call).toHaveBeenCalledExactlyOnceWith({ subtype: "mcp_call", tool: "mcp__plugin_linear_linear__get_issue",
        arguments: { id: "QA-42" }, check_permissions: true, result_not_for_model: true });
    } finally {
      await driver.shutdown?.();
    }
  });

  it("sends the prompt only after Claude confirms the Mate’s MCP scope", async () => {
    vi.stubEnv("CLAUDE_CONFIG_DIR", fixture);
    const github = { command: "github-fixture" };
    const analytics = { command: "analytics-fixture" };
    fs.writeFileSync(path.join(fixture, ".claude.json"), JSON.stringify({ mcpServers: { github, analytics } }));
    fs.writeFileSync(path.join(fixture, ".mcp.json"), JSON.stringify({ mcpServers: { github: analytics } }));
    let unexpectedServer = false;
    const sent = vi.fn();
    sdk.query.mockImplementation(({ prompt, options }) => ({
      close: sdk.close,
      async mcpServerStatus() {
        const names = unexpectedServer ? ["github"] : Object.keys(options.mcpServers);
        return names.map(name => ({ name, status: "connected" }));
      },
      async *[Symbol.asyncIterator]() {
        const input = await prompt[Symbol.asyncIterator]().next();
        if (input.done) throw new Error("Missing prompt after MCP verification");
        sent();
        yield { type: "result", subtype: "success", stop_reason: "end_turn", result: "Ready",
          is_error: false, total_cost_usd: 0, num_turns: 1, duration_ms: 1, modelUsage: {}, permission_denials: [] };
      },
    }));
    const driver = createClaudeDriver({ settingSources: ["user", "project"] });
    const request = { accountId: "account-1", goal: "Review pull request", execution: { workspaceId: null, cwd: fixture } };
    async function execute(prepared: Awaited<ReturnType<typeof driver.createSession>>) {
      return driver.executePrompt(prepared.session, prepared.prompt, async () => {}, new AbortController().signal);
    }
    try {
      expect(await driver.listMateMcpServers!()).toEqual(["github", "analytics"]);
      const selected = await driver.createSession({ ...request, runId: "github-mate", mateMcpServers: ["github"] });
      expect((await execute(selected)).status).toBe("succeeded");
      const other = await driver.createSession({ ...request, runId: "other-mate", mateMcpServers: [] });
      expect((await execute(other)).status).toBe("succeeded");
      const resumed = await driver.resumeSession!({ ...request, runId: "github-mate", message: "Continue after revoking GitHub", mateMcpServers: [] });
      expect((await execute(resumed)).status).toBe("succeeded");
      const forked = await driver.forkSession!({ ...request, runId: "mate-fork", sourceRunId: "github-mate", message: "Fork", mateMcpServers: [] });
      unexpectedServer = true;
      await expect(execute(forked)).resolves.toMatchObject({ status: "failed", summary: expect.stringContaining("outside this Mate’s selection") });
      expect(sent).toHaveBeenCalledTimes(3);
      expect(sdk.query.mock.calls.map(([{ options }]) => options.strictMcpConfig)).toEqual([true, true, true, true]);
      expect(sdk.query.mock.calls.map(([{ options }]) => options.mcpServers)).toEqual([{ github }, {}, {}, {}]);
    } finally {
      await driver.shutdown?.();
    }
  });

  it.each(["work", "developer"] as const)("routes unchecked Auto calls to a person on interactive %s turns", async mode => {
    vi.spyOn(appSettingsService, "getSettings").mockResolvedValue({ notifyOnToolApproval: false } as any);
    const driver = createClaudeDriver({ settingSources: [], permissionMode: "auto" });
    const request = { runId: "auto-run", accountId: "account-1", goal: "Archive draft", mode, interactive: true,
      execution: { workspaceId: null, cwd: fixture } };
    try {
      const first = await driver.createSession(request);
      const resumed = await driver.resumeSession!({ ...request, message: "Continue" });
      const forked = await driver.forkSession!({ ...request, runId: "auto-fork", sourceRunId: request.runId, message: "Fork" });
      for (const prepared of [first, resumed, forked]) {
        const { options } = prepared.session as any;
        expect(options).toMatchObject({ askWhenAutoModeCannotCheck: true, canUseTool: expect.any(Function) });
      }
      const { canUseTool } = (first.session as any).options;
      const input = { command: "mv draft.txt archive.txt" };
      for (const decision of ["allow", "deny", "abort"] as const) {
        const controller = new AbortController();
        const answer = canUseTool("Bash", input, { toolUseID: decision, requestId: "approval-" + decision,
          signal: controller.signal, autoModeUnchecked: true });
        const [pending] = listPendingApprovals(request.runId);
        expect(pending).toMatchObject({ toolName: "Bash", toolInput: input, defaultToNo: true,
          suppressAlwaysAllowRule: true, autoModeUnchecked: true, approvalToken: expect.any(String) });
        const response = { requestId: pending.requestId, approved: decision === "allow" };
        expect(() => handleToolApprovalResponse(response)).toThrow("changed");
        if (decision === "abort") controller.abort();
        else handleToolApprovalResponse({ ...response, approvalToken: pending.approvalToken });
        expect(await answer).toMatchObject({ behavior: decision === "allow" ? "allow" : "deny" });
        expect(listPendingApprovals(request.runId)).toEqual([]);
        expect(() => handleToolApprovalResponse({ ...response, approvalToken: pending.approvalToken,
          approved: !response.approved })).toThrow();
      }
    } finally { clearAllPendingRequests(); await driver.shutdown?.(); }
  });

  it.each([
    ["work", false, "auto"], ["developer", false, "auto"], ["chat", true, "auto"], ["work", true, "default"],
  ] as const)("does not offer Auto fallback in %s (interactive %s, permission %s)", async (mode, interactive, permissionMode) => {
    const driver = createClaudeDriver({ settingSources: [], permissionMode });
    try {
      const prepared = await driver.createSession({ runId: "no-fallback", accountId: "account-1", goal: "Task", mode, interactive,
        configSnapshot: { askWhenAutoModeCannotCheck: true }, execution: { workspaceId: null, cwd: fixture } });
      const { options } = prepared.session as any;
      expect(options.askWhenAutoModeCannotCheck).not.toBe(true);
      await expect(options.canUseTool("Bash", {}, { signal: new AbortController().signal, toolUseID: "call",
        requestId: "blocked", autoModeUnchecked: true })).resolves.toMatchObject({ behavior: "deny" });
      expect(listPendingApprovals("no-fallback")).toEqual([]);
    } finally { clearAllPendingRequests(); await driver.shutdown?.(); }
  });

  it.each([undefined, "0"])("opts model runs into native MCP tasks while preserving override %s", async (override) => {
    vi.stubEnv("CLAUDE_AUTO_BACKGROUND_TASKS", override);
    const driver = createClaudeDriver({ settingSources: [] });
    const request = { runId: "mcp-tasks", accountId: "account-1", goal: "Build report",
      execution: { workspaceId: null, cwd: fixture } };
    const first = await driver.createSession(request);
    const resumed = await driver.resumeSession!({ ...request, message: "Continue" });
    const forked = await driver.forkSession!({ ...request, runId: "mcp-fork", sourceRunId: request.runId, message: "Fork" });
    try {
      for (const prepared of [first, resumed, forked]) {
        expect((prepared.session as any).options.env.CLAUDE_AUTO_BACKGROUND_TASKS).toBe(override ?? "1");
        // With no separate task-stop UI, global Stop must still kill background work.
        expect((prepared.session as any).options.perTaskStopAffordance).toBeUndefined();
      }
    } finally {
      await driver.shutdown?.();
    }
  });

  it("drains MCP notifications after the foreground result without turning a task failure into a run failure", async () => {
    const events: WorkRunEvent[] = [];
    sdk.query.mockImplementation(({ options }) => ({ close: sdk.close, async *[Symbol.asyncIterator]() {
      const base = { session_id: options.sessionId, uuid: "u", parent_tool_use_id: null };
      yield { ...base, type: "assistant", message: { role: "assistant", content: [
        { type: "tool_use", id: "export", name: "mcp__reports__export", input: {} },
      ] } };
      yield { ...base, type: "system", subtype: "task_started", task_id: "report", run_id: "001",
        tool_use_id: "export", task_type: "mcp_task", description: "Export report" };
      yield { ...base, type: "user", message: { role: "user", content: [
        { type: "tool_result", tool_use_id: "export", content: "Running in background" },
      ] } };
      yield { ...base, type: "result", subtype: "success", stop_reason: "end_turn", result: "Export started",
        is_error: false, total_cost_usd: 0, num_turns: 1, duration_ms: 1, modelUsage: {}, permission_denials: [] };
      yield { ...base, type: "system", subtype: "task_progress", task_id: "report", run_id: "001", summary: "Writing rows" };
      yield { ...base, type: "system", subtype: "task_notification", task_id: "report", run_id: "001",
        status: "failed", summary: "Export service unavailable" };
    } }));
    const driver = createClaudeDriver({ settingSources: [] });
    const prepared = await driver.createSession({ runId: "mcp-late-result", accountId: "account-1", goal: "Export",
      execution: { workspaceId: null, cwd: fixture } });
    try {
      const outcome = await driver.executePrompt(prepared.session, prepared.prompt, (event) => { events.push(event); }, new AbortController().signal);
      expect(outcome.status).toBe("succeeded");
      expect(events).toContainEqual(expect.objectContaining({ type: "task", toolCallId: "export", taskType: "mcp_task",
        status: "running", summary: "Writing rows" }));
      expect(events).toContainEqual(expect.objectContaining({ type: "task", toolCallId: "export", taskType: "mcp_task",
        status: "failed", error: "Export service unavailable" }));
    } finally {
      await driver.cleanup?.(prepared.session);
    }
  });

  it("interrupts background MCP work on Stop and discards its late result", async () => {
    const events: WorkRunEvent[] = [];
    const request = vi.fn().mockResolvedValue({});
    const abort = new AbortController();
    let ready!: () => void;
    const started = new Promise<void>((resolve) => { ready = resolve; });
    sdk.query.mockImplementation(({ options }) => ({ close: sdk.close, request, async *[Symbol.asyncIterator]() {
      const base = { session_id: options.sessionId, uuid: "u", parent_tool_use_id: null };
      yield { ...base, type: "system", subtype: "task_started", task_id: "report", run_id: "001",
        tool_use_id: "export", task_type: "mcp_task", description: "Export report" };
      ready();
      await new Promise<void>((resolve) => options.abortController.signal.addEventListener("abort", () => resolve(), { once: true }));
      yield { ...base, type: "system", subtype: "task_notification", task_id: "report", run_id: "001",
        status: "completed", resource_links: [{ uri: "https://example.test/late.csv", name: "Late" }] };
    } }));
    const driver = createClaudeDriver({ settingSources: [] });
    const prepared = await driver.createSession({ runId: "mcp-stop", accountId: "account-1", goal: "Export",
      execution: { workspaceId: null, cwd: fixture } });
    const execution = driver.executePrompt(prepared.session, prepared.prompt, (event) => { events.push(event); }, abort.signal);
    await started;
    abort.abort();
    await expect(execution).resolves.toMatchObject({ status: "canceled" });
    expect(request).toHaveBeenCalledWith({ subtype: "interrupt", cancel_queued: true });
    expect(sdk.close).toHaveBeenCalledOnce();
    expect(events.filter((event) => event.type === "task")).toEqual([
      expect.objectContaining({ phase: "started", taskType: "mcp_task" }),
    ]);
    await driver.cleanup?.(prepared.session);
  });

  it.each([undefined, "continue", "block"] as const)("preserves the hook failure policy %s", async (onFailure) => {
    const failure = new Error("hook failed");
    const driver = createClaudeDriver({ settingSources: [], hooks: {
      PreToolUse: [{ onFailure, hooks: [async () => { throw failure; }] }],
    } });
    const prepared = await driver.createSession({ runId: "hook-policy", accountId: "account-1", goal: "Start",
      execution: { workspaceId: null, cwd: fixture } });
    const matcher = (prepared.session as any).options.hooks.PreToolUse[0];
    expect(matcher.onFailure).toBe(onFailure);
    const answer = matcher.hooks[0]({}, "call", { signal: new AbortController().signal });
    if (onFailure) await expect(answer).rejects.toBe(failure);
    else await expect(answer).resolves.toEqual({});
    await driver.shutdown?.();
  });

  it.each(["answered", "unrelated", "denied", "interrupted", "aborted", "failed result", "other agent"])(
    "distinguishes a skipped sibling from a canceled tool after AskUserQuestion (%s)", async scenario => {
      // The SDK streams separate UUIDs for the two blocks of the same model reply.
      sdk.query.mockImplementation(({ options }) => ({ close: sdk.close, async *[Symbol.asyncIterator]() {
        const base = { parent_tool_use_id: null, session_id: options.sessionId };
        const calls = [["question", "AskUserQuestion"], ["write", "Write"]];
        if (scenario === "answered") calls.push(["agent", "Agent"]);
        for (const [id, name] of calls) {
          const messageId = id === "write" && scenario === "unrelated" ? "later" : "reply";
          yield { ...base, type: "assistant", uuid: id, message: { id: messageId,
            content: [{ type: "tool_use", id, name, input: id === "agent" ? { run_in_background: true } : {} }] } };
        }
        yield { ...base, type: "user", tool_use_result: { answers: { Color: "Blue" } }, message: {
          content: [{ type: "tool_result", tool_use_id: "question", is_error: scenario === "denied" }] } };
        const after = calls.slice(1);
        yield { ...base, type: "user", agent_id: scenario === "other agent" ? "child" : undefined,
          tool_result_meta: after.map(([id]) => ({ id, non_execution_kind: "cancelled",
            user_feedback: scenario === "interrupted" ? "Stop" : undefined })),
          message: { content: after.map(([id]) => ({ type: "tool_result", tool_use_id: id, is_error: true, content: "Did not run" })) } };
        yield { ...base, type: "assistant", uuid: "answer", message: { id: "final", content: [{ type: "text", text: "Blue" }] } };
        yield { ...base, type: "result", subtype: "success", is_error: scenario === "failed result",
          terminal_reason: scenario === "aborted" ? "aborted_tools" : "completed",
          stop_reason: "end_turn", result: scenario === "failed result" ? "Real failure" : "Blue" };
      } }));
      const driver = createClaudeDriver({ settingSources: [] });
      const events: WorkRunEvent[] = [];
      try {
        const prepared = await driver.createSession({ runId: "question", accountId: "account-1", goal: "Pick",
          execution: { workspaceId: null, cwd: fixture } });
        const outcome = await driver.executePrompt(prepared.session, prepared.prompt, e => { events.push(e); }, new AbortController().signal);
        expect(outcome.status).toBe(scenario === "answered" ? "succeeded" : "failed");
        if (scenario === "failed result") expect(outcome.summary).toBe("Real failure");
        expect(events.filter(e => e.type === "tool_call" && e.toolName === "Write")).toHaveLength(2);
        const skipped = events.filter(e => e.type === "tool_call" && e.metadata?.skippedAfterQuestion);
        if (scenario === "answered" || scenario === "failed result" || scenario === "aborted") {
          expect(skipped[0]).toMatchObject({ terminalStatus: "canceled", toolName: "Write",
            metadata: { nonExecutionKind: "cancelled", phase: "complete" } });
          if (scenario === "answered") {
            expect(skipped[1]).toMatchObject({ terminalStatus: "canceled", toolName: "Agent" });
            expect(events.filter(e => e.type === "subagent").map(e => e.phase)).toEqual(["invoked", "stopped"]);
          }
        } else expect(skipped).toHaveLength(0);
      } finally { await driver.shutdown?.(); }
    });

  it("stops looking up the first turn's title when the SDK restarts", async () => {
    sdk.getSessionInfo = vi.fn().mockResolvedValue(undefined);
    sdk.query.mockImplementation(({ options }) => ({ close: sdk.close, async *[Symbol.asyncIterator]() {
      yield { type: "result", subtype: "success", stop_reason: "end_turn", result: "Done", session_id: options.sessionId };
    } }));
    const driver = createClaudeDriver({ settingSources: [] });
    const request = { runId: "first", accountId: "account-1", goal: "Start", execution: { workspaceId: null, cwd: fixture } };
    const prepared = await driver.createSession(request);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      await driver.executePrompt(prepared.session, prepared.prompt, () => {}, new AbortController().signal);
      expect(sdk.getSessionInfo).toHaveBeenCalledTimes(1);
      await driver.shutdown?.();
      sdk.getSessionInfo = vi.fn().mockResolvedValue(undefined);
      await driver.createSession({ ...request, runId: "second" });
      await vi.advanceTimersByTimeAsync(2_000);
      expect(sdk.getSessionInfo).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
      await driver.shutdown?.();
    }
  });

  it.each(["config_file_invalid", "initialize_not_first", "future_startup_failure"])(
    "reports %s as a failed turn even when the SDK iterator exits normally", async (reason) => {
      sdk.query.mockImplementation(({ options }) => ({ close: sdk.close, async *[Symbol.asyncIterator]() {
        yield { type: "result", subtype: "error_during_execution", is_error: true,
          startup_failure_reason: reason, errors: ["Configuration: broken.json"], session_id: options.sessionId };
      } }));
      const driver = createClaudeDriver({ settingSources: [] });
      const prepared = await driver.createSession({ runId: reason, accountId: "account-1", goal: "Start",
        execution: { workspaceId: null, cwd: fixture } });
      const events: WorkRunEvent[] = [];
      const result = await driver.executePrompt(prepared.session, prepared.prompt, (event) => { events.push(event); }, new AbortController().signal);
      expect(result).toMatchObject({ status: "failed", summary: expect.stringContaining("broken.json") });
      expect(events).toContainEqual(expect.objectContaining({ type: "log", level: "error",
        metadata: { source: "startup_failure", reason } }));
      if (reason === "config_file_invalid") expect(result.summary).toContain("invalid JSON");
      expect(sdk.query.mock.calls[0][0].options.env.CLAUDE_CODE_STARTUP_FAILURE_RESULTS).toBe("1");
      await driver.shutdown?.();
    });

  it.each([
    ["sideload_flags_disabled", "managed settings block"],
    ["resume_target_not_found", "could not find this conversation"],
    ["consumer_terms_review_in_terminal", "Run claude in a terminal"],
    ["consumer_terms_accept_on_web", "Accept them on claude.ai"],
  ])("explains the %s startup failure", async (reason, explanation) => {
    sdk.query.mockImplementation(({ options }) => ({ close: sdk.close, async *[Symbol.asyncIterator]() {
      yield { type: "result", subtype: "error_during_execution", is_error: true,
        startup_failure_reason: reason, errors: ["https://claude.ai/terms"], session_id: options.sessionId };
    } }));
    const driver = createClaudeDriver({ settingSources: [] });
    const prepared = await driver.createSession({ runId: reason, accountId: "account-1", goal: "Start",
      execution: { workspaceId: null, cwd: fixture } });
    const result = await driver.executePrompt(prepared.session, prepared.prompt, () => {}, new AbortController().signal);
    expect(result.status).toBe("failed");
    expect(result.summary).toContain(explanation);
    expect(result.summary).not.toContain(`(${reason})`);
    expect(result.summary).toContain("https://claude.ai/terms");
    await driver.shutdown?.();
  });

  it.each([
    ["no_verdict", "auto", true, "could not reach a decision"],
    ["no_check_in_session", "auto", false, "unavailable in this session"],
    ["nobody_to_ask", "default", true, "could not ask anyone for approval"],
  ] as const)("reports an unchecked action (%s) even with a completed answer", async (reason, permissionMode, throws, explanation) => {
    const answer = "I could not move the file.";
    sdk.query.mockImplementation(({ options }) => ({ close: sdk.close, async *[Symbol.asyncIterator]() {
      const base = { session_id: options.sessionId, parent_tool_use_id: null };
      yield { ...base, type: "assistant", message: { id: "answer", role: "assistant", content: [{ type: "text", text: answer }] } };
      yield { ...base, type: "result", subtype: "success", is_error: true, terminal_reason: "completed",
        stop_reason: "end_turn", result: answer, total_cost_usd: 0.003, num_turns: 2, modelUsage: {},
        permission_denials: [
          { tool_name: "Read", tool_use_id: "denied", tool_input: {} },
          { tool_name: "Bash", tool_use_id: "blocked", auto_mode_unchecked: reason, tool_input: { command: "private command" } },
        ] };
      yield { ...base, type: "system", subtype: "session_writes_lost", error_code: "ENOSPC", lost: ["transcript"] };
      if (throws) throw new Error("Claude Code process exited with code 1");
    } }));
    const driver = createClaudeDriver({ settingSources: [], permissionMode });
    const prepared = await driver.createSession({ runId: reason, accountId: "account-1", goal: "Move file",
      execution: { workspaceId: null, cwd: fixture } });
    const events: WorkRunEvent[] = [];
    const outcome = await driver.executePrompt(prepared.session, prepared.prompt, event => { events.push(event); }, new AbortController().signal);
    expect(outcome).toMatchObject({ status: "failed", stopReason: "end_turn", usage: { totalCostUsd: 0.003, numTurns: 2 } });
    expect(outcome.summary).toContain(explanation);
    expect(outcome.summary).toContain("Bash");
    expect(outcome.summary).not.toMatch(/Read|private command|exited with code|move the file/);
    expect(events.filter(e => e.type === "artifact" && e.content === answer)).toHaveLength(1);
    expect(events.some(e => e.type === "message_phase")).toBe(false);
    expect(events).toContainEqual(expect.objectContaining({ type: "log", level: "error",
      metadata: { source: "auto_mode_unchecked", denials: [{ toolName: "Bash", toolUseId: "blocked", reason }] } }));
    expect(events).toContainEqual(expect.objectContaining({ type: "log", level: "warn",
      metadata: expect.objectContaining({ source: "session_writes_lost" }) }));
    await driver.shutdown?.();
  });

  it.each(["ENOSPC", "EDQUOT"])("keeps the final answer and warns about %s after the last result", async (code) => {
    sdk.query.mockImplementation(({ options }) => ({ close: sdk.close, async *[Symbol.asyncIterator]() {
      yield { type: "result", subtype: "success", is_error: false, result: "Completed answer",
        modelUsage: {}, session_id: options.sessionId };
      yield { type: "system", subtype: "session_writes_lost", error_code: code,
        lost: ["transcript", "global_config"], transcript_session_ids: ["earlier-session"], session_id: options.sessionId };
    } }));
    const driver = createClaudeDriver({ settingSources: [] });
    const prepared = await driver.createSession({ runId: code, accountId: "account-1", goal: "Start",
      execution: { workspaceId: null, cwd: fixture } });
    const events: WorkRunEvent[] = [];
    await expect(driver.executePrompt(prepared.session, prepared.prompt, (event) => { events.push(event); }, new AbortController().signal))
      .resolves.toMatchObject({ status: "succeeded" });
    expect(events).toContainEqual(expect.objectContaining({ type: "artifact", content: "Completed answer" }));
    expect(events).toContainEqual(expect.objectContaining({ type: "log", level: "warn",
      message: expect.stringContaining("Resuming it may miss messages"), metadata: {
        source: "session_writes_lost", errorCode: code, lost: ["transcript", "global_config"], transcriptSessionIds: ["earlier-session"],
      } }));
    await driver.shutdown?.();
  });

  it.each(["ENOTEMPTY", "EACCES"])("retains the session reference when native deletion fails with %s", async (code) => {
    const driver = createClaudeDriver({ settingSources: [] });
    const prepared = await finishEmptyTurn(driver, "partial-delete");
    const update = vi.spyOn(runsRepo, "updateRun").mockResolvedValue(null);
    sdk.deleteSession.mockRejectedValueOnce(Object.assign(new Error("Files remain"), { code }));
    await expect(driver.deleteSession!("partial-delete")).rejects.toThrow(code === "ENOTEMPTY" ? "only partly deleted" : "Files remain");
    expect(update).not.toHaveBeenCalled();
    await driver.deleteSession!("partial-delete");
    expect(sdk.deleteSession).toHaveBeenNthCalledWith(2, prepared.sessionId);
    expect(update).toHaveBeenCalledExactlyOnceWith("partial-delete", { sessionId: null });
    await driver.shutdown?.();
  });

  it("clears an already missing native session", async () => {
    const driver = createClaudeDriver({ settingSources: [] });
    const prepared = await finishEmptyTurn(driver, "missing-delete");
    const update = vi.spyOn(runsRepo, "updateRun").mockResolvedValue(null);
    sdk.deleteSession.mockRejectedValueOnce(Object.assign(
      new Error(`Session ${prepared.sessionId} not found in any project directory`), { code: "SESSION_NOT_FOUND" }));
    await expect(driver.deleteSession!("missing-delete")).resolves.toBeUndefined();
    expect(update).toHaveBeenCalledWith("missing-delete", { sessionId: null });
    await driver.shutdown?.();
  });

  it("clones an idle session through the SDK without executing a new query", async () => {
    const driver = createClaudeDriver({ settingSources: [] });
    const source = await finishEmptyTurn(driver, "fork-source");
    sdk.query.mockClear();
    sdk.forkSession.mockResolvedValueOnce({ sessionId: "idle-session" });
    const fork = await driver.forkIdleSession!({ runId: "fork-target", sourceRunId: "fork-source", accountId: "account-1",
      execution: { workspaceId: null, cwd: fixture } });
    expect(sdk.forkSession).toHaveBeenCalledWith(source.sessionId, undefined);
    expect(fork).toEqual({ sessionId: "idle-session" });
    expect(sdk.query).not.toHaveBeenCalled();
    await driver.shutdown?.();
  });

  it("forks through the exact reply UUID and resolves remapped and pre-compaction entries without prompting", async () => {
    const driver = createClaudeDriver({ settingSources: [] });
    try {
      const { sessionId } = await finishEmptyTurn(driver, "source");
      sdk.query.mockClear();
      const request = { runId: "fork", sourceRunId: "source", accountId: "account-1",
        execution: { workspaceId: null, cwd: fixture } };
      const reply = { sessionId: sessionId!, messageId: "response", text: "Done" };
      const entry = { type: "assistant", session_id: sessionId, uuid: "block-2",
        message: { id: "response", content: [{ type: "text", text: "Done" }] } };
      sdk.getSessionMessages.mockResolvedValue([{ ...entry, uuid: "block-1" }, entry]);
      sdk.forkSession.mockResolvedValue({ sessionId: "child" });
      await expect(driver.forkIdleSession!({ ...request, claudeReply: reply })).rejects.toThrow(/identify/);
      await expect(driver.forkIdleSession!({ ...request, claudeReply: { ...reply, sessionId: "another" } })).rejects.toThrow(/changed/);
      expect(sdk.forkSession).not.toHaveBeenCalled();
      await driver.forkIdleSession!({ ...request, claudeReply: { ...reply, uuid: "block-2" } });
      expect(sdk.forkSession).toHaveBeenLastCalledWith(sessionId, { upToMessageId: "block-2" });
      sdk.getSessionMessages.mockResolvedValue([{ ...entry, uuid: "child-block" }, { ...entry, parent_agent_id: "sub" }]);
      await driver.forkIdleSession!({ ...request, claudeReply: reply });
      expect(sdk.forkSession).toHaveBeenLastCalledWith(sessionId, { upToMessageId: "child-block" });
      sdk.getSessionMessages.mockResolvedValue([]);
      sdk.importSessionToStore.mockImplementationOnce(async (_id, store) => {
        await store.append({ sessionId }, [{ ...entry, uuid: "sub", isSidechain: true }, entry]);
      });
      await driver.forkIdleSession!({ ...request, execution: { workspaceId: "project", cwd: fixture }, claudeReply: reply });
      expect(sdk.importSessionToStore).toHaveBeenCalledWith(sessionId, expect.anything(), { dir: fixture, includeSubagents: false });
      expect(sdk.forkSession).toHaveBeenLastCalledWith(sessionId, { dir: fixture, upToMessageId: "block-2" });
      await expect(driver.forkIdleSession!({ ...request, claudeReply: reply })).rejects.toThrow(/identify/);
      expect(sdk.forkSession).toHaveBeenCalledTimes(3);
      expect(sdk.query).not.toHaveBeenCalled();
    } finally { await driver.shutdown?.(); }
  });

  it("forks a native session with its own id and the inherited permission restrictions", async () => {
    const driver = createClaudeDriver({ settingSources: [] });
    const source = await finishEmptyTurn(driver, "fork-source");
    const fork = await driver.forkSession!({ runId: "fork-target", sourceRunId: "fork-source", accountId: "account-1",
      message: "Continue separately", execution: { workspaceId: null, cwd: fixture },
      configSnapshot: { permissionMode: "default" }, toolPolicy: { allowedTools: ["Read"], disallowedTools: ["Write"] } });
    expect(fork.sessionId).not.toBe(source.sessionId);
    await expect(driver.executePrompt(fork.session, fork.prompt, () => {}, new AbortController().signal))
      .resolves.toMatchObject({ status: "succeeded" });
    expect(sdk.query.mock.calls.at(-1)![0].options).toMatchObject({ resume: source.sessionId, forkSession: true,
      sessionId: fork.sessionId, permissionMode: "default", allowedTools: ["Read"], disallowedTools: ["Write"] });
    await driver.shutdown?.();
  });

  it.each([
    { phase: "live", approved: true }, { phase: "live", approved: false },
    { phase: "idle", approved: true }, { phase: "idle", approved: false },
  ])("routes a $phase MCP permission decision to its conversation (approved: $approved)", async ({ phase, approved }) => {
    vi.spyOn(appSettingsService, "getSettings").mockResolvedValue({ notifyOnToolApproval: false } as any);
    const executed = vi.fn();
    const request = vi.fn();
    let finish!: () => void;
    const finished = new Promise<void>((resolve) => { finish = resolve; });
    sdk.query.mockImplementation(({ options }) => ({ close: sdk.close,
      async *[Symbol.asyncIterator]() { await finished; yield* []; },
      initializationResult: sdk.initializationResult,
      mcpServerStatus: vi.fn().mockResolvedValue([{ name: "fixture", status: "connected", tools: [{ name: "update" }] }]),
      request: request.mockImplementation(async (raw) => {
        expect(raw.check_permissions).toBe(true);
        const answer = await options.canUseTool("mcp__fixture__update", {}, {
          signal: new AbortController().signal, requestId: "widget-approval", toolUseID: "widget-call",
          matchedAskRule: { source: "user", toolName: "mcp__fixture__update" },
        });
        if (answer.behavior !== "allow") throw new Error("The tool did not run: permission denied");
        executed();
        return { response: { content: [{ type: "text", text: "Updated" }] } };
      }),
    }));
    const driver = createClaudeDriver({ settingSources: [], permissionMode: "bypassPermissions" });
    let turn: Promise<unknown> | undefined;
    if (phase === "idle") await finishEmptyTurn(driver, "widget-run");
    else {
      const prepared = await driver.createSession({ runId: "widget-run", accountId: "account-1", goal: "Start",
        execution: { workspaceId: null, cwd: fixture } });
      turn = driver.executePrompt(prepared.session, prepared.prompt, () => {}, new AbortController().signal);
      await vi.waitFor(() => expect(sdk.query).toHaveBeenCalledTimes(1));
    }
    const pending = driver.callMcpAppTool!({ runId: "widget-run", server: "fixture", tool: "update" });
    const settled = Promise.allSettled([pending]);
    try {
      await vi.waitFor(() => expect(listPendingApprovals("widget-run")).toHaveLength(1));
      const approval = listPendingApprovals("widget-run")[0];
      expect(executed).not.toHaveBeenCalled();
      handleToolApprovalResponse({ requestId: approval.requestId, approvalToken: approval.approvalToken, approved });
      const [result] = await settled;
      expect(result.status).toBe(approved ? "fulfilled" : "rejected");
      expect(executed).toHaveBeenCalledTimes(approved ? 1 : 0);
      expect(request).toHaveBeenCalledTimes(1);
      expect(listPendingApprovals("widget-run")).toEqual([]);
    } finally { finish(); await turn; await driver.shutdown?.(); }
  });

  it("cancels a pending idle MCP approval when its host shuts down", async () => {
    vi.spyOn(appSettingsService, "getSettings").mockResolvedValue({ notifyOnToolApproval: false } as any);
    let decision: unknown;
    sdk.query.mockImplementation(({ options }) => ({ close: sdk.close, initializationResult: sdk.initializationResult,
      mcpServerStatus: vi.fn().mockResolvedValue([{ name: "fixture", status: "connected", tools: [{ name: "update" }] }]),
      request: async () => {
        decision = await options.canUseTool("mcp__fixture__update", {}, {
          signal: new AbortController().signal, requestId: "closing-widget", toolUseID: "widget-call", defaultToNo: true,
        });
        throw new Error("The tool did not run");
      },
    }));
    const driver = createClaudeDriver({ settingSources: [] });
    await finishEmptyTurn(driver, "closing-widget-run");
    const call = driver.callMcpAppTool!({ runId: "closing-widget-run", server: "fixture", tool: "update" });
    const settled = Promise.allSettled([call]);
    await vi.waitFor(() => expect(listPendingApprovals("closing-widget-run")).toHaveLength(1));
    await driver.shutdown?.();
    expect((await settled)[0].status).toBe("rejected");
    await vi.waitFor(() => expect(decision).toMatchObject({ behavior: "deny" }));
    expect(listPendingApprovals("closing-widget-run")).toEqual([]);
  });

  it("never replays an MCP App call after the live control channel closes", async () => {
    let finish!: () => void;
    const finished = new Promise<void>((resolve) => { finish = resolve; });
    const request = vi.fn().mockRejectedValue(new Error("Query closed before response"));
    sdk.query.mockImplementation(() => ({ close: sdk.close, initializationResult: sdk.initializationResult,
      mcpServerStatus: vi.fn().mockResolvedValue([{ name: "fixture", status: "connected", tools: [{ name: "update" }] }]), request,
      async *[Symbol.asyncIterator]() { await finished; yield* []; },
    }));
    const driver = createClaudeDriver({ settingSources: [] });
    const prepared = await driver.createSession({ runId: "closed-widget", accountId: "account-1", goal: "Start",
      execution: { workspaceId: null, cwd: fixture } });
    const turn = driver.executePrompt(prepared.session, prepared.prompt, () => {}, new AbortController().signal);
    await vi.waitFor(() => expect(sdk.query).toHaveBeenCalledTimes(1));
    try {
      await expect(driver.callMcpAppTool!({ runId: "closed-widget", server: "fixture", tool: "update" })).rejects.toThrow("Query closed");
      expect(sdk.query).toHaveBeenCalledTimes(1);
      expect(request).toHaveBeenCalledTimes(1);
    } finally { finish(); await turn; await driver.shutdown?.(); }
  });

  it("refuses an MCP App call when the CLI cannot enforce permissions", async () => {
    const request = vi.fn();
    sdk.initializationResult.mockResolvedValueOnce({ capabilities: [] });
    sdk.query.mockImplementation(() => ({ close: sdk.close, initializationResult: sdk.initializationResult, request }));
    const driver = createClaudeDriver({ settingSources: [] });
    await finishEmptyTurn(driver, "old-widget");
    await expect(driver.callMcpAppTool!({ runId: "old-widget", server: "fixture", tool: "update" }))
      .rejects.toThrow("cannot check MCP App permissions");
    expect(request).not.toHaveBeenCalled();
    await driver.shutdown?.();
  });

  it("keeps idle MCP permission modes separate for conversations in the same directory", async () => {
    const resource = vi.fn().mockResolvedValue({ contents: [] });
    sdk.query.mockImplementation(() => ({ close: sdk.close,
      mcpServerStatus: vi.fn().mockResolvedValue([]), readMcpResource: resource,
    }));
    const driver = createClaudeDriver({ settingSources: [] });
    await finishEmptyTurn(driver, "plan-widget", { permissionMode: "plan" });
    await finishEmptyTurn(driver, "edit-widget", { permissionMode: "acceptEdits" });
    sdk.query.mockClear();
    await Promise.all(["plan-widget", "edit-widget"].map((runId) =>
      driver.readMcpAppResource!({ runId, server: "fixture", uri: "ui://fixture/app" })));
    expect(sdk.query).toHaveBeenCalledTimes(2);
    expect(sdk.query.mock.calls.map(([{ options }]) => options.permissionMode)).toEqual(["plan", "acceptEdits"]);
    for (const [{ options }] of sdk.query.mock.calls) expect(options.canUseTool).toBeTypeOf("function");
    await driver.shutdown?.();
  });

  it("restores the saved tool restrictions for an MCP host after restart", async () => {
    sdk.getSessionInfo = vi.fn().mockResolvedValue({ cwd: fixture });
    vi.spyOn(runsRepo, "findRunById").mockResolvedValue({ providerId: "claude_code", sessionId: "saved-native-session",
      configSnapshot: { permissionMode: "default" }, toolPolicySnapshot: { allowedTools: ["Read"], disallowedTools: ["Write"] } } as any);
    sdk.query.mockImplementation(() => ({ close: sdk.close,
      mcpServerStatus: vi.fn().mockResolvedValue([]), readMcpResource: vi.fn().mockResolvedValue({ contents: [] }),
    }));
    const driver = createClaudeDriver({ settingSources: [], permissionMode: "bypassPermissions" });
    await driver.readMcpAppResource!({ runId: "restored-widget", server: "fixture", uri: "ui://fixture/app" });
    expect(sdk.query.mock.calls[0][0].options).toMatchObject({ permissionMode: "default",
      allowedTools: ["Read"], disallowedTools: ["Write"], settings: { permissions: { allow: ["Read"], deny: ["Write"] } } });
    await driver.shutdown?.();
  });

  it.each([
    { name: "text", generate: (driver: ReturnType<typeof createClaudeDriver>) => driver.generateText!("commit message") },
    { name: "isolated text", generate: (driver: ReturnType<typeof createClaudeDriver>) => driver.generateText!("welcome profile", { isolated: true }) },
  ])("keeps one-shot $name out of the saved session history", async ({ generate }) => {
    const driver = createClaudeDriver({ settingSources: [] });
    await generate(driver);
    expect(sdk.query).toHaveBeenCalledOnce();
    expect(sdk.query.mock.calls[0][0].options.persistSession).toBe(false);
    await driver.shutdown?.();
  });

  it("keeps instruction files and chat preferences out of generated text while loading the user's sign-in settings", async () => {
    const driver = createClaudeDriver({
      settingSources: ["user"], ultracode: true, thinkingMode: true, effortLevel: "max", fastMode: true,
      structuredOutputs: { json: { name: "JSON", schema: { type: "object" } } as never }, structuredOutputsSelectedId: "json",
      hooks: { PreToolUse: [{ hooks: [async () => ({})] }] },
    });
    await driver.generateText!("commit message", { model: "chosen-model" });
    const { options } = sdk.query.mock.calls[0][0];
    expect(options).toMatchObject({
      // Newer models reject disabled thinking, and the chat's own "max" must not leak in.
      model: "chosen-model", settingSources: ["user"], thinking: { type: "adaptive" }, effort: "low", hooks: {},
      settings: { ultracode: false, disableAllHooks: true }, env: { CLAUDE_CODE_DISABLE_CLAUDE_MDS: "1" },
    });
    expect(options).not.toHaveProperty("outputFormat");
    expect(options.settings).not.toHaveProperty("fastMode");
    await driver.generateText!("commit message");
    expect(sdk.query.mock.calls[1][0].options).toMatchObject({ model: "claude-haiku-5-5", thinking: { type: "adaptive" }, effort: "low" });
    await driver.generateText!("commit message", { model: "claude-haiku-4-5-20251001" });
    const withoutEffort = sdk.query.mock.calls[2][0].options;
    expect(withoutEffort.thinking).toEqual({ type: "disabled" });
    expect(withoutEffort).not.toHaveProperty("effort");
    await driver.shutdown?.();
  });

  it("ends a one-shot call at its own time limit and releases the query", async () => {
    sdk.query.mockImplementationOnce(({ options }: { options: { abortController: AbortController } }) => ({ close: sdk.close,
      [Symbol.asyncIterator]: () => ({ next: () => new Promise((_, reject) => {
        options.abortController.signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
      }) }),
    }));
    const driver = createClaudeDriver({ settingSources: [] });
    await expect(driver.generateText!("commit message", { timeoutMs: 20 })).rejects.toThrow("Claude text generation timed out");
    expect(sdk.close).toHaveBeenCalledOnce();
    await driver.shutdown?.();
  });

  it("isolates welcome generation from tools, MCP, settings and hooks while honoring the profile", async () => {
    const driver = createClaudeDriver({ settingSources: ["user", "project"], permissionMode: "bypassPermissions" });
    expect(await driver.generateText!("welcome profile", { model: "chosen-model", effort: "high", isolated: true })).toBe("ok");
    expect(sdk.query.mock.calls[0][0].options).toMatchObject({ model: "chosen-model", effort: "high", thinking: { type: "adaptive" }, permissionMode: "dontAsk", tools: [], allowedTools: [], disallowedTools: ["*"], mcpServers: {}, hooks: {}, plugins: [], settingSources: [] });
    await driver.shutdown?.();
  });

  it.each([
    {
      events: [{ type: "assistant", error: "billing_error", message: { content: [
        { type: "text", text: "This account needs an active subscription to use Claude Code." },
      ] } }],
      error: "This account needs an active subscription to use Claude Code.",
    },
    {
      events: [{ type: "result", subtype: "error_during_execution", is_error: true, errors: ["This organization has no available credits."] }],
      error: "This organization has no available credits.",
    },
    {
      events: [{ type: "result", subtype: "success", is_error: true, result: "The selected model is unavailable on your plan." }],
      error: "The selected model is unavailable on your plan.",
    },
    {
      events: [{ type: "result", subtype: "success", is_error: true, result: "Here is the reply.",
        permission_denials: [{ tool_name: "Edit", tool_use_id: "edit-1", auto_mode_unchecked: "no_check_in_session" }] }],
      error: "Claude skipped Edit because the Auto mode check is unavailable in this session.",
    },
    {
      events: [{ type: "assistant", error: "authentication_failed", message: { content: [] } }],
      error: "Claude: authentication failed — sign in again",
    },
  ])("reports the provider failure for isolated generation: $error", async ({ events, error }) => {
    sdk.query.mockImplementationOnce(() => ({ close: sdk.close, async *[Symbol.asyncIterator]() {
      yield { type: "assistant", message: { content: [{ type: "text", text: "Partial reply" }] } };
      yield* events;
    } }));
    const driver = createClaudeDriver({ settingSources: [] });
    await expect(driver.generateText!("welcome profile", { isolated: true })).rejects.toThrow(new Error(error));
    expect(sdk.close).toHaveBeenCalledOnce();
  });

  it("uses the bundled executable for runs, the live catalogue, commands and account probes", async () => {
    vi.stubEnv("DISABLE_TELEMETRY", undefined);
    vi.stubEnv("DISABLE_ERROR_REPORTING", undefined);
    const driver = createClaudeDriver({ settingSources: [] });
    expect(resolveClaudeRuntime()).toEqual({ path: bundled, source: "bundled" });
    expect(detectInstalledClis()).toMatchObject({ claude: true, claudeSource: "bundled" });
    const models = await driver.listModels!();
    expect(models).toEqual([expect.objectContaining({
      id: "sonnet", displayName: "Claude Sonnet", description: "Claude Sonnet 5 · Live catalogue",
    })]);
    expect(await driver.listCommands!(fixture)).toEqual([
      expect.objectContaining({ name: "help", description: "Live command" }),
    ]);
    expect(await driver.getAccountInfo!()).toMatchObject({
      account: { type: "claude", email: "account@example.test" },
      cli: { version: "2.1.283", source: "bundled", updateMethod: "app" },
    });
    expect(await driver.generateText!("hello", { model: "sonnet" })).toBe("ok");
    for (const [{ options }] of sdk.query.mock.calls) {
      expect(options.pathToClaudeCodeExecutable).toBe(bundled);
      expect(options.mcpServersDelivery).toBe("initialize");
      expect(options.env).toMatchObject({ DISABLE_TELEMETRY: "1", DISABLE_ERROR_REPORTING: "1" });
      expect(options.env).not.toHaveProperty("ANTHROPIC_API_KEY");
      expect(options.env).not.toHaveProperty("ANTHROPIC_AUTH_TOKEN");
    }
    expect(sdk.close).toHaveBeenCalledTimes(3);
    expect(cliCalls()).toContain("auth status --json");
  });

  it.each(["last reader leaves", "driver shuts down"])("shares plugin discovery and kills both CLI processes when %s", async (reason) => {
    vi.spyOn(os, "homedir").mockReturnValue(fixture);
    fs.writeFileSync(bundled, `#!${process.execPath}
const fs = require("node:fs");
fs.appendFileSync(${JSON.stringify(callsFile)}, process.pid + "\\n");
setInterval(() => {}, 1000);
`);
    const driver = createClaudeDriver({ settingSources: [] });
    const first = new AbortController();
    const second = new AbortController();
    const a = driver.listPlugins!(first.signal);
    const b = driver.listPlugins!(second.signal);
    const rejectedA = expect(a).rejects.toMatchObject({ name: "AbortError" });
    const rejectedB = expect(b).rejects.toMatchObject({ name: "AbortError" });
    const pids = () => cliCalls().trim().split("\n").filter(Boolean).map(Number);
    const running = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
    try {
      await vi.waitFor(() => expect(pids()).toHaveLength(2));
      first.abort();
      await rejectedA;
      expect(pids().every(running)).toBe(true);
      if (reason === "driver shuts down") await driver.shutdown?.();
      else second.abort();
      await rejectedB;
      await vi.waitFor(() => expect(pids().some(running)).toBe(false));
      fs.writeFileSync(bundled, `#!${process.execPath}
console.log(process.argv.includes("marketplace") ? "[]" : '{"installed":[],"available":[]}');
`);
      await expect(driver.listPlugins!()).resolves.toMatchObject({ marketplaces: [], remoteSyncError: null });
    } finally {
      first.abort(); second.abort();
      for (const pid of pids()) if (running(pid)) process.kill(pid, "SIGKILL");
      await driver.shutdown?.();
    }
  });

  it("finishes commands, models and installed plugins when the first account probe invalidates discovery", async () => {
    vi.spyOn(os, "homedir").mockReturnValue(fixture);
    const logError = vi.spyOn(console, "error").mockImplementation(() => {});
    const provider: ProviderResponse = {
      id: "claude_code", kind: "agent_runtime", displayName: "Claude", isEnabled: true,
      config: { settingSources: [] }, capabilities: null, defaultModel: null,
      createdAt: new Date(), updatedAt: new Date(),
    };
    const adapter = createWorkAdapter(provider);
    const refreshed = path.join(fixture, "catalog-refreshed");
    fs.writeFileSync(bundled, `#!${process.execPath}
const fs = require("node:fs");
const [command, subcommand] = process.argv.slice(2);
if (command === "--version") console.log("2.1.283 (Claude Code)");
if (command === "auth") process.stdout.write(fs.readFileSync(${JSON.stringify(statusFile)}));
if (command === "plugin") {
  if (!fs.existsSync(${JSON.stringify(refreshed)})) {
    fs.appendFileSync(${JSON.stringify(callsFile)}, subcommand + "\\n");
    setInterval(() => {}, 1000);
  } else if (subcommand === "marketplace") {
    console.log(JSON.stringify([{ name: "test", installLocation: ${JSON.stringify(fixture)} }]));
  } else {
    console.log(JSON.stringify({ installed: [{ id: "current@test", enabled: true }], available: [] }));
  }
}
`);
    let finishModels!: (value: unknown) => void;
    let finishCommands!: (value: unknown) => void;
    sdk.supportedModels.mockReturnValueOnce(new Promise((resolve) => { finishModels = resolve; }));
    sdk.initializationResult.mockReturnValueOnce(new Promise((resolve) => { finishCommands = resolve; }));
    const pending = Promise.allSettled([
      adapter.listCommands!(fixture), adapter.listCommands!(fixture),
      adapter.listModels!(), listSkillsForProvider(provider, fixture),
    ]);
    try {
      await vi.waitFor(() => {
        expect(sdk.initializationResult).toHaveBeenCalledOnce();
        expect(sdk.supportedModels).toHaveBeenCalledOnce();
        expect(cliCalls().trim().split("\n")).toHaveLength(2);
      });
      const oldQueries = sdk.query.mock.calls.map(([{ options }]) => options.abortController.signal);
      fs.writeFileSync(refreshed, "");
      await getAccountInfoForProvider(provider);

      expect(await pending).toEqual([
        { status: "fulfilled", value: [expect.objectContaining({ name: "help" })] },
        { status: "fulfilled", value: [expect.objectContaining({ name: "help" })] },
        { status: "fulfilled", value: [expect.objectContaining({ id: "sonnet" })] },
        { status: "fulfilled", value: [expect.objectContaining({ name: "current", scope: "plugin" })] },
      ]);
      expect(oldQueries.every((signal) => signal.aborted)).toBe(true);
      expect(sdk.initializationResult).toHaveBeenCalledTimes(2);
      expect(sdk.supportedModels).toHaveBeenCalledTimes(2);
      expect(sdk.close).toHaveBeenCalledTimes(4);
      expect(logError).not.toHaveBeenCalled();
    } finally {
      finishCommands({ commands: [{ name: "obsolete" }] });
      finishModels([{ value: "obsolete", displayName: "Obsolete" }]);
      await shutdownWorkAdapter(provider.id);
      await pending;
    }
  });

  it("reads plan usage through a control query using the selected runtime and releases it", async () => {
    sdk.usage.mockResolvedValueOnce({
      rate_limits_available: true,
      rate_limits: {
        five_hour: { utilization: 25, utilization_precise: 25.3, resets_at: "2026-10-12T18:00:00Z" },
        seven_day: { utilization: 60, resets_at: null },
      },
    });
    const limits = await createClaudeDriver({ binary: configured }).getRateLimits!();
    expect(limits).toMatchObject({ primary: { usedPercent: 25.3 }, secondary: { usedPercent: 60 } });
    expect(sdk.usage).toHaveBeenCalledExactlyOnceWith({ skipBehaviors: true });
    expect(sdk.query).toHaveBeenCalledExactlyOnceWith({
      prompt: "",
      options: expect.objectContaining({ pathToClaudeCodeExecutable: configured }),
    });
    expect(sdk.close).toHaveBeenCalledOnce();
  });

  it("does not rewarm discovery from a query started before invalidation", async () => {
    const driver = createClaudeDriver({ settingSources: [] });
    let finish!: (models: Array<{ value: string; displayName: string }>) => void;
    sdk.supportedModels.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    const pending = driver.listModels!();
    try {
      await vi.waitFor(() => expect(sdk.supportedModels).toHaveBeenCalledOnce());
      sdk.supportedModels.mockResolvedValue([{ value: "new", displayName: "New" }]);
      driver.invalidateCatalogs?.();

      const current = [expect.objectContaining({ id: "new" })];
      expect(await pending).toEqual(current);
      finish([{ value: "old", displayName: "Old" }]);
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(await driver.listModels!()).toEqual(current);
      expect(sdk.supportedModels).toHaveBeenCalledTimes(2);
    } finally {
      finish([]);
      await driver.shutdown?.();
    }
  });

  it("shares concurrent model discovery and closes the single control query", async () => {
    const driver = createClaudeDriver({ settingSources: [] });
    let finish!: (value: Array<{ value: string; displayName: string }>) => void;
    sdk.supportedModels.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    const first = driver.listModels!(), second = driver.listModels!();
    try {
      await vi.waitFor(() => expect(sdk.supportedModels).toHaveBeenCalled());
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(sdk.supportedModels).toHaveBeenCalledOnce();
    } finally { finish([{ value: "shared-model", displayName: "Shared" }]); }
    expect(await first).toEqual(await second);
    expect(sdk.close).toHaveBeenCalledOnce();
    await driver.shutdown?.();
  });

  it("shares command discovery per workspace and keeps other workspaces independent", async () => {
    const driver = createClaudeDriver({ settingSources: [] });
    let finish!: (value: { commands: Array<{ name: string; description: string }> }) => void;
    sdk.initializationResult.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    const first = driver.listCommands!(fixture), joined = driver.listCommands!(fixture);
    const other = driver.listCommands!(path.join(fixture, "other"));
    try {
      await vi.waitFor(() => expect(sdk.initializationResult.mock.calls.length).toBeGreaterThan(1));
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(sdk.initializationResult).toHaveBeenCalledTimes(2);
    } finally { finish({ commands: [{ name: "shared", description: "Shared" }] }); }
    expect(await first).toEqual(await joined);
    expect(await other).toEqual([expect.objectContaining({ name: "shared" })]);
    expect(sdk.close).toHaveBeenCalledTimes(2);
    await driver.shutdown?.();
  });

  it("refreshes cached commands after invalidation without keeping the control process alive", async () => {
    const driver = createClaudeDriver({ settingSources: [] });
    await driver.listCommands!(fixture);
    sdk.initializationResult.mockResolvedValue({ commands: [{ name: "new-command", description: "New", argumentHint: "" }] });
    driver.invalidateCatalogs?.();
    expect(await driver.listCommands!(fixture)).toEqual([expect.objectContaining({ name: "new-command" })]);
    expect(sdk.close).toHaveBeenCalledTimes(2);
  });

  it("releases the control query when usage cannot be fetched", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    sdk.usage.mockRejectedValueOnce(new Error("Usage unavailable"));
    expect(await createClaudeDriver({}).getRateLimits!()).toBeNull();
    expect(sdk.close).toHaveBeenCalledOnce();
  });

  it("returns no usage for older SDKs without the experimental method and releases the query", async () => {
    sdk.query.mockReturnValueOnce({ close: sdk.close });
    expect(await createClaudeDriver({}).getRateLimits!()).toBeNull();
    expect(sdk.usage).not.toHaveBeenCalled();
    expect(sdk.close).toHaveBeenCalledOnce();
  });

  it("does not create a query for an already canceled run", async () => {
    const driver = createClaudeDriver({ settingSources: [] });
    const acquired = await driver.createSession({ runId: "already-canceled", accountId: "account-1", goal: "Start", execution: { workspaceId: null, cwd: fixture } });
    const abort = new AbortController(); abort.abort();
    const onEvent = vi.fn();
    await expect(driver.executePrompt(acquired.session, acquired.prompt, onEvent, abort.signal))
      .resolves.toMatchObject({ status: "canceled" });
    expect(sdk.query.mock.calls.length).toBe(0);
    expect(onEvent).not.toHaveBeenCalled();
    await driver.cleanup?.(acquired.session);
  });

  it("closes one-shot queries on successful and failed streams", async () => {
    const driver = createClaudeDriver({ settingSources: [] });
    await expect(driver.generateText!("hello")).resolves.toBe("ok");
    expect(sdk.close).toHaveBeenCalledTimes(1);
    sdk.query.mockImplementationOnce(() => ({ close: sdk.close,
      async *[Symbol.asyncIterator]() {
        yield { type: "assistant", message: { content: [{ type: "text", text: "Partial reply" }] } };
        throw new Error("query crashed");
      },
    }));
    await expect(driver.generateText!("fail")).rejects.toThrow("query crashed");
    expect(sdk.close).toHaveBeenCalledTimes(2);
  });

  it("closes pending control queries on shutdown and ignores their late catalog response", async () => {
    const driver = createClaudeDriver({ settingSources: [] });
    let finish!: (models: Array<{ value: string; displayName: string }>) => void;
    sdk.supportedModels.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    const pending = driver.listModels!();
    await vi.waitFor(() => expect(sdk.supportedModels.mock.calls.length).toBe(1));
    await driver.shutdown?.();
    expect(sdk.close).toHaveBeenCalledTimes(1);
    finish([{ value: "retired-model", displayName: "Retired" }]);
    expect((await pending).some((model) => model.id === "retired-model")).toBe(false);
    sdk.supportedModels.mockResolvedValueOnce([{ value: "new-model", displayName: "New" }]);
    expect(await driver.listModels!()).toEqual([expect.objectContaining({ id: "new-model" })]);
    expect(sdk.close).toHaveBeenCalledTimes(2);
  });

  it("cancels a one-shot stream on shutdown even when the SDK never finishes reading", async () => {
    let release!: () => void;
    const waiting = new Promise<void>((resolve) => { release = resolve; });
    sdk.query.mockImplementationOnce(() => ({ close: sdk.close,
      async *[Symbol.asyncIterator]() { await waiting; yield { type: "assistant", message: { content: [{ type: "text", text: "late text" }] } }; },
    }));
    const driver = createClaudeDriver({ settingSources: [] });
    const pending = driver.generateText!("hello");
    const settled = Promise.allSettled([pending]);
    await vi.waitFor(() => expect(sdk.query.mock.calls.length).toBe(1));
    await driver.shutdown?.();
    release();
    expect((await settled)[0].status).toBe("rejected");
    expect(sdk.close).toHaveBeenCalledTimes(1);
  });

  it("cancels a live run on shutdown and ignores output from its retired query", async () => {
    let release!: () => void;
    const waiting = new Promise<void>((resolve) => { release = resolve; });
    sdk.query.mockImplementationOnce(() => ({ close: sdk.close,
      async *[Symbol.asyncIterator]() { await waiting; yield { type: "assistant", message: { content: [{ type: "text", text: "late output" }] } }; },
    }));
    const driver = createClaudeDriver({ settingSources: [] });
    const acquired = await driver.createSession({ runId: "shutdown-run", accountId: "account-1", goal: "Start", execution: { workspaceId: null, cwd: fixture } });
    const events: WorkRunEvent[] = [];
    const pending = driver.executePrompt(acquired.session, acquired.prompt, (event) => { events.push(event); }, new AbortController().signal);
    await vi.waitFor(() => expect(sdk.query.mock.calls.length).toBe(1));
    await driver.shutdown?.();
    release();
    await expect(pending).resolves.toMatchObject({ status: "canceled" });
    expect(events).toEqual([]);
    await Promise.all([driver.cleanup?.(acquired.session), driver.cleanup?.(acquired.session)]);
    expect(sdk.close).toHaveBeenCalledTimes(1);
  });

  it("does not acquire a resumed session after shutdown retires its pending lookup", async () => {
    let release!: () => void;
    const waiting = new Promise<null>((resolve) => { release = () => resolve(null); });
    const lookup = vi.spyOn(runsRepo, "findRunById").mockReturnValueOnce(waiting);
    try {
      const driver = createClaudeDriver({ settingSources: [] });
      const pending = driver.resumeSession!({ runId: "pending-lookup", accountId: "account-1", message: "Continue", execution: { workspaceId: null, cwd: fixture } });
      const rejected = expect(pending).rejects.toThrow(/shutdown/);
      await vi.waitFor(() => expect(lookup).toHaveBeenCalledWith("pending-lookup"));
      await driver.shutdown?.();
      release();
      await rejected;
      expect(sdk.query.mock.calls.length).toBe(0);
    } finally {
      lookup.mockRestore();
    }
  });

  it("retires an acquired session on shutdown before its first query and removes its settings", async () => {
    const driver = createClaudeDriver({ settingSources: [] });
    const acquired = await driver.createSession({ runId: "prepared-session", accountId: "account-1", goal: "Start", execution: { workspaceId: null, cwd: fixture } });
    const settings = (acquired.session as { runtimeSettingsPath: string }).runtimeSettingsPath;
    expect(fs.existsSync(settings)).toBe(true);
    await driver.shutdown?.();
    expect(fs.existsSync(settings)).toBe(false);
    await expect(driver.executePrompt(acquired.session, acquired.prompt, vi.fn(), new AbortController().signal)).resolves.toMatchObject({ status: "canceled" });
    expect(sdk.query.mock.calls.length).toBe(0);
  });

  it("shares the idle MCP control query between concurrent requests for one conversation", async () => {
    const resource = vi.fn().mockResolvedValue({ contents: [] });
    sdk.query.mockImplementation(() => ({ close: sdk.close,
      mcpServerStatus: vi.fn().mockResolvedValue([]), readMcpResource: resource,
    }));
    const driver = createClaudeDriver({ settingSources: [] });
    const prepared = await driver.createSession({ runId: "mcp-host", accountId: "account-1", goal: "Start", execution: { workspaceId: null, cwd: fixture } });
    // The first turn leaves a cwd memo for the widget after it completes.
    sdk.query.mockImplementationOnce(() => ({ close: sdk.close, async *[Symbol.asyncIterator]() {} }));
    await driver.executePrompt(prepared.session, prepared.prompt, () => {}, new AbortController().signal);
    sdk.query.mockClear(); sdk.close.mockClear();
    const input = { runId: "mcp-host", server: "fixture", uri: "ui://fixture/app" };
    try {
      await Promise.all([driver.readMcpAppResource!(input), driver.readMcpAppResource!(input)]);
      expect(sdk.query.mock.calls.length).toBe(1);
      expect(sdk.query.mock.calls[0][0].options.env.CLAUDE_AUTO_BACKGROUND_TASKS).toBeUndefined();
      expect(resource).toHaveBeenCalledTimes(2);
    } finally { await driver.shutdown?.(); }
    expect(sdk.close).toHaveBeenCalledTimes(1);
  });

  it.each(["abort", "timeout"] as const)("settles an unresponsive run on %s without waiting for the SDK iterator", async (ending) => {
    let release!: () => void;
    const waiting = new Promise<void>((resolve) => { release = resolve; });
    const request = vi.fn().mockResolvedValue({});
    sdk.query.mockImplementationOnce(() => ({ close: sdk.close, request,
      async *[Symbol.asyncIterator]() { await waiting; yield { type: "assistant", message: { content: [{ type: "text", text: "retired" }] } }; },
    }));
    const driver = createClaudeDriver({ settingSources: [], timeout: ending === "timeout" ? 30 : 10000 });
    const acquired = await driver.createSession({ runId: ending, accountId: "account-1", goal: "Start", execution: { workspaceId: null, cwd: fixture } });
    const abort = new AbortController(), events: WorkRunEvent[] = [];
    let result: string | undefined;
    const pending = driver.executePrompt(acquired.session, acquired.prompt, (event) => { events.push(event); }, abort.signal);
    void pending.then((outcome) => { result = outcome.status; });
    try {
      if (ending === "abort") abort.abort();
      await vi.waitFor(() => expect(result).toBe(ending === "abort" ? "canceled" : "failed"));
      expect(request).toHaveBeenCalledExactlyOnceWith({ subtype: "interrupt", cancel_queued: true });
      expect(sdk.close).toHaveBeenCalledTimes(1);
    } finally {
      release(); await pending;
      await driver.cleanup?.(acquired.session);
    }
    expect(events).toEqual([]);
    expect(sdk.close).toHaveBeenCalledTimes(1);
  });

  it("cleans up a synchronous query factory failure and can run a new session", async () => {
    const driver = createClaudeDriver({ settingSources: [] });
    const input = { runId: "factory-failure", accountId: "account-1", goal: "Start", execution: { workspaceId: null, cwd: fixture } };
    const acquired = await driver.createSession(input);
    const abort = new AbortController();
    const remove = vi.spyOn(abort.signal, "removeEventListener");
    sdk.query.mockImplementationOnce(() => { throw new Error("query construction failed"); });
    await expect(driver.executePrompt(acquired.session, acquired.prompt, () => {}, abort.signal)).resolves.toMatchObject({ status: "failed", summary: "query construction failed" });
    expect(remove).toHaveBeenCalledWith("abort", expect.any(Function));
    expect(sdk.close).toHaveBeenCalledTimes(0);
    const next = await driver.createSession(input);
    await expect(driver.executePrompt(next.session, next.prompt, () => {}, new AbortController().signal)).resolves.toMatchObject({ status: "succeeded" });
    await driver.shutdown?.();
    expect(sdk.close).toHaveBeenCalledTimes(1);
  });

  it("drops a context-control reply that arrives after its query finished", async () => {
    let finish!: (response: unknown) => void;
    const usage = vi.fn(() => new Promise((resolve) => { finish = resolve; }));
    sdk.query.mockImplementationOnce(() => ({ close: sdk.close, getContextUsage: usage,
      async *[Symbol.asyncIterator]() { yield { type: "assistant", parent_tool_use_id: null, message: { content: [] } }; },
    }));
    const driver = createClaudeDriver({ settingSources: [] });
    const acquired = await driver.createSession({ runId: "late-context", accountId: "account-1", goal: "Start", execution: { workspaceId: null, cwd: fixture } });
    const events: WorkRunEvent[] = [];
    await driver.executePrompt(acquired.session, acquired.prompt, (event) => { events.push(event); }, new AbortController().signal);
    expect(usage).toHaveBeenCalledTimes(1);
    finish({ totalTokens: 100, maxTokens: 1000, percentage: 10, categories: [] });
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(events.filter((event) => event.type === "context_usage")).toEqual([]);
    await driver.shutdown?.();
    expect(sdk.close).toHaveBeenCalledTimes(1);
  });

  it("drains an accepted input receipt before Stop releases the query owner", async () => {
    let ready!: () => void, writing!: () => void, finish!: () => void;
    const initialized = new Promise<void>((resolve) => { ready = resolve; });
    const entered = new Promise<void>((resolve) => { writing = resolve; });
    const write = new Promise<void>((resolve) => { finish = resolve; });
    sdk.query.mockImplementationOnce(({ prompt, options }) => ({ close: sdk.close,
      async *[Symbol.asyncIterator]() {
        const input = prompt[Symbol.asyncIterator](); const initial = (await input.next()).value;
        const base = { session_id: options.sessionId, parent_tool_use_id: null };
        yield { ...base, type: "command_lifecycle", command_uuid: initial.uuid, state: "started" };
        yield { ...base, type: "system", subtype: "init", capabilities: ["msg_lifecycle_v1"] };
        ready();
        const steer = (await input.next()).value;
        yield { ...base, type: "command_lifecycle", command_uuid: steer.uuid, state: "started" };
      },
    }));
    const driver = createClaudeDriver({ settingSources: [] });
    const acquired = await driver.createSession({ runId: "accepted-before-stop", accountId: "account-1", goal: "Start", execution: { workspaceId: null, cwd: fixture } });
    const abort = new AbortController(); let ended = false;
    const pending = driver.executePrompt(acquired.session, acquired.prompt, async (event) => {
      if (event.type === "artifact" && event.kind === "user-prompt") { writing(); await write; }
    }, abort.signal);
    void pending.then(() => { ended = true; });
    await initialized;
    const accepted = driver.steerRun!({ runId: "accepted-before-stop", clientUserMessageId: "accepted-id", message: "Keep this input" });
    await entered;
    abort.abort();
    try {
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(ended).toBe(false);
    } finally {
      finish(); await accepted; await pending;
      await driver.shutdown?.();
    }
    expect(sdk.close).toHaveBeenCalledTimes(1);
  });

  it("steers the open parent query with native acceptance, preserving context and a single prompt artifact", async () => {
    const events: WorkRunEvent[] = [];
    let ready!: () => void; const initialized = new Promise<void>((resolve) => { ready = resolve; });
    let release!: () => void; const accept = new Promise<void>((resolve) => { release = resolve; });
    const cancel = vi.fn().mockResolvedValue(true);
    sdk.query.mockImplementation(({ prompt, options }) => ({ close: sdk.close, cancelAsyncMessage: cancel,
      async *[Symbol.asyncIterator]() {
        expect(options.extraArgs).toEqual({ "replay-user-messages": null });
        const input = prompt[Symbol.asyncIterator]();
        const first = (await input.next()).value;
        const base = { session_id: options.sessionId, parent_tool_use_id: null };
        yield { ...base, type: "command_lifecycle", command_uuid: first.uuid, state: "started" };
        yield { ...base, type: "system", subtype: "init", model: "sonnet", capabilities: ["msg_lifecycle_v1"] };
        ready(); await accept;
        const steer = (await input.next()).value;
        expect(steer).toMatchObject({ type: "user", uuid: "client-steer", priority: "now", parent_tool_use_id: null });
        expect(steer.message.content).toContain("Change the approach");
        expect(steer.message.content).toContain("reference.ts");
        expect(steer.message.content).toContain("Use the reference");
        expect(steer.message.content).toContain("selected-skill");
        expect(steer).not.toHaveProperty("model");
        yield { ...base, type: "command_lifecycle", command_uuid: steer.uuid, state: "started" };
        yield { ...steer, ...base }; // A second receipt cannot duplicate the prompt.
        yield { ...base, type: "assistant", uuid: "answer", message: { role: "assistant", content: [{ type: "text", text: "Adjusted" }] },
          user_message_uuids: [first.uuid, steer.uuid] };
        yield { ...base, type: "result", subtype: "success", total_cost_usd: 0, num_turns: 1, duration_ms: 1,
          stop_reason: "end_turn", user_message_uuids: [first.uuid, steer.uuid], result: "Adjusted", modelUsage: {} };
        expect(await input.next()).toMatchObject({ done: true });
      },
    }));
    const driver = createClaudeDriver({ settingSources: [] });
    const acquired = await driver.createSession({ runId: "steer", accountId: "account-1", goal: "Start", execution: { workspaceId: null, cwd: fixture } });
    const execution = driver.executePrompt(acquired.session, acquired.prompt, (event) => { events.push(event); }, new AbortController().signal);
    await initialized;
    const sending = driver.steerRun!({ runId: "steer", clientUserMessageId: "client-steer", message: "Change the approach @reference.ts",
      context: [{ kind: "note", ref: "Use the reference" }],
      contextFiles: [{ path: "reference.ts" }], skills: [{ name: "selected-skill" }] });
    expect(events.filter((event) => event.type === "artifact" && event.kind === "user-prompt")).toEqual([]);
    release(); await expect(sending).resolves.toEqual({ turnId: expect.any(String) });
    await expect(execution).resolves.toMatchObject({ status: "succeeded" });
    const prompts = events.filter((event) => event.type === "artifact" && event.kind === "user-prompt");
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toMatchObject({ content: "Change the approach @reference.ts", metadata: {
      clientUserMessageId: "client-steer", delivery: "steer", files: [{ path: "reference.ts" }], skills: [{ name: "selected-skill" }],
    } });
    expect(events.some((event) => event.type === "log" && event.level === "sdk-user")).toBe(false);
    expect(cancel).not.toHaveBeenCalled();
    await expect(driver.steerRun!({ runId: "steer", clientUserMessageId: "late", message: "Late" })).rejects.toThrow("no active");
    await expect(driver.cleanup?.(acquired.session)).resolves.toBeUndefined();
    expect(sdk.query.mock.calls.at(-1)?.[0].options).not.toHaveProperty("sessionStore");
  });

  it("answers an open question card in the chat when a message is steered in", async () => {
    vi.spyOn(appSettingsService, "getSettings").mockResolvedValue({ notifyOnToolApproval: false } as any);
    const questions = [{ question: "Which database?", header: "Database", options: [], multiSelect: false }];
    let ready!: () => void; const initialized = new Promise<void>((resolve) => { ready = resolve; });
    let decision: Promise<unknown> | undefined;
    sdk.query.mockImplementation(({ prompt, options }) => ({ close: sdk.close,
      async *[Symbol.asyncIterator]() {
        const input = prompt[Symbol.asyncIterator]();
        const first = (await input.next()).value;
        const base = { session_id: options.sessionId, parent_tool_use_id: null };
        yield { ...base, type: "command_lifecycle", command_uuid: first.uuid, state: "started" };
        yield { ...base, type: "system", subtype: "init", model: "sonnet",
          capabilities: ["msg_lifecycle_v1", "ask_user_question_unanswered_v1"] };
        decision = options.canUseTool("AskUserQuestion", { questions },
          { signal: new AbortController().signal, toolUseID: "ask-tool", requestId: "ask-chat" });
        ready();
        // Claude waits on the card, so the message is still queued here.
        const steer = (await input.next()).value;
        expect(steer).toMatchObject({ uuid: "chat-reply", priority: "now" });
        await expect(decision).resolves.toEqual({ behavior: "allow", toolUseID: "ask-tool", updatedInput: {
          questions,
          answers: { "Which database?": "The user replied in the chat instead of answering this question. Go by their next message." },
          annotations: { "Which database?": { unanswered: "replied_in_chat" } },
        } });
        yield { ...base, type: "command_lifecycle", command_uuid: steer.uuid, state: "started" };
        yield { ...base, type: "result", subtype: "success", total_cost_usd: 0, num_turns: 1, duration_ms: 1,
          stop_reason: "end_turn", user_message_uuids: [first.uuid, steer.uuid], result: "Postgres", modelUsage: {} };
      },
    }));
    const driver = createClaudeDriver({ settingSources: [] });
    try {
      const acquired = await driver.createSession({ runId: "chat-reply-run", accountId: "account-1", goal: "Start",
        execution: { workspaceId: null, cwd: fixture } });
      const execution = driver.executePrompt(acquired.session, acquired.prompt, () => {}, new AbortController().signal);
      await initialized;
      expect(listPendingApprovals("chat-reply-run")).toMatchObject([{ requestId: "ask-chat", toolName: "AskUserQuestion" }]);
      await expect(driver.steerRun!({ runId: "chat-reply-run", clientUserMessageId: "chat-reply", message: "Use Postgres" }))
        .resolves.toEqual({ turnId: expect.any(String) });
      expect(listPendingApprovals("chat-reply-run")).toEqual([]);
      await expect(execution).resolves.toMatchObject({ status: "succeeded" });
    } finally { clearAllPendingRequests(); await driver.shutdown?.(); }
  });

  it("acknowledges a queued continuation by its client uuid before its assistant reply", async () => {
    const driver = createClaudeDriver({ settingSources: [] });
    const request = { runId: "continued", accountId: "account-1", execution: { workspaceId: null, cwd: fixture } };
    const first = await driver.createSession({ ...request, goal: "Start" });
    const accepted = vi.fn().mockResolvedValue(undefined);
    const resumed = await driver.resumeSession!({ ...request, message: "Next", clientUserMessageId: "client-queue", onInputAccepted: accepted });
    sdk.query.mockImplementation(({ prompt, options }) => ({ close: sdk.close,
      async *[Symbol.asyncIterator]() {
        const input = prompt[Symbol.asyncIterator](); const message = (await input.next()).value;
        expect(message.uuid).toBe("client-queue"); expect(message.message.content).toBe("Next");
        yield { type: "command_lifecycle", command_uuid: message.uuid, state: "queued", session_id: options.resume };
        expect(accepted).not.toHaveBeenCalled();
        yield { type: "command_lifecycle", command_uuid: message.uuid, state: "started", session_id: options.resume };
        expect(accepted).toHaveBeenCalledExactlyOnceWith("client-queue");
        yield { type: "assistant", parent_tool_use_id: null, message: { role: "assistant", content: [{ type: "text", text: "ok" }] }, session_id: options.resume };
      },
    }));
    await expect(driver.executePrompt(resumed.session, resumed.prompt, () => {}, new AbortController().signal)).resolves.toMatchObject({ status: "succeeded" });
    await driver.cleanup?.(first.session); await driver.cleanup?.(resumed.session);
  });

  it("recovers uncertain input from native history without accepting tool results or child messages", async () => {
    const driver = createClaudeDriver({ settingSources: [] });
    sdk.getSessionMessages.mockResolvedValue([
      { type: "user", uuid: "child", parent_tool_use_id: "spawn", message: { content: "Child" } },
      { type: "user", uuid: "tool", message: { content: [{ type: "tool_result", content: "Done" }] } },
      { type: "user", uuid: "accepted", parent_tool_use_id: null, message: { content: "Guidance" } },
    ]);
    await expect(driver.getInputStatus!("run", "accepted", "native-session")).resolves.toEqual({ accepted: true });
    await expect(driver.getInputStatus!("run", "child", "native-session")).resolves.toEqual({ accepted: false });
    await expect(driver.getInputStatus!("run", "tool", "native-session")).resolves.toEqual({ accepted: false });
    await expect(driver.getInputStatus!("run", "unknown", "native-session")).resolves.toEqual({ accepted: false });
  });

  it("stops pending native input along with the active query", async () => {
    const request = vi.fn().mockResolvedValue({ response: { still_queued: [], cancelled: [] } });
    let ready!: () => void; const initialized = new Promise<void>((resolve) => { ready = resolve; });
    const abort = new AbortController();
    sdk.query.mockImplementation(({ prompt, options }) => ({ close: sdk.close, request,
      async *[Symbol.asyncIterator]() {
        const input = prompt[Symbol.asyncIterator](); const first = (await input.next()).value;
        yield { type: "command_lifecycle", command_uuid: first.uuid, state: "started", session_id: options.sessionId };
        yield { type: "system", subtype: "init", capabilities: ["msg_lifecycle_v1"], session_id: options.sessionId };
        ready(); await new Promise<void>((resolve) => options.abortController.signal.addEventListener("abort", () => resolve(), { once: true }));
        expect(await input.next()).toMatchObject({ done: true });
      },
    }));
    const driver = createClaudeDriver({ settingSources: [] });
    const acquired = await driver.createSession({ runId: "stop", accountId: "account-1", goal: "Start", execution: { workspaceId: null, cwd: fixture } });
    const execution = driver.executePrompt(acquired.session, acquired.prompt, () => {}, abort.signal);
    await initialized;
    const pending = driver.steerRun!({ runId: "stop", clientUserMessageId: "pending", message: "Guidance" });
    const rejected = expect(pending).rejects.toThrow("connection closed"); abort.abort();
    await expect(execution).resolves.toMatchObject({ status: "canceled" }); await rejected;
    expect(request).toHaveBeenCalledWith({ subtype: "interrupt", cancel_queued: true });
    await driver.cleanup?.(acquired.session);
  });

  it("delivers a deferred web result after an intermediate turn without completing the call early", async () => {
    const events: WorkRunEvent[] = [];
    sdk.query.mockImplementation(({ options }) => ({
      close: sdk.close,
      async *[Symbol.asyncIterator]() {
        const base = { session_id: options.sessionId, parent_tool_use_id: null };
        const result = { type: "result", subtype: "success", is_error: false, total_cost_usd: 0,
          num_turns: 1, duration_ms: 1, modelUsage: {}, permission_denials: [], stop_reason: "end_turn", result: "" };
        yield { ...base, type: "assistant", uuid: "start", message: { role: "assistant", content: [
          { type: "tool_use", id: "web-1", name: "WebFetch", input: { url: "https://docs.test" } },
        ] } };
        yield { ...base, type: "user", uuid: "detached", tool_use_result: { detachedToolCall: true },
          message: { role: "user", content: [{ type: "tool_result", tool_use_id: "web-1", content: "Result will follow" }] } };
        yield { ...result, ...base, uuid: "turn-1" };
        expect(events.filter((event) => event.type === "tool_call" && event.metadata?.phase === "complete")).toEqual([]);
        yield { ...base, type: "user", uuid: "real-result", message: {
          role: "user", content: [{ type: "tool_result", tool_use_id: "web-1", content: "Actual page" }],
        } };
        yield { ...result, ...base, uuid: "turn-2" };
      },
    }));
    const driver = createClaudeDriver({ settingSources: [] });
    const acquired = await driver.createSession({ runId: "deferred-web", accountId: "account-1", goal: "Read the docs",
      execution: { workspaceId: null, cwd: fixture } });
    try {
      const outcome = await driver.executePrompt(acquired.session, acquired.prompt, (event) => { events.push(event); }, new AbortController().signal);
      expect(outcome.status).toBe("succeeded");
      expect(events.filter((event) => event.type === "tool_call" && event.metadata?.phase === "complete")).toEqual([
        expect.objectContaining({ toolName: "WebFetch", input: { url: "https://docs.test" }, output: "Actual page",
          metadata: expect.objectContaining({ toolCallId: "web-1" }) }),
      ]);
    } finally {
      await driver.cleanup?.(acquired.session);
    }
  });

  it("keeps native child messages and old task outcomes out of the parent turn's result", async () => {
    const events: WorkRunEvent[] = [];
    sdk.query.mockImplementation(({ options }) => ({ close: sdk.close,
      async *[Symbol.asyncIterator]() {
        const base = { session_id: options.sessionId, uuid: "u", parent_tool_use_id: null };
        yield { ...base, type: "system", subtype: "init", model: "sonnet" };
        yield { ...base, type: "system", subtype: "task_started", task_id: "child", run_id: "001", tool_use_id: "spawn", task_type: "local_agent" };
        yield { ...base, type: "system", subtype: "task_started", task_id: "child", run_id: "002", tool_use_id: "send", task_type: "local_agent" };
        yield { ...base, type: "assistant", agent_id: "child", error: "authentication_failed", message: {
          role: "assistant", model: "child-model", content: [{ type: "text", text: "Child report" }],
        } };
        yield { ...base, type: "system", subtype: "task_notification", task_id: "child", run_id: "001", status: "failed", summary: "Old failure" };
        yield { ...base, type: "result", subtype: "success", is_error: false, total_cost_usd: 0,
          num_turns: 1, duration_ms: 1, modelUsage: {}, permission_denials: [], stop_reason: "end_turn", result: "Main answer" };
      },
    }));
    const driver = createClaudeDriver({ settingSources: [] });
    const acquired = await driver.createSession({ runId: "native-child", accountId: "account-1", goal: "Review",
      execution: { workspaceId: null, cwd: fixture } });
    try {
      const outcome = await driver.executePrompt(acquired.session, acquired.prompt, (event) => { events.push(event); }, new AbortController().signal);
      expect(outcome).toMatchObject({ status: "succeeded", usage: { model: "sonnet" } });
      expect(events).toContainEqual(expect.objectContaining({ type: "artifact", content: "Main answer", metadata: { source: "result.message", messagePhase: "final_answer" } }));
      expect(events).toContainEqual(expect.objectContaining({ type: "artifact", content: "Child report", metadata: expect.objectContaining({ agentId: "child", parentToolUseId: "send", isFromSubagent: true }) }));
      expect(events.some((event) => event.type === "task" && event.providerRunId === "001" && event.phase === "completed")).toBe(false);
    } finally {
      await driver.cleanup?.(acquired.session);
    }
  });

  it("restores stable agent, parent and execution identities for resumed conversations", async () => {
    const anchor = (taskId: string, toolUseId: string, providerRunId: string, parentTaskId: string | null = null) => ({
      taskId, toolUseId, providerRunId, parentTaskId, taskType: "local_agent", subagentType: "Explore",
      isBackgrounded: 1, ambient: 0, status: "completed", phase: "completed",
    });
    vi.mocked(runsRepo.findClaudeTaskAnchorsByRun).mockResolvedValue([
      anchor("parent", "parent-spawn", "001"), anchor("child", "spawn", "001", "parent"),
      anchor("child", "send", "002", "parent"), anchor("child", "late-old", "001", "parent"),
    ]);
    const driver = createClaudeDriver({ settingSources: [] });
    const request = { runId: "resume-agents", accountId: "account-1", goal: "Review", execution: { workspaceId: null, cwd: fixture } };
    const first = await driver.createSession(request);
    const resumed = await driver.resumeSession!({ ...request, message: "Continue the review" });
    try {
      expect(runsRepo.findClaudeTaskAnchorsByRun).toHaveBeenCalledWith("resume-agents");
      const cs = resumed.session as any;
      expect(cs.taskIndex.get("child")).toMatchObject({ toolUseId: "send", providerRunId: "002", parentTaskId: "parent", terminal: true });
      expect(cs.backgroundTasks).toBeUndefined();
      const events = mapSDKMessage({ type: "system", subtype: "task_started", uuid: "u", session_id: "s",
        task_id: "child", run_id: "003", task_type: "local_agent" } as any, cs);
      expect(events).toContainEqual(expect.objectContaining({ type: "task", status: "running", providerRunId: "003", toolCallId: "spawn", parentToolCallId: "parent-spawn" }));
      expect(mapSDKMessage({ type: "system", subtype: "task_notification", uuid: "u", session_id: "s",
        task_id: "child", run_id: "001", status: "completed" } as any, cs)).toEqual([]);
    } finally {
      await driver.cleanup?.(first.session);
      await driver.cleanup?.(resumed.session);
    }
  });

  it("reports a real signed-out state and runs login through a safely quoted bundled path", async () => {
    fs.writeFileSync(statusFile, '{"loggedIn":false}');
    const info = await createClaudeDriver({}).getAccountInfo!();
    expect(info.account).toBeNull();
    expect(sdk.accountInfo).not.toHaveBeenCalled();
    vi.unstubAllEnvs();
    expect(execFileSync("/bin/sh", ["-c", info.cli!.authLoginCommand!], { encoding: "utf8" }))
      .toBe("login started\n");
    expect(cliCalls()).toContain("auth login");
  });

  it("uses each chat's settings instead of the provider's effort and fast mode", async () => {
    const driver = createClaudeDriver({ settingSources: [], thinkingMode: true, effortLevel: "high", fastMode: true, ultracode: true });
    const request = { runId: "settings-a", accountId: "account-1", model: "sonnet",
      execution: { workspaceId: null, cwd: fixture }, goal: "hello" };
    const first = await driver.createSession({ ...request, configSnapshot: {
      permissionMode: "plan", thinkingMode: false, effortLevel: "", fastMode: false, ultracode: false,
    } });
    const options = (first.session as { options: Record<string, unknown> }).options;
    expect(options).toMatchObject({ model: "sonnet", permissionMode: "plan", thinking: { type: "disabled" } });
    expect(options).not.toHaveProperty("effort");
    expect(JSON.parse(fs.readFileSync(options.settings as string, "utf8")))
      .toMatchObject({ fastMode: false, ultracode: false });
    const resumed = await driver.resumeSession!({ ...request, message: "continue", configSnapshot: {
      permissionMode: "acceptEdits", thinkingMode: true, effortLevel: "low", fastMode: false, ultracode: false,
    } });
    expect((resumed.session as { options: Record<string, unknown> }).options)
      .toMatchObject({ permissionMode: "acceptEdits", thinking: { type: "adaptive" }, effort: "low" });
    const second = await driver.createSession({ ...request, runId: "settings-b", configSnapshot: {
      permissionMode: "default", thinkingMode: true, effortLevel: "medium", fastMode: true, ultracode: false,
    } });
    const secondOptions = (second.session as { options: Record<string, unknown> }).options;
    expect(secondOptions).toMatchObject({ permissionMode: "default", effort: "medium" });
    expect(JSON.parse(fs.readFileSync(secondOptions.settings as string, "utf8"))).toMatchObject({ fastMode: true });
    await Promise.all([first, resumed, second].map((acquired) => driver.cleanup?.(acquired.session)));
  });

  it("turns Workflows on only for an ultracode chat", async () => {
    const driver = createClaudeDriver({ settingSources: [] });
    const request = { accountId: "account-1", model: "sonnet",
      execution: { workspaceId: null, cwd: fixture }, goal: "hello" };
    const ultracode = await driver.createSession({ ...request, runId: "ultracode-on",
      configSnapshot: { thinkingMode: false, ultracode: true } });
    const plain = await driver.createSession({ ...request, runId: "ultracode-off",
      configSnapshot: { thinkingMode: true, ultracode: false } });
    const settingsOf = (acquired: typeof plain) =>
      JSON.parse(fs.readFileSync((acquired.session as { options: { settings: string } }).options.settings, "utf8"));
    expect(settingsOf(ultracode)).toMatchObject({ ultracode: true, enableWorkflows: true });
    expect(settingsOf(plain)).toMatchObject({ ultracode: false });
    expect(settingsOf(plain)).not.toHaveProperty("enableWorkflows");
    await Promise.all([ultracode, plain].map((acquired) => driver.cleanup?.(acquired.session)));
  });

  it("refreshes Atlas system instructions on resume while keeping user prompts clean", async () => {
    const driver = createClaudeDriver({ settingSources: [] });
    const request = { runId: "atlas-chat", accountId: "account-1", execution: { workspaceId: null, cwd: fixture },
      goal: "hi", configSnapshot: { atlasPageId: "page-1" }, extraInstructions: "Atlas page version: 1" };
    const first = await driver.createSession(request);
    const resumed = await driver.resumeSession!({ ...request, message: "expand this", extraInstructions: "Atlas page version: 2" });
    const ordinary = await driver.createSession({ ...request, runId: "ordinary-chat", configSnapshot: {} });
    try {
      expect(first.prompt).toBe("hi");
      expect(resumed.prompt).toBe("expand this");
      expect((first.session as { options: Record<string, unknown> }).options.systemPrompt)
        .toEqual({ type: "preset", preset: "claude_code", append: "Atlas page version: 1", snapshot: false });
      expect((resumed.session as { options: Record<string, unknown> }).options.systemPrompt)
        .toEqual({ type: "preset", preset: "claude_code", append: "Atlas page version: 2", snapshot: false });
      expect((ordinary.session as { options: Record<string, unknown> }).options.systemPrompt)
        .toMatchObject({ snapshot: true });
    } finally {
      await Promise.all([first, resumed, ordinary].map((acquired) => driver.cleanup?.(acquired.session)));
    }
  });

  it("uses the bundled process for legacy account queries and closes it", async () => {
    fs.writeFileSync(statusFile, '{}');
    const info = await createClaudeDriver({}).getAccountInfo!();
    expect(info.account).toMatchObject({ email: "legacy@example.test" });
    expect(sdk.query).toHaveBeenCalledWith(expect.objectContaining({
      options: expect.objectContaining({ pathToClaudeCodeExecutable: bundled }),
    }));
    expect(sdk.close).toHaveBeenCalledOnce();
  });

  it("keeps fallback models only for a failed query and retries the live catalogue", async () => {
    sdk.supportedModels
      .mockRejectedValueOnce(new Error("Catalogue unavailable"))
      .mockResolvedValueOnce([
        { value: "default", description: "Use the default model (currently Sonnet)" },
        { value: "fable", displayName: "Fable", supportsFastMode: true },
        { value: "claude-fable-5-2", displayName: "Claude Fable 5.2" },
        { value: "custom-model", resolvedModel: "claude-fable-5-2", displayName: "Custom model" },
        { value: "sonnet", displayName: "Sonnet" },
      ]);
    const driver = createClaudeDriver({});
    expect(await driver.listModels!()).toMatchObject([
      { id: "fable", contextWindow: 1_000_000 },
      { id: "sonnet" },
      { id: "opus[1m]" },
      { id: "haiku" },
    ]);
    expect(await driver.listModels!()).toMatchObject([
      { id: "claude-fable-5-2", contextWindow: 1_000_000 },
      { id: "fable", contextWindow: 1_000_000, supportsFastMode: true },
      { id: "custom-model", contextWindow: 1_000_000 },
      { id: "sonnet", contextWindow: 200_000 },
    ]);
    expect(sdk.close).toHaveBeenCalledTimes(2);
  });

  it("orders the nine concrete Claude options without changing saved alias IDs", async () => {
    const live = [
      { value: "default", resolvedModel: "claude-sonnet-5-6", displayName: "Default (recommended)", description: "Sonnet 5.6 · Most efficient" },
      { value: "opus", resolvedModel: "claude-opus-5-6", displayName: "Opus" },
      { value: "fable", resolvedModel: "claude-fable-5-2", displayName: "Fable" },
      { value: "sonnet", resolvedModel: "claude-sonnet-5-6", displayName: "Sonnet" },
      { value: "haiku", resolvedModel: "claude-haiku-5-5", displayName: "Haiku" },
      { value: "claude-opus-5-5", displayName: "Opus 5.5" },
      { value: "claude-sonnet-5-5", displayName: "Sonnet 5.5" },
      { value: "claude-fable-5-1", displayName: "Fable 5.1" },
      { value: "claude-haiku-4-5-20251001", displayName: "Haiku 4.5" },
      { value: "claude-sonnet-5", displayName: "Sonnet 5" },
    ];
    sdk.supportedModels.mockResolvedValue(live);
    const driver = createClaudeDriver({ defaultModel: "default", settingSources: [] });
    const models = await driver.listModels!();
    expect(models.map(({ id }) => id)).toEqual([
      "opus", "claude-opus-5-5", "sonnet", "claude-sonnet-5-5", "fable", "haiku",
      "claude-fable-5-1", "claude-haiku-4-5-20251001", "claude-sonnet-5",
    ]);
    expect(models.find(({ isDefault }) => isDefault)?.id).toBe("sonnet");
    expect(sdk.query.mock.calls[0][0].options.settings.modelPicker.options.map(({ model }: { model: string }) => model)).toEqual([
      "claude-opus-5-6", "claude-opus-5-5", "claude-sonnet-5-6", "claude-sonnet-5-5", "claude-fable-5-2",
      "claude-haiku-5-5", "claude-fable-5-1", "claude-haiku-4-5-20251001", "claude-sonnet-5",
    ]);
    const prepared = await driver.createSession({ runId: "selected-default", accountId: "account-1", goal: "Check",
      model: "default", mode: "developer", execution: { workspaceId: "workspace-1", cwd: fixture } });
    expect((prepared.session as { options: { model?: string } }).options.model).toBe("default");
    await driver.shutdown?.();
  });

  it("offers Default when Claude returns no concrete model", async () => {
    sdk.supportedModels.mockResolvedValue([{ value: "default", displayName: "Default (recommended)" }]);
    const driver = createClaudeDriver({ settingSources: [] });
    expect(await driver.listModels!()).toMatchObject([{ id: "default", isDefault: true }]);
    await driver.shutdown?.();
  });

  it("leaves an explicit user Claude model lineup in SDK order", async () => {
    vi.stubEnv("CLAUDE_CONFIG_DIR", fixture);
    fs.writeFileSync(path.join(fixture, "settings.json"), JSON.stringify({
      modelPicker: { replaceBuiltInOptions: true, options: [{ model: "sonnet" }, { model: "opus" }] },
    }));
    sdk.supportedModels.mockResolvedValue([
      { value: "default", displayName: "Default (recommended)" },
      { value: "sonnet", resolvedModel: "claude-sonnet-5-6", displayName: "Sonnet" },
      { value: "opus", resolvedModel: "claude-opus-5-6", displayName: "Opus" },
    ]);
    const driver = createClaudeDriver({});
    expect((await driver.listModels!()).map(({ id }) => id)).toEqual(["sonnet", "opus"]);
    expect(sdk.query.mock.calls[0][0].options).not.toHaveProperty("settings");
    await driver.shutdown?.();
  });

  it("prevents self-updating the SDK-matched bundle", async () => {
    expect(await createClaudeDriver({}).updateCli!()).toMatchObject({
      success: false, output: expect.stringContaining("updates with the app"),
    });
    expect(cliCalls()).toBe("");
  });

  it("honors an explicit executable for detection, queries, auth and self-update", async () => {
    const driver = createClaudeDriver({ binary: configured });
    expect(detectInstalledClis({ claude: configured })).toMatchObject({ claude: true, claudeSource: "configured" });
    await driver.listModels!();
    expect(sdk.query).toHaveBeenCalledWith(expect.objectContaining({
      options: expect.objectContaining({ pathToClaudeCodeExecutable: configured }),
    }));
    expect(await driver.getAccountInfo!()).toMatchObject({
      cli: { source: "configured", updateMethod: "cli" },
    });
    expect(await driver.updateCli!()).toMatchObject({ success: true });
    expect(cliCalls()).toContain("update");
  });

  it.each([
    ["2.1.326", "argv", false],
    ["2.1.327", "initialize", false],
    ["2.1.338", "initialize", false],
    ["2.1.339", "initialize", true],
  ] as const)("gates inline settings and human review for configured CLI %s", async (version, delivery, supported) => {
    fs.writeFileSync(configured, `#!/bin/sh
[ "$1" = --version ] && printf '${version} (Claude Code)\\n'
`, { mode: 0o755 });
    const driver = createClaudeDriver({ binary: configured, permissionMode: "auto", settingSources: [] });
    try {
      const prepared = await driver.createSession({ runId: "configured", accountId: "account-1", goal: "Check",
        mode: "work", interactive: true, execution: { workspaceId: null, cwd: fixture } });
      const { options } = prepared.session as any;
      expect(options.settingsDelivery).toBe(delivery);
      expect(options.askWhenAutoModeCannotCheck === true).toBe(supported);
      await driver.generateText!("Summarize");
      expect(sdk.query.mock.calls.at(-1)![0].options.askWhenAutoModeCannotCheck).toBeUndefined();
    } finally { await driver.shutdown?.(); }
  });

  it("sends launch MCP servers over initialize only to a configured CLI that reads them", async () => {
    const driver = createClaudeDriver({ binary: configured });
    await driver.generateText!("hello");
    expect(sdk.query.mock.calls.at(-1)![0].options).toMatchObject({
      pathToClaudeCodeExecutable: configured, mcpServersDelivery: "argv",
    });

    // An in-place update replaces the file, so its version is read again.
    fs.writeFileSync(configured, `#!/bin/sh
printf '%s\\n' "$*" >> '${callsFile}'
[ "$1" = --version ] && printf '2.1.334 (Claude Code)\\n'
`, { mode: 0o755 });
    fs.utimesSync(configured, new Date(), new Date(Date.now() + 60_000));
    await driver.generateText!("hello");
    expect(sdk.query.mock.calls.at(-1)![0].options.mcpServersDelivery).toBe("initialize");
    await driver.generateText!("hello");
    expect(cliCalls().split("\n").filter((line) => line === "--version")).toHaveLength(2);
  });

  it.each([
    ["bundled", undefined, "initialize"],
    ["configured", "2.1.326", "initialize"],
    ["configured", "3.0.0", "initialize"],
    ["configured", "2.1.325", "argv"],
    ["configured", "1.9.999", "argv"],
    ["configured", null, "argv"],
    ["configured", "unknown", "argv"],
  ] as const)("delivers launch MCP servers to a %s CLI at %s over %s", (source, version, delivery) => {
    expect(claudeMcpServersDelivery(source, version)).toBe(delivery);
  });

  it("refreshes the catalogue when the selected executable changes", async () => {
    const driver = createClaudeDriver({});
    await driver.listModels!();
    driver.updateConfig!({ binary: configured });
    await driver.listModels!();
    expect(sdk.query.mock.calls.map(([request]) => request.options.pathToClaudeCodeExecutable))
      .toEqual([bundled, configured]);
  });

  it("falls back from an invalid override to the bundle, but never chooses an unrelated system CLI", () => {
    expect(resolveClaudeRuntime(path.join(fixture, "missing")))
      .toEqual({ path: bundled, source: "bundled" });
    fs.rmSync(bundled);
    clearClaudeCliCache();
    vi.stubEnv("PATH", `${path.dirname(configured)}${path.delimiter}${process.env.PATH}`);
    expect(resolveClaudeRuntime()).toBeNull();
    expect(detectInstalledClis()).toMatchObject({ claude: false });
    expect(resolveClaudeRuntime(configured)).toEqual({ path: configured, source: "configured" });
  });
});
