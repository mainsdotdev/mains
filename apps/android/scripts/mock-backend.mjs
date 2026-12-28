// Loopback-only fixture with the production wire codec. No accounts or provider calls.
import { atlasFixture } from "../../ios/scripts/mock-atlas.mjs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { validateElicitationContent } from "../../../packages/contracts/src/mcp-elicitation.ts";
import { historyWindow, compareHistoryCursors } from "../../../packages/contracts/src/run-history.ts";
import { CHANNELS } from "../../../packages/contracts/src/channels.ts";
import {
  WS_PROTOCOL_VERSION, WS_SUBPROTOCOL, decodeWsMessage, encodeWsMessage,
  extractToken, parseProtocolHeader,
} from "../../../packages/contracts/src/ws-protocol.ts";

const { WebSocketServer } = createRequire(new URL("../../server/package.json", import.meta.url))("ws");
const backend = {
  backendId: "android-fixture", name: "Test Mac", appVersion: "0.1.0",
  protocolVersion: WS_PROTOCOL_VERSION, capabilities: ["runs", "mobileRunTargets", "managedHomeCardFeed", "mobileChatOrganization", "mobileCodePins", "mobilePlanDecision", "mobileWorkspaceManagement",
    "idleConversationFork", "claudeMessageFork", "mobileHandoffInPlace", "mobileGoalSummary", "mobileGoalControls"], serverTime: new Date().toISOString(),
};
const chat = {
  id: "android-chat", accountId: "test", providerId: "codex", mode: "chat", spaceId: "studio", isArchived: false,
  title: "Android preview", status: "succeeded", pinnedAt: new Date(), createdAt: new Date(), updatedAt: new Date(),
};
const deviceToken = "android-test-only";
const server = createServer(async (request, response) => {
  if (request.url !== "/pair" || request.method !== "POST") return response.writeHead(404).end();
  try {
    let body = "";
    for await (const chunk of request) {
      body += chunk;
      if (body.length > 4096) return response.writeHead(413).end();
    }
    const input = JSON.parse(body);
    if (input.platform !== "android" || !input.deviceName || input.code !== "android-test") {
      return response.writeHead(403).end();
    }
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ deviceId: "test-phone", deviceToken, backend }));
  } catch {
    response.writeHead(400).end();
  }
});
const ws = new WebSocketServer({
  server, maxPayload: 4 * 1024 * 1024,
  handleProtocols: offered => offered.has(WS_SUBPROTOCOL) && WS_SUBPROTOCOL,
  verifyClient: ({ req }) =>
    extractToken(parseProtocolHeader(req.headers["sec-websocket-protocol"] ?? "")) === deviceToken,
});

const runs = new Map([[chat.id, chat]]);
const histories = new Map();
const goals = new Map();
let goalVersion = 0;
function updateGoal(runId, goal) {
  if (goal) goals.set(runId, { ...goal, revision: (++goalVersion).toString(16).padStart(64, "0") });
  else goals.delete(runId);
  push(CHANNELS.providers.mobileGoalChanged, { runId });
}
const receipts = new Map();
const deleted = Symbol("void deletion result");
const approvals = new Map();
const timers = new Map();
const plans = new Map();
let planId = 0;
const spaces = [
  { id: "studio", name: "Studio", mode: "chat", providerId: "codex" },
  { id: "writer", name: "Writing", mode: "work", providerId: "claude_code" },
];
const { runs: channels } = CHANNELS;
// This fixture has no checkout. All folder and Git changes exist only in memory.
const project = { id: "project", name: "Mains", defaultBranch: "main", isArchived: false };
const workspaces = new Map([
  ["app", { id: "app", name: "Mains", projectId: project.id, rootPath: "/test/mains", baseBranch: "main" }],
  ["gone", { id: "gone", name: "Missing", projectId: project.id }],
  ["copy", { id: "copy", name: "Replica", projectId: project.id, isReplica: true, metadata: { lastBranch: "feature/remote" } }],
]);
const branches = new Map([["app", "main"]]);
let sequence = 0;

function append(runId, kind, content, metadata = null) {
  const rows = histories.get(runId) ?? [];
  rows.push({ id: rows.length + 1, runId, kind, content, metadata, createdAt: new Date() });
  histories.set(runId, rows);
}
append(chat.id, "user-prompt", "Did my phone connect?");
append(chat.id, "report", "Hidden child", { agentId: "child" });
function completedReply(run, content, streamId) {
  const turnId = histories.get(run.id).length + 1;
  const metadata = run.providerId === "codex" ? { source: "agent_message" }
    : { source: "assistant.message", providerMessageId: "message-" + streamId };
  append(run.id, "report", content, { ...metadata, turnId, streamId, messagePhase: "final_answer" });
}
const nativeTurn = row => row.metadata?.forkTurnId ?? (row.metadata?.turnId ? row.runId + ":" + row.metadata.turnId : undefined);
completedReply(chat, "Yes, this response came from the test computer.");

