import { expect, it, vi } from "vitest";
import { projectHomeCards } from "../../../backend/mobile-home-card-source";
import { connectedHomeCardTargets, readCodexHomeCards } from "./codex-home-cards";
import type { CodexAppServer } from "./codex-app-server.client";
import type { McpServerStatus } from "./codex-app-server-protocol/generated/v2/McpServerStatus";
import type { McpAppPluginSource } from "./codex-mcp-apps";

const resize = vi.hoisted(() => vi.fn());
vi.mock("../../../../runtime/backend-runtime", () => ({ getBackendRuntime: () => ({ imagePreview: { resize } }) }));

function owner(name: string, connectorId: string, enabled = true): McpAppPluginSource {
  return { plugin: { id: `${name}@official`, name, enabled, installed: true, source: { type: "local", path: "" },
    installPolicy: "AVAILABLE", authPolicy: "ON_INSTALL", interface: null }, connectorIds: [connectorId], mcpServers: [] };
}

function inventoryFor(tools: McpServerStatus["tools"]): McpServerStatus[] {
  return [{ name: "codex_apps", httpOrigin: "https://chatgpt.com", authStatus: "bearerToken", tools, runtimeStatus: null,
    pluginId: null, serverInfo: null, serverCapabilities: null, toolListMeta: null, toolsError: null,
    resources: [], resourceTemplates: [] }];
}

function readTool(name: string, connectorId: string, readOnlyHint = true) {
  return { name, _meta: { connector_id: connectorId }, annotations: { readOnlyHint }, inputSchema: { type: "object" } };
}

it("selects bounded Gmail previews and discards duplicate threads, private payload fields and external links", () => {
  const email = {
    thread_id: "first", subject: "Launch", snippet: "  Before\nFriday ", body: "Full body",
    display_url: "https://mail.google.com/mail/u/0/#inbox/first",
  };
  const rows = [
    email, { ...email, subject: "Same thread" },
    { ...email, thread_id: "external", display_url: "https://untrusted.example/mail/" },
    ...["second", "third", "fourth", "fifth", "sixth", "seventh"].map((id) => ({
      ...email, thread_id: id, display_url: email.display_url.replace("first", id),
    })),
  ];
  const cards = projectHomeCards("gmail", { content: [], structuredContent: { emails: rows } });
  expect(cards.map((card) => card.id)).toEqual(["first", "second", "third", "fourth", "fifth", "sixth"]);
  expect(cards[0]).toMatchObject({ id: "first", title: "Launch", summary: "Before Friday", url: email.display_url });
  expect(cards[0].contentVersion).toMatch(/^[a-f0-9]{64}$/);
});

it("projects Linear prose and status without complete or truncated attachment payloads", () => {
  const issue = { id: "TEAM-1", title: "Mobile skills", status: "Todo", url: "https://linear.app/team/issue/TEAM-1" };
  const embed = '<linear-image>{"type":"image","attrs":{"src":"https://uploads.linear.app/account/file"}}</linear-image>';
  const longEmbed = embed.replace("/file", "/" + "x".repeat(2_000));
  const cards = projectHomeCards("linear", { content: [], structuredContent: { issues: [
    { ...issue, description: "Check permissions.\n" + longEmbed + "\nTest the flow." },
    { ...issue, id: "TEAM-2", description: '<linear-image>{"type":"image","attrs":{"src":"https://uploads.linear.app/' },
  ] } });
  expect(cards.map((card) => card.summary)).toEqual(["Check permissions. Test the flow. · Todo", "Todo"]);
});

it("removes a repeated heading from Gmail previews without stripping a short sentence prefix", () => {
  const envelope = { thread_id: "first", display_url: "https://mail.google.com/mail/u/0/#inbox/first" };
  const cards = projectHomeCards("gmail", { content: [], structuredContent: { emails: [
    { ...envelope, subject: "What’s happening in Tokyo · Week of November 30",
      snippet: "What's happening in Tokyo Week of November 30 Tokyo starts December with clear skies." },
    { ...envelope, thread_id: "second", subject: "Launch", snippet: "Launch starts tomorrow." },
    { ...envelope, thread_id: "third", subject: "The support window", snippet: "The support window closes tomorrow." },
  ] } });
  expect(cards.map((card) => card.summary)).toEqual([
    "Tokyo starts December with clear skies.", "Launch starts tomorrow.", "The support window closes tomorrow.",
  ]);
});

