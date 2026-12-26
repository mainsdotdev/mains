import { link } from "@mains/contracts/playbooks";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import DatabaseClient from "./db/client";
import { databaseOwnershipPath } from "./db/database-ownership";
import { configureIpcMainAdapter } from "./ipc-kit/ipc-main";
import { invokeHandler, registeredChannels } from "./ipc-kit/handler-registry";
import { installTestBackendRuntime } from "../test/backend-runtime";
import { startBackendServer, type BackendServer, type ServeOptions } from "./serve";
import { withWorkspaceIntake } from "./modules/workspace/workspace-intake-lifecycle";
import { recordKey, transitionRecord } from "./runtime/record-lifecycle";
import { atlasService } from "./modules/atlas";
import { atlasBookmarks } from "./modules/atlas/atlas.bookmarks";
import { terminalService } from "./modules/terminal";
import * as providers from "./modules/providers";
import { readUsagePrices } from "./modules/stats/stats.pricing";
import { once } from "node:events";
import { execFileSync } from "node:child_process";
import WebSocket from "ws";
import { buildSubprotocols } from "@mains/contracts/ws-protocol";
import { CHANNELS } from "@mains/contracts/channels";
import type { PendingApproval, ReadRunHistoryPayload, RunHistoryPage } from "@mains/contracts/runs";
import { MOBILE_MATE_INFO_CAPABILITY, MOBILE_MATE_PINNING_CAPABILITY, MOBILE_MATE_RUNTIME_SETTINGS_CAPABILITY, MOBILE_MATE_TEAM_CREATION_CAPABILITY, type AssistantSkill, type MobileMateChange, type MobileMateDirectory, type MobileMateRoutines } from "@mains/contracts/assistants";
import { getDb } from "./db/client";
import { providers as providerTable, toolCalls } from "./db/schema";
import { eq } from "drizzle-orm";
import { createRun, createRunArtifact, createSpace, createToolCall, createWorkspace } from "../test/factories";
import * as providerAdapters from "./modules/providers/adapters";
import { createFakeDriver } from "./modules/providers/adapters/fake.driver";
import { createWorkRunAdapter } from "./modules/providers/adapters/work-run-core";
import { insertRunInputArtifact } from "./modules/runs/run-input-artifact";

async function socketInvoke(socket: WebSocket, id: number, channel: string, args: unknown[], commandId?: string) {
  const response = new Promise<unknown>((resolve, reject) => {
    const onMessage = (data: WebSocket.RawData) => {
      const reply = JSON.parse(data.toString());
      if (reply.kind !== "response" || reply.id !== id) return;
      socket.off("message", onMessage);
      resolve(reply.result);
    };
    socket.on("message", onMessage);
    socket.send(JSON.stringify({ kind: "invoke", id, channel, args, commandId }), error => { if (error) reject(error); });
  });
  return response;
}

let directory: string, restoreRuntime: () => void, restoreIpc: () => void;
let server: BackendServer | undefined, retry: (() => Promise<void>) | undefined;
const start = (options: ServeOptions = {}) => startBackendServer({ host: "127.0.0.1", port: 0, token: "host-lifecycle-test", webRoot: null, ...options });
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}
beforeEach(() => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), "mains-host-lifecycle-"));
  restoreRuntime = installTestBackendRuntime({ getPath: () => directory });
  restoreIpc = configureIpcMainAdapter(null);
});
afterEach(async () => {
  await retry?.(); retry = undefined;
  await server?.close(); server = undefined;
  await DatabaseClient.reset(); restoreIpc(); restoreRuntime(); fs.rmSync(directory, { recursive: true, force: true });
});

async function pairPhone(host: BackendServer) {
  const endpoint = `http://127.0.0.1:${host.port}`;
  const { code } = await host.createPairingCode([endpoint]);
  const pairing = await fetch(`${endpoint}/pair`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ code, deviceName: "QA iPhone", platform: "ios" }),
  });
  expect(pairing.status).toBe(200);
  const { deviceToken } = await pairing.json() as { deviceToken: string };
  return () => new WebSocket(`ws://127.0.0.1:${host.port}`, buildSubprotocols(deviceToken));
}