const outputBytes = Buffer.from("# Review notes\n\n" + "All tests passed. ✅\n".repeat(7200));
const review = { name: "review.md", mimeType: "text/markdown", previewType: "markdown",
  version: "d".repeat(64), byteSize: outputBytes.length };
const agentBody = "Checked 🔎 the session. All 12 tests passed.";
// Reuse the phone DTO fixture. Keep Android account and document membership checks at this boundary.
const atlas = CHANNELS.atlas;
const atlasWrites = [atlas.updateMobileItem, atlas.setMobileTags, atlas.saveMobileBookmark, atlas.saveMobileFile];
const atlasReads = [atlas.mobileLibrary, atlas.mobileTags, atlas.readMobileTags, atlas.readMobilePage,
  atlas.describeMobileFile, atlas.readMobileFile, atlas.readMobileImage];
function mobileAtlas(channel, input) {
  if (input?.accountId !== "test" || (input.collectionId != null && input.collectionId !== "plan")) return;
  const request = { ...input, accountId: "fixture-account" };
  if (channel === atlas.saveMobileFile) {
    if (!histories.get(input.runId)?.some(row => row.kind === "document" && row.id === input.artifactId)) return;
    request.runId = "fixture-run";
    request.artifactId = 503;
  }
  try {
    const imageBase64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    return atlasFixture(channel, request, { outputBytes, version: review.version, imageBase64 });
  } catch { return; }
}