it("uses the official read-only tools and includes local plugin art without another request", async () => {
  const gmail = "connector_2128aebfecb84f64a069897515042a44";
  const linear = "asdk_app_69a089a326dc8191b32a3f2553f5be2c";
  const inventory = inventoryFor({ gmail: readTool("gmail.search_emails", gmail), linear: readTool("linear.list_issues", linear) });
  const linearOwner = owner("Linear", linear);
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==", "base64");
  linearOwner.plugin.interface = { capabilities: [], screenshots: [], logo: `data:image/png;base64,${png.toString("base64")}` };
  const gmailOwner = owner("Gmail", gmail);
  gmailOwner.plugin.interface = { capabilities: [], screenshots: [], logo: "https://example.com/gmail.png" };
  resize.mockResolvedValue({ bytes: png, mime: "image/png", width: 1, height: 1 });
  const targets = connectedHomeCardTargets(inventory, [gmailOwner, linearOwner], new Set([gmail, linear]));
  expect(targets.get("gmail")?.args).toMatchObject({ query: "in:inbox newer_than:2d -category:promotions -category:social" });
  const sendRequest = vi.fn(async (method: string, params: { tool?: string }) => {
    if (method === "thread/start") return { thread: { id: "temporary" } };
    if (method === "thread/unsubscribe") return {};
    if (params.tool === "gmail.search_emails") throw new Error("Temporary Gmail failure");
    return { content: [{ type: "text", text: JSON.stringify({ issues: [
      { id: "TEAM-1", title: "Open issue", status: "In Progress", url: "https://linear.app/team/issue/TEAM-1" },
      { id: "TEAM-2", title: "Completed issue", statusType: "completed", url: "https://linear.app/team/issue/TEAM-2" },
    ] }) }] };
  });
  const server = { sendRequest } as unknown as CodexAppServer;
  const cards = await readCodexHomeCards(async () => server, async () => targets, () => true);

  expect(cards.linear?.cards.map((card) => card.id)).toEqual(["TEAM-1"]);
  expect(cards.linear?.pluginIcon).toEqual({ data: png.toString("base64"), mime: "image/png", width: 1, height: 1 });
  expect(resize).toHaveBeenCalledExactlyOnceWith(png, 64, true);
  expect(cards.gmail).toBeUndefined();
  expect(sendRequest.mock.calls.map(([method]) => method)).toEqual([
    "thread/start", "mcpServer/tool/call", "mcpServer/tool/call", "thread/unsubscribe",
  ]);
  expect(sendRequest.mock.calls[1][1]).toMatchObject({ tool: "linear.list_issues", arguments: { assignee: "me" } });
});

it("admits installed, connected plugin readers and queries only selected sources", async () => {
  const inventory = inventoryFor({
    calendar: readTool("google_calendar.search_events", "calendar"),
    unsupported: { ...readTool("project.list_tasks", "project"), inputSchema: { properties: { limit: { type: "integer" } } } },
    disconnected: readTool("asana.search_tasks", "asana"),
    disabled: readTool("github.search_issues", "github"),
    missingOwner: readTool("microsoft_outlook_calendar.list_events", "outlook"),
  });
  const targets = connectedHomeCardTargets(inventory, [owner("Calendar", "calendar"), owner("Project", "project"),
    owner("Asana", "asana"), owner("GitHub", "github", false)], new Set(["calendar", "project", "github", "outlook"]),
  new Date("2026-11-29T12:00:00Z"));
  expect([...targets.values()].map(target => target.name)).toEqual(["Calendar"]);
  const [id] = targets.keys();
  expect(id).toMatch(/^plugin-[a-f0-9]{32}$/u);
  const sendRequest = vi.fn(async (method: string) => {
    if (method === "thread/start") return { thread: { id: "ephemeral" } };
    if (method === "thread/unsubscribe") return {};
    return { structuredContent: { events: [{ id: "incoming", summary: "Review roadmap",
      start: { dateTime: "2026-11-30T14:00:00Z" }, htmlLink: "https://calendar.google.com/calendar/event?eid=123" },
    { id: "bogus", name: "Invalid link", htmlLink: "https://local.example.local./event" }] }, content: [] };
  });
  const cards = await readCodexHomeCards(async () => ({ sendRequest } as unknown as CodexAppServer), async () => targets, () => true, [id]);
  expect(cards[id]?.plugin).toBe("google-calendar");
  expect(cards[id]?.cards).toMatchObject([{ id: "incoming", title: "Review roadmap", summary: "2026-11-30T14:00:00Z" }]);
  expect(sendRequest).toHaveBeenCalledWith("mcpServer/tool/call", { threadId: "ephemeral", server: "codex_apps",
    tool: "google_calendar.search_events", arguments: { time_min: "2026-11-29T12:00:00.000Z",
      time_max: "2026-12-02T12:00:00.000Z", max_results: 6 } }, 12_000);
  await readCodexHomeCards(async () => ({ sendRequest } as unknown as CodexAppServer), async () => targets, () => true, [id], "refill");
  expect(sendRequest).toHaveBeenCalledWith("mcpServer/tool/call", expect.objectContaining({
    tool: "google_calendar.search_events", arguments: expect.objectContaining({ max_results: 12 }),
  }), 12_000);
});