describe("backend host acquisition and shutdown", () => {
  it("sends only changed rows to a paired phone and a complete window after reconnect", async () => {
    server = await start();
    const openDevice = await pairPhone(server);
    const db = getDb(), runId = createRun(db, { providerId: "codex" }).id;
    const artifact = createRunArtifact(db, { runId, kind: "report", content: "unchanged", blobData: Buffer.from("pixels") });
    const call = createToolCall(db, { runId, status: "running" });
    let socket = openDevice(), id = 0;
    const read = async (request: Partial<ReadRunHistoryPayload>) => {
      const result = await socketInvoke(socket, ++id, CHANNELS.runs.getHistory, [{ runId, conversationWindow: true, ...request }]);
      expect(result).toMatchObject({ success: true });
      return (result as { data: RunHistoryPage }).data;
    };
    try {
      await once(socket, "open");
      const legacy = await read({});
      expect(legacy).not.toHaveProperty("historySync");
      const initial = await read({ historySync: { version: 1 } });
      expect(initial).toMatchObject({ ...legacy, artifacts: [{ id: artifact.id, blobData: null }] });
      const refresh = { direction: "refresh", cursor: initial.start! } as const;
      db.update(toolCalls).set({ status: "done" }).where(eq(toolCalls.id, call.id)).run();
      const delta = await read({ ...refresh, historySync: { version: 1, base: initial.historySync!.token } });
      expect(delta).toMatchObject({
        artifacts: [], turns: [], toolCalls: [{ id: call.id, status: "done" }],
        historySync: { base: initial.historySync!.token, order: { artifacts: [artifact.id], toolCalls: [call.id], turns: [] } },
      });
      socket.close();
      await once(socket, "close");
      socket = openDevice();
      await once(socket, "open");
      const resumed = await read({ ...refresh, historySync: { version: 1, base: delta.historySync!.token } });
      expect(resumed.historySync).not.toHaveProperty("base");
      expect(resumed).toMatchObject({ artifacts: [{ id: artifact.id, blobData: null }], toolCalls: [{ status: "done" }] });
    } finally { socket.close(); }
  });

  it("serves playbooks to the owner, keeps them off phone channels and unregisters them on shutdown", async () => {
    server = await start();
    const owner = new WebSocket(`ws://127.0.0.1:${server.port}`, buildSubprotocols("host-lifecycle-test"));
    try {
      await once(owner, "open");
      const { playbooks } = CHANNELS;
      const draft = { title: "Weekly notes", steps: [
        { kind: "entry", id: "hook", x: 0, y: -150, webhook: true, links: link(null) },
        { kind: "prompt", id: "a", links: link("task"), x: 0, y: 0, text: "Review this draft" },
        { kind: "mate", id: "task", links: link("b"), x: 160, y: 0, assistantId: null, workspaceId: null, instructions: "" },
        { kind: "approval", id: "b", links: link("c"), x: 0, y: 150, question: "Continue?" },
        { kind: "output", id: "c", links: link(null), x: 0, y: 300, destination: "notification", title: "Report" },
      ] };
      const created = await socketInvoke(owner, 1, playbooks.create, [draft]) as { data: { id: string; revision: number } };
      expect(created).toMatchObject({ success: true, data: { title: draft.title } });
      const { id, revision } = created.data;
      expect(await socketInvoke(owner, 5, playbooks.runNow, [{ id, revision, entryId: "a", requestId: "prompt" }]))
        .toMatchObject({ success: false, error: expect.stringContaining("Entry, Run, Mate, or Parallel card at the start of the flow") });
      const run = await socketInvoke(owner, 2, playbooks.runNow, [{ id, revision, requestId: "preview",
        test: { stepId: "b", input: "Review this draft" } }]) as { data: { id: string } };
      expect(run).toMatchObject({ success: true });
      await vi.waitFor(async () => {
        expect(await invokeHandler(playbooks.getRun, [run.data.id])).toMatchObject({ success: true, data: { status: "waiting" } });
      });
      const target = { playbookId: id, entryId: "hook" };
      expect(await socketInvoke(owner, 4, playbooks.webhookSettings, [target])).toMatchObject({ success: true, data: { webhook: null } });
      const phone = (await pairPhone(server))();
      try {
        await once(phone, "open");
        expect(await socketInvoke(phone, 1, playbooks.getAll, [])).toMatchObject({ success: false });
        expect(await socketInvoke(phone, 2, playbooks.cancel, [run.data.id], "cancel")).toMatchObject({ success: false });
        expect(await socketInvoke(phone, 3, playbooks.webhookSettings, [target])).toMatchObject({ success: false });
      } finally { phone.close(); }
      expect(await socketInvoke(owner, 3, playbooks.getAll, [])).toMatchObject({
        success: true, data: [{ id, latest: { id: run.data.id, status: "waiting" } }],
      });
    } finally { owner.close(); }
    await server.close();
    expect(registeredChannels()).not.toContain(CHANNELS.playbooks.getAll);
    expect(registeredChannels()).not.toContain(CHANNELS.playbooks.webhookSettings);
  });

  it("dispatches a Playbook through the Mate worker and advances on its tool report", async () => {
    server = await start();
    const { assistantWork, assistantsService } = await import("./modules/assistants");
    const { playbooksService } = await import("./modules/playbooks");
    const models = vi.spyOn(providers.providersService, "getModels").mockResolvedValue([
      { id: "test-model", displayName: "Test model", supportedEffortLevels: ["high"] },
    ]);
    const { driver, calls } = createFakeDriver();
    const worker = deferred();
    const execute = driver.executePrompt;
    const sent = vi.fn<typeof execute>(async (...args) => {
      await worker.promise;
      return execute(...args);
    });
    driver.executePrompt = sent;
    const adapter = vi.spyOn(providerAdapters, "createWorkAdapter").mockReturnValue(createWorkRunAdapter(driver));
    try {
      const db = getDb();
      db.update(providerTable).set({ isEnabled: true }).where(eq(providerTable.id, "codex")).run();
      const space = createSpace(db, { id: "playbook-space", providerId: "codex", mode: "work" });
      const mate = await assistantsService.create({ accountId: "default", name: "Editor", instructions: "Edit notes",
        spaceId: space.id, model: "test-model", effort: "high" });
      const { id, revision } = playbooksService.create({ title: "Editorial review", steps: [
        { kind: "prompt", id: "tone", links: link("edit"), x: -400, y: 160, text: "Use a friendly tone" },
        { kind: "prompt", id: "length", links: link("edit"), x: -400, y: 0, text: "Keep it short" },
        { kind: "mate", id: "edit", links: link("send"), x: 0, y: 0, assistantId: mate.id, workspaceId: null, instructions: "Review my draft" },
        { kind: "output", id: "send", links: link(null), x: 0, y: 160, destination: "notification", title: "Reviewed" },
      ] });
      const run = playbooksService.runNow({ id, revision, requestId: "manual" });
      await vi.waitFor(() => expect(sent).toHaveBeenCalledTimes(1), { timeout: 4000 });
      const task = playbooksService.getRun(run.id)!.attempts[0];
      expect(task).toMatchObject({ status: "running", assignmentId: expect.any(String), workerRunId: expect.any(String) });
      expect(calls.createSession).toMatchObject([{
        runId: task.workerRunId, mode: "work", goal: expect.stringContaining("Review my draft\n\nUse a friendly tone\n\nKeep it short"),
        configSnapshot: { assistantId: mate.id },
      }]);
      await assistantWork.tool(task.workerRunId!, "ReportAssistantTask", {
        assignmentId: task.assignmentId, status: "completed", result: "Reviewed notes", evidence: ["Draft checked"],
      });
      worker.resolve();
      await vi.waitFor(() => expect(playbooksService.getRun(run.id)).toMatchObject({
        status: "completed", attempts: [
          { stepId: "edit", result: "Reviewed notes", evidence: ["Draft checked"] },
          { stepId: "send", result: "Reviewed notes" },
        ],
      }));
    } finally {
      worker.resolve();
      adapter.mockRestore();
      models.mockRestore();
    }
  }, 10_000);

  it("serves the first Mate flows to an actual paired device with command receipts", async () => {
    server = await start();
    const openDevice = await pairPhone(server);
    let socket = openDevice();
    let id = 0;
    const invoke = (channel: string, args: unknown[], commandId?: string) => socketInvoke(socket, ++id, channel, args, commandId);
    const models = vi.spyOn(providers.providersService, "getModels").mockResolvedValue([{ id: "test-model", displayName: "Test model", supportedEffortLevels: ["high"] }]);
    const skills = vi.spyOn(providers.providersService, "getSkills").mockResolvedValue([
      { name: "staging-from-plugin", path: path.join(directory, "plugin", "SKILL.md"), scope: "plugin" },
    ]);
    const driver = createFakeDriver();
    const workerReleased = deferred();
    const createSession = driver.driver.createSession;
    const executePrompt = driver.driver.executePrompt;
    const workerSessions = new Set<unknown>();
    driver.driver.createSession = async request => {
      const session = await createSession(request);
      if (request.configSnapshot?.assistantId && request.mode === "developer") workerSessions.add(session.session);
      return session;
    };
    driver.driver.executePrompt = async (session, prompt, event, signal) => {
      if (workerSessions.has(session)) await workerReleased.promise;
      return executePrompt(session, prompt, event, signal);
    };
    driver.enable("resumeSession");
    const resume = driver.driver.resumeSession!;
    driver.driver.resumeSession = async request => {
      const session = await resume(request);
      if (request.clientUserMessageId) {
        await insertRunInputArtifact(request.runId, {
          type: "artifact", kind: "user-prompt", content: request.message, metadata: { clientUserMessageId: request.clientUserMessageId },
        });
        await request.onInputAccepted?.(request.clientUserMessageId);
      }
      return session;
    };
    const skillDraft = {
      name: "release-checklist", title: "Release checklist", description: "Use during release review.",
      markdown: "Check the staging build and summarize the results.",
    };
    const generateText = vi.fn<NonNullable<typeof driver.driver.generateText>>(async (_prompt, options) => options?.system?.includes("chat titles") ? "Say hello" : JSON.stringify(
      options?.system?.includes("Generate a draft for the editor.")
        ? skillDraft : { description: "Build checks", instructions: "Summarize the sample." },
    ));
    driver.driver.generateText = generateText;
    const adapter = vi.spyOn(providerAdapters, "createWorkAdapter").mockReturnValue(createWorkRunAdapter(driver.driver));
    try {
      await once(socket, "open");
      const db = getDb();
      const accountId = "default";
      db.update(providerTable).set({ isEnabled: true }).where(eq(providerTable.id, "codex")).run();
      const space = createSpace(db, { id: "mate-test-code", accountId, providerId: "codex", mode: "developer" });
      const repo = path.join(directory, "mate-code");
      execFileSync("git", ["init", "--quiet", repo]);
      const workspace = createWorkspace(db, { id: "mate-test-repo", accountId, rootPath: repo });
      expect(await invoke(CHANNELS.backend.describe, [])).toMatchObject({
        success: true, data: { capabilities: expect.arrayContaining(["assistants", MOBILE_MATE_TEAM_CREATION_CAPABILITY, MOBILE_MATE_PINNING_CAPABILITY]) },
      });
      expect(await invoke(CHANNELS.assistants.overview, [accountId])).toMatchObject({ success: false });
      expect(await invoke(CHANNELS.assistants.mobileDirectory, ["foreign"])).toMatchObject({ success: false });

      const teamInput = { accountId, name: "Mobile team" };
      expect(await invoke(CHANNELS.assistants.createTeam, [teamInput])).toMatchObject({ success: false, error: expect.stringContaining("commandId") });
      expect(await invoke(CHANNELS.assistants.createTeam, [{ ...teamInput, accountId: "foreign" }], "foreign-team"))
        .toMatchObject({ success: false, error: expect.stringContaining("Account is unavailable") });
      const createdTeam = await invoke(CHANNELS.assistants.createTeam, [teamInput], "create-team") as { data: { id: string; name: string } };
      expect(createdTeam).toEqual({ success: true, data: { id: expect.any(String), name: teamInput.name } });

      const input = { accountId, name: "Release", teamId: createdTeam.data.id, spaceId: space.id, model: "test-model", effort: "high", profileSetup: true };
      expect(await invoke(CHANNELS.assistants.create, [input])).toMatchObject({ success: false, error: expect.stringContaining("commandId") });
      const created = await invoke(CHANNELS.assistants.create, [input], "create-mate") as { success: boolean; data: { id: string } };
      expect(created).toMatchObject({ success: true, data: { id: expect.any(String) } });
      const disconnected = once(socket, "close");
      socket.close();
      await disconnected;
      socket = openDevice();
      await once(socket, "open");
      expect(await invoke(CHANNELS.assistants.createTeam, [teamInput], "create-team")).toEqual(createdTeam);
      expect(await invoke(CHANNELS.assistants.create, [input], "create-mate")).toEqual(created);
      const mateId = created.data.id;
      const mateDirectory = await invoke(CHANNELS.assistants.mobileDirectory, [accountId]) as { data: MobileMateDirectory };
      expect(mateDirectory).toMatchObject({
        success: true, data: { teams: [createdTeam.data], mates: [{ id: mateId, teamId: createdTeam.data.id, needsSetup: true, welcome: null }] },
      });
      expect(mateDirectory.data.mates[0]).not.toHaveProperty("details");
      expect(await invoke(CHANNELS.assistants.setupProfile, [accountId, mateId, { action: "answer", step: 0, answer: "Release help" }], "answer-setup"))
        .toMatchObject({ success: true });
      const profile = { description: "Build checks", instructions: "Summarize the sample." };
      await vi.waitFor(async () => expect(await invoke(CHANNELS.assistants.mobileDirectory, [accountId, mateId])).toMatchObject({
        success: true, data: { mates: [{
          details: { spaceName: space.name, effort: "high", instructions: "" },
          welcome: { question: { profileSetup: { draft: profile } } },
        }] },
      }));
      expect(await invoke(CHANNELS.assistants.setupProfile, [accountId, mateId, { action: "save", profile }], "save-setup")).toMatchObject({ success: true });

      const saved = await invoke(CHANNELS.assistants.mobileDirectory, [accountId, mateId]) as { data: MobileMateDirectory };
      expect(saved).toMatchObject({ success: true, data: { mates: [{
        id: mateId, description: profile.description, needsSetup: false,
        details: { spaceName: space.name, effort: "high", instructions: profile.instructions },
      }] } });
      expect(saved.data.mates[0].details?.runtime).toEqual({
        skills: [], permissionMode: "workspace-write", providerApprovalMode: "on-request",
      });
      const welcomeRunId = saved.data.mates[0].welcome!.runId;
      const sent = await invoke(CHANNELS.assistants.send, [{
        accountId, assistantId: mateId, message: "Say hello", requestId: `welcome-${mateId}`, runId: welcomeRunId,
      }], "new-mate-chat") as { data: { runId: string } };
      expect(sent).toMatchObject({ success: true, data: { runId: expect.any(String) } });
      expect(await invoke(CHANNELS.assistants.conversations, [accountId, mateId])).toMatchObject({
        success: true, data: expect.arrayContaining([expect.objectContaining({ id: welcomeRunId, title: "Say hello" })]),
      });

      const token = `@assistant-${mateId}`;
      const codeRun = await invoke(CHANNELS.runs.execute, [{ accountId, providerId: "codex", mode: "developer", spaceId: space.id,
        workspaceId: workspace.id, goal: `${token} Check the sample`, clientPromptId: "mate-call",
        initialContext: [{ kind: "note", metadata: { source: "assistant_mention", token, assistantId: mateId, requestId: "selection" } }],
      }], "start-code") as { data: { runId: string } };
      const runId = codeRun.data.runId;
      const { assistantsService, assistantWork } = await import("./modules/assistants");
      const task = await vi.waitFor(() => {
        const value = assistantsService.overview(accountId).assignments.find(item => item.fromRunId === runId);
        expect(value?.status).toBe("running");
        return value!;
      });
      expect(await invoke(CHANNELS.runs.getHistory, [{ runId, direction: "latest", profile: "mobile", conversationWindow: true }])).toMatchObject({
        success: true, data: { artifacts: expect.arrayContaining([
          expect.objectContaining({ metadata: expect.objectContaining({ source: "assistant_assignment", assignmentId: task.id }) }),
        ]) },
      });
      expect(await invoke(CHANNELS.assistants.mobileAssignment, [accountId, sent.data.runId, task.id])).toMatchObject({ success: false });
      const queued = await assistantWork.assign({ accountId, toAssistantId: mateId, taskKey: "queued-work", title: "Next release", prompt: "Review the next release" });
      const teamWorkArgs = [accountId, createdTeam.data.id];
      const question = assistantWork.tool(task.workerRunId!, "AskAssistantQuestion", { question: "Which release should I review?" });
      const request = await vi.waitFor(async () => {
        const { data } = await invoke(CHANNELS.runs.listPendingApprovals, [task.workerRunId]) as { data: PendingApproval[] };
        expect(data).toHaveLength(1);
        return data[0];
      });
      const waiting = await invokeHandler(CHANNELS.assistants.teamWork, teamWorkArgs);
      expect(waiting).toMatchObject({ success: true, data: { items: expect.arrayContaining([
        expect.objectContaining({ id: task.id, status: "needs_you", pendingKinds: ["ask_user"], runId: task.workerRunId }),
        expect.objectContaining({ id: queued.id, status: "queued", runId: null }),
      ]) } });
      expect(JSON.stringify(waiting)).not.toContain(request.approvalToken);
      expect(JSON.stringify(waiting)).not.toContain(request.question);
      expect(JSON.stringify(waiting)).not.toContain(`"id":"${task.workerRunId}"`);
      expect(await invoke(CHANNELS.assistants.teamWork, teamWorkArgs)).toMatchObject({ success: false });
      expect(await invoke(CHANNELS.runs.toolApprovalResponse, [{ requestId: request.requestId, approvalToken: request.approvalToken,
        approved: true, answer: "November release" }], "answer-team-work-question")).toMatchObject({ success: true });
      await expect(question).resolves.toMatchObject({ status: "answered", answer: "November release" });
      expect(await invokeHandler(CHANNELS.assistants.teamWork, teamWorkArgs)).toMatchObject({ success: true, data: {
        items: expect.arrayContaining([expect.objectContaining({ id: task.id, status: "running", pendingKinds: [] })]),
      } });
      await assistantWork.cancel(accountId, queued.id);
      await assistantWork.report(task.workerRunId!, { assignmentId: task.id, status: "completed", result: "Sample checked", evidence: ["Checked the fixture repository"] });
      expect(await invokeHandler(CHANNELS.assistants.teamWork, teamWorkArgs)).toMatchObject({ success: true, data: {
        items: expect.arrayContaining([expect.objectContaining({ id: task.id, status: "completed" })]),
      } });
      expect(await invoke(CHANNELS.assistants.mobileAssignment, [accountId, runId, task.id])).toMatchObject({
        success: true, data: { workerRunId: task.workerRunId, result: "Sample checked", status: "completed" },
      });
      await vi.waitFor(() => expect(driver.calls.resumeSession.some(request => request.runId === runId && request.message.includes("Sample checked"))).toBe(true));

      expect(await invoke(CHANNELS.backend.describe, [])).toMatchObject({
        data: { capabilities: expect.arrayContaining([MOBILE_MATE_INFO_CAPABILITY, MOBILE_MATE_RUNTIME_SETTINGS_CAPABILITY]) },
      });
      expect(await invoke(CHANNELS.pulse.getAll, [])).toMatchObject({ success: false });
      const team = assistantsService.createTeam({ accountId, name: "Release team" });
      expect(await invokeHandler(CHANNELS.assistants.teamWork, [accountId, team.id])).toMatchObject({ success: true, data: { items: [] } });
      const reviewer = await assistantsService.create({ ...input, ...profile, name: "Reviewer", teamId: team.id, profileSetup: false });
      const teammate = await assistantsService.create({ ...input, ...profile, name: "Teammate", teamId: team.id, profileSetup: false });
      const manage = (id: string, change: MobileMateChange, key: string) =>
        invoke(CHANNELS.assistants.mobileManage, [accountId, id, change, key], key);
      const accepted = { success: true, data: { accepted: true } };
      const pin = { accountId, id: reviewer.id, pinned: true };
      expect(await invoke(CHANNELS.assistants.setPinned, [pin], "direct-pin")).toMatchObject({ success: false });
      expect(await invokeHandler(CHANNELS.assistants.setPinned, [{ ...pin, accountId: "foreign" }])).toMatchObject({ success: false });
      expect(await invokeHandler(CHANNELS.assistants.setPinned, [pin])).toMatchObject({ success: true });
      const pinnedOnDesktop = await invoke(CHANNELS.assistants.mobileDirectory, [accountId, reviewer.id]);
      expect(pinnedOnDesktop).toMatchObject({ success: true, data: { mates: [{ id: reviewer.id, pinnedAt: { $date: expect.any(String) } }] } });
      expect(await manage(reviewer.id, { action: "setPinned", pinned: false }, "remove-pin")).toEqual(accepted);
      expect(await invokeHandler(CHANNELS.assistants.overview, [accountId])).toMatchObject({ success: true, data: {
        assistants: expect.arrayContaining([expect.objectContaining({ id: reviewer.id, pinnedAt: null })]),
      } });
      const note = { id: "mobile-note", title: "Release checklist", content: "Note ".repeat(300).trim(), revision: 0, pinned: true, shared: true };
      const saveNote: MobileMateChange = { action: "saveMemory", note, expectedTeamId: team.id };
      expect(await invoke(CHANNELS.assistants.mobileManage, [accountId, reviewer.id, saveNote, "note-key"])).toMatchObject({ success: false, error: expect.stringContaining("commandId") });
      expect(await manage(reviewer.id, saveNote, "note-key")).toEqual(accepted);
      expect(await manage(reviewer.id, saveNote, "note-key")).toEqual(accepted);
      expect(await invoke(CHANNELS.assistants.mobileMemory, [accountId, teammate.id])).toMatchObject({
        success: true, data: [{ id: note.id, content: note.content.slice(0, 400), revision: 1, shared: true }],
      });
      expect(await invoke(CHANNELS.assistants.mobileMemory, [accountId, teammate.id, note.id])).toMatchObject({ success: true, data: { content: note.content } });
      expect(await invoke(CHANNELS.assistants.mobileMemory, [accountId, mateId, note.id])).toMatchObject({ success: false });
      expect(await manage(mateId, { action: "deleteMemory", id: note.id, revision: 1 }, "delete-foreign")).toMatchObject({ success: false });
      expect(await manage(reviewer.id, { ...saveNote, note: { ...note, revision: 1, pinned: false } }, "unpin-note")).toEqual(accepted);
      expect(await manage(reviewer.id, { action: "deleteMemory", id: note.id, revision: 1 }, "delete-stale")).toMatchObject({ success: false });

      expect(await invoke(CHANNELS.assistants.mobileAssignments, [accountId, mateId, task.id])).toMatchObject({ success: true, data: { workerRunId: task.workerRunId, result: "Sample checked" } });
      expect(await invoke(CHANNELS.assistants.mobileAssignments, [accountId, reviewer.id, task.id])).toMatchObject({ success: false });
      const assignment = { action: "assign", title: "Check release", prompt: "Review the release summary." } as const;
      expect(await manage(teammate.id, assignment, "new-assignment")).toEqual(accepted);
      expect(await manage(teammate.id, assignment, "new-assignment")).toEqual(accepted);
      expect(await invoke(CHANNELS.assistants.mobileAssignments, [accountId, reviewer.id])).toMatchObject({
        success: true, data: { activeCount: 0, items: [], hasMore: false },
      });
      expect(await invoke(CHANNELS.assistants.mobileAssignments, [accountId, teammate.id])).toMatchObject({
        success: true, data: { activeCount: 1, items: [{ title: assignment.title, assignee: { id: teammate.id } }] },
      });

      const schedule = { title: "Morning review", prompt: "Check the release.", frequency: "daily", dayOfWeek: null, hour: 9, minute: 20, timezone: "Europe/Istanbul" } as const;
      expect(await manage(reviewer.id, { action: "createRoutine", schedule, workspaceId: workspace.id }, "create-routine")).toEqual(accepted);
      const routines = await invoke(CHANNELS.assistants.mobileRoutines, [accountId, reviewer.id]) as { data: MobileMateRoutines };
      expect(routines).toMatchObject({ success: true, data: { items: [{ ...schedule, workspaceId: workspace.id, isActive: true }] } });
      const routine = routines.data.items[0];
      expect(await manage(teammate.id, { action: "toggleRoutine", id: routine.id, isActive: false }, "pause-foreign")).toMatchObject({ success: false });
      expect(await manage(reviewer.id, { action: "updateRoutine", id: routine.id, revision: routine.revision, schedule: { ...schedule, hour: 8 } }, "update-routine")).toEqual(accepted);
      expect(await manage(reviewer.id, { action: "toggleRoutine", id: routine.id, isActive: false }, "pause-routine")).toEqual(accepted);
      expect(await invoke(CHANNELS.assistants.mobileRoutines, [accountId, reviewer.id, routine.id])).toMatchObject({ success: true, data: { hour: 8, isActive: false } });

      const expectedProfile = { ...profile, name: reviewer.name, avatar: reviewer.avatar };
      const workflow = "Review the release before shipping";
      const generationArgs = [accountId, reviewer.id, workflow];
      expect(await invoke(CHANNELS.assistants.saveSkill, [accountId, reviewer.id, { draft: skillDraft }], "desktop-save")).toMatchObject({ success: false });
      expect(await invoke(CHANNELS.assistants.mobileSkills, ["foreign", reviewer.id, "", 0])).toMatchObject({ success: false });
      expect(await invoke(CHANNELS.assistants.mobileGenerateSkill, ["foreign", reviewer.id, workflow], "foreign-generate")).toMatchObject({ success: false });
      expect(await invoke(CHANNELS.assistants.mobileSaveSkill, ["foreign", reviewer.id, skillDraft], "foreign-save")).toMatchObject({ success: false });
      expect(await invoke(CHANNELS.assistants.mobileGenerateSkill, generationArgs)).toMatchObject({
        success: false, error: expect.stringContaining("commandId"),
      });
      const generated = { success: true, data: skillDraft };
      expect(await invoke(CHANNELS.assistants.mobileGenerateSkill, generationArgs, "generate-skill")).toEqual(generated);
      expect(await invoke(CHANNELS.assistants.mobileGenerateSkill, generationArgs, "generate-skill")).toEqual(generated);
      expect(generateText.mock.calls.filter(([prompt]) => prompt.includes(workflow))).toEqual([
        [expect.stringContaining(workflow), expect.objectContaining({ model: reviewer.model, effort: reviewer.effort })],
      ]);
      const draftArgs = [accountId, reviewer.id, { ...skillDraft, title: "Staging checklist" }];
      const savedSkill = await invoke(CHANNELS.assistants.mobileSaveSkill, draftArgs, "save-skill") as { data: AssistantSkill };
      expect(savedSkill).toMatchObject({ success: true, data: { id: expect.any(String), name: "Staging checklist", storage: "local" } });
      expect(await invoke(CHANNELS.assistants.mobileSaveSkill, draftArgs, "save-skill")).toEqual(savedSkill);
      expect(await invoke(CHANNELS.assistants.mobileSkills, [accountId, teammate.id, "staging", 0])).toMatchObject({
        success: true, data: { items: [savedSkill.data], nextOffset: null, unavailableIds: [], pluginSkillIds: [] },
      });
      expect(await invoke(CHANNELS.assistants.mobileDirectory, [accountId, reviewer.id])).toMatchObject({
        success: true, data: { mates: [{ details: { runtime: { skills: [], permissionMode: "workspace-write" } } }] },
      });
      const permissions = vi.spyOn(providers.providersService, "getCodexPermissions").mockResolvedValue({
        profilesSupported: true, profiles: [], allowedSandboxModes: ["workspace-write", "read-only"],
        allowedApprovalPolicies: ["on-request", "untrusted"], requiresNamedProfile: false,
      });
      try {
        expect(await manage(reviewer.id, { action: "updateProfile", expectedProfile, profile: expectedProfile,
          skillChange: { ids: [savedSkill.data.id], expectedIds: [] },
          permissionChange: { mode: "read-only", expectedMode: "workspace-write", approvalMode: "untrusted", expectedApprovalMode: null },
        }, "configure-mate-runtime")).toEqual(accepted);
      } finally {
        permissions.mockRestore();
      }
      expect(await invoke(CHANNELS.assistants.mobileDirectory, [accountId, reviewer.id])).toMatchObject({
        success: true, data: { mates: [{ details: { runtime: { skills: [savedSkill.data], permissionMode: "read-only", codexApprovalMode: "untrusted" } } }] },
      });
      expect(await manage(reviewer.id, { action: "updateProfile", expectedProfile, profile: expectedProfile,
        skillChange: { ids: [], expectedIds: [] },
      }, "stale-mate-skills")).toMatchObject({ success: false, error: expect.stringContaining("skills changed") });
      expect(await manage(reviewer.id, { action: "updateProfile", expectedProfile, profile: { ...expectedProfile, name: "Release reviewer" } }, "edit-profile")).toEqual(accepted);
      expect(await manage(reviewer.id, { action: "archive", archived: true }, "archive-mate")).toEqual(accepted);
      expect(await invoke(CHANNELS.assistants.mobileDirectory, [accountId, null, true])).toMatchObject({ success: true, data: { mates: [{ id: reviewer.id, name: "Release reviewer", isArchived: true }] } });
      expect(await manage(reviewer.id, { action: "archive", archived: false }, "restore-mate")).toEqual(accepted);
      expect(await manage(reviewer.id, { action: "runRoutine", id: routine.id }, "run-routine")).toEqual(accepted);
      expect(await manage(reviewer.id, { action: "runRoutine", id: routine.id }, "run-routine")).toEqual(accepted);
      expect(await invoke(CHANNELS.assistants.mobileRoutines, [accountId, reviewer.id, routine.id])).toMatchObject({ success: true, data: { lastAssignmentStatus: expect.any(String) } });
      expect(await manage(reviewer.id, { action: "deleteRoutine", id: routine.id }, "delete-routine")).toEqual(accepted);
      expect(await invoke(CHANNELS.assistants.mobileRoutines, [accountId, reviewer.id])).toMatchObject({ success: true, data: { items: [] } });
    } finally {
      workerReleased.resolve();
      socket.close();
      await server.close();
      models.mockRestore();
      skills.mockRestore();
      adapter.mockRestore();
    }
  });

  it("retires price refresh before releasing the host and ignores its late network response", async () => {
    const entered = deferred(); let finish!: (response: Response) => void; let signal: AbortSignal | undefined;
    const response = new Promise<Response>((resolve) => { finish = resolve; });
    vi.stubGlobal("fetch", vi.fn((_url, init) => { signal = init?.signal ?? undefined; entered.resolve(); return response; }));
    let reading: ReturnType<typeof readUsagePrices> | undefined;
    try {
      server = await start(); reading = readUsagePrices(); await entered.promise; await server.close();
      expect(signal?.aborted).toBe(true);
      expect((await readUsagePrices()).pricing.status).toBe("unavailable");
      expect(fetch).toHaveBeenCalledOnce();
    } finally {
      finish(new Response(JSON.stringify({ model: { input_cost_per_token: 1, output_cost_per_token: 1 } })));
      await reading; await new Promise<void>((resolve) => setImmediate(resolve)); vi.unstubAllGlobals();
    }
    expect(fs.existsSync(path.join(directory, "usage", "model-prices.json"))).toBe(false);
  });

  it("drains provider cleanup despite a failed terminal stop and retains database ownership for retry", async () => {
    server = await start();
    const entered = deferred(), gate = deferred();
    const terminal = vi.spyOn(terminalService, "destroyAll").mockImplementationOnce(() => { throw new Error("Native stop failed"); });
    const adapters = vi.spyOn(providers, "shutdownAllWorkAdapters").mockImplementationOnce(async () => { entered.resolve(); await gate.promise; });
    const closing = server.close().catch((error: unknown) => error);
    try {
      await entered.promise;
      expect(DatabaseClient.getInstance().isReady()).toBe(true);
      gate.resolve();
      expect(await closing).toBeInstanceOf(Error);
      expect(DatabaseClient.getInstance().isReady()).toBe(true);
      expect(fs.existsSync(databaseOwnershipPath(path.join(directory, "mains.db")))).toBe(true);
    } finally { gate.resolve(); await closing; terminal.mockRestore(); adapters.mockRestore(); }
    await server.close();
    expect(DatabaseClient.getInstance().isReady()).toBe(false);
  });
  it("keeps SQLite open for a title write that has already started", async () => {
    server = await start();
    const { runSessionRegistry } = await import("./modules/runs");
    const { runsRepo } = await import("./modules/runs/runs.repo");
    const run = createRun(getDb(), { providerId: "codex", status: "succeeded" });
    const closing = deferred(), release = deferred();
    const writing = runSessionRegistry.trackTitle(async signal => {
      signal.addEventListener("abort", closing.resolve, { once: true });
      await release.promise;
      await runsRepo.updateRun(run.id, { title: "Saved before shutdown" }, { automaticTitle: "native" });
    });
    const stopped = server.close();
    try {
      await closing.promise;
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(DatabaseClient.getInstance().isReady()).toBe(true);
    } finally {
      release.resolve();
      await Promise.all([writing, stopped]);
    }
    server = await start();
    expect((await runsRepo.findRunById(run.id))?.title).toBe("Saved before shutdown");
  });

  it("drains Atlas preparations before closing SQLite and prevents a late bookmark write", async () => {
    server = await start();
    const gate = deferred(), entered = deferred();
    const preferences = vi.spyOn(atlasBookmarks, "preferences").mockImplementationOnce(async () => {
      entered.resolve(); await gate.promise; return { enabled: false, providerId: "", model: "" };
    });
    const saving = atlasService.saveBookmark({ accountId: "default", url: "https://example.com" });
    const outcome = saving.then(() => "saved", (error: Error) => error.message);
    await entered.promise;
    let closed = false;
    const closing = server.close().then(() => { closed = true; });
    try {
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(closed).toBe(false);
      expect(DatabaseClient.getInstance().isReady()).toBe(true);
      expect(fs.existsSync(databaseOwnershipPath(path.join(directory, "mains.db")))).toBe(true);
    } finally { gate.resolve(); await outcome; await closing; preferences.mockRestore(); }
    expect(await outcome).toContain("stopping");
    expect(DatabaseClient.getInstance().isReady()).toBe(false);
    server = await start();
    expect(atlasService.list({ accountId: "default", kind: "bookmark" })).toEqual([]);
  });
  it("drains accepted record side effects and their child cleanup before releasing SQLite", async () => {
    server = await start(); const gate = deferred(); let childFinished = false;
    await transitionRecord(recordKey("workspace", "retiring"), "archive", async ({ hold }) => {
      hold(gate.promise.then(() => transitionRecord(recordKey("run", "child"), "delete", async () => { childFinished = true; })));
    });
    const closing = server.close(); let closed = false; void closing.then(() => { closed = true; });
    try {
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(closed).toBe(false); expect(DatabaseClient.getInstance().isReady()).toBe(true);
      await expect(transitionRecord(recordKey("run", "new"), "delete", async () => {})).rejects.toThrow("shutting down");
    } finally { gate.resolve(); await closing; }
    expect(childFinished).toBe(true); expect(DatabaseClient.getInstance().isReady()).toBe(false);
  });

  it("keeps the database lease until accepted workspace registration drains", async () => {
    server = await start();
    const gate = deferred();
    const accepted = withWorkspaceIntake({ accountId: "default", source: { kind: "folder", path: directory } }, async () => { await gate.promise; return "registered"; });
    const closing = server.close(); let closed = false; void closing.then(() => { closed = true; });
    try {
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(closed).toBe(false);
      expect(DatabaseClient.getInstance().isReady()).toBe(true);
      expect(fs.existsSync(databaseOwnershipPath(path.join(directory, "mains.db")))).toBe(true);
    } finally { gate.resolve(); await accepted; await closing; }
    expect(DatabaseClient.getInstance().isReady()).toBe(false);
  });

  it("retires a pending host start and cleans a late database initialization before another start", async () => {
    const ready = deferred(), entered = deferred(), cancellation = new AbortController();
    const restoreReady = installTestBackendRuntime({ getPath: () => directory, whenReady: () => { entered.resolve(); return ready.promise; } });
    try {
      const opening = start({ signal: cancellation.signal }); await entered.promise;
      await expect(start()).rejects.toThrow(/already|own/);
      cancellation.abort(); ready.resolve();
      await expect(opening).rejects.toThrow(/cancel|clos/i);
      expect(registeredChannels()).toEqual([]);
      expect(fs.existsSync(databaseOwnershipPath(path.join(directory, "mains.db")))).toBe(false);
      server = await start();
    } finally { ready.resolve(); restoreReady(); }
  });

  it("shares explicit and signaled close and leaves the next host's handlers intact", async () => {
    const cancellation = new AbortController(); server = await start({ signal: cancellation.signal });
    const old = server; cancellation.abort();
    const closing = old.close(); expect(old.close()).toBe(closing); await closing;
    server = await start();
    await old.close();
    expect(registeredChannels()).toContain("backend:describe");
  });

  it("retains failed startup cleanup and its database lease until the cleanup can be retried", async () => {
    let registered = 0, broken = true;
    const restoreBroken = configureIpcMainAdapter({
      handle() { if (++registered === 2) throw new Error("Injected registration failure"); },
      removeHandler() { if (broken) throw new Error("Injected adapter cleanup failure"); },
    });
    try {
      const failure = await start().catch((error: unknown) => error);
      expect(failure).toHaveProperty("errors", expect.arrayContaining([
        expect.objectContaining({ message: "Injected registration failure" }),
        expect.objectContaining({ message: "Injected adapter cleanup failure" }),
      ]));
      expect(fs.existsSync(databaseOwnershipPath(path.join(directory, "mains.db")))).toBe(true);
      await expect(start()).rejects.toThrow(/already|own/);
      expect(failure).toHaveProperty("close", expect.any(Function));
      retry = (failure as { close: () => Promise<void> }).close;
      broken = false; await retry(); retry = undefined;
      expect(registeredChannels()).toEqual([]);
      expect(fs.existsSync(databaseOwnershipPath(path.join(directory, "mains.db")))).toBe(false);
    } finally { broken = false; restoreBroken(); }
    server = await start();
  });
});