function read({ channel, args }) {
  if (atlasReads.includes(channel)) return mobileAtlas(channel, args[0]);
  switch (channel) {
    case CHANNELS.backend.describe: return backend;
    case CHANNELS.account.get: return { id: "test" };
    case CHANNELS.space.getAll: return { spaces };
    case CHANNELS.providers.getEnabled: return spaces.map(({ providerId: id }) => ({ id }));
    case CHANNELS.providers.getMobileGoalSummary: return goals.get(args[0]) ?? null;
    case CHANNELS.providers.getSkills:
      if (!spaces.some(s => s.providerId === args[0]) || (args.length > 1 && args[1] !== "/test/mains")) return;
      return { skills: [null, { name: "internal", userInvokable: false },
        { name: "github", displayName: "GitHub", scope: "plugin" },
        { name: "review", displayName: "Code review", source: args[1] ? "project" : "user" }] };
    case CHANNELS.providers.getCommands: return [{ name: "compact" }, { name: "hidden", userFacing: false }];
    case channels.mobileHandoffTargets: {
      const run = runs.get(args[0]);
      if (!run || run.status === "running" || run.isArchived) return;
      return { runId: run.id, sourceProviderId: run.providerId, sourceSpaceId: run.spaceId,
        targets: spaces.filter(s => s.providerId !== run.providerId).map(s => ({ providerId: s.providerId, spaceId: s.id })) };
    }
    case CHANNELS.providers.getModels: return [
      { id: "sample", displayName: "Sample", isDefault: true, supportedEffortLevels: ["low", "medium", "high"] },
      { id: "focus", displayName: "Focus", supportedEffortLevels: ["medium", "high", "xhigh"], supportsFastMode: true },
    ];
    case CHANNELS.providers.getCodexPermissions:
      if (args[0] !== "codex" || (args.length > 1 && args[1] !== "/test/mains")) return;
      return { profilesSupported: true, profiles: [{ id: "review", allowed: true }], requiresNamedProfile: false,
        allowedSandboxModes: ["read-only", "workspace-write"] };
    case channels.getQueue: return { queues: [] };
    case CHANNELS.projects.list: return [project];
    case CHANNELS.workspace.list: return [...workspaces.values()];
    case CHANNELS.workspace.listGitStates: return { states: [...workspaces.values()].filter(w => !w.isReplica).map(w => ({
      workspaceId: w.id, pathExists: !!w.rootPath, branch: branches.get(w.id) ?? null,
    })) };
    case CHANNELS.collections.list: return args[0]?.accountId === "test" ? [
      { id: "plan", name: "Roadmap", icon: "icon:globe|green", isArchived: false },
      { id: "retired", name: "Archived", isArchived: true },
      { id: "foreign", name: "Other", accountId: "other" },
    ] : undefined;
    case CHANNELS.backend.homeCardFeed:
      return { enabled: true, revision: 1, snapshot: { gmail: { cards: [{
        title: "Android launch notes", summary: "Two items need a second look before the design review.",
        presentation: { action: "Summarize the launch notes", sourceLabel: "Gmail", priority: 1 },
      }] } } };
    case channels.getAll:
      if (args[0] !== 100) return;
      return [...Array.from(runs.values()).reverse(), { ...chat, id: "hidden", isArchived: true },
        { ...chat, id: "other", accountId: "other" }, { ...chat, id: "mate", assistantId: "assistant" }];
    case channels.listPinned: return [...runs.values()].filter(run =>
      run.pinnedAt && !run.isArchived && (args[0] || run.mode !== "developer"));
    case CHANNELS.search.conversations: {
      const { accountId, query, limit, cursor } = args[0];
      if (accountId !== "test" || !query || query.length > 200 || limit !== 25) return;
      const matches = text => text?.toLowerCase().includes(query.toLowerCase());
      const all = [...runs.values()].filter(run => !run.isArchived).flatMap(run => {
        const message = histories.get(run.id)?.find(row => !row.metadata?.agentId && matches(row.content));
        if (!matches(run.title) && !matches(run.goal) && !message) return [];
        return [{ runId: run.id, providerId: run.providerId, mode: run.mode, title: run.title, context: null,
          updatedAt: run.updatedAt.getTime(), snippet: message?.content.slice(0, 400) ?? null,
          messageCursor: message ? { timestamp: message.createdAt.getTime(), id: message.id, source: "artifact" } : null }];
      });
      const start = cursor ? all.findIndex(hit => hit.runId === cursor.runId) + 1 : 0;
      const items = all.slice(start, start + limit);
      const last = items.at(-1);
      return { items, nextCursor: start + items.length < all.length ?
        { rank: 2, runId: last.runId, createdAt: last.updatedAt } : null };
    }
    case channels.listPendingApprovals:
      return [...approvals.values()].filter(p => p.expiresAt > Date.now() && (!args[0] || args[0] === p.runId));
    case channels.getById: return runs.get(args[0]) ?? null;
    case channels.listOutputs: {
      const { runId, offset } = args[0];
      if (!runs.has(runId) || !Number.isSafeInteger(offset) || offset < 0) return;
      const files = histories.get(runId)?.filter(row => row.kind === "document").reverse() ?? [];
      return { items: files.slice(offset, offset + 100).map(row => ({ ...review, runId, artifactId: row.id })),
        nextOffset: files.length > offset + 100 ? offset + 100 : null };
    }
    case channels.readOutputFile: {
      const { runId, artifactId, offset, version } = args[0];
      if (!histories.get(runId)?.some(row => row.kind === "document" && row.id === artifactId) ||
          version !== review.version || !Number.isSafeInteger(offset) || offset < 0 || offset >= review.byteSize) return;
      const end = Math.min(offset + 128 * 1024, review.byteSize);
      return { base64: outputBytes.subarray(offset, end).toString("base64"), offset, byteSize: review.byteSize,
        nextOffset: end < review.byteSize ? end : null, version };
    }
    case channels.readHistoryContent: {
      const { runId, source, id, offset } = args[0];
      const row = histories.get(runId)?.find(item => item.id === id);
      if (source !== "artifact" || !row?.metadata?.mobileContentDeferred || !Number.isInteger(offset) || offset < 0) return;
      const chars = Array.from(agentBody);
      const next = Math.min(offset + 9, chars.length);
      return { offset, text: chars.slice(offset, next).join(""), totalChars: chars.length, nextOffset: next < chars.length ? next : null };
    }
    case channels.getHistory: {
      const query = args[0];
      if (!runs.has(query.runId) || query.profile !== "mobile" ||
          !["latest", "newer", "older", "refresh"].includes(query.direction) || query.conversationWindow !== true) return;
      const rows = histories.get(query.runId) ?? [];
      const calls = plans.get(query.runId) ?? [];
      const key = (row, source) => ({ timestamp: row.createdAt.getTime(), source, id: row.id });
      const timeline = [...rows.map(row => key(row, "artifact")), ...calls.map(row => key(row, "tool"))].sort(compareHistoryCursors);
      const anchors = rows.filter(row => row.kind === "user-prompt").map(row => key(row, "artifact"));
      if (timeline[0] && (!anchors[0] || compareHistoryCursors(timeline[0], anchors[0]) < 0)) anchors.unshift(timeline[0]);
      const { start, end } = historyWindow(anchors, query);
      const includes = cursor => (!start || compareHistoryCursors(cursor, start) >= 0) && (!end || compareHistoryCursors(cursor, end) < 0);
      const artifacts = rows.filter(row => includes(key(row, "artifact")));
      const turns = artifacts.filter(row => row.metadata?.turnId).map((row, turnIndex) => ({
        id: row.metadata.turnId, runId: row.runId, turnIndex, status: "completed", model: row.metadata.model,
        metadata: { providerTurnId: nativeTurn(row), ...row.metadata.handoff },
      }));
      return { artifacts, turns, toolCalls: calls.filter(row => includes(key(row, "tool"))), start, end, last: timeline.at(-1) ?? null,
        hasOlder: !!start && timeline.some(cursor => compareHistoryCursors(cursor, start) < 0),
        hasNewer: !!end && timeline.some(cursor => compareHistoryCursors(cursor, end) >= 0) };
    }
  }
}