it("clears a previously authorized source on an explicit MCP authorization error", () => {
  expect(projectHomeCards("linear", {
    content: [], isError: true, structuredContent: { error: "Unauthorized", error_code: "UNAUTHORIZED" },
  })).toEqual([]);
});

it("uses Asana's standard task lookup and projects only open tasks", async () => {
  const inventory = inventoryFor({ premium: readTool("asana.search_tasks", "asana"), standard: {
    ...readTool("asana.search_objects", "asana"), inputSchema: { type: "object", required: ["resource_type"] },
  } });
  const targets = connectedHomeCardTargets(inventory, [owner("Asana", "asana")], new Set(["asana"]));
  const [target] = targets.values();
  expect(target).toMatchObject({ tool: "asana.search_objects", args: { resource_type: "task", count: 6 } });
  const task = { gid: "1", name: "Review handoff", notes: "Check the draft", due_on: "2026-11-30",
    permalink_url: "https://app.asana.com/1/2/3/1" };
  expect(projectHomeCards(target.id, { content: [], structuredContent: { data: [task, { ...task, gid: "2", completed: true }] } }))
    .toMatchObject([{ id: "1", title: "Review handoff", summary: "Check the draft · 2026-11-30" }]);
});

it("reads both assigned GitHub issues and open PRs requesting the user's review", async () => {
  const github = owner("GitHub", "github-app");
  const tool = readTool("github.search_issues", "github-app");
  const targets = connectedHomeCardTargets(inventoryFor({ github: tool }), [github], new Set(["github-app"]));
  const [target] = targets.values();
  const reviewQuery = "is:pr is:open user-review-requested:@me";
  const pr = { id: 2, title: "Mobile settings", html_url: "https://github.com/mains/fixture/pull/2" };
  const issue = { id: 1, title: "Fix layout", html_url: "https://github.com/mains/fixture/issues/1" };
  let reviewUnavailable = false;
  const sendRequest = vi.fn(async (method: string, params: { arguments?: { query: string } }) => {
    if (method === "thread/start") return { thread: { id: "temporary" } };
    if (method === "thread/unsubscribe") return {};
    const review = params.arguments?.query === reviewQuery;
    if (review && reviewUnavailable) throw new Error("Temporary GitHub failure");
    return { content: [], structuredContent: { issues: review ? [pr, issue] : [issue] } };
  });
  const read = () => readCodexHomeCards(async () => ({ sendRequest } as unknown as CodexAppServer),
    async () => targets, () => true, [target.id]);
  const cards = (await read())[target.id]?.cards;
  expect(cards).toMatchObject([
    { id: "1", url: issue.html_url },
    { id: "2", url: pr.html_url, summary: "Review requested" },
  ]);
  expect(sendRequest.mock.calls.flatMap(([, params]) => params.arguments?.query ?? [])).toEqual([
    "is:issue is:open assignee:@me", reviewQuery,
  ]);
  reviewUnavailable = true;
  expect((await read())[target.id]).toMatchObject({ available: true, cards: [{ id: "1" }] });
});

it.each([false, true])("reads assigned Jira work through a direct or hosted connector (hosted=%s)", async (hosted) => {
  const app = "atlassian-connector";
  const lookup = hosted ? "atlassian.get_accessible_atlassian_resources" : "getAccessibleAtlassianResources";
  const search = hosted ? "atlassian.search_jira_issues_using_jql" : "searchJiraIssuesUsingJql";
  const cloudId = hosted ? "cloud_id" : "cloudId";
  const maxResults = hosted ? "max_results" : "maxResults";
  const tools = { sites: readTool(lookup, app), issues: { ...readTool(search, app), inputSchema: { type: "object",
    properties: { [cloudId]: { type: "string" }, jql: { type: "string" }, [maxResults]: { type: "integer" }, fields: { type: "array" } },
    required: [cloudId, "jql"],
  } } };
  const inventory = inventoryFor(tools);
  const owners = hosted ? [owner("app-6a83901dde988191b3f3cefdcc19acfa", app)] : [];
  if (!hosted) Object.assign(inventory[0], { name: "atlassian", httpOrigin: "https://mcp.atlassian.com", authStatus: "oAuth" });
  const callable = new Set([app]);
  const untrusted = [{ ...inventory[0], httpOrigin: `${inventory[0].httpOrigin}.example.test` }];
  expect(connectedHomeCardTargets(untrusted, owners, callable).size).toBe(0);
  const noLookup = [{ ...inventory[0], tools: { issues: tools.issues } }];
  expect(connectedHomeCardTargets(noLookup, owners, callable).size).toBe(0);
  const writeLookup = [{ ...inventory[0], tools: { ...tools, sites: readTool(lookup, app, false) } }];
  expect(connectedHomeCardTargets(writeLookup, owners, callable).size).toBe(0);
  const targets = connectedHomeCardTargets(inventory, owners, callable);
  const [target] = targets.values();
  expect(target).toMatchObject({ name: "Jira", plugin: "jira" });
  const item = (key: string, duedate: string, category: string) => ({ key, fields: { summary: `Review ${key}`, duedate,
    status: { name: "Open", statusCategory: { key: category } }, description: "Private issue description" } });
  const sendRequest = vi.fn(async (method: string, input: { tool?: string; arguments?: Record<string, unknown> }) => {
    if (method === "thread/start") return { thread: { id: "temporary" } };
    if (method === "thread/unsubscribe") return {};
    if (input.tool === lookup) return { content: [], structuredContent: { resources: [
      { id: "site-a", url: "https://team.atlassian.net" }, { id: "site-b", url: "https://other.atlassian.net" },
      { id: "untrusted", url: "https://team.atlassian.net.example.test" },
    ] } };
    expect(input.tool).toBe(search);
    expect(input.arguments).toMatchObject({
      jql: "assignee = currentUser() AND statusCategory != Done ORDER BY duedate ASC, updated DESC",
      [maxResults]: 12, fields: ["summary", "status", "duedate"],
    });
    return { content: [], structuredContent: { issues: input.arguments?.[cloudId] === "site-a"
      ? [item("APP-1", "2026-12-05", "new"), item("APP-3", "2026-12-01", "done")] : [item("APP-2", "2026-12-03", "new")] } };
  });
  const result = await readCodexHomeCards(async () => ({ sendRequest } as unknown as CodexAppServer),
    async () => targets, () => true, [target.id], "refill");
  expect(result[target.id]).toMatchObject({ available: true, plugin: "jira", cards: [
    { id: "site-b:APP-2", summary: "Open · 2026-12-03", url: "https://other.atlassian.net/browse/APP-2" },
    { id: "site-a:APP-1", summary: "Open · 2026-12-05", url: "https://team.atlassian.net/browse/APP-1" },
  ] });
  expect(sendRequest.mock.calls.filter(([method]) => method === "mcpServer/tool/call")).toHaveLength(3);
  expect(JSON.stringify(result)).not.toContain("Private issue description");
});