function push(channel, payload) {
  for (const socket of ws.clients) if (socket.readyState === 1)
    socket.send(encodeWsMessage({ kind: "event", channel, payload }));
}
function finish(run, status) {
  clearInterval(timers.get(run.id));
  timers.delete(run.id);
  run.status = status;
  const goal = goals.get(run.id);
  if (status === "succeeded" && goal?.status === "active") updateGoal(run.id, { ...goal, status: "complete" });
  push(channels.statusChanged, { runId: run.id, status });
}
function reply(run, prompt, streamId, files, clientUserMessageId, skills) {
  const runId = run.id;
  const attachments = files.map(({ name, type, mimeType, data }) =>
    ({ name, type, mimeType, byteSize: Buffer.from(data, "base64").length }));
  append(runId, "user-prompt", prompt, { attachments, clientUserMessageId, skills });
  run.status = "running";
  push(channels.statusChanged, { runId, status: run.status });
  push(channels.eventPersisted, { runId });
  if (prompt === "/outputs") {
    const thought = { type: "artifact", kind: "thinking", streamId: "thought-" + streamId,
      content: "**Reviewing the results**", metadata: { source: "agent_thinking_streaming" } };
    let stage = 0;
    timers.set(runId, setInterval(() => {
      if (++stage === 1) {
        push(channels.ephemeralEvent, { runId, ts: Date.now(), event: thought });
      } else if (stage === 3) {
        push(channels.ephemeralEvent, { runId, ts: Date.now(), event: { ...thought, content: "" } });
        append(runId, "report", "I’ll put the results in a file.", { messagePhase: "commentary" });
        plans.set(runId, [...(plans.get(runId) ?? []), { id: ++planId, toolName: "Write", runId,
          createdAt: new Date(), status: "done", input: { file_path: review.name } }]);
        push(channels.eventPersisted, { runId });
      } else if (stage === 4) {
        append(runId, "document", null, { fileName: review.name, outputSelected: true, byteSize: review.byteSize });
        completedReply(run, "Read the [review notes](review.md).", streamId);
        push(channels.eventPersisted, { runId });
        finish(run, "succeeded");
      }
    }, 500));
    return;
  }
  if (prompt === "/agents") {
    const task = { taskId: streamId, taskType: "local_agent", status: "running", subagentType: "tests" };
    const root = { id: ++planId, toolName: "spawnAgent", toolId: "spawn-" + streamId, runId,
      createdAt: new Date(), status: "done", input: { prompt: "Run all session tests." }, metadata: { task } };
    const child = { id: ++planId, toolName: "Bash", toolId: "cmd-" + streamId, parentToolCallId: root.toolId,
      runId, status: "running", createdAt: new Date(), input: { command: "test Session" } };
    plans.set(runId, [...(plans.get(runId) ?? []), root, child]);
    let count = 0;
    timers.set(runId, setInterval(() => {
      const event = { type: "artifact", kind: "report", streamId, content: "Checking " + (++count),
        metadata: { agentId: streamId, streaming: true } };
      push(channels.ephemeralEvent, { runId, ts: Date.now(), event });
      if (count < 6) return;
      child.status = "done";
      child.output = "12 passed";
      task.status = "completed";
      task.summary = "All checks passed.";
      append(runId, "report", "Checked 🔎", { streamId, parentToolUseId: root.toolId, mobileContentDeferred: {} });
      append(runId, "report", "Review complete.");
      push(channels.eventPersisted, { runId });
      finish(run, "succeeded");
      push(channels.ephemeralEvent, { runId, ts: Date.now(), event: { ...event, content: "stale" } });
    }, 180));
    return;
  }
  if (prompt === "/plan") {
    const list = plans.get(runId) ?? [];
    list.push({ id: ++planId, toolName: "CreatePlan", runId, status: "done", createdAt: new Date(),
      input: { plan: "## Local plan\n\n1. Review the sample.\n2. Check the result." },
      metadata: { planStatus: "pending" } });
    plans.set(runId, list);
    finish(run, "succeeded");
    return;
  }
  if (prompt === "/form") {
    const pending = {
      runId, requestId: streamId, approvalToken: "form-" + streamId, kind: "elicitation",
      toolName: "Form", elicitationMode: "form", question: "Choose a date and participants",
      timestamp: Date.now(), expiresAt: Date.now() + 300000,
      requestedSchema: { type: "object", required: ["date", "participants"], properties: {
        date: { type: "string", format: "date" }, participants: { type: "integer", minimum: 1, default: 2 },
      } },
    };
    approvals.set(streamId, pending);
    push(channels.toolApprovalRequest, pending);
    return;
  }
  if (prompt === "/approve") {
    const pending = {
      runId, requestId: streamId, approvalToken: "fixture-" + streamId, kind: "tool_approval",
      toolName: "Edit", question: "Apply this simulated edit?", timestamp: Date.now(), expiresAt: Date.now() + 300000,
      toolInput: { file_path: "area.py", old_string: "area = 1", new_string: "area = 1 / 3" },
    };
    approvals.set(streamId, pending);
    push(channels.toolApprovalRequest, pending);
    return;
  }
  const answer = prompt === "/math"
    ? String.raw`The integral of $x^2$ on the unit interval is $$\int_0^1 x^2\,dx = \frac{1}{3}$$`
    : "The Android client is connected. This reply arrived in small updates over the same WebSocket. You can send another message in this conversation.";
  let count = 0;
  const tick = () => {
    count += 5;
    const goal = goals.get(runId);
    if (goal?.status === "active" && count % 35 === 0) {
      goal.timeUsedSeconds = (goal.timeUsedSeconds ?? 0) + 1;
      goal.tokensUsed = (goal.tokensUsed ?? 0) + 640;
      push(CHANNELS.providers.mobileGoalChanged, { runId });
    }
    const streaming = count < answer.length;
    const event = { type: "artifact", kind: "report", streamId, content: answer.slice(0, count),
      metadata: { source: "agent_message_streaming", streaming } };
    push(channels.ephemeralEvent, { runId, ts: Date.now(), event });
    if (!streaming) {
      completedReply(run, answer, streamId);
      push(channels.eventPersisted, { runId });
      finish(run, "succeeded");
      push(channels.ephemeralEvent, { runId, ts: Date.now(), event: { ...event, content: "stale" } });
    }
  };
  timers.set(runId, setInterval(tick, 150));
}
function command(socket, { channel, args, commandId }) {
  const workspaceChange = channel === CHANNELS.workspace.mobileManage;
  const goalChange = channel === CHANNELS.providers.changeMobileGoal;
  if (!commandId || args.length !== (workspaceChange || goalChange ? 2 : channel === channels.updateConversationSettings ? 3 : 1)) return;
  const fingerprint = JSON.stringify([channel, args]);
  const receipt = receipts.get(commandId);
  if (receipt) return receipt.fingerprint === fingerprint ? receipt.data : undefined;
  const [input] = args;
  if (atlasWrites.includes(channel)) {
    const data = mobileAtlas(channel, input);
    if (!data) return;
    receipts.set(commandId, { fingerprint, data });
    push(atlas.changed, {});
    if (input.url === "https://example.org/lost-atlas-receipt") socket.terminate();
    return data;
  }
  if (goalChange) {
    const run = runs.get(input), current = goals.get(input), change = args[1];
    if (!current || run?.providerId !== "codex" || run.isArchived || change?.expectedRevision !== current.revision) return;
    const keys = Object.keys(change).sort().join(",");
    if (change.action === "edit" && current.status !== "complete" && keys === "action,expectedRevision,objective" &&
        change.objective?.trim() && Array.from(change.objective).length <= 2048) {
      updateGoal(input, { ...current, objective: change.objective, objectiveTruncated: false });
    } else if (keys !== "action,expectedRevision") return;
    else if (change.action === "pause" && current.status === "active") updateGoal(input, { ...current, status: "paused" });
    else if (change.action === "resume" && current.status === "paused") updateGoal(input, { ...current, status: "active" });
    else if (change.action === "clear") updateGoal(input, null);
    else return;
    const data = { applied: true };
    receipts.set(commandId, { fingerprint, data });
    if (change.action === "pause" && run.title === "Lose goal receipt") socket.terminate();
    return data;
  }
  if (channel === channels.handoffInPlace) {
    const run = runs.get(input.runId);
    if (!run || run.providerId !== input.sourceProviderId || run.spaceId !== input.sourceSpaceId ||
        run.isArchived || run.status === "running" || input.sourceProviderId === input.targetProviderId ||
        !spaces.some(s => s.id === input.targetSpaceId && s.providerId === input.targetProviderId)) return;
    for (const row of histories.get(run.id) ?? []) {
      if (row.metadata?.turnId && !row.metadata.handoff) {
        row.metadata.handoff = { priorSession: true, handoffProviderId: run.providerId };
        row.metadata.model = run.model;
      }
    }
    goals.delete(run.id);
    run.previousProviderIds = [...new Set([...(run.previousProviderIds ?? []), run.providerId])];
    Object.assign(run, { providerId: input.targetProviderId, spaceId: input.targetSpaceId, model: "sample", configSnapshot: {} });
    const data = { ...run };
    receipts.set(commandId, { fingerprint, data });
    push(channels.updated, { runId: run.id });
    if (run.title === "Lose handoff receipt" && run.providerId === "claude_code") socket.terminate();
    return data;
  }
  if (workspaceChange) {
    const workspace = workspaces.get(input);
    const change = args[1];
    if (!workspace || workspace.isReplica || workspace.isArchived || !change) return;
    const keys = Object.keys(change).sort().join(",");
    const current = branches.get(input);
    switch (change.action) {
      case "setPinned":
        if (keys !== "action,pinned" || typeof change.pinned !== "boolean") return;
        workspace.pinnedAt = change.pinned ? new Date() : null;
        break;
      case "renameBranch":
        if (keys !== "action,branch,expectedBranch" || !current || current === "HEAD" ||
            current !== change.expectedBranch || current === project.defaultBranch || current === workspace.baseBranch ||
            !change.branch?.trim() || change.branch.startsWith("-") || change.branch.length > 240 ||
            [...branches.values()].includes(change.branch)) return;
        branches.set(input, change.branch);
        break;
      case "newWorktree": {
        if (keys !== "action") return;
        const id = "worktree-" + (++sequence);
        workspaces.set(id, { id, name: id, projectId: project.id, baseBranch: "main", rootPath: "/test/" + id,
          metadata: { worktree: { enabled: true } }, updatedAt: new Date() });
        branches.set(id, id);
        break;
      }
      case "archive":
      case "delete":
        if (keys !== "action" || [...runs.values()].some(run => run.workspaceId === input &&
            ["queued", "running"].includes(run.status))) return;
        if (change.action === "archive") workspace.isArchived = true;
        else workspaces.delete(input);
        branches.delete(input);
        break;
      default: return;
    }
    const data = { workspaceId: input, action: change.action };
    receipts.set(commandId, { fingerprint, data });
    push(CHANNELS.workspace.changed, { workspaceId: input });
    if (change.action === "newWorktree" && current === "fixture/drop-reply") socket.terminate();
    return data;
  }
  if (channel === channels.fork) {
    const parent = runs.get(input.sourceRunId);
    if (!parent || parent.isReplica || parent.isArchived || ["running", "queued"].includes(parent.status) ||
        input.accountId !== parent.accountId || input.expectedTarget?.providerId !== parent.providerId ||
        input.expectedTarget?.spaceId !== parent.spaceId ||
        Object.keys(input).some(k => !["sourceRunId", "accountId", "expectedTarget", "lastTurnId", "lastMessageArtifactId"].includes(k))) return;
    const history = histories.get(parent.id) ?? [];
    let end = history.length - 1;
    if ("lastTurnId" in input) {
      if (parent.providerId !== "codex" || !input.lastTurnId) return;
      end = history.findIndex(row => nativeTurn(row) === input.lastTurnId);
    }
    if ("lastMessageArtifactId" in input) {
      if (parent.providerId !== "claude_code") return;
      end = history.findIndex(row => row.id === input.lastMessageArtifactId && row.metadata?.providerMessageId);
    }
    if (end < 0) return;
    const runId = "fork-" + commandId;
    runs.set(runId, { ...parent, id: runId, status: "succeeded", pinnedAt: null, title: "Fork of " + parent.title,
      createdAt: new Date(), updatedAt: new Date() });
    for (const row of history.slice(0, end + 1)) {
      if (row.kind === "user-prompt") append(runId, row.kind, row.content, { forkHistory: true, source: "user" });
      else if (row.kind === "report" && row.metadata?.messagePhase === "final_answer") {
        append(runId, row.kind, row.content, { forkHistory: true, source: row.metadata.source, messagePhase: "final_answer",
          forkTurnId: nativeTurn(row), providerMessageId: row.metadata.providerMessageId });
      }
    }
    const data = { sourceRunId: parent.id, runId };
    receipts.set(commandId, { fingerprint, data });
    return data;
  }
  if ([channels.setPinned, channels.rename, channels.archive, channels.moveToCollection, channels.delete].includes(channel)) {
    const run = runs.get(channel === channels.archive || channel === channels.delete ? input : input.runId);
    if (!run || run.isArchived || run.isReplica) return;
    if (channel === channels.moveToCollection) {
      if (Object.keys(input).length !== 3 || input.accountId !== run.accountId || run.mode === "developer" ||
          !["plan", null].includes(input.collectionId)) return;
      run.collectionId = input.collectionId;
    } else if (channel === channels.setPinned) {
      if (input.accountId !== run.accountId || typeof input.pinned !== "boolean") return;
      run.pinnedAt = input.pinned ? new Date() : null;
    } else if (channel === channels.rename) {
      if (!input.title?.trim() || input.title.length > 240 || input.title !== input.title.trim()) return;
      run.title = input.title;
    } else {
      if (["queued", "running"].includes(run.status)) return;
      if (channel === channels.delete) {
        runs.delete(run.id);
        histories.delete(run.id);
        goals.delete(run.id);
        plans.delete(run.id);
        receipts.set(commandId, { fingerprint, data: deleted });
        push(channels.updated, { runId: run.id });
        if (run.title === "Lose delete receipt") socket.terminate();
        return deleted;
      }
      run.isArchived = true;
      run.pinnedAt = null;
    }
    const data = { ...run };
    receipts.set(commandId, { fingerprint, data });
    push(channels.updated, { runId: run.id });
    if (channel === channels.rename && input.title === "Lose rename receipt") socket.terminate();
    return data;
  }
  if (channel === channels.updateConversationSettings) {
    const run = runs.get(input);
    const [, settings, expected] = args;
    if (!run || run.providerId !== expected?.providerId || run.spaceId !== expected?.spaceId ||
        typeof settings?.model !== "string" || !settings.config) return;
    run.configSnapshot = { conversationSettings: settings };
    receipts.set(commandId, { fingerprint, data: settings });
    push(channels.updated, { runId: run.id });
    return settings;
  }
  if (channel === channels.inputStatus) {
    if (input.accountId !== "test" || !input.clientUserMessageId) return;
    return { accepted: histories.get(input.runId)?.some(row => row.metadata?.clientUserMessageId === input.clientUserMessageId) ?? false };
  }
  if (channel === channels.decidePlan) {
    const list = plans.get(input.runId);
    const plan = list?.find(p => p.id === input.toolCallId);
    if (input.accountId !== "test" || !plan || !["apply", "dismiss"].includes(input.decision)) return;
    if (!input.checkOnly) {
      if (plan !== list.at(-1) || plan.metadata.planStatus !== "pending") return;
      plan.metadata.planStatus = input.decision === "apply" ? "applied" : "dismissed";
      push(channels.eventPersisted, { runId: input.runId });
    }
    const data = { status: plan.metadata.planStatus };
    receipts.set(commandId, { fingerprint, data });
    return data;
  }
  if (channel === channels.toolApprovalResponse) {
    const pending = approvals.get(input.requestId);
    if (!pending || pending.approvalToken !== input.approvalToken || pending.expiresAt <= Date.now() ||
        typeof input.approved !== "boolean") return;
    if (pending.kind === "elicitation") {
      if (input.approved) {
        if (typeof input.answer !== "string" ||
            !validateElicitationContent(pending.requestedSchema, JSON.parse(input.answer)).ok) return;
      } else if (input.answer !== undefined && input.answer !== "cancel") return;
    } else if (input.answer !== undefined && (!input.approved || input.answer !== "acceptForSession")) return;
    receipts.set(commandId, { fingerprint, data: null });
    approvals.delete(pending.requestId);
    push(channels.toolApprovalResolved, { requestId: pending.requestId, approvalToken: pending.approvalToken });
    append(pending.runId, "report", pending.kind === "elicitation"
      ? (input.approved ? "Form accepted." : "Form closed.")
      : (input.approved ? "Simulated edit approved." : "Simulated edit denied."));
    finish(runs.get(pending.runId), "succeeded");
    return null;
  }
  if (channel === channels.abort) {
    const run = runs.get(input);
    if (run?.status !== "running") return;
    for (const item of approvals.values()) {
      if (item.runId !== run.id) continue;
      approvals.delete(item.requestId);
      push(channels.toolApprovalResolved, { requestId: item.requestId, approvalToken: item.approvalToken });
    }
    finish(run, "canceled");
    receipts.set(commandId, { fingerprint, data: null });
    return null;
  }
  if (input.accountId !== "test") return;
  let run;
  const prompt = channel === channels.execute ? input.goal : input.message;
  const files = input.attachments ?? [];
  if (!Array.isArray(files) || files.length > 5 || files.some(file =>
    !file.name || !file.mimeType || !["image", "document"].includes(file.type) ||
    !file.data || Buffer.from(file.data, "base64").toString("base64") !== file.data ||
    Buffer.from(file.data, "base64").length > 2097152 ||
    Object.keys(file).some(k => !["name", "type", "data", "mimeType"].includes(k)))) return;
  if (files.reduce((n, file) => n + file.data.length, 0) > 2800000) return;
  if (typeof prompt !== "string" || (!prompt.trim() && !files.length) || prompt === "/refuse") return;
  if (channel === channels.execute) {
    if (!spaces.some(s => s.id === input.spaceId && s.providerId === input.providerId) ||
        !["chat", "work", "developer"].includes(input.mode) ||
        (input.mode === "developer" ? !workspaces.get(input.workspaceId)?.rootPath || workspaces.get(input.workspaceId)?.isArchived || input.collectionId : input.workspaceId) ||
        (input.collectionId && input.collectionId !== "plan")) return;
    const { attachments, ...target } = input;
    run = { ...chat, ...target, id: "run-" + commandId, title: prompt.slice(0, 60) || files[0].name, pinnedAt: null };
    runs.set(run.id, run);
  } else if (channel === channels.steer) {
    run = runs.get(input.runId);
    if (!run || run.status !== "running" || !input.clientUserMessageId || input.conversationSettings ||
        input.expectedTarget?.providerId !== run.providerId || input.expectedTarget?.spaceId !== run.spaceId) return;
    append(run.id, "user-prompt", prompt, { delivery: "steer", skills: input.contextSkills, clientUserMessageId: input.clientUserMessageId,
      attachments: files.map(({ name, type, mimeType }) => ({ name, type, mimeType })) });
    const data = { runId: run.id, turnId: "fixture" };
    receipts.set(commandId, { fingerprint, data });
    push(channels.eventPersisted, { runId: run.id });
    return data;
  } else if (channel === channels.continue) {
    run = runs.get(input.runId);
    if (!run || run.status === "running" || input.expectedTarget?.providerId !== run.providerId ||
        input.expectedTarget?.spaceId !== run.spaceId) return;
  } else return;
  const data = { runId: run.id };
  receipts.set(commandId, { fingerprint, data });
  if (channel === channels.execute && input.conversationSettings) run.configSnapshot = { conversationSettings: input.conversationSettings };
  const current = goals.get(run.id);
  if (run.providerId === "codex" && run.mode !== "chat" && input.conversationSettings?.config?.goalMode === true &&
      prompt.trim() && (!current || current.status === "complete")) {
    const text = Array.from(prompt.trim());
    updateGoal(run.id, { objective: text.slice(0, 2048).join(""), objectiveTruncated: text.length > 2048, status: "active" });
  }
  reply(run, prompt, commandId, files, input.clientUserMessageId, input.contextSkills);
  if (prompt === "/disconnect") socket.terminate();
  return data;
}

ws.on("connection", socket => socket.on("message", bytes => {
  try {
    const message = decodeWsMessage(bytes.toString());
    if (message.kind !== "invoke") return socket.close(1003);
    const data = [...atlasWrites, CHANNELS.providers.changeMobileGoal, CHANNELS.workspace.mobileManage, channels.execute, channels.continue, channels.abort, channels.toolApprovalResponse, channels.decidePlan,
      channels.updateConversationSettings, channels.steer, channels.inputStatus, channels.fork, channels.handoffInPlace,
      channels.setPinned, channels.rename, channels.archive, channels.moveToCollection, channels.delete].includes(message.channel)
      ? command(socket, message) : read(message);
    const result = data !== undefined ? { success: true, data: data === deleted ? undefined : data } : { success: false, error: "Unexpected request" };
    if (socket.readyState === 1) socket.send(encodeWsMessage({ kind: "response", id: message.id, result }));
  } catch {
    socket.close(1003);
  }
}));
server.listen(18789, "127.0.0.1", () => console.log("Android test backend listening on loopback port 18789"));