it("reads Slack and Outlook Email through their installed, callable, read-only tools", async () => {
  const slack = owner("slack", "slack-app");
  const outlook = owner("outlook-email", "outlook-app");
  const slackTool = { ...readTool("slack.slack_search_context", "slack-app"), inputSchema: {
    type: "object", required: ["query"], properties: { query: { type: "string" }, content_types: { type: "array" },
      include_bots: { type: "boolean" }, include_context_messages: { type: "boolean" } },
  } };
  const recentTool = { ...readTool("microsoft_outlook_email.get_recent_emails", "outlook-app"), inputSchema: {
    type: "object", properties: { limit: { type: "integer" } },
  } };
  const inboxTool = { ...readTool("microsoft_outlook_email.list_messages", "outlook-app"), inputSchema: {
    type: "object", properties: { folder_id: { type: "string" }, top: { type: "integer" } },
  } };
  const now = new Date("2026-11-29T12:00:00Z");
  const inventory = inventoryFor({ slackTool, recentTool, inboxTool, write: readTool("slack.send_message", "slack-app", false) });
  const both = new Set(["slack-app", "outlook-app"]);
  expect(connectedHomeCardTargets(inventory, [slack, outlook], new Set(), now).size).toBe(0);
  expect(connectedHomeCardTargets(inventory, [owner("notion", "slack-app")], both, now).size).toBe(0);
  expect(connectedHomeCardTargets(inventory, [{ ...slack, plugin: { ...slack.plugin, installed: false } }], both, now).size).toBe(0);
  expect(connectedHomeCardTargets(inventoryFor({ write: readTool("slack.search", "slack-app", false) }), [slack], both, now).size).toBe(0);
  const targets = connectedHomeCardTargets(inventory, [slack, outlook], both, now);
  const [slackTarget, outlookTarget] = targets.values();
  expect(slackTarget).toMatchObject({ plugin: "slack", tool: slackTool.name, args: { query: "to:me after:2026-11-27",
    content_types: ["messages"], include_bots: false, include_context_messages: false } });
  expect(outlookTarget).toMatchObject({ plugin: "outlook-email", tool: inboxTool.name, args: { folder_id: "inbox", top: 12 } });
  const numericSlackTool = { ...slackTool, inputSchema: { ...slackTool.inputSchema,
    properties: { ...slackTool.inputSchema.properties, after: { type: "integer" } } } };
  const [numericTarget] = connectedHomeCardTargets(inventoryFor({ numericSlackTool }), [slack], both, now).values();
  const cutoff = now.getTime() / 1000 - 86_400;
  expect(numericTarget?.args).toMatchObject({ query: "to:me", after: cutoff });

  const permalink = (timestamp: number) => `https://team.slack.com/archives/D1/p${timestamp}000000`;
  const slackMessage = { author_name: "Sam", content: "Could you check the handoff?", permalink: permalink(cutoff), is_read: true };
  const mail = { subject: "Review launch timing", webLink: "https://outlook.office.com/mail/deeplink/read/1", bodyPreview: "Please confirm Friday." };
  const sendRequest = vi.fn(async (method: string, params: { tool?: string }) => {
    if (method === "thread/start") return { thread: { id: "temporary" } };
    if (method === "thread/unsubscribe") return {};
    if (params.tool === slackTool.name) return { content: [], structuredContent: { results: { messages: [
      slackMessage, { ...slackMessage, permalink: `${slackMessage.permalink}?thread_ts=123` },
      { ...slackMessage, permalink: permalink(cutoff + 1).replace("team.slack.com", "slack.com.example.com") },
      { ...slackMessage, permalink: permalink(cutoff + 2), is_author_bot: true },
      { ...slackMessage, permalink: permalink(cutoff - 1), is_read: false },
    ] } } };
    return { content: [], structuredContent: { value: [
      { ...mail, id: "unread", isRead: false, webLink: "https://outlook.live.com/mail/deeplink/read/2" },
      { ...mail, id: "flagged", isRead: true, flag: { flagStatus: "flagged" }, body: "Full mail is private" },
      { ...mail, id: "read", isRead: true },
      { ...mail, id: "other-host", isRead: false, webLink: "https://example.com/mail/deeplink/read/1" },
    ] } };
  });
  const cards = await readCodexHomeCards(async () => ({ sendRequest } as unknown as CodexAppServer), async () => targets,
    () => true, [slackTarget.id, outlookTarget.id], undefined, now);
  expect(cards[slackTarget.id]?.cards).toMatchObject([{ title: "Sam", summary: "Could you check the handoff?", url: slackMessage.permalink }]);
  expect(cards[outlookTarget.id]?.cards).toMatchObject([
    { id: "flagged", summary: "Please confirm Friday. · Flagged for follow-up" },
    { id: "unread", summary: "Please confirm Friday. · Unread" },
  ]);
  expect(sendRequest.mock.calls.map(([, params]) => params.tool).filter(Boolean)).toEqual([slackTool.name, inboxTool.name]);
});
