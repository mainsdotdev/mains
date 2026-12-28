import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { providersService } from "../providers";
import {
  existsSync,
  lstatSync,
  mkdtempSync,
  realpathSync,
  mkdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
  readFileSync,
  truncateSync,
} from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { homedir } from "node:os";
import { pathToFileURL } from "node:url";
import { createHash, randomUUID } from "node:crypto";
import { createTestDb } from "../../../test/setup-db";
import {
  createAccount,
  createCollection,
  createProvider,
  createProject,
  createWorkspace,
  createSpace,
  createRun,
  createRunContext,
  createRunArtifact,
  createToolCall,
  createRunTurn,
} from "../../../test/factories";
import { eq } from "drizzle-orm";
import { assistants, collections, providers, runArtifacts } from "../../db/schema";
import type { DatabaseInstance } from "../../db/types";
import type Database from "better-sqlite3";
import type { RealtimeWorkHandlers, WorkRunAdapter, WorkRunRealtimeRequest } from "../../../shared/adapter.types";
import type { RunRealtimeEvent, RunRealtimeUpdate } from "@mains/contracts/realtime";
import { CHANNELS } from "@mains/contracts/channels";
import { asyncQuestionMessageId } from "@mains/contracts/async-questions";
import { registerEventSink } from "../../ipc-kit/event-bus";

const flushBackground = () => new Promise((r) => setTimeout(r, 50));

let db: DatabaseInstance;
let _sqlite: Database.Database;
let cleanup: () => void;

vi.mock("../../db/client", () => ({
  getDb: () => db,
}));

// Only the wait for a provider's own title is controlled; every other timer is real.
const { titleWait } = vi.hoisted(() => ({ titleWait: vi.fn<() => Promise<void>>() }));
vi.mock("node:timers/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:timers/promises")>();
  return { ...actual, setTimeout: ((ms: number, ...rest: [unknown?, object?]) =>
    ms === 20_000 ? titleWait() : actual.setTimeout(ms, ...rest)) as typeof actual.setTimeout };
});

vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  return { ...actual, homedir: vi.fn(actual.homedir) };
});

vi.mock("electron", () => ({
  powerSaveBlocker: {
    start: vi.fn(() => 1),
    stop: vi.fn(),
    isStarted: vi.fn(() => true),
  },
  Notification: vi.fn().mockImplementation(() => ({
    on: vi.fn(),
    show: vi.fn(),
  })),
  BrowserWindow: {
    getAllWindows: vi.fn(() => []),
  },
  app: {
    isReady: () => true,
    whenReady: () => Promise.resolve(),
    getPath: (name: string) => `/tmp/mains-test/${name}`,
    isPackaged: false,
  },
  safeStorage: {
    isEncryptionAvailable: () => false,
    encryptString: (s: string) => Buffer.from(s, "utf-8"),
    decryptString: (b: Buffer) => b.toString("utf-8"),
  },
}));

vi.mock("../providers/adapters", async () => ({
  createWorkAdapter: vi.fn(),
  couldModifyFiles: vi.fn().mockReturnValue(false),
  emitUserPromptArtifact: (await import("../providers/adapters/adapter.shared")).emitUserPromptArtifact,
}));

// gitService is throw-style: plain resolved values, rejects on failure.
vi.mock("../git/git.service", () => ({
  gitService: {
    getHeadSha: vi.fn(),
    captureDiffSnapshot: vi.fn(),
  },
}));

// Workspace fixtures use synthetic /tmp/ws/<uuid> paths that were never created
// on disk, so the real filesystem would report every one of them missing and the
// run-start guard would reject them. Default to "present" and let the guard's own
// tests flip this.
vi.mock("fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("fs")>();
  return { ...actual, existsSync: vi.fn(() => true) };
});

// Mock only the fire-and-forget side of the workspace aggregate.
// workspaceRepo runs against the real test DB so runs.service can find/update
// workspaces created via createWorkspace(...). The diff writer is stubbed.
vi.mock("../workspace", async () => {
  const actual = await vi.importActual<typeof import("../workspace")>(
    "../workspace",
  );
  return {
    ...actual,
    workspaceService: {
      ...actual.workspaceService,
      createDiff: vi
        .fn()
        .mockResolvedValue({ success: true, data: "diff-id" }),
    },
  };
});

import { claimRunResponse } from "./run-lifecycle";
import { runsService } from "./runs.service";
import { runsRepo } from "./runs.repo";
import { insertRunInputArtifact } from "./run-input-artifact";
import { managedRunDir, managedRunImageDir, removeManagedRunDir } from "./run-execution";
import { runSessionRegistry } from "./run-session-registry";
import { createRunSession } from "./run-session";
import { prepareRunAttachments } from "./run-attachment-storage";
import { createWorkAdapter, emitUserPromptArtifact } from "../providers/adapters";
import { collectionsService } from "../collections";
import { workspaceService } from "../workspace";
import { forgetWorktreeProgress, withWorktreeProgress } from "../workspace/worktree-progress";
import { spaceService } from "../space";
import { atlasService } from "../atlas";
import { gitService } from "../git/git.service";

describe("runsService", () => {
  beforeEach(() => {
    ({ db, sqlite: _sqlite, cleanup } = createTestDb());
    // Workspace folders exist unless a test says otherwise (see the fs mock).
    vi.mocked(existsSync).mockReturnValue(true);
    // Defaults for the throw-style git mock: no repo unless a test overrides,
    // and an empty snapshot so sessions that DO get a baseRef can finalize.
    vi.mocked(gitService.getHeadSha).mockRejectedValue(
      new Error("not a git repo"),
    );
    vi.mocked(gitService.captureDiffSnapshot).mockResolvedValue({
      baseRef: "",
      diffText: "",
      files: [],
      untrackedFiles: [],
      shortstat: "",
    });
    createAccount(db, { id: "default" });
    createProvider(db, { id: "claude_code" });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  // ─────────────────────────────────────────────────────────────
  // Run Operations
  // ─────────────────────────────────────────────────────────────
  it("uses the latest completed Codex turn for a draft and drops a result overtaken by a send", async () => {
    const run = createRun(db, { providerId: "codex", status: "succeeded", sessionId: "native-thread" });
    const session = createRunSession({
      runId: run.id, accountId: run.accountId, providerId: run.providerId,
      execution: { workspaceId: null, cwd: tmpdir() }, initialPromptContent: "Check the tests",
    });
    await session.finalize({ status: "succeeded", providerTurnId: "native-turn" });
    const turn = await runsRepo.findLatestTurnByRun(run.id);
    expect(turn).toMatchObject({ status: "completed", metadata: { providerTurnId: "native-turn" } });

    let reply!: (text: string) => void;
    const suggestFollowUp = vi.fn(() => new Promise<string>((resolve) => { reply = resolve; }));
    vi.mocked(createWorkAdapter).mockReturnValue({ suggestFollowUp } as unknown as WorkRunAdapter);
    await expect(runsService.getFollowUpSuggestion(run.id, turn!.id + 1)).resolves.toBeNull();
    expect(suggestFollowUp).not.toHaveBeenCalled();

    const suggestion = runsService.getFollowUpSuggestion(run.id, turn!.id);
    await vi.waitFor(() => expect(suggestFollowUp).toHaveBeenCalledExactlyOnceWith("native-thread", "native-turn"));
    reply("Run the focused tests.");
    await expect(suggestion).resolves.toBe("Run the focused tests.");

    const late = runsService.getFollowUpSuggestion(run.id, turn!.id);
    await vi.waitFor(() => expect(suggestFollowUp).toHaveBeenCalledTimes(2));
    await runsRepo.updateRun(run.id, { status: "running" });
    reply("Run the focused tests.");
    await expect(late).resolves.toBeNull();

    await runsRepo.updateRun(run.id, { status: "succeeded" });
    db.update(providers).set({ config: JSON.stringify({ followUpSuggestions: false }) }).where(eq(providers.id, "codex")).run();
    await expect(runsService.getFollowUpSuggestion(run.id, turn!.id)).resolves.toBeNull();
    expect(suggestFollowUp).toHaveBeenCalledTimes(2);
  });

  describe("native Codex voice", () => {
    function voiceFixture(fresh = false, spaceId?: string) {
      const run = createRun(db, { providerId: "codex", spaceId, mode: "chat", status: "succeeded", sessionId: fresh ? null : "native-thread", goal: fresh ? null : "Existing conversation" });
      let work!: RealtimeWorkHandlers;
      let publish!: (event: RunRealtimeEvent) => void;
      const payload = { runId: run.id, accountId: "default", connectionId: "voice-connection", sdp: "v=0\r\n" };
      const startRealtime = vi.fn(async (_request: WorkRunRealtimeRequest, onEvent: typeof publish, handlers: RealtimeWorkHandlers) => {
        publish = onEvent;
        work = handlers;
      });
      const stopRealtime = vi.fn(async () => { publish({ ...payload, type: "closed", reason: "ended" }); });
      const generateText = vi.fn().mockResolvedValue("Spoken Request");
      vi.mocked(createWorkAdapter).mockReturnValue({ startRealtime, stopRealtime, generateText } as never);
      const voice = (event: RunRealtimeUpdate) => publish({ runId: run.id, connectionId: payload.connectionId, ...event });
      return { run, payload, startRealtime, stopRealtime, generateText, voice, work: () => work };
    }

    it("closes a disconnected phone's call and keeps signaling scoped to that socket", async () => {
      const h = voiceFixture();
      const lifetime = new AbortController();
      const events: Array<{ channel: string; scope: unknown }> = [];
      const off = registerEventSink({ kind: "voice-device-test", send(channel, _payload, scope) { events.push({ channel, scope }); } });
      try {
        await runsService.startRealtime(h.payload, { deviceId: "phone", clientId: "socket", signal: lifetime.signal });
        h.voice({ type: "sdp", sdp: "v=0\r\n" });
        expect(events.find(event => event.channel === CHANNELS.runs.realtimeEvent)?.scope).toEqual({ clientId: "socket" });
        await expect(runsService.stopRealtime(h.payload, "another-phone")).rejects.toThrow("another device");
        expect(h.stopRealtime).not.toHaveBeenCalled();
        lifetime.abort();
        await flushBackground();
        expect(h.stopRealtime).toHaveBeenCalledOnce();
        await runsService.archiveRun(h.run.id);
      } finally { off(); await runsService.stopRealtime(h.payload); }
    });

    it("persists recovered voice with its original timestamp and no inferred turn", async () => {
      const h = voiceFixture();
      try {
        await runsService.startRealtime(h.payload);
        await h.work().onTurnStarted("active-turn", "Current work", "resolved-model");
        h.voice({ type: "transcript", itemId: "recovered", role: "user", text: "Earlier speech",
          final: true, recovered: true, observedAtMs: 1_760_000_000_000 });
        await vi.waitFor(async () => {
          const [artifact] = await runsRepo.findArtifactsByRun(h.run.id);
          expect(artifact).toMatchObject({ kind: "user-prompt", content: "Earlier speech",
            metadata: { voiceRecovered: true, voiceStartedAt: 1_760_000_000_000 } });
          expect(artifact.metadata).not.toHaveProperty("providerTurnId");
          expect(artifact.metadata).not.toHaveProperty("delivery");
        });
      } finally {
        await runSessionRegistry.get(h.run.id)?.finalize({ status: "canceled" });
        await runsService.stopRealtime(h.payload);
      }
    });

    it("never starts voice from a socket already closed during command admission", async () => {
      const h = voiceFixture();
      const lifetime = new AbortController(); lifetime.abort();
      await expect(runsService.startRealtime(h.payload, { deviceId: "phone", signal: lifetime.signal })).rejects.toThrow("closed");
      expect(h.startRealtime).not.toHaveBeenCalled();
    });

    it("requires confirmed voice closure before archiving or deleting the conversation", async () => {
      const h = voiceFixture();
      await runsService.startRealtime(h.payload);
      try {
        await expect(runsService.archiveRun(h.run.id)).rejects.toThrow("Stop");
        await expect(runsService.deleteRun(h.run.id)).rejects.toThrow("Stop");
      } finally { await runsService.stopRealtime(h.payload); }
      expect(await runsService.getRunById(h.run.id)).not.toBeNull();
    });

    it("links a separate worker in the conversation's mode and recovers it on the next call", async () => {
      const space = createSpace(db, { providerId: "codex", mode: "developer" });
      const h = voiceFixture(false, space.id);
      const worker = createRun(db, { providerId: "codex", spaceId: space.id, mode: "chat", status: "running", goal: "Worker task" });
      const execute = vi.spyOn(runsService, "executeRun").mockResolvedValue({ runId: worker.id });
      const cancel = vi.spyOn(runsService, "cancelRun");
      try {
        await runsService.startRealtime(h.payload);
        const request = h.startRealtime.mock.calls[0][0];
        expect(request.voiceInstructions).toContain("separate working chat");
        await h.work().onTurnStarted("coordinator-turn", "Refactor the hero", "gpt-6.1-sol", { rootTurnId: "spoken-root" });
        const args = { taskKey: "hero", title: "Hero refactor", prompt: "Refactor the hero, preserve the appearance." };
        await expect(request.voiceTools!.start(args)).resolves.toMatchObject({ runId: worker.id, reused: false });
        expect(execute).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
          accountId: "default", providerId: "codex", mode: "chat", goal: args.prompt,
          providerTurnLineage: { parentTurnId: "coordinator-turn", rootTurnId: "spoken-root" },
          configSnapshot: request.configSnapshot, conversationSettings: expect.any(Object),
          initialContext: [{ kind: "note", content: expect.any(String), metadata: {
            voiceDelegation: { parentRunId: h.run.id, title: expect.any(String), taskKey: "hero" },
          } }],
        }));
        const cards = (await runsRepo.findArtifactsByRun(h.run.id)).filter((a) => a.metadata?.kind === "voice-task");
        expect(cards).toHaveLength(1);
        expect(cards[0].metadata).toMatchObject({ voiceTask: { id: worker.id, taskKey: "hero", title: args.title, mode: "chat" } });
        const prompts: any[] = [];
        await emitUserPromptArtifact(async (event) => { prompts.push(event); }, args.prompt, { context: execute.mock.calls[0][0].initialContext });
        expect(prompts[0].metadata.voiceDelegation).toMatchObject({ parentRunId: h.run.id });
        await h.work().onCompleted({ status: "succeeded" });
        await runsService.stopRealtime(h.payload);
        await expect(request.voiceTools!.read({ runId: worker.id })).rejects.toThrow("ended");
        expect(cancel).not.toHaveBeenCalled();
        expect((await runsService.getRunById(worker.id))?.status).toBe("running");
        await runsService.startRealtime({ ...h.payload, connectionId: "next-call" });
        const next = h.startRealtime.mock.calls[1][0];
        expect(next.voiceInstructions).toContain(worker.id);
        await expect(next.voiceTools!.start(args)).resolves.toMatchObject({ runId: worker.id, reused: true });
        expect(execute).toHaveBeenCalledOnce();
      } finally { await runsService.stopRealtime({ ...h.payload, connectionId: "next-call" }); h.voice({ type: "closed", reason: "ended" }); }
    });

    it("does not execute a delegated task twice when its title checkpoint fails", async () => {
      const space = createSpace(db, { providerId: "codex", mode: "chat" });
      const h = voiceFixture(false, space.id);
      const worker = createRun(db, { providerId: "codex", spaceId: space.id, mode: "chat", status: "running" });
      const execute = vi.spyOn(runsService, "executeRun").mockResolvedValue({ runId: worker.id });
      const update = vi.spyOn(runsService, "updateRun");
      try {
        await runsService.startRealtime(h.payload);
        update.mockRejectedValueOnce(new Error("Title checkpoint failed"));
        const tools = h.startRealtime.mock.calls[0][0].voiceTools!;
        const args = { taskKey: "hero", title: "Hero refactor", prompt: "Refactor the hero" };
        await expect(tools.start(args)).rejects.toThrow("checkpoint failed");
        await expect(tools.start(args)).resolves.toMatchObject({ runId: worker.id, reused: true });
        expect(execute).toHaveBeenCalledOnce();
        const cards = (await runsRepo.findArtifactsByRun(h.run.id)).filter((artifact) => artifact.metadata?.kind === "voice-task");
        expect(cards).toHaveLength(1); expect(cards[0].metadata?.voiceTask).toMatchObject({ id: worker.id, taskKey: "hero" });
        expect((await runsService.getRunById(worker.id))?.title).toBe(args.title);
      } finally { await runsService.stopRealtime(h.payload); }
    });

    it("persists a late delegated worker after voice closes and recovers it in a new call", async () => {
      const space = createSpace(db, { providerId: "codex", mode: "chat" });
      const h = voiceFixture(false, space.id);
      const worker = createRun(db, { providerId: "codex", spaceId: space.id, mode: "chat", status: "running" });
      let resolveWorker!: (result: { runId: string }) => void;
      const created = new Promise<{ runId: string }>((resolve) => { resolveWorker = resolve; });
      const execute = vi.spyOn(runsService, "executeRun").mockReturnValue(created);
      const cancel = vi.spyOn(runsService, "cancelRun");
      try {
        await runsService.startRealtime(h.payload);
        const tools = h.startRealtime.mock.calls[0][0].voiceTools!;
        const args = { taskKey: "hero", title: "Late hero refactor", prompt: "Refactor the hero" };
        const starting = tools.start(args);
        await vi.waitFor(() => expect(execute).toHaveBeenCalledOnce());
        await runsService.stopRealtime(h.payload);
        resolveWorker({ runId: worker.id });
        await expect(starting).resolves.toMatchObject({ runId: worker.id, status: "started" });
        await expect(tools.send({ runId: worker.id, message: "Stale correction", messageId: "stale" })).rejects.toThrow("ended");
        const cards = (await runsRepo.findArtifactsByRun(h.run.id)).filter((artifact) => artifact.metadata?.kind === "voice-task");
        expect(cards).toHaveLength(1); expect(cards[0].metadata?.voiceTask).toMatchObject({ id: worker.id, taskKey: "hero" });
        await runsService.startRealtime({ ...h.payload, connectionId: "next-call" });
        const next = h.startRealtime.mock.calls[1][0].voiceTools!;
        await expect(next.start(args)).resolves.toMatchObject({ runId: worker.id, reused: true });
        expect(execute).toHaveBeenCalledOnce(); expect(cancel).not.toHaveBeenCalled();
        expect((await runsService.getRunById(worker.id))?.status).toBe("running");
      } finally {
        resolveWorker({ runId: worker.id });
        await runsService.stopRealtime({ ...h.payload, connectionId: "next-call" });
        h.voice({ type: "closed", reason: "ended" });
      }
    });

    it.each(["text", "voice"])("records one worktree log only in the originating %s conversation", async (input) => {
      createProvider(db, { id: "codex" });
      const space = createSpace(db, { providerId: "codex", mode: "developer" });
      const workspace = createWorkspace(db);
      const source = { kind: "chat-worktree" as const, workspaceId: "parent", projectId: workspace.projectId,
        operationId: workspace.id, expectedBranch: "topic", includeChanges: false };
      const job = await withWorktreeProgress(workspace.accountId, source, async (job) => {
        job.checkout();
        job.prepared("new-branch", "abcdef12", workspace.rootPath);
        return job;
      });
      const payload = { accountId: workspace.accountId, spaceId: space.id, workspaceId: workspace.id, worktreeAttemptId: job.attemptId };
      const startRun = vi.fn().mockResolvedValue({ status: "succeeded" });
      vi.mocked(createWorkAdapter).mockReturnValue({ startRun } as never);
      try {
        const { runId } = input === "voice" ? await runsService.createRealtimeConversation(payload)
          : await runsService.executeRun({ ...payload, providerId: "codex", goal: "hi" });
        if (input === "text") await vi.waitFor(() => expect(runSessionRegistry.get(runId)).toBeUndefined());
        const logs = async () => (await runsRepo.findArtifactsByRun(runId)).filter(item => item.metadata?.source === "chat_worktree");
        const [log] = await logs();
        expect(log).toMatchObject({ kind: "log", content: "Worktree created", metadata: { worktree: {
          branch: "new-branch", head: "abcdef12", baseBranch: "topic", result: "ready", setup: "none",
        } } });
        expect(JSON.stringify(log)).not.toContain(workspace.rootPath);
        const history = await runsService.getHistoryPage({ runId, deferToolOutput: true });
        expect(history.artifacts).toContainEqual(expect.objectContaining({ id: log.id, kind: "log",
          metadata: expect.objectContaining({ source: "chat_worktree", worktree: log.metadata?.worktree }) }));
        job.retry("parallel");
        job.finish("failed");
        expect(await logs()).toEqual([expect.objectContaining({ id: log.id, createdAt: log.createdAt,
          metadata: expect.objectContaining({ worktree: expect.objectContaining({ result: "failed" }) }) })]);
        const another = await runsService.createRealtimeConversation(payload);
        expect(await runsRepo.findArtifactsByRun(another.runId)).toHaveLength(0);
      } finally { forgetWorktreeProgress(workspace.id); }
    });

    it("creates a blank conversation with selected settings without writing a prompt or starting work", async () => {
      createProvider(db, { id: "codex" });
      const space = createSpace(db, { providerId: "codex", mode: "developer" });
      const collection = createCollection(db);
      const result = await runsService.createRealtimeConversation({
        accountId: "default", spaceId: space.id, mode: "work", collectionId: collection.id,
        conversationSettings: { model: "selected-model", config: { modelReasoningEffort: "ultra" } },
      });
      expect(await runsService.getRunById(result.runId)).toMatchObject({
        providerId: "codex", mode: "work", status: "succeeded", spaceId: space.id, collectionId: collection.id,
        workspaceId: null, goal: null, sessionId: null, model: "selected-model",
        configSnapshot: { conversationSettings: { model: "selected-model", config: { modelReasoningEffort: "ultra" } } },
      });
      expect(await runsRepo.findArtifactsByRun(result.runId)).toHaveLength(0);
      expect(await runsRepo.findTurnsByRun(result.runId)).toHaveLength(0);
      expect(runSessionRegistry.get(result.runId)).toBeUndefined();
    });

    it("uses the first completed user transcript to set the goal and generate a title once", async () => {
      const h = voiceFixture(true);
      const send = vi.fn();
      const off = registerEventSink({ kind: "test", send });
      try {
        await runsService.startRealtime(h.payload);
        expect(h.startRealtime).toHaveBeenCalledOnce();
        h.voice({ type: "transcript", itemId: "first", role: "user", text: "My first", final: false });
        h.voice({ type: "transcript", itemId: "first", role: "user", text: "My first spoken request", final: true });
        h.voice({ type: "transcript", itemId: "first", role: "user", text: "My first spoken request", final: true });
        h.voice({ type: "transcript", itemId: "next", role: "user", text: "A follow-up request", final: true });
        await vi.waitFor(async () => {
          expect(await runsService.getRunById(h.run.id)).toMatchObject({
            goal: "My first spoken request", title: "Spoken Request",
          });
          const artifacts = await runsRepo.findArtifactsByRun(h.run.id);
          expect(artifacts).toHaveLength(2);
          expect(artifacts[0]).toMatchObject({ kind: "user-prompt", content: "My first spoken request", metadata: { voice: true } });
        });
        expect(h.generateText).toHaveBeenCalledExactlyOnceWith("User message: My first spoken request", expect.objectContaining({ signal: expect.any(AbortSignal) }));
        expect(send.mock.calls.filter(([channel]) => channel === CHANNELS.runs.updated)).toHaveLength(2);
        expect(await runsRepo.findTurnsByRun(h.run.id)).toHaveLength(0);
      } finally {
        off();
        await runsService.stopRealtime(h.payload);
      }
    });

    it("keeps a manual voice chat title when background title generation finishes later", async () => {
      const h = voiceFixture(true);
      let resolveTitle!: (value: string) => void;
      const title = new Promise<string>((resolve) => { resolveTitle = resolve; });
      h.generateText.mockReturnValueOnce(title);
      try {
        await runsService.startRealtime(h.payload);
        h.voice({ type: "transcript", itemId: "first", role: "user", text: "My first spoken request", final: true });
        await vi.waitFor(() => expect(h.generateText).toHaveBeenCalledOnce());
        await runsService.updateRun(h.run.id, { title: "My Voice Chat" });
        resolveTitle("Spoken Request");
        await title;
        expect((await runsService.getRunById(h.run.id))?.title).toBe("My Voice Chat");
      } finally {
        resolveTitle("Spoken Request");
        await runsService.stopRealtime(h.payload);
      }
    });

    it("validates the space provider and Developer workspace before creating a voice conversation", async () => {
      const other = createSpace(db, { providerId: "claude_code", mode: "chat" });
      await expect(runsService.createRealtimeConversation({ accountId: "default", spaceId: other.id })).rejects.toThrow("Codex");
      createProvider(db, { id: "codex" });
      const dev = createSpace(db, { name: "Developer voice", providerId: "codex", mode: "developer" });
      await expect(runsService.createRealtimeConversation({ accountId: "default", spaceId: dev.id })).rejects.toThrow("workspace");
      await expect(runsService.createRealtimeConversation({ accountId: "other-account", spaceId: dev.id })).rejects.toThrow("account");
      expect(await runsService.getRunsByAccount("default")).toHaveLength(0);
    });

    it("persists speech between work turns and creates exactly one tracked turn per delegation", async () => {
      const h = voiceFixture();
      const send = vi.fn();
      const off = registerEventSink({ kind: "test", send });
      try {
        await runsService.startRealtime({ ...h.payload, conversationSettings: { model: "requested", config: { permissionMode: "danger-full-access", modelReasoningEffort: "ultra" } } });
        expect(await runsRepo.findTurnsByRun(h.run.id)).toHaveLength(0);
        expect((await runsService.getRunById(h.run.id))?.status).toBe("succeeded");
        expect(h.startRealtime.mock.calls[0][0]).toMatchObject({ mode: "chat", configSnapshot: { modelReasoningEffort: "ultra", sandboxMode: "read-only" } });
        await expect(runsService.continueRun({ runId: h.run.id, accountId: "default", message: "Competing text turn" })).rejects.toThrow("End voice chat");

        h.voice({ type: "transcript", itemId: "user-1", role: "user", text: "Calculate", final: false });
        await h.work().onTurnStarted("native-1", "Calculate this", "resolved-model", { rootTurnId: "spoken-root" });
        h.voice({ type: "transcript", itemId: "user-1", role: "user", text: "Calculate this", final: true });
        h.voice({ type: "transcript", itemId: "user-1", role: "user", text: "Calculate this", final: true });
        await h.work().onEvent({ type: "plan_update", providerTurnId: "native-1", steps: [{ step: "Calculate", status: "completed" }] });
        await h.work().onCompleted({ status: "succeeded" });
        h.voice({ type: "transcript", itemId: "reply-1", role: "assistant", text: "The answer is ready", final: true });
        await vi.waitFor(async () => expect((await runsRepo.findArtifactsByRun(h.run.id)).filter((artifact) => artifact.metadata?.voice)).toHaveLength(2));
        const input = (await runsRepo.findArtifactsByRun(h.run.id)).find((artifact) => artifact.metadata?.source === "user");
        expect(input?.metadata).toMatchObject({ voice: true, providerTurnId: "native-1", providerRootTurnId: "spoken-root", realtimeSessionId: "voice-connection" });
        expect(input?.metadata).not.toHaveProperty("delivery");
        expect(send.mock.calls.some(([channel]) => channel === CHANNELS.runs.eventPersisted)).toBe(true);

        await h.work().onTurnStarted("native-2", "Another spoken request", "resolved-model");
        await h.work().onCompleted({ status: "succeeded" });
        const turns = await runsRepo.findTurnsByRun(h.run.id);
        expect(turns.map((turn) => turn.turnIndex)).toEqual([0, 1]);
        expect(turns[0]).toMatchObject({ model: "resolved-model", promptContent: "Calculate this", metadata: { providerTurnId: "native-1", providerRootTurnId: "spoken-root", codexPlan: { providerTurnId: "native-1" } } });
        expect(turns[1]).toMatchObject({ model: "resolved-model", promptContent: "Another spoken request", metadata: { providerTurnId: "native-2" } });
        expect(turns[1].metadata).not.toHaveProperty("providerRootTurnId");
        expect(turns.every((turn) => turn.endedAt !== null)).toBe(true);
        expect((await runsService.getRunById(h.run.id))?.goal).toBe("Existing conversation");
        expect(h.generateText).not.toHaveBeenCalled();
      } finally {
        await runSessionRegistry.get(h.run.id)?.finalize({ status: "canceled" });
        await runsService.stopRealtime(h.payload);
        off();
      }
    });

    it("scopes narrated work messages to their native turn and voice connection", async () => {
      const h = voiceFixture();
      const send = vi.fn();
      const off = registerEventSink({ kind: "test", send });
      try {
        await runsService.startRealtime(h.payload);
        await h.work().onTurnStarted("native-1", "Check the build", "resolved-model");
        const metadata = { source: "agent_message", itemId: "work-message", messagePhase: "commentary" };
        await h.work().onEvent({ type: "artifact", kind: "report", content: "The build passed", metadata });
        await h.work().onEvent({ type: "artifact", ephemeral: true, kind: "report", streamId: "work-preview",
          content: "The build passed", metadata: { source: "agent_message_streaming" } });
        const [artifact] = await runsRepo.findArtifactsByRun(h.run.id);
        expect(artifact.metadata).toMatchObject({ ...metadata,
          providerTurnId: "native-1", realtimeSessionId: "voice-connection" });
        const preview = send.mock.calls.find(([channel]) => channel === CHANNELS.runs.ephemeralEvent)?.[1];
        expect(preview).toMatchObject({ event: { metadata: {
          source: "agent_message_streaming", providerTurnId: "native-1", realtimeSessionId: "voice-connection",
        } } });
        expect(metadata).not.toHaveProperty("providerTurnId");
      } finally {
        await runSessionRegistry.get(h.run.id)?.finalize({ status: "canceled" });
        await runsService.stopRealtime(h.payload);
        off();
      }
    });

    it("announces the native work turn before its first work event", async () => {
      const h = voiceFixture();
      const send = vi.fn();
      const off = registerEventSink({ kind: "test", send });
      try {
        await runsService.startRealtime(h.payload);
        send.mockClear();
        await h.work().onTurnStarted("native-empty-work", "Check the build", "resolved-model");
        await vi.waitFor(() => expect(send.mock.calls.some(([channel]) => channel === CHANNELS.runs.eventPersisted)).toBe(true));
        const [active] = await runsRepo.findTurnsByRun(h.run.id);
        expect(active.metadata).toMatchObject({ inputSource: "voice", providerTurnId: "native-empty-work" });
        expect(await runsRepo.findArtifactsByRun(h.run.id)).toHaveLength(0);
      } finally {
        await runSessionRegistry.get(h.run.id)?.finalize({ status: "canceled" });
        await runsService.stopRealtime(h.payload);
        off();
      }
    });

    it("persists voice work origin on active tools and the turn after the call closes", async () => {
      const h = voiceFixture();
      try {
        await runsService.startRealtime(h.payload);
        await h.work().onTurnStarted("native-work", "Check the build", "resolved-model");
        await h.work().onEvent({ type: "tool_call", toolName: "Read", input: { path: "package.json" },
          metadata: { phase: "start", toolCallId: "native-tool" } });
        const [tool] = await runsRepo.findToolCallsByRun(h.run.id);
        expect(tool.metadata).toMatchObject({ inputSource: "voice", realtimeSessionId: "voice-connection", providerTurnId: "native-work" });
        const [active] = await runsRepo.findTurnsByRun(h.run.id);
        expect(active.metadata).toMatchObject({ inputSource: "voice", realtimeSessionId: "voice-connection", providerTurnId: "native-work" });
        await runsService.stopRealtime(h.payload);
        await h.work().onEvent({ type: "tool_call", toolName: "Read", output: "Read it",
          metadata: { phase: "end", toolCallId: "native-tool" } });
        await h.work().onEvent({ type: "log", level: "info", message: "Work continues after voice closes" });
        await h.work().onCompleted({ status: "failed", summary: "Build failed" });
        const [ended] = await runsRepo.findTurnsByRun(h.run.id);
        expect(ended.metadata).toMatchObject({ inputSource: "voice", realtimeSessionId: "voice-connection", providerTurnId: "native-work", outcome: "failed" });
        expect((await runsRepo.findToolCallsByRun(h.run.id))[0].metadata).toMatchObject({ inputSource: "voice", providerTurnId: "native-work" });
        expect((await runsRepo.findArtifactsByRun(h.run.id))[0].metadata).toMatchObject({ inputSource: "voice", providerTurnId: "native-work" });
      } finally {
        await runSessionRegistry.get(h.run.id)?.finalize({ status: "canceled" });
        await runsService.stopRealtime(h.payload);
      }
    });

    it("keeps an assistant transcript scoped to the turn where speech began", async () => {
      const h = voiceFixture();
      try {
        await runsService.startRealtime(h.payload);
        await h.work().onTurnStarted("native-1", "First request", "resolved-model");
        h.voice({ type: "transcript", itemId: "reply", role: "assistant", text: "First answer", final: false });
        await h.work().onCompleted({ status: "succeeded" });
        await h.work().onTurnStarted("native-2", "Second request", "resolved-model");
        h.voice({ type: "transcript", itemId: "reply", role: "assistant", text: "First answer completed", final: true });
        await vi.waitFor(async () => expect(await runsRepo.findArtifactsByRun(h.run.id)).toHaveLength(1));
        const [artifact] = await runsRepo.findArtifactsByRun(h.run.id);
        expect(artifact.metadata).toMatchObject({ voice: true, providerTurnId: "native-1" });
        expect(artifact.metadata).not.toHaveProperty("delivery");
      } finally {
        await runSessionRegistry.get(h.run.id)?.finalize({ status: "canceled" });
        await runsService.stopRealtime(h.payload);
      }
    });

    it("streams idle speech as one chat message and persists only its final text with the same identity", async () => {
      const h = voiceFixture();
      const send = vi.fn();
      const off = registerEventSink({ kind: "test", send });
      try {
        await runsService.startRealtime(h.payload);
        h.voice({ type: "transcript", itemId: "reply", role: "assistant", text: "Hel", final: false });
        const first = send.mock.calls.find(([channel]) => channel === CHANNELS.runs.ephemeralEvent)?.[1];
        expect(first).toMatchObject({ runId: h.run.id, event: {
          kind: "report", content: "Hel", streamId: "voice-voice-connection-reply",
          metadata: { voice: true, streaming: true, source: "agent_message" },
        } });
        expect(await runsRepo.findArtifactsByRun(h.run.id)).toHaveLength(0);
        h.voice({ type: "transcript", itemId: "reply", role: "assistant", text: "Hello", final: true });
        h.voice({ type: "transcript", itemId: "reply", role: "assistant", text: "late delta", final: false });
        h.voice({ type: "transcript", itemId: "reply", role: "assistant", text: "Hello", final: true });
        await vi.waitFor(async () => expect(await runsRepo.findArtifactsByRun(h.run.id)).toHaveLength(1));
        const [artifact] = await runsRepo.findArtifactsByRun(h.run.id);
        expect(artifact).toMatchObject({ content: "Hello", metadata: {
          streamId: first.event.streamId, voiceStartedAt: first.ts, voice: true,
        } });
        const previews = send.mock.calls.filter(([channel]) => channel === CHANNELS.runs.ephemeralEvent).map(([, data]) => data);
        expect(previews).toHaveLength(2);
        expect(previews[1]).toMatchObject({ ts: first.ts, event: { content: "Hello", metadata: { streaming: false } } });
        h.voice({ type: "transcript", itemId: "input", role: "user", text: "Next", final: false });
        expect(send.mock.calls.at(-1)?.[1]).toMatchObject({ event: { kind: "user-prompt", metadata: { source: "user" } } });
      } finally { await runsService.stopRealtime(h.payload); off(); }
    });

    it("enforces account, archived and provider guards before starting", async () => {
      const h = voiceFixture();
      const callsBefore = vi.mocked(createWorkAdapter).mock.calls.length;
      await expect(runsService.startRealtime({ ...h.payload, accountId: "another" })).rejects.toThrow("this account");
      await expect(runsService.stopRealtime({ ...h.payload, accountId: "another" })).rejects.toThrow("this account");
      await expect(runsService.startRealtime({ ...h.payload, sdp: "bad" })).rejects.toThrow("Invalid voice");
      await runsRepo.archiveRun(h.run.id);
      await expect(runsService.startRealtime(h.payload)).rejects.toThrow("Unarchive");
      await runsRepo.unarchiveRun(h.run.id);
      const other = createRun(db, { providerId: "claude_code", mode: "chat", sessionId: "other" });
      await expect(runsService.startRealtime({ ...h.payload, runId: other.id })).rejects.toThrow("available for Codex");
      expect(vi.mocked(createWorkAdapter).mock.calls.length).toBe(callsBefore);
      expect(h.startRealtime).not.toHaveBeenCalled();
    });

    it("claims one async start and rolls back the claim after a failed start", async () => {
      const h = voiceFixture();
      let reject!: (error: Error) => void;
      h.startRealtime.mockReturnValueOnce(new Promise<void>((_resolve, no) => { reject = no; }));
      const first = runsService.startRealtime(h.payload);
      // Attach the rejection assertion before rejecting the pending RPC.
      const failure = expect(first).rejects.toThrow("Start failed");
      await vi.waitFor(() => expect(h.startRealtime).toHaveBeenCalledOnce());
      await expect(runsService.startRealtime(h.payload)).rejects.toThrow("already active");
      reject(new Error("Start failed"));
      await failure;
      await runsService.startRealtime(h.payload);
      expect(h.startRealtime).toHaveBeenCalledTimes(2);
      await runsService.stopRealtime(h.payload);
    });

    it("recovers run status when native work preparation fails before a session registers", async () => {
      const h = voiceFixture();
      await runsService.startRealtime(h.payload);
      const failure = vi.spyOn(runsRepo, "findRunById").mockRejectedValueOnce(new Error("Preparation failed"));
      await expect(h.work().onTurnStarted("native", "Speech")).rejects.toThrow("Preparation failed");
      failure.mockRestore();
      await h.work().onCompleted({ status: "failed", summary: "Preparation failed" });
      expect((await runsService.getRunById(h.run.id))?.status).toBe("failed");
      expect(runSessionRegistry.get(h.run.id)).toBeUndefined();
      await runsService.stopRealtime(h.payload);
    });

    it("retains the voice claim after a failed stop and ignores stale connection cleanup", async () => {
      const h = voiceFixture();
      await runsService.startRealtime(h.payload);
      await runsService.stopRealtime({ ...h.payload, connectionId: "older-connection" });
      expect(h.stopRealtime).not.toHaveBeenCalled();
      h.stopRealtime.mockRejectedValueOnce(new Error("Stop failed"));
      await expect(runsService.stopRealtime(h.payload)).rejects.toThrow("Stop failed");
      await expect(runsService.startRealtime(h.payload)).rejects.toThrow("already active");
      await expect(runsService.continueRun({ runId: h.run.id, accountId: "default", message: "Text" })).rejects.toThrow("End voice chat");
      await runsService.stopRealtime(h.payload);
      expect(h.stopRealtime).toHaveBeenCalledTimes(2);
      await runsService.startRealtime(h.payload);
      await runsService.stopRealtime(h.payload);
    });

    it("cancels a stop during service preparation without opening a late native call", async () => {
      const h = voiceFixture();
      let finishPreparation!: (value: never[]) => void;
      const turnRead = vi.spyOn(runsRepo, "findTurnsByRun").mockReturnValueOnce(
        new Promise((resolve) => { finishPreparation = resolve; }));
      const runRead = vi.spyOn(runsRepo, "findRunById");
      try {
        const starting = runsService.startRealtime(h.payload);
        await vi.waitFor(() => expect(turnRead).toHaveBeenCalledOnce());
        let stopped = false;
        const stopping = runsService.stopRealtime(h.payload).then(() => { stopped = true; });
        await vi.waitFor(() => expect(runRead).toHaveBeenCalledTimes(2));
        expect(stopped).toBe(false);
        finishPreparation([]);
        await Promise.all([starting, stopping]);
        expect(h.startRealtime).not.toHaveBeenCalled();
        expect(h.stopRealtime).not.toHaveBeenCalled();
        await runsService.startRealtime(h.payload);
        expect(h.startRealtime).toHaveBeenCalledOnce();
        await runsService.stopRealtime(h.payload);
      } finally { turnRead.mockRestore(); runRead.mockRestore(); }
    });

    it("reports a missing stop capability instead of confirming an active call ended", async () => {
      const h = voiceFixture();
      await runsService.startRealtime(h.payload);
      vi.mocked(createWorkAdapter).mockReturnValue({ startRealtime: h.startRealtime } as never);
      await expect(runsService.stopRealtime(h.payload)).rejects.toThrow("closure is unavailable");
      await expect(runsService.startRealtime(h.payload)).rejects.toThrow("already active");
      vi.mocked(createWorkAdapter).mockReturnValue({ startRealtime: h.startRealtime, stopRealtime: h.stopRealtime } as never);
      await runsService.stopRealtime(h.payload);
    });
  });

  describe("conversation settings", () => {
    afterEach(() => { vi.mocked(gitService.getHeadSha).mockClear(); });
    it("saves paired-device preferences without changing a running chat or another chat", async () => {
      const original = { permissionMode: "default", apiKey: "private", additionalDirectories: ["/tmp"], conversationSettings: { model: "original", config: { permissionMode: "default" } } };
      const first = createRun(db, { model: "original", status: "running", configSnapshot: JSON.stringify(original) });
      const second = createRun(db, { model: "other", configSnapshot: JSON.stringify(original) });
      const before = await runsService.getRunById(first.id);
      const settings = { model: "next", config: { permissionMode: "plan", modelReasoningEffort: "high" } };
      const events: unknown[] = [];
      const detach = registerEventSink({ kind: "test", send(channel, payload) { if (channel === CHANNELS.runs.updated) events.push(payload); } });
      try {
        expect(await runsService.updateConversationSettings(first.id, settings)).toEqual(settings);
        const updated = await runsService.getRunById(first.id);
        expect(updated).toMatchObject({ model: "original", status: "running", updatedAt: before?.updatedAt, configSnapshot: { ...original, conversationSettings: settings } });
        expect((await runsService.getRunById(second.id))?.configSnapshot).toEqual(original);
        expect(events).toEqual([{ runId: first.id, ts: expect.any(Number) }]);
      } finally { detach(); }
    });

    it("refuses missing or invalid paired-device settings before mutation", async () => {
      const run = createRun(db);
      await expect(runsService.updateConversationSettings("missing", { model: "m", config: {} })).rejects.toThrow("Run not found");
      for (const settings of [undefined, null, { model: "m", config: { apiKey: "secret" } }, { model: "m", config: { permissionMode: "workspace-write" } }]) {
        await expect(runsService.updateConversationSettings(run.id, settings as never)).rejects.toThrow();
      }
      expect((await runsService.getRunById(run.id))?.configSnapshot).toBeNull();
    });
    it.each(["ultra", "FutureEffort"])("preserves Codex effort %j through saved settings, queued continuation, and fork", async (effort) => {
      const waitUntilIdle = (runId: string) => vi.waitFor(async () => {
        expect((await runsService.getRunById(runId))?.status).toBe("succeeded");
        expect(runSessionRegistry.get(runId)).toBeUndefined();
      });
      createProvider(db, { id: "codex" });
      createWorkspace(db, { id: "codex-settings-workspace" });
      createSpace(db, { id: "codex-settings-space", providerId: "codex", mode: "developer" });
      const startRun = vi.fn().mockResolvedValue({ status: "succeeded" });
      const continueRun = vi.fn().mockResolvedValue({ status: "succeeded" });
      const forkRun = vi.fn().mockResolvedValue({ status: "succeeded" });
      vi.mocked(createWorkAdapter).mockReturnValue({ startRun, continueRun, forkRun,
        canResumeSession: vi.fn().mockResolvedValue(true) } as never);
      const settings = { model: "server-model", config: { modelReasoningEffort: effort, thinkingMode: true } };
      const created = await runsService.executeRun({
        accountId: "default", providerId: "codex", spaceId: "codex-settings-space",
        workspaceId: "codex-settings-workspace", goal: "hello", conversationSettings: settings,
        clientPromptId: "local-start",
      });
      await waitUntilIdle(created.runId);
      expect(startRun.mock.calls[0][0]).toMatchObject({ model: settings.model, configSnapshot: settings.config, clientPromptId: "local-start" });
      expect((await runsService.getRunById(created.runId))?.configSnapshot?.conversationSettings).toMatchObject(settings);

      const next = { ...settings, config: { ...settings.config, modelReasoningEffort: effort === "ultra" ? "FutureEffort" : "ultra" } };
      await runsService.updateConversationSettings(created.runId, next);
      await runsService.continueRun({ runId: created.runId, accountId: "default", message: "Queued", conversationSettings: settings, clientPromptId: "local-continue" });
      await waitUntilIdle(created.runId);
      expect(continueRun.mock.calls[0][0]).toMatchObject({ configSnapshot: settings.config, clientPromptId: "local-continue" });
      expect((await runsService.getRunById(created.runId))?.configSnapshot?.conversationSettings).toMatchObject(next);
      await runsService.continueRun({ runId: created.runId, accountId: "default", message: "Use saved settings" });
      await waitUntilIdle(created.runId);
      expect(continueRun.mock.calls[1][0]).toMatchObject({ configSnapshot: next.config });
      const fork = await runsService.forkRun({ sourceRunId: created.runId, accountId: "default", message: "Fork" });
      await waitUntilIdle(fork.runId);
      expect(forkRun.mock.calls[0][0]).toMatchObject({ configSnapshot: next.config });
      expect((await runsService.getRunById(fork.runId))?.configSnapshot?.conversationSettings).toMatchObject(next);
    });

    it("keeps two chats isolated through provider changes, continuation, and fork", async () => {
      createProvider(db, { id: "codex" });
      createWorkspace(db, { id: "settings-workspace" });
      createSpace(db, { id: "settings-space", providerId: "codex", mode: "developer" });
      const startRun = vi.fn().mockResolvedValue({ status: "succeeded" });
      const continueRun = vi.fn().mockResolvedValue({ status: "succeeded" });
      const forkRun = vi.fn().mockResolvedValue({ status: "succeeded" });
      vi.mocked(createWorkAdapter).mockReturnValue({ startRun, continueRun, forkRun,
        canResumeSession: vi.fn().mockResolvedValue(true) } as any);
      const a = { model: "model-a", config: { sandboxMode: "workspace-write", modelReasoningEffort: "low", thinkingMode: true } };
      const b = { model: "model-b", config: { sandboxMode: "danger-full-access", modelReasoningEffort: "high" } };
      const payload = { accountId: "default", providerId: "codex", spaceId: "settings-space", workspaceId: "settings-workspace", goal: "hello" };
      const first = await runsService.executeRun({ ...payload, conversationSettings: a });
      await flushBackground();
      const second = await runsService.executeRun({ ...payload, conversationSettings: b });
      await flushBackground();
      expect(startRun.mock.calls[1][0].configSnapshot.thinkingMode).toBe(true);
      await db.update(providers).set({ config: JSON.stringify({ sandboxMode: "read-only", modelReasoningEffort: "medium" }) }).where(eq(providers.id, "codex"));
      await runsService.continueRun({ runId: first.runId, accountId: "default", message: "continue" });
      await flushBackground();
      expect(continueRun.mock.calls[0][0]).toMatchObject({ model: "model-a", configSnapshot: a.config });
      expect((await runsService.getRunById(second.runId))?.configSnapshot?.conversationSettings).toMatchObject(b);
      await runsService.continueRun({ runId: first.runId, accountId: "default", message: "queued snapshot", conversationSettings: b });
      await flushBackground();
      expect(continueRun.mock.calls[1][0]).toMatchObject({ model: "model-b", configSnapshot: b.config });
      expect((await runsService.getRunById(first.runId))?.configSnapshot?.conversationSettings).toMatchObject(a);
      await runsService.updateRun(first.runId, { conversationSettings: { model: "model-c", config: { ...a.config, modelReasoningEffort: "", thinkingMode: false } } });
      const restored = await runsService.getRunById(first.runId);
      expect(restored?.model).toBe("model-a");
      expect(restored?.configSnapshot?.conversationSettings).toMatchObject({ model: "model-c", config: { modelReasoningEffort: "", thinkingMode: false } });
      await runsService.continueRun({ runId: first.runId, accountId: "default", message: "reasoning off" });
      await flushBackground();
      expect(continueRun.mock.calls[2][0]).toMatchObject({ model: "model-c", configSnapshot: { sandboxMode: "workspace-write", modelReasoningEffort: "", thinkingMode: false } });
      const fork = await runsService.forkRun({ sourceRunId: first.runId, accountId: "default", message: "fork" });
      await flushBackground();
      expect(forkRun.mock.calls[0][0]).toMatchObject({ model: "model-c", configSnapshot: { modelReasoningEffort: "", thinkingMode: false } });
      expect((await runsService.getRunById(fork.runId))?.configSnapshot?.conversationSettings).toMatchObject({ model: "model-c" });
    });

    it("changes the next-message preferences without changing an active turn or its snapshot", async () => {
      createRun(db, { id: "settings-live", model: "original", status: "running", configSnapshot: JSON.stringify({ permissionMode: "default", outputStyle: "Concise", additionalDirectories: ["/tmp"] }) });
      const updated = await runsService.updateRun("settings-live", { conversationSettings: { model: "next", config: { permissionMode: "plan", modelReasoningEffort: "high" } } });
      expect(updated).toMatchObject({ status: "running", model: "original", configSnapshot: {
        permissionMode: "default", outputStyle: "Concise", additionalDirectories: ["/tmp"],
        conversationSettings: { model: "next", config: { permissionMode: "plan", modelReasoningEffort: "high" } },
      } });
    });

    it("rejects invalid modes, effort, and non-run configuration", async () => {
      createRun(db, { id: "settings-validate" });
      for (const config of [{ permissionMode: "workspace-write" }, { modelReasoningEffort: "expensive" }, { apiKey: "secret" }]) {
        await expect(runsService.updateRun("settings-validate", { conversationSettings: { model: "test", config } as any })).rejects.toThrow();
      }
      expect((await runsService.getRunById("settings-validate"))?.configSnapshot).toBeNull();
    });
  });
  describe("getAllRuns", () => {
    it("returns empty array when no runs", async () => {
      const result = await runsService.getAllRuns();
      expect(result).toEqual([]);
    });

    it("returns all runs", async () => {
      createRun(db, { id: "r1" });
      createRun(db, { id: "r2" });

      const result = await runsService.getAllRuns();
      expect(result).toHaveLength(2);
    });

    it("respects limit parameter", async () => {
      createRun(db, { id: "r1" });
      createRun(db, { id: "r2" });
      createRun(db, { id: "r3" });

      const result = await runsService.getAllRuns(2);
      expect(result).toHaveLength(2);
    });

    it("returns error when repo throws", async () => {
      vi.spyOn(runsRepo, "findAllRuns").mockRejectedValueOnce(new Error("db error"));
      await expect(runsService.getAllRuns()).rejects.toThrow("db error");
    });
  });

  describe("listArchivedRuns", () => {
    it("returns archived runs enriched with their workspace", async () => {
      createWorkspace(db, { id: "ws1", name: "Website" });
      createRun(db, {
        id: "r1",
        workspaceId: "ws1",
        isArchived: true,
      });
      createRun(db, { id: "r2" });

      const result = await runsService.listArchivedRuns();

      expect(result).toHaveLength(1);
      expect(result[0]).toMatchObject({
        id: "r1",
        workspace: { id: "ws1", name: "Website", isArchived: false },
      });
    });

    it("keeps archived runs whose workspace is no longer attached", async () => {
      createRun(db, { id: "r1", isArchived: true });

      const [result] = await runsService.listArchivedRuns();

      expect(result.workspace).toBeNull();
      expect(result.collection).toBeNull();
    });

    it("labels a workspace with its project's icon", async () => {
      createProject(db, { id: "p1", name: "Mains", icon: "icon:rocket" });
      createWorkspace(db, { id: "ws1", name: "Website", projectId: "p1" });
      createRun(db, { id: "r1", workspaceId: "ws1", isArchived: true });

      const [result] = await runsService.listArchivedRuns();

      expect(result.workspace).toMatchObject({ id: "ws1", icon: "icon:rocket" });
    });

    it("labels a chat with the Collection it is filed under", async () => {
      createCollection(db, { id: "c1", name: "Life", icon: "emoji:❤️" });
      createRun(db, {
        id: "r1",
        providerId: "claude_code",
        mode: "chat",
        collectionId: "c1",
        isArchived: true,
      });

      const [result] = await runsService.listArchivedRuns();

      expect(result.workspace).toBeNull();
      expect(result.collection).toEqual({
        id: "c1",
        name: "Life",
        icon: "emoji:❤️",
      });
    });

    it("unfiles a chat when its Collection is deleted", async () => {
      createCollection(db, { id: "c1", name: "Life" });
      createRun(db, {
        id: "r1",
        providerId: "claude_code",
        mode: "chat",
        collectionId: "c1",
        isArchived: true,
      });
      // Deleting a Collection detaches its runs (FK ON DELETE SET NULL) — the
      // archived chat outlives the project and falls back to "No project".
      db.delete(collections).where(eq(collections.id, "c1")).run();

      const [result] = await runsService.listArchivedRuns();

      expect(result.collectionId).toBeNull();
      expect(result.collection).toBeNull();
    });

    it("includes the Mate profile and distinct previous providers for an archived chat", async () => {
      const run = createRun(db, {
        id: "mate-chat",
        providerId: "claude_code",
        assistantId: "mate",
        mode: "work",
        isArchived: true,
      });
      db.insert(assistants).values({
        id: "mate",
        accountId: run.accountId,
        name: "Scout",
        avatar: JSON.stringify({ shape: "square", color: "mint" }),
        providerId: run.providerId,
        mode: "work",
        instructions: "",
        spaceId: "space",
        model: "model",
        effort: "medium",
        settings: "{}",
        spaceSnapshot: "{}",
        isArchived: true,
      }).run();
      for (const [turnIndex, handoffProviderId] of ["codex", "cursor", "claude_code", "codex"].entries()) {
        createRunTurn(db, { runId: run.id, turnIndex, metadata: JSON.stringify({ handoffProviderId }) });
      }
      createRunTurn(db, { runId: run.id, turnIndex: 4 });
      createRun(db, { id: "hidden-run", providerId: "cursor", isArchived: true });

      const archived = await runsService.listArchivedRuns();
      expect(archived.find((item) => item.id === run.id)).toMatchObject({
        assistantId: "mate",
        assistant: { id: "mate", name: "Scout", avatar: { shape: "cube", color: "mint" } },
        previousProviderIds: ["cursor", "codex"],
      });

      const visible = await runsService.listArchivedRuns("cursor");
      expect(visible.map((item) => item.id)).toEqual([run.id]);
      expect(visible[0].previousProviderIds).toEqual(["codex"]);
    });
  });

  describe("listActiveRuns", () => {
    const registerSession = (runId: string) => {
      runSessionRegistry.register(runId, {
        runId,
        phase: "active",
        project: vi.fn(),
        abort: vi.fn(),
        finalize: vi.fn(),
        updateBaseRef: vi.fn(),
      });
      return () => runSessionRegistry.unregister(runId);
    };

    it("returns running runs with a live session, labelled with their workspace", async () => {
      createWorkspace(db, { id: "ws1", name: "Website" });
      createRun(db, { id: "r1", workspaceId: "ws1", status: "running" });
      createRun(db, { id: "r2", status: "succeeded" });
      const unregister = registerSession("r1");

      const result = await runsService.listActiveRuns();

      expect(result).toHaveLength(1);
      expect(result[0]).toMatchObject({
        id: "r1",
        workspace: { id: "ws1", name: "Website" },
      });
      unregister();
    });

    it("drops running rows left behind by a crash", async () => {
      createRun(db, { id: "r1", status: "running" });
      // No session registered — the DB says running, the process disagrees.

      expect(await runsService.listActiveRuns()).toEqual([]);
    });

    it("keeps queued runs, which have no session yet", async () => {
      createRun(db, { id: "r1", status: "queued" });

      const result = await runsService.listActiveRuns();

      expect(result.map((run) => run.id)).toEqual(["r1"]);
    });

    it("skips archived runs", async () => {
      createRun(db, { id: "r1", status: "running", isArchived: true });
      const unregister = registerSession("r1");

      expect(await runsService.listActiveRuns()).toEqual([]);
      unregister();
    });

    it("reports a detached run with a null workspace rather than dropping it", async () => {
      createRun(db, { id: "r1", status: "queued" });

      const [result] = await runsService.listActiveRuns();

      expect(result.workspace).toBeNull();
    });
  });

  describe("getRunById", () => {
    it("returns run when found", async () => {
      createRun(db, { id: "r1" });

      const result = (await runsService.getRunById("r1"))!;
      expect(result.id).toBe("r1");
    });

    it("returns error when not found", async () => {
      expect(await runsService.getRunById("nonexistent")).toBeNull();
    });

    it("returns error when repo throws", async () => {
      vi.spyOn(runsRepo, "findRunById").mockRejectedValueOnce(new Error("db error"));
      await expect(runsService.getRunById("r1")).rejects.toThrow("db error");
    });
  });

  describe("getRunsByAccount", () => {
    it("returns runs for account", async () => {
      createRun(db, { id: "r1", accountId: "default" });

      const result = await runsService.getRunsByAccount("default");
      expect(result).toHaveLength(1);
    });

    it("returns empty for unknown account", async () => {
      const result = await runsService.getRunsByAccount("unknown");
      expect(result).toEqual([]);
    });

    it("respects limit parameter", async () => {
      createRun(db, { id: "r1", accountId: "default" });
      createRun(db, { id: "r2", accountId: "default" });
      createRun(db, { id: "r3", accountId: "default" });

      const result = await runsService.getRunsByAccount("default", 2);
      expect(result).toHaveLength(2);
    });

    it("returns error when repo throws", async () => {
      vi.spyOn(runsRepo, "findRunsByAccount").mockRejectedValueOnce(new Error("db error"));
      await expect(runsService.getRunsByAccount("default")).rejects.toThrow("db error");
    });
  });

  describe("getRunsByWorkspace", () => {
    it("returns runs for workspace", async () => {
      const ws = createWorkspace(db, { id: "ws1" });
      createRun(db, { id: "r1", workspaceId: ws.id });

      const result = await runsService.getRunsByWorkspace("ws1");
      expect(result).toHaveLength(1);
    });

    it("returns empty for unknown workspace", async () => {
      const result = await runsService.getRunsByWorkspace("unknown-ws");
      expect(result).toEqual([]);
    });

    it("returns error when repo throws", async () => {
      vi.spyOn(runsRepo, "findRunsByWorkspace").mockRejectedValueOnce(new Error("db error"));
      await expect(runsService.getRunsByWorkspace("ws1")).rejects.toThrow("db error");
    });
  });

  describe("getRunsByStatus", () => {
    it("returns runs filtered by status", async () => {
      createRun(db, { id: "r1", status: "running" });
      createRun(db, { id: "r2", status: "succeeded" });

      const result = await runsService.getRunsByStatus("default", "running");
      expect(result).toHaveLength(1);
      expect(result[0].id).toBe("r1");
    });

    it("returns empty when no runs match status", async () => {
      createRun(db, { id: "r1", status: "running" });

      const result = await runsService.getRunsByStatus("default", "failed");
      expect(result).toEqual([]);
    });

    it("returns error when repo throws", async () => {
      vi.spyOn(runsRepo, "findRunsByStatus").mockRejectedValueOnce(new Error("db error"));
      await expect(runsService.getRunsByStatus("default", "running")).rejects.toThrow("db error");
    });
  });

  describe("createRun", () => {
    it("creates a run and returns id", async () => {
      const result = await runsService.createRun({
        id: "new-run-1",
        accountId: "default",
        providerId: "claude_code",
      });
      expect(result).toBe("new-run-1");
    });

    it("creates a run with all optional fields", async () => {
      const ws = createWorkspace(db, { id: "ws1" });
      const result = await runsService.createRun({
        id: "new-run-2",
        accountId: "default",
        providerId: "claude_code",
        workspaceId: ws.id,
        model: "gpt-4",
        title: "Test run",
        goal: "Do something",
        status: "running",
        systemPrompt: "You are helpful",
      });
      expect(result).toBe("new-run-2");
    });

    it("returns error when repo throws", async () => {
      vi.spyOn(runsRepo, "insertRun").mockRejectedValueOnce(new Error("db error"));
      await expect(runsService.createRun({ id: "fail-run", accountId: "default", providerId: "claude_code", })).rejects.toThrow("db error");
    });
  });

  describe("updateRun", () => {
    it("updates an existing run", async () => {
      createRun(db, { id: "r1", status: "queued" });

      const result = await runsService.updateRun("r1", { status: "running" });
      expect(result.status).toBe("running");
    });

    it("returns error for nonexistent run", async () => {
      await expect(runsService.updateRun("nonexistent", { status: "running" })).rejects.toThrow("Run not found");
    });

    it("updates multiple fields", async () => {
      createRun(db, { id: "r1", status: "queued" });

      const result = await runsService.updateRun("r1", {
        status: "running",
        title: "Updated title",
        model: "claude-3",
      });
      expect(result.status).toBe("running");
      expect(result.title).toBe("Updated title");
      expect(result.model).toBe("claude-3");
    });

    it("returns error when repo throws", async () => {
      vi.spyOn(runsRepo, "updateRun").mockRejectedValueOnce(new Error("db error"));
      await expect(runsService.updateRun("r1", { status: "running" })).rejects.toThrow("db error");
    });
  });

  describe("startRun", () => {
    it("sets status to running", async () => {
      createRun(db, { id: "r1", status: "queued" });

      const result = await runsService.startRun("r1");
      expect(result.status).toBe("running");
    });

    it("sets startedAt timestamp", async () => {
      createRun(db, { id: "r1", status: "queued" });

      const result = await runsService.startRun("r1");
      expect(result.startedAt).toBeTruthy();
    });

    it("returns error for nonexistent run", async () => {
      await expect(runsService.startRun("nonexistent")).rejects.toThrow("Run not found");
    });
  });

  // ─────────────────────────────────────────────────────────────
  // Mode snapshot (work mode) — executeRun resolves the space's mode,
  // stamps it on the run row, and hands the resolved instruction delta
  // to the adapter; continueRun re-applies the stored snapshot.
  // ─────────────────────────────────────────────────────────────
  describe("side chats", () => {
    function setup(providerId: "codex" | "claude_code" = "codex") {
      if (providerId !== "claude_code") createProvider(db, { id: providerId });
      const workspace = createWorkspace(db);
      const space = createSpace(db, { mode: "developer", providerId });
      const parent = createRun(db, { id: "main-chat", workspaceId: workspace.id, mode: "developer",
        title: "Main chat", status: "running", providerId, spaceId: space.id });
      const startRun = vi.fn().mockResolvedValue({ status: "succeeded" });
      const continueRun = vi.fn().mockResolvedValue({ status: "succeeded" });
      vi.mocked(createWorkAdapter).mockReturnValue({ startRun, continueRun } as never);
      const input = { accountId: "default", workspaceId: workspace.id, providerId, spaceId: space.id,
        goal: "What does that mean?", mode: "developer" as const, sideChatParentId: parent.id };
      return { startRun, continueRun, workspace, input, parent };
    }

    it.each(["codex", "claude_code"] as const)("uses the read-only harness on %s on send and resume without claiming the parent", async provider => {
      const { startRun, continueRun, workspace, input, parent } = setup(provider);
      const config = provider === "codex" ? { sandboxMode: "danger-full-access", permissionProfile: ":danger-full-access",
        planMode: true, goalMode: true } : { permissionMode: "bypassPermissions" };
      const conversationSettings = { model: "model", config };
      const { runId } = await runsService.executeRun({ ...input, conversationSettings });
      await flushBackground();
      expect(runId).not.toBe(parent.id);
      expect(await runsService.getRunById(parent.id)).toMatchObject({ status: "running" });
      expect(await runsService.getRunById(runId)).toMatchObject({ workspaceId: workspace.id,
        mode: "developer", sideChatParentId: parent.id });
      expect(startRun.mock.calls[0][0].context[0].content).toContain("Main chat");
      expect((await runsService.readMentionedChat(runId, { chatId: parent.id })).chat.running).toBe(true);
      await runsService.continueRun({ accountId: "default", runId, message: "And why?", conversationSettings });
      await flushBackground();
      for (const request of [startRun.mock.calls[0][0], continueRun.mock.calls[0][0]]) {
        expect(request).toMatchObject({ mode: "chat", mateMcpServers: [], mateApprovalMode: "never",
          execution: { cwd: workspace.rootPath }, toolPolicy: { disallowedTools: expect.arrayContaining(["Write", "Edit", "Bash"]) } });
        const policy = provider === "codex" ? { sandboxMode: "read-only", permissionProfile: "", planMode: false, goalMode: false }
          : { permissionMode: "default" };
        expect(request.configSnapshot).toMatchObject({ ...policy, conversationSettings: { config: policy } });
      }
      expect(gitService.captureDiffSnapshot).not.toHaveBeenCalled();
    });

    it("shows a side chat only under its parent and retires both histories together", async () => {
      const { input, parent, workspace } = setup();
      const { runId } = await runsService.executeRun(input);
      await flushBackground();
      const query = { accountId: "default", mode: "developer" as const };
      const children = () => runsService.listRecentRuns({ ...query, sideChatParentId: parent.id });
      expect((await children()).map(chat => chat.id)).toEqual([runId]);
      expect((await runsService.listRecentRuns(query)).map(chat => chat.id)).toEqual([parent.id]);
      expect((await runsRepo.findRunsByWorkspace(workspace.id)).map(chat => chat.id)).toEqual([parent.id]);
      expect(runsRepo.listCodeProjectChats("default", [workspace.id], null).chats.map(chat => chat.id)).toEqual([parent.id]);
      await runsRepo.updateRun(parent.id, { status: "succeeded" });
      await runsService.archiveRun(parent.id);
      expect(await children()).toHaveLength(0);
      expect((await runsRepo.findRunById(runId))?.isArchived).toBe(true);
      expect((await runsRepo.findArchivedRuns()).map(chat => chat.id)).toEqual([parent.id]);
      await runsService.unarchiveRun(parent.id);
      expect((await children()).map(chat => chat.id)).toEqual([runId]);
      await runsService.deleteRun(parent.id);
      expect(await runsRepo.findRunById(runId)).toBeNull();
    });

    it("keeps both chats intact while a side response is starting", async () => {
      const { input, parent } = setup();
      const { runId } = await runsService.executeRun(input);
      await flushBackground();
      await runsRepo.updateRun(parent.id, { status: "succeeded" });
      const release = claimRunResponse(runId);
      try {
        await expect(runsService.archiveRun(parent.id)).rejects.toThrow("Stop active responses");
        await expect(runsService.deleteRun(parent.id)).rejects.toThrow("Stop active responses");
        expect((await runsRepo.findRunById(parent.id))?.isArchived).toBe(false);
        expect((await runsRepo.findRunById(runId))?.sideChatParentId).toBe(parent.id);
      } finally { release(); }
    });

    it("rejects mismatched sources, nested side chats, and unsupported providers", async () => {
      const { input, parent, startRun } = setup();
      for (const override of [{ accountId: "foreign" }, { workspaceId: "other" }, { sideChatParentId: "missing" },
        { providerId: "pi" }, { assistantId: "mate" }]) {
        await expect(runsService.executeRun({ ...input, ...override })).rejects.toThrow();
      }
      expect(startRun).not.toHaveBeenCalled();
      const { runId } = await runsService.executeRun(input);
      await flushBackground();
      await expect(runsService.executeRun({ ...input, sideChatParentId: runId })).rejects.toThrow();
      await runsRepo.archiveRun(parent.id);
      await expect(runsService.executeRun(input)).rejects.toThrow();
      expect(startRun).toHaveBeenCalledTimes(1);
    });
  });

  describe("executeRun mode snapshot", () => {
    beforeEach(() => {
      vi.mocked(gitService.getHeadSha).mockClear();
    });
    function mockStartAdapter() {
      const startRun = vi.fn().mockResolvedValue({ status: "succeeded" });
      vi.mocked(createWorkAdapter).mockReturnValue({ startRun } as any);
      return startRun;
    }

    it("takes the approval surface from this turn's caller, never a Pulse or saved conversation setting", async () => {
      const providerId = "claude_code";
      const space = createSpace(db, { providerId, mode: "work" });
      const startRun = vi.fn().mockResolvedValue({ status: "succeeded" });
      const continueRun = vi.fn().mockResolvedValue({ status: "succeeded" });
      vi.mocked(createWorkAdapter).mockReturnValue({ startRun, continueRun } as never);
      const launch = { accountId: "default", spaceId: space.id, providerId, goal: "Review",
        configSnapshot: { permissionMode: "auto", interactive: true, askWhenAutoModeCannotCheck: true } };
      const { runId } = await runsService.executeRun(launch);
      await flushBackground();
      expect(startRun.mock.calls[0][0]).toMatchObject({ mode: "work", interactive: false });
      const followUp = { runId, accountId: "default", message: "Continue" };
      await runsService.continueRun(followUp, undefined, "interactive");
      await flushBackground();
      expect(continueRun.mock.calls[0][0].interactive).toBe(true);
      await runsService.continueRun(followUp);
      await flushBackground();
      expect(continueRun.mock.calls[1][0].interactive).toBe(false);
      await runsService.executeRun(launch, undefined, "interactive");
      await flushBackground();
      expect(startRun.mock.calls[1][0].interactive).toBe(true);
    });

    it.each(["claude_code", "codex"] as const)("keeps Atlas instructions separate from %s user prompts on start, continue and fork", async (providerId) => {
      if (providerId === "codex") createProvider(db, { id: providerId });
      const space = createSpace(db, { providerId, mode: "work", systemPrompt: "Answer in Turkish." });
      const page = await atlasService.createPage({ accountId: "default", title: "Notes", markdown: "Existing content" });
      const startRun = vi.fn(async (request, onEvent) => {
        await emitUserPromptArtifact(onEvent, request.goal);
        return { status: "succeeded" };
      });
      const continueRun = vi.fn(async (request, onEvent) => {
        await emitUserPromptArtifact(onEvent, request.message);
        return { status: "succeeded" };
      });
      const forkRun = vi.fn(async (request, onEvent) => {
        await emitUserPromptArtifact(onEvent, request.message);
        return { status: "succeeded" };
      });
      vi.mocked(createWorkAdapter).mockReturnValue({ startRun, continueRun, forkRun } as never);
      const { runId } = await runsService.executeRun({ accountId: "default", spaceId: space.id, providerId,
        goal: "hi", atlasPageId: page.item.id });
      await flushBackground();
      expect(startRun.mock.calls[0][0]).toMatchObject({ goal: "hi", configSnapshot: { atlasPageId: page.item.id } });
      expect(startRun.mock.calls[0][0].extraInstructions).toContain(`pageId: ${page.item.id}`);
      expect(startRun.mock.calls[0][0].extraInstructions).toContain("Answer in Turkish.");
      expect(startRun.mock.calls[0][0].extraInstructions).toContain("AtlasReadPage");
      expect(startRun.mock.calls[0][0].extraInstructions).toContain(`[Page title](/atlas/${page.item.id})`);
      expect((await runsService.getRunById(runId))?.goal).toBe("hi");

      await atlasService.savePage({ accountId: "default", id: page.item.id, expectedVersion: 1,
        title: "Renamed notes", markdown: "Updated content" });
      await runsService.continueRun({ runId, accountId: "default", message: "expand this" });
      await flushBackground();
      expect(continueRun.mock.calls[0][0].message).toBe("expand this");
      expect(continueRun.mock.calls[0][0].extraInstructions).toContain('"Renamed notes"');
      expect(continueRun.mock.calls[0][0].extraInstructions).toContain("current version: 2");
      expect((await runsRepo.findArtifactsByRun(runId)).filter((row) => row.metadata?.source === "user")
        .map((row) => row.content)).toEqual(["hi", "expand this"]);

      const fork = await runsService.forkRun({ sourceRunId: runId, accountId: "default", message: "try another approach" });
      await flushBackground();
      expect(forkRun.mock.calls[0][0]).toMatchObject({ message: "try another approach", configSnapshot: { atlasPageId: page.item.id } });
      expect(forkRun.mock.calls[0][0].extraInstructions).toContain(`pageId: ${page.item.id}`);
      expect((await runsRepo.findArtifactsByRun(fork.runId)).filter((row) => row.metadata?.source === "user")
        .map((row) => row.content)).toEqual(["try another approach"]);
    });

    it("validates Atlas page ownership before opening a run and cannot retarget an existing page chat", async () => {
      const space = createSpace(db, { providerId: "claude_code", mode: "work" });
      const page = await atlasService.createPage({ accountId: "default", title: "First" });
      const other = await atlasService.createPage({ accountId: "default", title: "Second" });
      createAccount(db, { id: "other" });
      const foreign = await atlasService.createPage({ accountId: "other", title: "Private" });
      const startRun = mockStartAdapter();
      const payload = { accountId: "default", spaceId: space.id, providerId: "claude_code", goal: "hi" };
      await expect(runsService.executeRun({ ...payload, atlasPageId: foreign.item.id })).rejects.toThrow("Page unavailable");
      expect(startRun).not.toHaveBeenCalled();
      expect(await runsService.getRunsByAccount("default")).toEqual([]);
      const { runId } = await runsService.executeRun({ ...payload, atlasPageId: page.item.id });
      await flushBackground();
      await expect(runsService.continueRun({ runId, accountId: "default", message: "hi", atlasPageId: other.item.id }))
        .rejects.toThrow("Conversation belongs to another Atlas page");
      expect((await runsService.getRunById(runId))?.status).toBe("succeeded");
    });

    it("adds separate page instructions when continuing a page chat created before page identity was stored", async () => {
      const space = createSpace(db, { providerId: "claude_code", mode: "work" });
      const page = await atlasService.createPage({ accountId: "default", title: "Existing page" });
      const run = createRun(db, { providerId: "claude_code", spaceId: space.id, mode: "work", status: "succeeded" });
      const continueRun = vi.fn().mockResolvedValue({ status: "succeeded" });
      vi.mocked(createWorkAdapter).mockReturnValue({ continueRun } as never);
      await runsService.continueRun({ runId: run.id, accountId: "default", message: "only my message", atlasPageId: page.item.id });
      await flushBackground();
      expect(continueRun.mock.calls[0][0]).toMatchObject({ message: "only my message", configSnapshot: { atlasPageId: page.item.id } });
      expect(continueRun.mock.calls[0][0].extraInstructions).toContain(`pageId: ${page.item.id}`);
      expect((await runsService.getRunById(run.id))?.configSnapshot?.atlasPageId).toBe(page.item.id);
    });

    it.each([
      ["claude_code", "chat"], ["claude_code", "developer"],
      ["codex", "chat"], ["codex", "developer"],
    ] as const)("runs Work locally from %s/%s without changing the Space's next ordinary run", async (providerId, savedMode) => {
      if (providerId === "codex") createProvider(db, { id: providerId });
      const space = createSpace(db, { providerId, mode: savedMode });
      const startRun = mockStartAdapter();
      const payload = { accountId: "default", spaceId: space.id, providerId, goal: "Edit an Atlas page" };
      const { runId } = await runsService.executeRun({ ...payload, mode: "work" });
      await flushBackground();
      expect(await runsService.getRunById(runId)).toMatchObject({ mode: "work", spaceId: space.id, workspaceId: null });
      expect(startRun.mock.calls[0][0]).toMatchObject({ mode: "work", execution: { workspaceId: null } });
      expect(startRun.mock.calls[0][0].extraInstructions).toContain("non-technical");
      expect((await spaceService.getById(space.id))?.mode).toBe(savedMode);

      const workspace = savedMode === "developer" ? createWorkspace(db) : undefined;
      const ordinary = await runsService.executeRun({ ...payload, workspaceId: workspace?.id });
      await flushBackground();
      expect((await runsService.getRunById(ordinary.runId))?.mode).toBe(savedMode);
      expect(startRun.mock.calls[1][0].mode).toBe(savedMode);
    });

    it.each([
      { providerId: "claude_code", mode: "invalid", error: "Invalid run mode" },
      { providerId: "cursor", mode: "work", error: "does not support work mode" },
    ] as const)("rejects unsupported explicit mode $mode for $providerId before starting a run", async ({ providerId, mode, error }) => {
      createProvider(db, { id: providerId });
      const space = createSpace(db, { providerId, mode: "developer" });
      const startRun = mockStartAdapter();
      await expect(runsService.executeRun({ accountId: "default", providerId, spaceId: space.id,
        goal: "Edit a page", mode: mode as "work" })).rejects.toThrow(error);
      expect(startRun).not.toHaveBeenCalled();
      expect(await runsService.getRunsByAccount("default")).toEqual([]);
    });

    it("only allows Codex to start Atlas image conversations", async () => {
      createProvider(db, { id: "cursor" });
      const startRun = mockStartAdapter();
      for (const providerId of ["cursor", "claude_code"] as const) {
        const space = createSpace(db, { providerId, mode: "developer" });
        const payload = { accountId: "default", providerId, spaceId: space.id, mode: "work" as const, goal: "Draw a mountain" };
        await expect(runsService.executeRun({ ...payload, atlasImage: true })).rejects.toThrow("requires a Codex");
        await expect(runsService.executeRun({ ...payload, configSnapshot: { atlasImage: true } })).rejects.toThrow("requires a Codex");
      }
      expect(startRun).not.toHaveBeenCalled();
      expect(await runsService.getRunsByAccount("default")).toEqual([]);
    });

    it("keeps previous Cursor image runs readable without accepting new turns or forks", async () => {
      createProvider(db, { id: "cursor" });
      const space = createSpace(db, { providerId: "cursor", mode: "developer" });
      const run = createRun(db, { providerId: "cursor", spaceId: space.id, mode: "work", status: "succeeded",
        configSnapshot: JSON.stringify({ atlasImage: true }) });
      const input = { accountId: "default", message: "Make it snowy" };
      expect(await runsService.canResumeRun(run.id)).toBe(false);
      await expect(runsService.continueRun({ runId: run.id, ...input })).rejects.toThrow("read-only");
      await expect(runsService.forkRun({ sourceRunId: run.id, ...input })).rejects.toThrow("read-only");
      expect(await runsService.getRunById(run.id)).toMatchObject({ providerId: "cursor", status: "succeeded" });
    });

    it("starts and resumes a Codex Atlas image run from a Developer Space", async () => {
      createProvider(db, { id: "codex" });
      const space = createSpace(db, { providerId: "codex", mode: "developer" });
      const collection = createCollection(db);
      const startRun = vi.fn().mockResolvedValue({ status: "succeeded" });
      const continueRun = vi.fn().mockResolvedValue({ status: "succeeded" });
      vi.mocked(createWorkAdapter).mockReturnValue({ startRun, continueRun } as never);
      const payload = { accountId: "default", spaceId: space.id, providerId: "codex", mode: "work" as const,
        collectionId: collection.id, goal: "Generate an image of a mountain" };

      const { runId } = await runsService.executeRun({ ...payload, atlasImage: true });
      await flushBackground();
      expect(await runsService.getRunById(runId)).toMatchObject({
        providerId: "codex", mode: "work", spaceId: space.id, workspaceId: null,
        collectionId: collection.id, configSnapshot: { atlasImage: true },
      });
      expect(startRun).toHaveBeenCalledOnce();
      expect(startRun.mock.calls[0][0]).toMatchObject({ goal: payload.goal, mode: "work",
        execution: { workspaceId: null }, configSnapshot: { atlasImage: true } });
      await runsService.continueRun({ runId, accountId: "default", message: "Make it snowy" });
      await flushBackground();
      expect(continueRun.mock.calls[0][0]).toMatchObject({ message: "Make it snowy", mode: "work",
        execution: startRun.mock.calls[0][0].execution, configSnapshot: { atlasImage: true } });
      expect((await spaceService.getById(space.id))?.mode).toBe("developer");
    });

    it("snapshots work mode from the space and passes the delta to the adapter", async () => {
      createSpace(db, {
        id: "sp-work",
        accountId: "default",
        providerId: "claude_code",
        mode: "work",
      });
      const startRun = mockStartAdapter();

      const { runId } = await runsService.executeRun({
        accountId: "default",
        spaceId: "sp-work",
        providerId: "claude_code",
        goal: "write a report",
      });
      await flushBackground();

      const run = await runsService.getRunById(runId);
      expect(run?.mode).toBe("work");
      expect(run?.workspaceId).toBeNull();
      const request = startRun.mock.calls[0][0];
      expect(request.mode).toBe("work");
      expect(request.execution.workspaceId).toBeNull();
      expect(request.execution.cwd).toContain(`/runs/${runId}/work`);
      expect(request.extraInstructions).toContain("non-technical");
      expect(gitService.getHeadSha).not.toHaveBeenCalled();
    });

    it("rejects a Workspace on a new Work run", async () => {
      createWorkspace(db, { id: "ws-work" });
      createSpace(db, {
        id: "sp-work-with-workspace",
        accountId: "default",
        providerId: "claude_code",
        mode: "work",
      });
      mockStartAdapter();

      await expect(
        runsService.executeRun({
          accountId: "default",
          workspaceId: "ws-work",
          spaceId: "sp-work-with-workspace",
          providerId: "claude_code",
          goal: "write a report",
        }),
      ).rejects.toThrow("do not use a workspace");
    });

    it("stores optional Collection membership for a Work run", async () => {
      createSpace(db, {
        id: "sp-collected-work",
        accountId: "default",
        providerId: "claude_code",
        mode: "work",
      });
      createCollection(db, { id: "collection-work" });
      mockStartAdapter();

      const { runId } = await runsService.executeRun({
        accountId: "default",
        collectionId: "collection-work",
        spaceId: "sp-collected-work",
        providerId: "claude_code",
        goal: "write a report",
      });

      expect((await runsService.getRunById(runId))?.collectionId).toBe(
        "collection-work",
      );
      await flushBackground();
    });

    it("gives the provider a short project resource list without changing the user message", async () => {
      createProvider(db, { id: "codex", displayName: "Codex" });
      createSpace(db, {
        id: "sp-project-context",
        accountId: "default",
        providerId: "codex",
        mode: "work",
      });
      createCollection(db, { id: "collection-project-context" });
      const source = await collectionsService.addSource({
        accountId: "default",
        collectionId: "collection-project-context",
        kind: "text",
        name: "Research.md",
        text: "Relevant project notes",
      });
      const startRun = mockStartAdapter();

      await runsService.executeRun({
        accountId: "default",
        collectionId: "collection-project-context",
        spaceId: "sp-project-context",
        providerId: "codex",
        goal: "summarize the notes",
      });
      await flushBackground();

      const request = startRun.mock.calls[0][0];
      expect(request.goal).toBe("summarize the notes");
      expect(request.context).toBeUndefined();
      const canonicalPath = `/tmp/mains-test/userData/collections/collection-project-context/sources/${source.id}/content.md`;
      expect(request.extraInstructions).toContain(`./collection-sources/${source.id}/content.md`);
      expect(statSync(canonicalPath).isFile())
        .toBe(true);
      expect(lstatSync(`${request.execution.cwd}/collection-sources`).isSymbolicLink()).toBe(true);
      expect(() => statSync(`${request.execution.cwd}/project-resources`)).toThrow();
      rmSync(request.execution.cwd, { recursive: true, force: true });
      rmSync("/tmp/mains-test/userData/collections/collection-project-context", { recursive: true, force: true });
    });

    it.each(["running", "failed"] as const)("informs the Code agent when workspace setup is %s", async (state) => {
      createWorkspace(db, { id: "ws-setup", accountId: "default" });
      createSpace(db, { id: "space-setup", accountId: "default", providerId: "claude_code", mode: "developer" });
      const workspace = await workspaceService.get("ws-setup");
      const get = vi.spyOn(workspaceService, "get").mockResolvedValue({ ...workspace!, setup: { state, attemptId: "attempt" } });
      try {
        const startRun = mockStartAdapter();
        await runsService.executeRun({
          accountId: "default", workspaceId: "ws-setup", spaceId: "space-setup",
          providerId: "claude_code", goal: "fix the bug",
        });
        await flushBackground();
        const instructions = startRun.mock.calls[0][0].extraInstructions;
        expect(instructions).toContain("WaitForWorkspaceSetup");
        expect(instructions).toContain(state === "running" ? "running in parallel" : "setup failed");
        expect(instructions).not.toContain("attempt");
      } finally {
        get.mockRestore();
      }
    });

    it("runs Developer mode with no delta from a valid Developer space", async () => {
      createWorkspace(db, { id: "ws-dev", accountId: "default" });
      createSpace(db, {
        id: "sp-dev",
        accountId: "default",
        providerId: "claude_code",
        mode: "developer",
      });
      const startRun = mockStartAdapter();

      const { runId } = await runsService.executeRun({
        accountId: "default",
        workspaceId: "ws-dev",
        spaceId: "sp-dev",
        providerId: "claude_code",
        goal: "fix the bug",
      });
      await flushBackground();

      const run = await runsService.getRunById(runId);
      expect(run?.mode).toBe("developer");
      const request = startRun.mock.calls[0][0];
      expect(request.mode).toBe("developer");
      expect(request.extraInstructions).toBeNull();
    });

    it("hands work mode's tool policy to the adapter and persists it on the row", async () => {
      createSpace(db, {
        id: "sp-pol",
        accountId: "default",
        providerId: "claude_code",
        mode: "work",
      });
      const startRun = mockStartAdapter();

      const { runId } = await runsService.executeRun({
        accountId: "default",
        spaceId: "sp-pol",
        providerId: "claude_code",
        goal: "summarize the docs",
      });
      await flushBackground();

      const request = startRun.mock.calls[0][0];
      expect(request.toolPolicy?.disallowedTools).toContain("Bash");
      expect(request.toolPolicy?.allowedTools).toBeNull();
      const run = await runsService.getRunById(runId);
      expect(run?.toolPolicySnapshot).toEqual(request.toolPolicy);
    });

    it("keeps a Claude chat's output style after the provider setting changes", async () => {
      db.update(providers)
        .set({ config: JSON.stringify({ outputStyle: "Concise" }) })
        .where(eq(providers.id, "claude_code"))
        .run();
      createSpace(db, {
        id: "sp-style",
        accountId: "default",
        providerId: "claude_code",
        mode: "work",
      });
      const startRun = vi.fn().mockResolvedValue({ status: "succeeded" });
      const continueRun = vi.fn().mockResolvedValue({ status: "succeeded" });
      vi.mocked(createWorkAdapter).mockReturnValue({
        startRun,
        continueRun,
        canResumeSession: vi.fn().mockResolvedValue(true),
      } as any);

      const { runId } = await runsService.executeRun({
        accountId: "default",
        spaceId: "sp-style",
        providerId: "claude_code",
        goal: "summarize the docs",
      });
      await flushBackground();

      expect(startRun.mock.calls[0][0].configSnapshot.outputStyle).toBe("Concise");
      expect((await runsService.getRunById(runId))?.configSnapshot?.outputStyle).toBe(
        "Concise",
      );

      db.update(providers)
        .set({ config: JSON.stringify({ outputStyle: "Learning" }) })
        .where(eq(providers.id, "claude_code"))
        .run();
      await runsService.continueRun({
        runId,
        accountId: "default",
        message: "add more detail",
      });
      await flushBackground();

      expect(continueRun.mock.calls[0][0].configSnapshot.outputStyle).toBe(
        "Concise",
      );
    });

    it.each(["opencode", "cursor", "antigravity"] as const)("starts and continues %s prompts with an empty directory list", async (providerId) => {
      createProvider(db, { id: providerId });
      createWorkspace(db, { id: "ws-no-folders" });
      createSpace(db, { id: "sp-no-folders", providerId, mode: "developer" });
      const configSnapshot = providerId === "opencode"
        ? { agent: "build" }
        : { mode: providerId === "cursor" ? "ask" : "default" };
      const startRun = vi.fn().mockResolvedValue({ status: "succeeded" });
      const continueRun = vi.fn().mockResolvedValue({ status: "succeeded" });
      vi.mocked(createWorkAdapter).mockReturnValue({
        startRun,
        continueRun,
        canResumeSession: vi.fn().mockResolvedValue(true),
      } as any);

      const { runId } = await runsService.executeRun({
        accountId: "default",
        workspaceId: "ws-no-folders",
        spaceId: "sp-no-folders",
        providerId,
        goal: "hi",
        configSnapshot,
        additionalDirectories: [],
      });
      await flushBackground();
      expect(startRun.mock.calls[0][0].configSnapshot).toMatchObject(configSnapshot);
      expect((await runsService.getRunById(runId))?.configSnapshot).toMatchObject(configSnapshot);

      await runsService.continueRun({
        runId,
        accountId: "default",
        message: "continue",
        additionalDirectories: [],
      });
      await flushBackground();
      expect(continueRun.mock.calls[0][0].configSnapshot).toMatchObject(configSnapshot);
      expect((await runsService.getRunById(runId))?.configSnapshot).toMatchObject(configSnapshot);
    });

    it.each(["opencode", "cursor", "antigravity"] as const)("continues a stored %s session with a legacy empty directory list", async (providerId) => {
      createWorkspace(db, { id: "ws-legacy-folders" });
      createRun(db, {
        id: "legacy-folders",
        providerId,
        workspaceId: "ws-legacy-folders",
        mode: "developer",
        status: "succeeded",
        configSnapshot: JSON.stringify({ additionalDirectories: [] }),
      });
      const continueRun = vi.fn().mockResolvedValue({ status: "succeeded" });
      vi.mocked(createWorkAdapter).mockReturnValue({
        continueRun,
        canResumeSession: vi.fn().mockResolvedValue(true),
      } as any);

      await runsService.continueRun({
        runId: "legacy-folders",
        accountId: "default",
        message: "continue",
      });
      await flushBackground();
      expect(continueRun.mock.calls[0][0].configSnapshot).not.toHaveProperty("additionalDirectories");
      expect((await runsService.getRunById("legacy-folders"))?.configSnapshot).not.toHaveProperty("additionalDirectories");
    });

    it.each(["opencode", "cursor", "antigravity"] as const)("rejects actual extra directory grants for %s", async (providerId) => {
      createProvider(db, { id: providerId });
      createWorkspace(db, { id: "ws-unsupported-folders" });
      createSpace(db, { id: "sp-unsupported-folders", providerId, mode: "developer" });
      const startRun = mockStartAdapter();

      await expect(runsService.executeRun({
        accountId: "default",
        workspaceId: "ws-unsupported-folders",
        spaceId: "sp-unsupported-folders",
        providerId,
        goal: "hi",
        additionalDirectories: [tmpdir()],
      })).rejects.toThrow("Additional directories are supported by Claude and Codex only");
      expect(startRun).not.toHaveBeenCalled();
    });

    it.each(["claude_code", "codex"] as const)("scopes extra folder grants to one %s chat and replaces them on continuation", async (providerId) => {
      const first = mkdtempSync(join(tmpdir(), "mains-added-dir-"));
      const second = mkdtempSync(join(tmpdir(), "mains-added-dir-"));
      try {
        createProvider(db, { id: providerId });
        createSpace(db, {
          id: "sp-folders",
          accountId: "default",
          providerId,
          mode: "work",
        });
        const startRun = vi.fn().mockResolvedValue({ status: "succeeded" });
        const continueRun = vi.fn().mockResolvedValue({ status: "succeeded" });
        vi.mocked(createWorkAdapter).mockReturnValue({
          startRun,
          continueRun,
          canResumeSession: vi.fn().mockResolvedValue(true),
        } as any);

        const { runId } = await runsService.executeRun({
          accountId: "default",
          spaceId: "sp-folders",
          providerId,
          goal: "read the folder",
          additionalDirectories: [first, join(first, ".")],
        });
        await flushBackground();
        expect(startRun.mock.calls[0][0].configSnapshot.additionalDirectories).toEqual([realpathSync(first)]);
        expect((await runsService.getRunById(runId))?.configSnapshot?.additionalDirectories).toEqual([realpathSync(first)]);

        await runsService.continueRun({
          runId,
          accountId: "default",
          message: "use the other folder",
          additionalDirectories: [second],
        });
        await flushBackground();
        expect(continueRun.mock.calls[0][0].configSnapshot.additionalDirectories).toEqual([realpathSync(second)]);
        expect((await runsService.getRunById(runId))?.configSnapshot?.additionalDirectories).toEqual([realpathSync(second)]);

        await runsService.continueRun({
          runId,
          accountId: "default",
          message: "stop using extra folders",
          additionalDirectories: [],
        });
        await flushBackground();
        expect(continueRun.mock.calls[1][0].configSnapshot.additionalDirectories).toEqual([]);
        expect((await runsService.getRunById(runId))?.configSnapshot?.additionalDirectories).toEqual([]);
      } finally {
        rmSync(first, { recursive: true, force: true });
        rmSync(second, { recursive: true, force: true });
      }
    });

    it("rejects a missing extra folder before opening a provider session", async () => {
      createSpace(db, {
        id: "sp-missing-folder",
        accountId: "default",
        providerId: "claude_code",
        mode: "work",
      });
      const startRun = mockStartAdapter();
      await expect(runsService.executeRun({
        accountId: "default",
        spaceId: "sp-missing-folder",
        providerId: "claude_code",
        goal: "read the folder",
        additionalDirectories: [join(tmpdir(), "mains-folder-that-does-not-exist")],
      })).rejects.toThrow("Additional directory is unavailable");
      expect(startRun).not.toHaveBeenCalled();
    });

    it("chat's overrides beat the caller's snapshot — codex stays read-only", async () => {
      createProvider(db, { id: "codex", displayName: "Codex" });
      createSpace(db, {
        id: "sp-chat",
        accountId: "default",
        providerId: "codex",
        mode: "chat",
      });
      const startRun = mockStartAdapter();

      const { runId } = await runsService.executeRun({
        accountId: "default",
        spaceId: "sp-chat",
        providerId: "codex",
        goal: "explain this repo",
        configSnapshot: { sandboxMode: "danger-full-access" },
      });
      await flushBackground();

      const request = startRun.mock.calls[0][0];
      expect(request.configSnapshot).toMatchObject({
        sandboxMode: "read-only",
        planMode: false,
        goalMode: false,
      });
      const run = await runsService.getRunById(runId);
      expect(run?.configSnapshot).toMatchObject({
        sandboxMode: "read-only",
        planMode: false,
        goalMode: false,
      });
    });

    it("chat's tool policy beats a caller snapshot that restores write access", async () => {
      createSpace(db, {
        id: "sp-chat-policy",
        accountId: "default",
        providerId: "claude_code",
        mode: "chat",
      });
      const startRun = mockStartAdapter();

      const { runId } = await runsService.executeRun({
        accountId: "default",
        spaceId: "sp-chat-policy",
        providerId: "claude_code",
        goal: "explain this repo",
        toolPolicySnapshot: { allowedTools: null, disallowedTools: [] },
      });
      await flushBackground();

      const request = startRun.mock.calls[0][0];
      expect(request.toolPolicy.allowedTools).not.toContain("Bash");
      expect(request.toolPolicy.disallowedTools).toContain("Bash");
      expect((await runsService.getRunById(runId))?.toolPolicySnapshot).toEqual(
        request.toolPolicy,
      );
    });

    it("layers the space's custom system prompt after the mode delta", async () => {
      createSpace(db, {
        id: "sp-sys",
        accountId: "default",
        providerId: "claude_code",
        mode: "work",
        systemPrompt: "Always answer in Turkish.",
      });
      const startRun = mockStartAdapter();

      await runsService.executeRun({
        accountId: "default",
        spaceId: "sp-sys",
        providerId: "claude_code",
        goal: "draft the weekly update",
      });
      await flushBackground();

      const request = startRun.mock.calls[0][0];
      expect(request.extraInstructions).toContain("non-technical");
      expect(request.extraInstructions.endsWith("Always answer in Turkish.")).toBe(true);
    });
  });

  describe("executeReview guards", () => {
    it("refuses a review from a non-Developer space, before touching the workspace", async () => {
      createWorkspace(db, { id: "ws-chat-review", accountId: "default" });
      createSpace(db, {
        id: "sp-chat-review",
        accountId: "default",
        providerId: "claude_code",
        mode: "chat",
      });
      // The adapter mock is module-level: earlier tests leave calls on it.
      vi.mocked(createWorkAdapter).mockClear();

      await expect(
        runsService.executeReview({
          accountId: "default",
          workspaceId: "ws-chat-review",
          spaceId: "sp-chat-review",
          providerId: "claude_code",
          target: { type: "uncommittedChanges" },
          toolPolicySnapshot: { allowedTools: null, disallowedTools: [] },
        }),
      ).rejects.toThrow("only available in Developer spaces");

      // No adapter, no run row, and the workspace never flipped to in_review.
      expect(createWorkAdapter).not.toHaveBeenCalled();
      expect(await runsService.getRunsByWorkspace("ws-chat-review")).toEqual([]);
      expect((await workspaceService.get("ws-chat-review"))?.status).not.toBe(
        "in_review",
      );
    });

    it.each(["developer", "work"] as const)("runs a Code review from a Space with a %s default", async (spaceMode) => {
      createWorkspace(db, { id: "ws-dev-review", accountId: "default" });
      createSpace(db, {
        id: "sp-dev-review",
        accountId: "default",
        providerId: "claude_code",
        mode: spaceMode,
      });
      const reviewRun = vi.fn().mockResolvedValue({ status: "succeeded" });
      vi.mocked(createWorkAdapter).mockReturnValue({ reviewRun } as any);

      const { runId } = await runsService.executeReview({
        accountId: "default",
        workspaceId: "ws-dev-review",
        spaceId: "sp-dev-review",
        ...(spaceMode === "work" ? { mode: "developer" as const } : {}),
        providerId: "claude_code",
        target: { type: "uncommittedChanges" },
        toolPolicySnapshot: { allowedTools: ["Read", "Read"], disallowedTools: [] },
      });
      await flushBackground();

      expect(reviewRun).toHaveBeenCalled();
      const run = await runsService.getRunById(runId);
      expect(run?.mode).toBe("developer");
      // Composed on the way in, so the row carries a normalized policy.
      expect(run?.toolPolicySnapshot).toEqual({
        allowedTools: ["Read"],
        disallowedTools: [],
      });
    });

    it("rejects a malformed tool policy snapshot at review start", async () => {
      createWorkspace(db, { id: "ws-bad-review", accountId: "default" });
      createSpace(db, {
        id: "sp-bad-review",
        accountId: "default",
        providerId: "claude_code",
        mode: "developer",
      });

      await expect(
        runsService.executeReview({
          accountId: "default",
          workspaceId: "ws-bad-review",
          spaceId: "sp-bad-review",
          providerId: "claude_code",
          target: { type: "uncommittedChanges" },
          toolPolicySnapshot: { allowedTools: "everything" } as any,
        }),
      ).rejects.toThrow("Invalid tool policy allowedTools");

      expect(await runsService.getRunsByWorkspace("ws-bad-review")).toEqual([]);
    });
  });

  describe("continueRun mode propagation", () => {
    it("re-applies the run's stored mode and delta on resume", async () => {
      createWorkspace(db, { id: "ws-cont", accountId: "default" });
      createRun(db, {
        id: "run-work",
        accountId: "default",
        workspaceId: "ws-cont",
        providerId: "claude_code",
        mode: "work",
        status: "succeeded",
        sessionId: "sess-1",
      });
      const continueRun = vi.fn().mockResolvedValue({ status: "succeeded" });
      vi.mocked(createWorkAdapter).mockReturnValue({
        continueRun,
        canResumeSession: vi.fn().mockResolvedValue(true),
      } as any);

      await runsService.continueRun({
        runId: "run-work",
        accountId: "default",
        message: "add a summary section",
      });
      await flushBackground();

      const request = continueRun.mock.calls[0][0];
      expect(request.mode).toBe("work");
      expect(request.extraInstructions).toContain("non-technical");
    });

    it("refreshes project resources on follow-up without adding them to the user message", async () => {
      createProvider(db, { id: "codex", displayName: "Codex" });
      createCollection(db, { id: "collection-project-followup" });
      createRun(db, {
        id: "run-project-followup",
        accountId: "default",
        collectionId: "collection-project-followup",
        providerId: "codex",
        mode: "chat",
        status: "succeeded",
        sessionId: "sess-project-followup",
      });
      const source = await collectionsService.addSource({
        accountId: "default",
        collectionId: "collection-project-followup",
        kind: "text",
        name: "Notes.md",
        text: "Current project notes",
      });
      const continueRun = vi.fn().mockResolvedValue({ status: "succeeded" });
      vi.mocked(createWorkAdapter).mockReturnValue({
        continueRun,
        canResumeSession: vi.fn().mockResolvedValue(true),
      } as any);

      try {
        await runsService.continueRun({
          runId: "run-project-followup",
          accountId: "default",
          message: "What do the notes say?",
        });
        await flushBackground();

        const request = continueRun.mock.calls[0][0];
        expect(request.message).toBe("What do the notes say?");
        expect(request.context).toBeUndefined();
        const canonicalPath = `/tmp/mains-test/userData/collections/collection-project-followup/sources/${source.id}/content.md`;
        expect(request.extraInstructions).toContain(`./collection-sources/${source.id}/content.md`);
        expect(statSync(canonicalPath).isFile())
          .toBe(true);
        expect(lstatSync(`${request.execution.cwd}/collection-sources`).isSymbolicLink()).toBe(true);
        expect(() => statSync(`${request.execution.cwd}/project-resources`)).toThrow();
      } finally {
        rmSync(managedRunDir("run-project-followup", "chat"), { recursive: true, force: true });
        rmSync("/tmp/mains-test/userData/collections/collection-project-followup", { recursive: true, force: true });
      }
    });

    it("re-derives tool policy and config snapshot from the run row's mode", async () => {
      createProvider(db, { id: "codex", displayName: "Codex" });
      createWorkspace(db, { id: "ws-cont2", accountId: "default" });
      createRun(db, {
        id: "run-chat",
        accountId: "default",
        workspaceId: "ws-cont2",
        providerId: "codex",
        mode: "chat",
        status: "succeeded",
        sessionId: "sess-2",
      });
      const continueRun = vi.fn().mockResolvedValue({ status: "succeeded" });
      vi.mocked(createWorkAdapter).mockReturnValue({
        continueRun,
        canResumeSession: vi.fn().mockResolvedValue(true),
      } as any);

      await runsService.continueRun({
        runId: "run-chat",
        accountId: "default",
        message: "and what about the tests?",
      });
      await flushBackground();

      const request = continueRun.mock.calls[0][0];
      expect(request.configSnapshot).toMatchObject({
        sandboxMode: "read-only",
        planMode: false,
        goalMode: false,
      });
      expect(request.toolPolicy?.allowedTools).not.toBeNull();
      expect(request.toolPolicy?.disallowedTools).toContain("Bash");
    });

    it("clamps and repairs an elevated chat policy snapshot on resume", async () => {
      createRun(db, {
        id: "run-chat-elevated",
        accountId: "default",
        providerId: "claude_code",
        mode: "chat",
        status: "succeeded",
        sessionId: "sess-elevated",
        toolPolicySnapshot: JSON.stringify({
          allowedTools: null,
          disallowedTools: [],
        }),
      });
      const continueRun = vi.fn().mockResolvedValue({ status: "succeeded" });
      vi.mocked(createWorkAdapter).mockReturnValue({
        continueRun,
        canResumeSession: vi.fn().mockResolvedValue(true),
      } as any);

      await runsService.continueRun({
        runId: "run-chat-elevated",
        accountId: "default",
        message: "continue",
      });
      await flushBackground();

      const policy = continueRun.mock.calls[0][0].toolPolicy;
      expect(policy.allowedTools).not.toContain("Bash");
      expect(policy.disallowedTools).toContain("Bash");
      expect(
        (await runsService.getRunById("run-chat-elevated"))
          ?.toolPolicySnapshot,
      ).toEqual(policy);
    });
  });

  // ─────────────────────────────────────────────────────────────
  // Attachments arrive from WebSocket clients and paired phones too: a name
  // reaches the adapter as a filename only, and an off-limits sourcePath is
  // refused before anything runs — an existing run is left as it was.
  // ─────────────────────────────────────────────────────────────
  describe("run attachments", () => {
    it.each(["chat", "work", "developer"] as const)("prepares originals before the adapter starts in %s", async (mode) => {
      const workspace = mode === "developer" ? createWorkspace(db) : undefined;
      createSpace(db, {
        id: "sp-attach",
        accountId: "default",
        providerId: "claude_code",
        mode,
      });
      const startRun = vi.fn().mockResolvedValue({ status: "succeeded" });
      vi.mocked(createWorkAdapter).mockReturnValue({ startRun } as any);

      await runsService.executeRun({
        accountId: "default",
        spaceId: "sp-attach",
        providerId: "claude_code",
        workspaceId: workspace?.id,
        goal: "read this",
        attachments: [
          {
            name: "../../../../Users/me/.zshrc",
            type: "document",
            mimeType: "text/plain",
            data: "eA==",
          },
        ],
      });
      await flushBackground();

      expect(startRun.mock.calls[0][0].attachments).toEqual([
        { name: ".zshrc", type: "document", mimeType: "text/plain", attachmentId: expect.any(String), byteSize: 1, sourcePath: expect.stringContaining("/attachments/") },
      ]);
    });

    it("downloads exact original bytes only through the owning conversation", async () => {
      const run = createRun(db, { providerId: "claude_code" });
      const unrelated = createRun(db, { providerId: "claude_code" });
      const data = Buffer.from([0, 255, 1, 2]).toString("base64");
      const [item] = (await prepareRunAttachments(run.id, [{ name: "screen.png", type: "image", mimeType: "image/png", data }]))!;
      expect(await runsService.readAttachmentFile({ runId: run.id, attachmentId: item.attachmentId })).toMatchObject({ base64: data, byteSize: 4, name: "screen.png" });
      await expect(runsService.readAttachmentFile({ runId: unrelated.id, attachmentId: item.attachmentId })).rejects.toThrow("not found");
      await runsService.deleteRun(run.id);
    });

    it("refuses a sourcePath outside trusted captures before the adapter runs", async () => {
      createSpace(db, {
        id: "sp-attach-src",
        accountId: "default",
        providerId: "claude_code",
        mode: "work",
      });
      const startRun = vi.fn().mockResolvedValue({ status: "succeeded" });
      vi.mocked(createWorkAdapter).mockReturnValue({ startRun } as any);

      await expect(
        runsService.executeRun({
          accountId: "default",
          spaceId: "sp-attach-src",
          providerId: "claude_code",
          goal: "read this",
          attachments: [
            { name: "shot.png", type: "image", mimeType: "image/png", sourcePath: "/etc/passwd" },
          ],
        }),
      ).rejects.toThrow("trusted Mains capture");
      expect(startRun).not.toHaveBeenCalled();
    });

    it("refuses a bad attachment on continue without failing the existing run", async () => {
      createWorkspace(db, { id: "ws-attach", accountId: "default" });
      createRun(db, {
        id: "run-attach",
        accountId: "default",
        workspaceId: "ws-attach",
        providerId: "claude_code",
        mode: "work",
        status: "succeeded",
        sessionId: "sess-attach",
      });
      const continueRun = vi.fn().mockResolvedValue({ status: "succeeded" });
      vi.mocked(createWorkAdapter).mockReturnValue({
        continueRun,
        canResumeSession: vi.fn().mockResolvedValue(true),
      } as any);

      await expect(
        runsService.continueRun({
          runId: "run-attach",
          accountId: "default",
          message: "read this",
          attachments: [
            { name: "key.png", type: "image", mimeType: "image/png", sourcePath: "/Users/me/.ssh/id_ed25519" },
          ],
        }),
      ).rejects.toThrow("trusted Mains capture");
      expect(continueRun).not.toHaveBeenCalled();
      expect((await runsService.getRunById("run-attach"))?.status).toBe("succeeded");
    });
  });

  describe("listRecentRuns", () => {
    it("filters by account/provider/mode and skips archived runs", async () => {
      createProject(db, { id: "proj-1", accountId: "default", name: "Life" });
      createWorkspace(db, {
        id: "ws-rec",
        accountId: "default",
        projectId: "proj-1",
        name: "life-notes",
      });
      createRun(db, {
        id: "run-chat-1",
        accountId: "default",
        workspaceId: "ws-rec",
        providerId: "claude_code",
        mode: "chat",
        status: "succeeded",
      });
      createRun(db, {
        id: "run-dev-1",
        accountId: "default",
        workspaceId: "ws-rec",
        providerId: "claude_code",
        mode: "developer",
        status: "succeeded",
      });
      createRun(db, {
        id: "run-chat-archived",
        accountId: "default",
        workspaceId: "ws-rec",
        providerId: "claude_code",
        mode: "chat",
        status: "succeeded",
        isArchived: true,
      });
      createRun(db, {
        id: "run-chat-other-provider",
        accountId: "default",
        workspaceId: "ws-rec",
        providerId: "cursor",
        mode: "chat",
        status: "succeeded",
      });

      const result = await runsService.listRecentRuns({
        accountId: "default",
        providerId: "claude_code",
        mode: "chat",
      });

      expect(result.map((r) => r.id)).toEqual(["run-chat-1"]);
      expect(result[0].workspaceId).toBe("ws-rec");
    });

    it("orders by updatedAt desc, honors the limit, tolerates a lost workspace", async () => {
      createWorkspace(db, { id: "ws-rec2", accountId: "default" });
      createRun(db, {
        id: "run-old",
        accountId: "default",
        workspaceId: "ws-rec2",
        mode: "work",
        status: "succeeded",
        updatedAt: new Date("2026-01-01T00:00:00Z"),
      });
      createRun(db, {
        id: "run-new",
        accountId: "default",
        workspaceId: null,
        mode: "work",
        status: "succeeded",
        updatedAt: new Date("2026-02-01T00:00:00Z"),
      });

      const all = await runsService.listRecentRuns({
        accountId: "default",
        providerId: "claude_code",
        mode: "work",
      });
      expect(all.map((r) => r.id)).toEqual(["run-new", "run-old"]);
      expect(all[0].workspaceId).toBeNull();

      const limited = await runsService.listRecentRuns({
        accountId: "default",
        providerId: "claude_code",
        mode: "work",
        limit: 1,
      });
      expect(limited.map((r) => r.id)).toEqual(["run-new"]);
    });
  });

  describe("moveRunToCollection", () => {
    it("updates the source link when a run joins or leaves a Collection", async () => {
      createCollection(db, { id: "linked-project" });
      createRun(db, { id: "linked-run", mode: "work" });
      const source = await collectionsService.addSource({
        accountId: "default",
        collectionId: "linked-project",
        kind: "text",
        name: "Notes.txt",
        text: "Reference",
      });
      const cwd = managedRunDir("linked-run", "work");
      const link = `${cwd}/collection-sources`;

      try {
        await runsService.moveRunToCollection({
          runId: "linked-run", accountId: "default", collectionId: "linked-project",
        });
        expect(lstatSync(link).isSymbolicLink()).toBe(true);
        expect(statSync(`${link}/${source.id}/content.txt`).isFile()).toBe(true);

        await runsService.moveRunToCollection({
          runId: "linked-run", accountId: "default", collectionId: null,
        });
        expect(() => lstatSync(link)).toThrow();
      } finally {
        rmSync(cwd, { recursive: true, force: true });
        rmSync("/tmp/mains-test/userData/collections/linked-project", { recursive: true, force: true });
      }
    });

    it("moves a Work run to a same-account Collection", async () => {
      createCollection(db, { id: "shared-project" });
      createRun(db, { id: "work-run", mode: "work" });

      const result = await runsService.moveRunToCollection({
        runId: "work-run",
        accountId: "default",
        collectionId: "shared-project",
      });

      expect(result.collectionId).toBe("shared-project");
    });

    it("lets Work and Chat runs share one Collection", async () => {
      createCollection(db, { id: "shared-project" });
      createRun(db, { id: "work-run", mode: "work" });
      createRun(db, { id: "chat-run", mode: "chat" });

      const work = await runsService.moveRunToCollection({
        runId: "work-run",
        accountId: "default",
        collectionId: "shared-project",
      });
      const chat = await runsService.moveRunToCollection({
        runId: "chat-run",
        accountId: "default",
        collectionId: "shared-project",
      });

      expect(work.collectionId).toBe("shared-project");
      expect(chat.collectionId).toBe("shared-project");
    });

    it("rejects Developer runs", async () => {
      createRun(db, { id: "dev-run", mode: "developer" });

      await expect(
        runsService.moveRunToCollection({
          runId: "dev-run",
          accountId: "default",
          collectionId: null,
        }),
      ).rejects.toThrow("Developer runs");
    });
  });

  describe("setRunPinned", () => {
    it("pins a chat and releases it again", async () => {
      createRun(db, { id: "chat-run", mode: "chat" });

      const pinned = await runsService.setRunPinned({
        runId: "chat-run",
        accountId: "default",
        pinned: true,
      });
      expect(pinned.pinnedAt).toBeInstanceOf(Date);

      const released = await runsService.setRunPinned({
        runId: "chat-run",
        accountId: "default",
        pinned: false,
      });
      expect(released.pinnedAt).toBeNull();
    });

    it("keeps the chat filed under its Collection", async () => {
      createCollection(db, { id: "shared-project" });
      createRun(db, {
        id: "work-run",
        mode: "work",
        collectionId: "shared-project",
      });

      const pinned = await runsService.setRunPinned({
        runId: "work-run",
        accountId: "default",
        pinned: true,
      });

      // Pinning only changes where the sidebar draws the row; unpinning has to
      // drop it back into the project it never left.
      expect(pinned.collectionId).toBe("shared-project");
    });

    it("pins and unpins a desktop Code chat in its workspace", async () => {
      const workspace = createWorkspace(db);
      createRun(db, { id: "dev-run", mode: "developer", workspaceId: workspace.id });
      const payload = { runId: "dev-run", accountId: "default" };

      const pinned = await runsService.setRunPinned({ ...payload, pinned: true });
      expect(pinned).toMatchObject({ workspaceId: workspace.id, pinnedAt: expect.any(Date) });
      const unpinned = await runsService.setRunPinned({ ...payload, pinned: false });
      expect(unpinned).toMatchObject({ workspaceId: workspace.id, pinnedAt: null });
    });

    it("includes workspace Code pins only for opted-in phones and excludes detached chats", async () => {
      const workspace = createWorkspace(db);
      createRun(db, { id: "dev-run", mode: "developer", workspaceId: workspace.id });
      createRun(db, { id: "detached", mode: "developer" });

      await expect(runsService.setRunPinned({ runId: "dev-run", accountId: "default", pinned: true }, true))
        .resolves.toMatchObject({ pinnedAt: expect.any(Date) });
      expect(await runsService.listPinnedChats()).toEqual([]);
      expect(await runsService.listPinnedChats(true)).toMatchObject([{ id: "dev-run" }]);
      await runsService.setRunPinned({ runId: "dev-run", accountId: "default", pinned: false }, true);
      expect(await runsService.listPinnedChats(true)).toEqual([]);
      await expect(runsService.setRunPinned({ runId: "detached", accountId: "default", pinned: true }))
        .rejects.toThrow("Only active workspace chats can be pinned in Code");
    });

    it("rejects a run belonging to another account", async () => {
      createAccount(db, { id: "other" });
      createRun(db, { id: "chat-run", accountId: "other", mode: "chat" });

      await expect(
        runsService.setRunPinned({
          runId: "chat-run",
          accountId: "default",
          pinned: true,
        }),
      ).rejects.toThrow("does not belong to this account");
    });
  });

  describe("completeRun", () => {
    it("sets status to succeeded", async () => {
      createRun(db, { id: "r1", status: "running" });

      const result = await runsService.completeRun("r1");
      expect(result.status).toBe("succeeded");
    });

    it("sets endedAt timestamp", async () => {
      createRun(db, { id: "r1", status: "running" });

      const result = await runsService.completeRun("r1");
      expect(result.endedAt).toBeTruthy();
    });

    it("returns error for nonexistent run", async () => {
      await expect(runsService.completeRun("nonexistent")).rejects.toThrow();
    });
  });

  describe("failRun", () => {
    it("sets status to failed with error", async () => {
      createRun(db, { id: "r1", status: "running" });

      const result = await runsService.failRun("r1", "something broke");
      expect(result.status).toBe("failed");
      expect(result.lastError).toBe("something broke");
    });

    it("sets endedAt timestamp", async () => {
      createRun(db, { id: "r1", status: "running" });

      const result = await runsService.failRun("r1", "err");
      expect(result.endedAt).toBeTruthy();
    });

    it("returns error for nonexistent run", async () => {
      await expect(runsService.failRun("nonexistent", "err")).rejects.toThrow();
    });
  });

  describe("cancelRun", () => {
    it("sets status to canceled", async () => {
      createRun(db, { id: "r1", status: "running" });

      const result = await runsService.cancelRun("r1");
      expect(result.status).toBe("canceled");
    });

    it("sets endedAt timestamp", async () => {
      createRun(db, { id: "r1", status: "running" });

      const result = await runsService.cancelRun("r1");
      expect(result.endedAt).toBeTruthy();
    });

    it("returns error for nonexistent run", async () => {
      await expect(runsService.cancelRun("nonexistent")).rejects.toThrow();
    });
  });

  describe("deleteRun", () => {
    it("deletes an existing run", async () => {
      createRun(db, { id: "r1" });

      await runsService.deleteRun("r1");

      expect(await runsService.getRunById("r1")).toBeNull();
    });

    it("removes a workspace-less run's managed execution tree", async () => {
      createRun(db, {
        id: "chat-delete",
        providerId: "claude_code",
        mode: "chat",
      });
      const runDir = managedRunDir("chat-delete", "chat");
      mkdirSync(runDir, { recursive: true });
      writeFileSync(`${runDir}/source.txt`, "private context");

      await runsService.deleteRun("chat-delete");

      expect(() => statSync(runDir)).toThrow();
    });

    it("removes app-owned generated images with their run", async () => {
      createRun(db, { id: "image-delete", providerId: "codex" });
      const imageDir = managedRunImageDir("image-delete");
      mkdirSync(imageDir, { recursive: true });
      writeFileSync(`${imageDir}/image.png`, "image bytes");

      await runsService.deleteRun("image-delete");

      expect(() => statSync(imageDir)).toThrow();
    });

    it("removes generated images when deleting all runs in a workspace", async () => {
      createWorkspace(db, { id: "ws-image-delete" });
      for (const id of ["image-ws-1", "image-ws-2"]) {
        createRun(db, { id, workspaceId: "ws-image-delete", providerId: "codex" });
        const imageDir = managedRunImageDir(id);
        mkdirSync(imageDir, { recursive: true });
        writeFileSync(`${imageDir}/image.png`, "image bytes");
      }

      await runsService.deleteRunsByWorkspace("ws-image-delete");

      for (const id of ["image-ws-1", "image-ws-2"]) {
        expect(() => statSync(managedRunImageDir(id))).toThrow();
        expect(await runsService.getRunById(id)).toBeNull();
      }
    });

    it("returns error when run does not exist", async () => {
      await expect(runsService.deleteRun("nonexistent")).rejects.toThrow(
        "Run not found",
      );
    });

    it("deletes the Codex thread before deleting the run", async () => {
      createRun(db, {
        id: "r1",
        providerId: "codex",
        sessionId: "thread-1",
      });
      const deleteSession = vi.fn();
      vi.mocked(createWorkAdapter).mockReturnValue({ deleteSession } as any);

      await runsService.deleteRun("r1");

      expect(deleteSession).toHaveBeenCalledWith("r1");
      expect(await runsService.getRunById("r1")).toBeNull();
    });

    it("still deletes locally when the Codex thread is already gone", async () => {
      createRun(db, { id: "r1", providerId: "codex", sessionId: "thread-1" });
      vi.mocked(createWorkAdapter).mockReturnValue({
        deleteSession: vi
          .fn()
          .mockRejectedValue(new Error("no rollout found for thread id thread-1")),
      } as any);

      await runsService.deleteRun("r1");

      expect(await runsService.getRunById("r1")).toBeNull();
    });

    it("returns error when repo throws", async () => {
      createRun(db, { id: "r1" });
      vi.spyOn(runsRepo, "deleteRun").mockRejectedValueOnce(new Error("db error"));
      await expect(runsService.deleteRun("r1")).rejects.toThrow("db error");
    });
  });

  describe("archiveRun", () => {
    it("archives an existing run", async () => {
      createRun(db, { id: "r1" });

      const result = await runsService.archiveRun("r1");
      expect(result.isArchived).toBe(true);
    });

    it("archives the Codex thread before archiving the run", async () => {
      createRun(db, {
        id: "r1",
        providerId: "codex",
        sessionId: "thread-1",
      });
      const archiveSession = vi.fn();
      vi.mocked(createWorkAdapter).mockReturnValue({ archiveSession } as any);

      const result = await runsService.archiveRun("r1");

      expect(archiveSession).toHaveBeenCalledWith("r1");
      expect(result.isArchived).toBe(true);
    });

    it("still archives locally when the Codex thread is already gone", async () => {
      // The Codex thread store is a second copy the user can mutate on their
      // own; archiving there first makes the app server answer "no rollout
      // found for thread id …". Mains' own archive must not depend on it.
      createRun(db, {
        id: "r1",
        providerId: "codex",
        sessionId: "thread-1",
      });
      vi.mocked(createWorkAdapter).mockReturnValue({
        archiveSession: vi
          .fn()
          .mockRejectedValue(new Error("no rollout found for thread id thread-1")),
      } as any);

      const result = await runsService.archiveRun("r1");

      expect(result.isArchived).toBe(true);
      expect((await runsService.getRunById("r1"))!.isArchived).toBe(true);
    });

    it("still archives locally when the adapter exposes no archiveSession", async () => {
      createRun(db, { id: "r1", providerId: "codex", sessionId: "thread-1" });
      vi.mocked(createWorkAdapter).mockReturnValue({} as any);

      expect((await runsService.archiveRun("r1")).isArchived).toBe(true);
    });

    it("returns error for nonexistent run", async () => {
      await expect(runsService.archiveRun("nonexistent")).rejects.toThrow("Run not found");
    });

    it("returns error when repo throws", async () => {
      createRun(db, { id: "r1" });
      vi.spyOn(runsRepo, "archiveRun").mockRejectedValueOnce(new Error("db error"));
      await expect(runsService.archiveRun("r1")).rejects.toThrow("db error");
    });
  });

  describe("unarchiveRun", () => {
    it("restores the Codex thread and run", async () => {
      createWorkspace(db, { id: "w1" });
      createRun(db, {
        id: "r1",
        workspaceId: "w1",
        providerId: "codex",
        sessionId: "thread-1",
        isArchived: true,
      });
      const unarchiveSession = vi.fn();
      vi.mocked(createWorkAdapter).mockReturnValue({ unarchiveSession } as any);

      const result = await runsService.unarchiveRun("r1");

      expect(unarchiveSession).toHaveBeenCalledWith("r1");
      expect(result.isArchived).toBe(false);
    });

    it("returns error for a missing run", async () => {
      await expect(runsService.unarchiveRun("missing")).rejects.toThrow(
        "Run not found",
      );
    });

    it("refuses to restore a run while its workspace is archived", async () => {
      createWorkspace(db, { id: "w1", isArchived: true });
      createRun(db, {
        id: "r1",
        workspaceId: "w1",
        providerId: "codex",
        sessionId: "thread-1",
        isArchived: true,
      });
      const unarchiveSession = vi.fn();
      vi.mocked(createWorkAdapter).mockReturnValue({ unarchiveSession } as any);

      await expect(runsService.unarchiveRun("r1")).rejects.toThrow(
        "Unarchive the workspace before restoring this run",
      );
      expect(unarchiveSession).not.toHaveBeenCalled();
      expect((await runsService.getRunById("r1"))!.isArchived).toBe(true);
    });

    it("refuses to restore a run without a workspace", async () => {
      createRun(db, {
        id: "r1",
        providerId: "codex",
        sessionId: "thread-1",
        isArchived: true,
      });
      const unarchiveSession = vi.fn();
      vi.mocked(createWorkAdapter).mockReturnValue({ unarchiveSession } as any);

      await expect(runsService.unarchiveRun("r1")).rejects.toThrow(
        "Cannot restore a developer run without a workspace",
      );
      expect(unarchiveSession).not.toHaveBeenCalled();
      expect((await runsService.getRunById("r1"))!.isArchived).toBe(true);
    });

    it("still restores locally when the Codex thread is already gone", async () => {
      createWorkspace(db, { id: "w1" });
      createRun(db, {
        id: "r1",
        workspaceId: "w1",
        providerId: "codex",
        sessionId: "thread-1",
        isArchived: true,
      });
      vi.mocked(createWorkAdapter).mockReturnValue({
        unarchiveSession: vi
          .fn()
          .mockRejectedValue(new Error("no rollout found for thread id thread-1")),
      } as any);

      expect((await runsService.unarchiveRun("r1")).isArchived).toBe(false);
    });
  });

  // ─────────────────────────────────────────────────────────────
  // Run Context Operations
  // ─────────────────────────────────────────────────────────────
  describe("getContextByRun", () => {
    it("returns empty array when no context", async () => {
      createRun(db, { id: "r1" });

      const result = await runsService.getContextByRun("r1");
      expect(result).toEqual([]);
    });

    it("returns context items", async () => {
      createRun(db, { id: "r1" });
      createRunContext(db, { runId: "r1", kind: "file", content: "test.ts" });

      const result = await runsService.getContextByRun("r1");
      expect(result).toHaveLength(1);
    });

    it("returns multiple context items", async () => {
      createRun(db, { id: "r1" });
      createRunContext(db, { runId: "r1", kind: "file", content: "a.ts" });
      createRunContext(db, { runId: "r1", kind: "note", content: "some note" });

      const result = await runsService.getContextByRun("r1");
      expect(result).toHaveLength(2);
    });

    it("returns error when repo throws", async () => {
      vi.spyOn(runsRepo, "findContextByRun").mockRejectedValueOnce(new Error("db error"));
      await expect(runsService.getContextByRun("r1")).rejects.toThrow("db error");
    });
  });

  describe("addContext", () => {
    it("adds context and returns id", async () => {
      createRun(db, { id: "r1" });

      const result = await runsService.addContext({
        runId: "r1",
        kind: "file",
        content: "src/test.ts",
      });
      expect(typeof result).toBe("number");
    });

    it("adds context with metadata", async () => {
      createRun(db, { id: "r1" });

      const result = await runsService.addContext({
        runId: "r1",
        kind: "note",
        content: "a note",
        metadata: { source: "manual" },
      });
      expect(typeof result).toBe("number");
    });

    it("returns error when repo throws", async () => {
      vi.spyOn(runsRepo, "insertContext").mockRejectedValueOnce(new Error("db error"));
      await expect(runsService.addContext({ runId: "r1", kind: "file", content: "test.ts", })).rejects.toThrow("db error");
    });
  });

  describe("removeContext", () => {
    it("removes context", async () => {
      createRun(db, { id: "r1" });
      const ctx = createRunContext(db, { runId: "r1", kind: "file", content: "test.ts" });

      await runsService.removeContext(ctx.id);

      const check = await runsService.getContextByRun("r1");
      expect(check).toEqual([]);
    });

    it("succeeds when context does not exist", async () => {
      await runsService.removeContext(99999);
    });

    it("returns error when repo throws", async () => {
      vi.spyOn(runsRepo, "deleteContext").mockRejectedValueOnce(new Error("db error"));
      await expect(runsService.removeContext(1)).rejects.toThrow("db error");
    });
  });

  // ─────────────────────────────────────────────────────────────
  // Run Artifact Operations
  // ─────────────────────────────────────────────────────────────
  describe("getArtifactsByRun", () => {
    it("serves native conversation previews above the legacy mobile byte limit", async () => {
      const runId = "native-history-budget";
      createRun(db, { id: runId });
      for (let index = 0; index < 180; index++) {
        createRunArtifact(db, { runId, kind: "report", content: "x".repeat(7900) });
      }

      const native = await runsService.getHistoryPage({ runId, profile: "mobile", conversationWindow: true });
      const legacy = await runsService.getHistoryPage({ runId, profile: "mobile" });
      expect(native.artifacts).toHaveLength(180);
      expect(Buffer.byteLength(JSON.stringify(native))).toBeGreaterThan(1024 * 1024);
      expect(Buffer.byteLength(JSON.stringify(legacy))).toBeLessThanOrEqual(1024 * 1024);
    });

    it("keeps a large deliverable available for saving while rejecting its inline preview", async () => {
      const runId = "large-registered-document";
      createRun(db, { id: runId, mode: "work", status: "running" });
      const turn = createRunTurn(db, { runId });
      const root = managedRunDir(runId, "work");
      const copies = mkdtempSync(join(tmpdir(), "mains-document-copy-"));
      mkdirSync(root, { recursive: true });
      const target = join(root, "report.pptx");
      writeFileSync(target, readFileSync(join(__dirname, "../../../test/fixtures/artifacts/report.pptx")));
      truncateSync(target, 26 * 1024 * 1024);
      try {
        await runsService.registerDeliverable(runId, target);
        await runsRepo.updateTurn(turn.id, { status: "completed" });
        await runsRepo.updateRun(runId, { status: "succeeded" });
        const [output] = await runsService.getOutputArtifacts(runId);
        expect(output.metadata?.byteSize).toBe(26 * 1024 * 1024);
        const { imageProxyService, serveLocalDocument } = await import("../imageProxy");
        const response = await serveLocalDocument(new URL(imageProxyService.signLocalDocumentUrl(target)!));
        expect(response.status).toBe(413);
        const { fileExplorerService } = await import("../fileExplorer");
        await fileExplorerService.saveFileAs(target, join(copies, "saved.pptx"));
        expect(statSync(join(copies, "saved.pptx")).size).toBe(26 * 1024 * 1024);
      } finally { rmSync(root, { recursive: true, force: true }); rmSync(copies, { recursive: true, force: true }); }
    });
    it.each(["pptx", "docx", "pdf", "md"])("registers %s deliverables through the provider tool and preserves them across history reads", async (ext) => {
      const runId = `registered-${ext}`;
      createRun(db, { id: runId, mode: "work", status: "running" });
      const turn = createRunTurn(db, { runId, status: "active" });
      const root = managedRunDir(runId, "work");
      mkdirSync(join(root, "outputs"), { recursive: true });
      const target = join(root, "outputs", `report.${ext}`);
      writeFileSync(target, readFileSync(join(__dirname, "../../../test/fixtures/artifacts", `report.${ext}`)));
      try {
        const { dispatchMainsTool } = await import("../providers/adapters/mains-tools.registry");
        const result = await dispatchMainsTool("RegisterDeliverable", { path: `outputs/report.${ext}` },
          { runId, rootPath: root, workspaceId: null });
        const registered = JSON.parse(result.content[0].text);
        expect(await runsService.getOutputArtifacts(runId)).toEqual([]);
        expect((await runsService.registerDeliverable(runId, target)).artifactId).toBe(registered.artifactId);
        await runsRepo.updateTurn(turn.id, { status: "completed" });
        await runsRepo.updateRun(runId, { status: "succeeded" });
        const [output] = await runsService.getOutputArtifacts(runId);
        expect(output).toMatchObject({ id: registered.artifactId, path: realpathSync(target),
          metadata: { outputRole: "deliverable", outputTurn: `turn:${turn.id}` } });
        for (const profile of [undefined, "mobile"] as const) {
          const history = await runsService.getHistoryPage({ runId, profile });
          expect(history.artifacts.filter((row) => row.metadata?.outputSelected).map((row) => row.id)).toEqual([output.id]);
        }
        expect((await runsService.getArtifactsByRun(runId, output.id)).map((row) => row.id)).toContain(output.id);
        expect((await runsService.listRunOutputFiles(runId)).map((row) => row.absolutePath)).toEqual([output.path]);
        expect((await atlasService.generated({ accountId: "default" })).items.some((row) => row.path === output.path)).toBe(true);
      } finally { rmSync(root, { recursive: true, force: true }); }
    });
    it.each([
      ["claude_code", "developer"],
      ["codex", "work"],
    ] as const)("registers a persistent app card through %s in %s", async (providerId, mode) => {
      const runId = `registered-app-${providerId}`;
      const workspaceId = mode === "developer" ? "app-test-workspace" : null;
      const root = workspaceId ? mkdtempSync(join(tmpdir(), "mains-app-workspace-")) : managedRunDir(runId, mode);
      const outside = mkdtempSync(join(tmpdir(), "mains-foreign-app-"));
      mkdirSync(root, { recursive: true });
      if (workspaceId) createWorkspace(db, { id: workspaceId, rootPath: root });
      createRun(db, { id: runId, providerId, workspaceId, mode, status: "running" });
      const turn = createRunTurn(db, { runId, status: "active" });
      const entry = join(root, "timer.html");
      const foreign = join(outside, "foreign.html");
      writeFileSync(entry, "<h1>Pomodoro</h1>");
      writeFileSync(foreign, "<h1>Another conversation</h1>");
      try {
        const { dispatchMainsTool, toClaudeTools, toCodexDynamicTools } = await import("../providers/adapters/mains-tools.registry");
        const ctx = { runId, rootPath: root, workspaceId };
        const claude = toClaudeTools(ctx, mode).find((tool) => tool.name === "RegisterApp");
        expect(claude).toBeDefined();
        expect(toCodexDynamicTools(mode).some((tool) => tool.name === "RegisterApp")).toBe(true);
        expect(toClaudeTools(ctx, "chat").some((tool) => tool.name === "RegisterApp")).toBe(false);
        expect(toCodexDynamicTools("chat").some((tool) => tool.name === "RegisterApp")).toBe(false);
        const register = (file: string) => {
          const args = { name: "Focus Timer", entry: file };
          return providerId === "claude_code" ? claude!.handler(args) : dispatchMainsTool("RegisterApp", args, ctx);
        };
        await expect(register(foreign)).rejects.toThrow("outside this conversation");
        const args = { runId, artifactId: JSON.parse((await register("timer.html")).content[0].text).artifactId as number };
        expect(JSON.parse((await register(entry)).content[0].text).artifactId).toBe(args.artifactId);
        expect((await runsService.getArtifactsByRun(runId)).find((row) => row.id === args.artifactId)).toMatchObject({
          kind: "file", content: "Focus Timer", metadata: { source: "mains_app", appName: "Focus Timer" },
        });
        await runsRepo.updateTurn(turn.id, { status: "completed" });
        await runsRepo.updateRun(runId, { status: "succeeded" });
        const history = await runsService.getHistoryPage({ runId });
        expect(history.artifacts.map((row) => row.id)).toContain(args.artifactId);
        expect(await runsService.resolveRegisteredApp(args)).toMatchObject({
          name: "Focus Timer", entry: realpathSync(entry), revision: expect.stringMatching(/^[a-f0-9]{64}$/),
        });
        createRun(db, { id: "unrelated-app-chat", mode: "work" });
        await expect(runsService.resolveRegisteredApp({ ...args, runId: "unrelated-app-chat" })).rejects.toThrow("not found in this conversation");
        const registered = await runsService.describeRegisteredApp(args);
        rmSync(entry);
        await expect(runsService.describeRegisteredApp(args)).resolves.toEqual(registered);
        await expect(runsService.resolveRegisteredApp(args)).rejects.toThrow("ENOENT");
      } finally {
        rmSync(root, { recursive: true, force: true });
        rmSync(outside, { recursive: true, force: true });
      }
    });
    it("rejects foreign, missing and symlinked registration paths and does not expose working files", async () => {
      const runId = "registration-guards";
      createRun(db, { id: runId, mode: "work", status: "running" });
      const turn = createRunTurn(db, { runId });
      const root = managedRunDir(runId, "work");
      const outside = mkdtempSync(join(tmpdir(), "mains-foreign-output-"));
      mkdirSync(root, { recursive: true });
      writeFileSync(join(outside, "private.md"), "foreign");
      writeFileSync(join(root, "draft.md"), "draft");
      symlinkSync(join(outside, "private.md"), join(root, "link.md"));
      try {
        await expect(runsService.registerDeliverable(runId, join(outside, "private.md"))).rejects.toThrow("outside");
        await expect(runsService.registerDeliverable(runId, "missing.md")).rejects.toThrow();
        await expect(runsService.registerDeliverable(runId, "link.md")).rejects.toThrow("regular file");
        await runsService.registerDeliverable(runId, "draft.md", "working");
        await runsRepo.updateTurn(turn.id, { status: "completed" });
        await runsRepo.updateRun(runId, { status: "succeeded" });
        expect(await runsService.getOutputArtifacts(runId)).toEqual([]);
        await expect(runsService.registerDeliverable(runId, "draft.md")).rejects.toThrow("active conversation");
      } finally { rmSync(root, { recursive: true, force: true }); rmSync(outside, { recursive: true, force: true }); }
    });
    it("returns native generated images without Markdown links across history and output reads", async () => {
      const runId = "native-image-no-link";
      const root = mkdtempSync(join(tmpdir(), "mains-native-image-"));
      createWorkspace(db, { id: "native-image-workspace", rootPath: root });
      createRun(db, { id: runId, providerId: "codex", workspaceId: "native-image-workspace", status: "succeeded" });
      const turn = createRunTurn(db, { runId, status: "completed" });
      const imageDir = managedRunImageDir(runId);
      const imagePath = join(imageDir, "mosaic.png");
      mkdirSync(imageDir, { recursive: true });
      writeFileSync(imagePath, "generated image bytes");
      createRunArtifact(db, { runId, kind: "user-prompt" as "report", content: "Create a mosaic",
        metadata: JSON.stringify({ turnId: turn.id }) });
      createRunArtifact(db, { runId, kind: "report", content: "Creating the mosaic",
        metadata: JSON.stringify({ turnId: turn.id, messagePhase: "commentary" }) });
      const image = createRunArtifact(db, { runId, kind: "image", path: imagePath,
        metadata: JSON.stringify({ turnId: turn.id, source: "codex_image_generation", path: imagePath }) });
      const final = createRunArtifact(db, { runId, kind: "report", content: "Created your ceramic mosaic mural in 16:9.",
        metadata: JSON.stringify({ turnId: turn.id, messagePhase: "final_answer" }) });
      try {
        const [output] = await runsService.getOutputArtifacts(runId);
        expect(output).toMatchObject({ id: image.id, kind: "image", path: realpathSync(imagePath),
          metadata: { outputSelected: true, outputAnchor: { source: "artifact", id: final.id } } });
        for (const profile of [undefined, "mobile"] as const) {
          const history = await runsService.getHistoryPage({ runId, profile });
          expect(history.artifacts.filter((row) => row.metadata?.outputSelected).map((row) => row.id)).toEqual([image.id]);
        }
        expect((await runsService.getArtifactsByRun(runId, image.id)).filter((row) => row.kind === "image")
          .map((row) => row.id)).toEqual([image.id]);
        expect((await runsService.listRunOutputFiles(runId)).map((row) => row.absolutePath)).toEqual([realpathSync(imagePath)]);
        expect((await runsRepo.findArtifactById(image.id))?.metadata?.outputSelected).toBeUndefined();
      } finally {
        rmSync(root, { recursive: true, force: true });
        rmSync(imageDir, { recursive: true, force: true });
      }
    });

    it("returns empty array when no artifacts", async () => {
      createRun(db, { id: "r1" });

      const result = await runsService.getArtifactsByRun("r1");
      expect(result).toEqual([]);
    });

    it("returns artifacts", async () => {
      createRun(db, { id: "r1" });
      createRunArtifact(db, { runId: "r1", kind: "report", content: "hello" });

      const result = await runsService.getArtifactsByRun("r1");
      expect(result).toHaveLength(1);
    });

    it("returns multiple artifacts", async () => {
      createRun(db, { id: "r1" });
      createRunArtifact(db, { runId: "r1", kind: "report", content: "a" });
      createRunArtifact(db, { runId: "r1", kind: "log", content: "b" });

      const result = await runsService.getArtifactsByRun("r1");
      expect(result).toHaveLength(2);
    });

    it("returns error when repo throws", async () => {
      createRun(db, { id: "r1" });
      vi.spyOn(runsRepo, "findArtifactsByRun").mockRejectedValueOnce(new Error("db error"));
      await expect(runsService.getArtifactsByRun("r1")).rejects.toThrow("db error");
    });
  });

  describe("readArtifactImage", () => {
    it("serves a generated image above the former 8 MiB raw preview limit", async () => {
      createRun(db, { id: "large-generated-image", providerId: "codex" });
      const imageDir = managedRunImageDir("large-generated-image");
      const imagePath = join(imageDir, "generated-image.png");
      mkdirSync(imageDir, { recursive: true });
      const bytes = Buffer.alloc(9 * 1024 * 1024);
      Buffer.from("89504e470d0a1a0a", "hex").copy(bytes);
      writeFileSync(imagePath, bytes);
      const artifact = createRunArtifact(db, {
        runId: "large-generated-image",
        kind: "image",
        path: imagePath,
      });

      const preview = await runsService.readArtifactImage({ artifactId: artifact.id });

      expect(preview.mime).toBe("image/png");
      expect(Buffer.from(preview.base64, "base64").equals(bytes)).toBe(true);
      await runsService.deleteRun("large-generated-image");
    });
  });

  describe("listRunOutputFiles", () => {
    it("selects only final-message files even when tail tool calls mention other documents", async () => {
      createRun(db, { id: "tail-tools", mode: "work", status: "succeeded" });
      const root = managedRunDir("tail-tools", "work");
      mkdirSync(root, { recursive: true });
      for (const name of ["early.md", "delivered.md", "CONTEXT.md"]) writeFileSync(join(root, name), "file");
      for (let i = 0; i < 20; i++) createToolCall(db, { runId: "tail-tools", toolName: "Bash", status: "done",
        output: JSON.stringify(i === 18 ? { stdout: "x".repeat(20_000) + "\n[Output](delivered.md)" }
          : i === 19 ? { path: "CONTEXT.md" } : { path: "early.md" }) });
      createRunArtifact(db, { runId: "tail-tools", kind: "report", content: "[Final](delivered.md)",
        metadata: JSON.stringify({ messagePhase: "final_answer" }) });
      createRunArtifact(db, { runId: "tail-tools", kind: "report", content: "CONTEXT.md",
        metadata: JSON.stringify({ messagePhase: "commentary" }) });
      try {
        const history = await runsService.getHistoryPage({ runId: "tail-tools", deferToolOutput: true });
        const output = history.artifacts.filter((row) => row.metadata?.outputSelected);
        expect(output.map((row) => row.metadata?.fileName)).toEqual(["delivered.md"]);
        expect((await runsService.getOutputArtifacts("tail-tools")).map((row) => row.id)).toEqual(output.map((row) => row.id));
      } finally { rmSync(root, { recursive: true, force: true }); }
    });
    it("does not promote tool-only documents when the last agent message has no file reference", async () => {
      createRun(db, { id: "tool-only-outputs", mode: "work", status: "succeeded" });
      const root = managedRunDir("tool-only-outputs", "work");
      mkdirSync(root, { recursive: true }); writeFileSync(join(root, "CONTEXT.md"), "project context");
      createToolCall(db, { runId: "tool-only-outputs", toolName: "Read", status: "done",
        input: JSON.stringify({ path: "CONTEXT.md" }), output: JSON.stringify({ path: "CONTEXT.md" }) });
      createRunArtifact(db, { runId: "tool-only-outputs", kind: "report", content: "Review now refreshes the diff." });
      try {
        expect(await runsService.getOutputArtifacts("tool-only-outputs")).toEqual([]);
        expect(await runsService.listRunOutputFiles("tool-only-outputs")).toEqual([]);
        const history = await runsService.getHistoryPage({ runId: "tool-only-outputs" });
        expect(history.artifacts.some((row) => row.metadata?.outputSelected)).toBe(false);
      } finally { rmSync(root, { recursive: true, force: true }); }
    });
    it("keeps turn selection global when steering prompts fall outside a history page", async () => {
      createRun(db, { id: "steered-outputs", mode: "work", status: "succeeded" });
      const root = managedRunDir("steered-outputs", "work");
      mkdirSync(root, { recursive: true });
      writeFileSync(join(root, "early.md"), "early"); writeFileSync(join(root, "final.md"), "final");
      const at = (second: number) => new Date((1_700_000_000 + second) * 1000);
      createRunArtifact(db, { runId: "steered-outputs", kind: "user-prompt" as "report", content: "Start", createdAt: at(0) });
      for (let i = 1; i <= 35; i++) {
        createRunArtifact(db, { runId: "steered-outputs", kind: "report", content: i < 35 ? "early.md" : "final.md", createdAt: at(i * 2),
          metadata: i === 35 ? JSON.stringify({ messagePhase: "final_answer" }) : undefined });
        if (i < 35) createRunArtifact(db, { runId: "steered-outputs", kind: "user-prompt" as "report", content: "Steer",
          metadata: JSON.stringify({ delivery: "steer" }), createdAt: at(i * 2 + 1) });
      }
      createRunArtifact(db, { runId: "steered-outputs", kind: "report", content: "Done", createdAt: at(72) });
      try {
        const latest = await runsService.getHistoryPage({ runId: "steered-outputs" });
        expect(latest.artifacts.filter((row) => row.metadata?.outputSelected).map((row) => row.metadata?.fileName)).toEqual(["final.md"]);
        const older = await runsService.getHistoryPage({ runId: "steered-outputs", direction: "refresh", cursor: {
          timestamp: at(0).getTime(), source: "artifact", id: 1 }, end: { timestamp: at(40).getTime(), source: "artifact", id: 0 } });
        expect(older.artifacts.some((row) => row.metadata?.outputSelected)).toBe(false);
      } finally { rmSync(root, { recursive: true, force: true }); }
    });
    it("reads a derived image by its stable ID and conversation", async () => {
      createRun(db, { id: "derived-image", mode: "work", status: "succeeded" });
      const root = managedRunDir("derived-image", "work");
      mkdirSync(root, { recursive: true }); writeFileSync(join(root, "result.png"), "image bytes");
      createRunArtifact(db, { runId: "derived-image", kind: "report", content: "![Result](result.png)" });
      try {
        const [output] = await runsService.getOutputArtifacts("derived-image");
        expect(output.id).toBeLessThan(0);
        expect((await runsService.readArtifactImage({ artifactId: output.id, runId: "derived-image" })).base64)
          .toBe(Buffer.from("image bytes").toString("base64"));
        await expect(runsService.readArtifactImage({ artifactId: output.id, runId: "other" })).rejects.toThrow("not found");
      } finally { rmSync(root, { recursive: true, force: true }); }
    });
    it("shares final-message outputs across history, chat and the file shelf", async () => {
      createRun(db, {
        id: "run-outputs",
        providerId: "claude_code",
        mode: "work",
        status: "succeeded",
      });
      const root = managedRunDir("run-outputs", "work");
      const outside = "/tmp/mains-output-outside.md";
      mkdirSync(`${root}/outputs`, { recursive: true });
      mkdirSync(`${root}/.mains/sources`, { recursive: true });
      mkdirSync(`${root}/project-resources/source-1`, { recursive: true });
      writeFileSync(`${root}/notes.md`, "# Notes");
      writeFileSync(`${root}/outputs/chart.csv`, "x,y\n1,2");
      writeFileSync(`${root}/.mains/sources/brief.pdf`, "source");
      writeFileSync(`${root}/project-resources/source-1/brief.pdf`, "source");
      writeFileSync(`${root}/.hidden.txt`, "hidden");
      writeFileSync(outside, "outside");
      symlinkSync(outside, `${root}/linked.md`);
      createRunArtifact(db, { runId: "run-outputs", kind: "report", content: ".mains/sources/brief.pdf project-resources/source-1/brief.pdf" });
      createRunArtifact(db, { runId: "run-outputs", kind: "report", content: "Working" });
      createRunArtifact(db, { runId: "run-outputs", kind: "report", content: "[Notes](notes.md) [Chart](outputs/chart.csv) linked.md",
        metadata: JSON.stringify({ messagePhase: "final_answer" }) });
      createRunArtifact(db, { runId: "run-outputs", kind: "report", content: "Done" });

      try {
        const files = await runsService.listRunOutputFiles("run-outputs");
        const remote = await runsService.listOutputs({ runId: "run-outputs" });
        expect(remote.items.map((item) => item.name).sort()).toEqual(["chart.csv", "notes.md"]);
        expect(JSON.stringify(remote)).not.toContain(root);
        const note = remote.items.find((item) => item.name === "notes.md")!;
        expect(Buffer.from((await runsService.readOutputFile({ runId: "run-outputs", artifactId: note.artifactId, version: note.version, offset: 0 })).base64, "base64").toString()).toBe("# Notes");
        await expect(runsService.readOutputFile({ runId: "different-conversation", artifactId: note.artifactId, version: note.version, offset: 0 })).rejects.toThrow();
        await expect(runsService.readOutputFile({ runId: "run-outputs", artifactId: 9999999, version: note.version, offset: 0 })).rejects.toThrow("selected outputs");

        expect(files.map((file) => file.relativePath).sort()).toEqual([
          "notes.md",
          "outputs/chart.csv",
        ]);
        expect(files).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              fileName: "notes.md",
              absolutePath: realpathSync(`${root}/notes.md`),
              size: 7,
            }),
          ]),
        );
        const [history, details, artifacts] = await Promise.all([
          runsService.getHistoryPage({ runId: "run-outputs", deferToolOutput: true }),
          runsService.getRunDetails("run-outputs"), runsService.getArtifactsByRun("run-outputs"),
        ]);
        const paths = (rows: typeof artifacts) => rows.filter((row) => row.metadata?.outputSelected).map((row) => row.path).sort();
        expect(paths(history.artifacts)).toEqual(paths(artifacts));
        expect(paths(details!.artifacts)).toEqual(paths(artifacts));
        expect(files.map((file) => file.absolutePath).sort()).toEqual(paths(artifacts));
      } finally {
        rmSync(root, { recursive: true, force: true });
        rmSync(outside, { force: true });
      }
    });

    it("does not scan a Developer workspace or a missing run", async () => {
      createWorkspace(db, { id: "ws-output" });
      createRun(db, {
        id: "run-developer-output",
        workspaceId: "ws-output",
        mode: "developer",
      });

      await expect(
        runsService.listRunOutputFiles("run-developer-output"),
      ).resolves.toEqual([]);
      await expect(
        runsService.listRunOutputFiles("missing-run"),
      ).resolves.toEqual([]);
    });
  });

  describe("readTextFile", () => {
    it("opens Gemini's linked plan from its own Antigravity session", async () => {
      const home = mkdtempSync(join(tmpdir(), "mains-gemini-plan-"));
      vi.mocked(homedir).mockReturnValue(home);
      const sessionId = randomUUID();
      const brain = join(home, ".gemini", "antigravity-cli", "brain");
      const folder = join(brain, sessionId);
      const privateFolder = join(folder, ".system_generated");
      const otherFolder = join(brain, randomUUID());
      const name = "implementation_plan.md";
      const plan = join(folder, name);
      const otherPlan = join(otherFolder, name);
      const privatePlan = join(privateFolder, name);
      const content = "# Implementation plan\n\nReview this proposal.";
      try {
        for (const directory of [privateFolder, otherFolder]) mkdirSync(directory, { recursive: true });
        writeFileSync(plan, content);
        writeFileSync(otherPlan, "# Another conversation");
        writeFileSync(privatePlan, "# Internal note");
        symlinkSync(privatePlan, join(folder, "linked.md"));
        const run = createRun(db, { providerId: "antigravity", mode: "developer", sessionId });
        const read = (filePath: string) => runsService.readTextFile({ runId: run.id, filePath });

        await expect(read(pathToFileURL(plan).href)).resolves.toEqual({ fileName: name, relativePath: name, content });
        await expect(read(plan)).resolves.toMatchObject({ content });
        await expect(read(name)).resolves.toMatchObject({ content });
        await expect(read(pathToFileURL(otherPlan).href)).rejects.toThrow("File not found");
        await expect(read(pathToFileURL(privatePlan).href)).rejects.toThrow("File not found");
        await expect(read("linked.md")).rejects.toThrow("File not found");
      } finally {
        vi.mocked(homedir).mockReset();
        rmSync(home, { recursive: true, force: true });
      }
    });

    it("finds a Markdown file by basename inside its Work run", async () => {
      createRun(db, {
        id: "run-markdown",
        providerId: "claude_code",
        mode: "work",
      });
      const root = managedRunDir("run-markdown", "work");
      const outputs = `${root}/outputs`;
      mkdirSync(outputs, { recursive: true });
      writeFileSync(`${outputs}/report.md`, "# Report\n\nReady.");

      try {
        await expect(
          runsService.readTextFile({ runId: "run-markdown", filePath: "report.md:2" }),
        ).resolves.toEqual({
          fileName: "report.md",
          relativePath: "outputs/report.md",
          content: "# Report\n\nReady.",
        });
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });

    it("does not follow a run-local symlink outside the run", async () => {
      createRun(db, {
        id: "run-markdown-link",
        providerId: "claude_code",
        mode: "work",
      });
      const root = managedRunDir("run-markdown-link", "work");
      const outside = "/tmp/mains-markdown-outside.md";
      mkdirSync(root, { recursive: true });
      writeFileSync(outside, "secret");
      symlinkSync(outside, `${root}/linked.md`);

      try {
        await expect(
          runsService.readTextFile({ runId: "run-markdown-link", filePath: "linked.md" }),
        ).rejects.toThrow("File not found: linked.md");
      } finally {
        rmSync(root, { recursive: true, force: true });
        rmSync(outside, { force: true });
      }
    });

    it("rejects non-Markdown paths and Developer runs", async () => {
      createRun(db, {
        id: "run-text",
        providerId: "claude_code",
        mode: "work",
      });
      createWorkspace(db, { id: "ws-markdown" });
      createRun(db, {
        id: "run-developer-markdown",
        providerId: "claude_code",
        mode: "developer",
        workspaceId: "ws-markdown",
      });

      await expect(
        runsService.readTextFile({ runId: "run-text", filePath: "notes.txt" }),
      ).rejects.toThrow("Only Markdown files");
      await expect(
        runsService.readTextFile({
          runId: "run-developer-markdown",
          filePath: "README.md",
        }),
      ).rejects.toThrow("only available for Work and Chat");
    });
  });

  describe("addArtifact", () => {
    it("adds artifact and returns id", async () => {
      createRun(db, { id: "r1" });

      const result = await runsService.addArtifact({
        runId: "r1",
        kind: "file",
        content: "console.log('hi')",
      });
      expect(typeof result).toBe("number");
    });

    it("adds artifact with path", async () => {
      createRun(db, { id: "r1" });

      const result = await runsService.addArtifact({
        runId: "r1",
        kind: "file",
        path: "/src/index.ts",
        content: "export {}",
      });
      expect(typeof result).toBe("number");
    });

    it("returns error when repo throws", async () => {
      vi.spyOn(runsRepo, "insertArtifact").mockRejectedValueOnce(new Error("db error"));
      await expect(runsService.addArtifact({ runId: "r1", kind: "file", content: "test", })).rejects.toThrow("db error");
    });
  });

  describe("removeArtifact", () => {
    it("removes artifact", async () => {
      createRun(db, { id: "r1" });
      const art = createRunArtifact(db, { runId: "r1", kind: "file", content: "hello" });

      await runsService.removeArtifact(art.id);

      const check = await runsService.getArtifactsByRun("r1");
      expect(check).toEqual([]);
    });

    it("succeeds when artifact does not exist", async () => {
      await runsService.removeArtifact(99999);
    });

    it("returns error when repo throws", async () => {
      vi.spyOn(runsRepo, "deleteArtifact").mockRejectedValueOnce(new Error("db error"));
      await expect(runsService.removeArtifact(1)).rejects.toThrow("db error");
    });
  });

  // ─────────────────────────────────────────────────────────────
  // Tool Call Operations
  // ─────────────────────────────────────────────────────────────
  describe("getToolCallsByRun", () => {
    it("returns empty array when no tool calls", async () => {
      createRun(db, { id: "r1" });

      const result = await runsService.getToolCallsByRun("r1");
      expect(result).toEqual([]);
    });

    it("returns tool calls", async () => {
      createRun(db, { id: "r1" });
      createToolCall(db, { runId: "r1", toolName: "read_file" });

      const result = await runsService.getToolCallsByRun("r1");
      expect(result).toHaveLength(1);
    });

    it("returns multiple tool calls", async () => {
      createRun(db, { id: "r1" });
      createToolCall(db, { runId: "r1", toolName: "read_file" });
      createToolCall(db, { runId: "r1", toolName: "write_file" });

      const result = await runsService.getToolCallsByRun("r1");
      expect(result).toHaveLength(2);
    });

    it("returns error when repo throws", async () => {
      vi.spyOn(runsRepo, "findToolCallsByRun").mockRejectedValueOnce(new Error("db error"));
      await expect(runsService.getToolCallsByRun("r1")).rejects.toThrow("db error");
    });
  });

  describe("addToolCall", () => {
    it("adds tool call and returns id", async () => {
      createRun(db, { id: "r1" });

      const result = await runsService.addToolCall({
        accountId: "default",
        runId: "r1",
        toolName: "write_file",
      });
      expect(typeof result).toBe("number");
    });

    it("adds tool call with input", async () => {
      createRun(db, { id: "r1" });

      const result = await runsService.addToolCall({
        accountId: "default",
        runId: "r1",
        toolName: "Bash",
        input: { command: "ls" },
      });
      expect(typeof result).toBe("number");
    });

    it("returns error when repo throws", async () => {
      vi.spyOn(runsRepo, "insertToolCall").mockRejectedValueOnce(new Error("db error"));
      await expect(runsService.addToolCall({ accountId: "default", runId: "r1", toolName: "write_file", })).rejects.toThrow("db error");
    });
  });

  describe("updateToolCall", () => {
    it("updates a tool call", async () => {
      createRun(db, { id: "r1" });
      const tc = createToolCall(db, { runId: "r1", toolName: "read_file" });

      await runsService.updateToolCall(tc.id, { status: "done" });
    });

    it("updates tool call with output and error", async () => {
      createRun(db, { id: "r1" });
      const tc = createToolCall(db, { runId: "r1", toolName: "read_file" });

      await runsService.updateToolCall(tc.id, {
        status: "error",
        error: "file not found",
        output: { stderr: "No such file" },
      });
    });

    it("returns error when repo throws", async () => {
      vi.spyOn(runsRepo, "updateToolCall").mockRejectedValueOnce(new Error("db error"));
      await expect(runsService.updateToolCall(1, { status: "done" })).rejects.toThrow("db error");
    });
  });

  // ─────────────────────────────────────────────────────────────
  // Run Details
  // ─────────────────────────────────────────────────────────────
  describe("getRunDetails", () => {
    it("returns error for nonexistent run", async () => {
      expect(await runsService.getRunDetails("nonexistent")).toBeNull();
    });

    it("returns run with all related data", async () => {
      createRun(db, { id: "r1" });
      createRunContext(db, { runId: "r1", kind: "file", content: "test.ts" });
      createRunArtifact(db, { runId: "r1", kind: "report", content: "output" });
      createToolCall(db, { runId: "r1", toolName: "read" });
      createRunTurn(db, { runId: "r1", turnIndex: 0 });

      const result = (await runsService.getRunDetails("r1"))!;
      expect(result.run.id).toBe("r1");
      expect(result.context).toHaveLength(1);
      expect(result.artifacts).toHaveLength(1);
      expect(result.toolCalls).toHaveLength(1);
      expect(result.turns).toHaveLength(1);
    });

    it("returns run with empty related data", async () => {
      createRun(db, { id: "r1" });

      const result = (await runsService.getRunDetails("r1"))!;
      expect(result.run.id).toBe("r1");
      expect(result.context).toEqual([]);
      expect(result.artifacts).toEqual([]);
      expect(result.toolCalls).toEqual([]);
      expect(result.turns).toEqual([]);
    });

    it("returns error when repo throws", async () => {
      vi.spyOn(runsRepo, "findRunById").mockRejectedValueOnce(new Error("db error"));
      await expect(runsService.getRunDetails("r1")).rejects.toThrow("db error");
    });
  });

  // ─────────────────────────────────────────────────────────────
  // Run Turns
  // ─────────────────────────────────────────────────────────────
  describe("getTurnsByRun", () => {
    it("returns empty array when no turns", async () => {
      createRun(db, { id: "r1" });

      const result = await runsService.getTurnsByRun("r1");
      expect(result).toEqual([]);
    });

    it("returns turns for a run", async () => {
      createRun(db, { id: "r1" });
      createRunTurn(db, { runId: "r1", turnIndex: 0 });
      createRunTurn(db, { runId: "r1", turnIndex: 1 });

      const result = await runsService.getTurnsByRun("r1");
      expect(result).toHaveLength(2);
    });

    it("returns turns ordered by turnIndex", async () => {
      createRun(db, { id: "r1" });
      createRunTurn(db, { runId: "r1", turnIndex: 2 });
      createRunTurn(db, { runId: "r1", turnIndex: 0 });
      createRunTurn(db, { runId: "r1", turnIndex: 1 });

      const result = await runsService.getTurnsByRun("r1");
      expect(result[0].turnIndex).toBe(0);
      expect(result[1].turnIndex).toBe(1);
      expect(result[2].turnIndex).toBe(2);
    });

    it("returns error when repo throws", async () => {
      vi.spyOn(runsRepo, "findTurnsByRun").mockRejectedValueOnce(new Error("db error"));
      await expect(runsService.getTurnsByRun("r1")).rejects.toThrow("db error");
    });
  });

  describe("undoTurnChanges", () => {
    it("refuses a turn whose files a parallel run also wrote", async () => {
      createWorkspace(db, { id: "w1", rootPath: "/tmp/w1" });
      createRun(db, { id: "r1", workspaceId: "w1", status: "succeeded" });
      const turn = createRunTurn(db, { runId: "r1", turnIndex: 0 });
      await runsRepo.insertTurnChanges({
        runId: "r1",
        turnId: turn.id,
        diffText: "diff --git a/a.ts b/a.ts\n",
        files: [
          { path: "a.ts", status: "modified", additions: 1, deletions: 1, binary: false, shared: true },
        ],
        additions: 1,
        deletions: 1,
        truncated: false,
      });

      await expect(runsService.undoTurnChanges("r1", turn.id)).rejects.toThrow(
        /A parallel run changed some of these files too/,
      );
      const stored = await runsRepo.findTurnChanges("r1", turn.id);
      expect(stored?.undoneAt).toBeNull();
    });
  });

  // ─────────────────────────────────────────────────────────────
  // executeRun
  // ─────────────────────────────────────────────────────────────
  describe("executeRun", () => {
    const basePayload = () => ({
      accountId: "default",
      workspaceId: "ws1",
      spaceId: "sp-execute-dev",
      providerId: "claude_code",
      goal: "Fix the bug",
    });

    beforeEach(() => {
      createSpace(db, {
        id: "sp-execute-dev",
        accountId: "default",
        providerId: "claude_code",
        mode: "developer",
      });
    });

    function setupMockAdapter(overrides: Record<string, unknown> = {}) {
      const mockAdapter = {
        startRun: vi.fn().mockResolvedValue({
          status: "succeeded",
          summary: "Done",
          stopReason: "end_turn",
        }),
        generateText: vi.fn().mockResolvedValue("Generated Title"),
        abortRun: vi.fn(),
        canResumeSession: vi.fn().mockResolvedValue(true),
        continueRun: vi.fn(),
        forkRun: vi.fn(),
        deleteSession: vi.fn(),
        ...overrides,
      };
      vi.mocked(createWorkAdapter).mockReturnValue(mockAdapter as any);
      return mockAdapter;
    }

    it("returns error when provider not found", async () => {
      await expect(runsService.executeRun({ ...basePayload(), providerId: "nonexistent", })).rejects.toThrow("not found");
    });

    it("returns error when provider is disabled", async () => {
      createProvider(db, { id: "disabled_provider", isEnabled: false, displayName: "Disabled" });

      await expect(runsService.executeRun({ ...basePayload(), providerId: "disabled_provider", })).rejects.toThrow("not enabled");
    });

    it("returns error when provider is not agent_runtime", async () => {
      createProvider(db, { id: "non_runtime", kind: "tool" as any, displayName: "Tool Provider" });

      await expect(runsService.executeRun({ ...basePayload(), providerId: "non_runtime", })).rejects.toThrow("not an agent runtime");
    });

    it("returns error when workspace not found", async () => {
      setupMockAdapter();

      await expect(runsService.executeRun({ ...basePayload(), workspaceId: "nonexistent-ws", })).rejects.toThrow("not found");
    });

    it("returns runId on happy path", async () => {
      createWorkspace(db, { id: "ws1" });
      setupMockAdapter();

      const result = await runsService.executeRun(basePayload());
      expect(result.runId).toBeTruthy();
      await flushBackground();
    });

    // Handing a deleted directory to an adapter starts a run that can only fail,
    // and fails obscurely — the error surfaces from inside the provider instead
    // of naming the folder. Refuse up front, before any row is written.
    describe("workspace folder deleted", () => {
      it("refuses to start and names the folder", async () => {
        createWorkspace(db, { id: "ws-gone", name: "Ghost", rootPath: "/repos/gone" });
        const adapter = setupMockAdapter();
        vi.mocked(existsSync).mockReturnValue(false);

        await expect(
          runsService.executeRun({ ...basePayload(), workspaceId: "ws-gone" }),
        ).rejects.toThrow(/"Ghost".*\/repos\/gone/s);
        expect(adapter.startRun).not.toHaveBeenCalled();
      });

      it("writes no run row when it refuses", async () => {
        createWorkspace(db, { id: "ws-gone2", rootPath: "/repos/gone2" });
        setupMockAdapter();
        vi.mocked(existsSync).mockReturnValue(false);

        await expect(
          runsService.executeRun({ ...basePayload(), workspaceId: "ws-gone2" }),
        ).rejects.toThrow(/no longer exists/);
        await expect(runsRepo.findRunsByWorkspace("ws-gone2")).resolves.toEqual([]);
      });
    });

    it("calls adapter.startRun with correct params", async () => {
      createWorkspace(db, { id: "ws1", rootPath: "/tmp/ws/test" });
      const mockAdapter = setupMockAdapter();

      await runsService.executeRun(basePayload());
      expect(mockAdapter.startRun).toHaveBeenCalled();
      const callArgs = mockAdapter.startRun.mock.calls[0][0];
      expect(callArgs.goal).toBe("Fix the bug");
      expect(callArgs.execution.workspaceId).toBe("ws1");
      expect(callArgs.execution.cwd).toBe("/tmp/ws/test");
      await flushBackground();
    });

    it("persists initial context when provided", async () => {
      createWorkspace(db, { id: "ws1" });
      setupMockAdapter();

      const result = await runsService.executeRun({
        ...basePayload(),
        initialContext: [
          { kind: "file", ref: "src/index.ts", content: "export {}" },
          { kind: "note", content: "Focus on perf" },
        ],
      });

      await flushBackground();
      const ctx = await runsRepo.findContextByRun(result.runId);
      expect(ctx).toHaveLength(2);
    });

    it("creates run record in the database", async () => {
      createWorkspace(db, { id: "ws1" });
      // Use a never-resolving promise so the run stays in running state
      let resolveRun!: (v: any) => void;
      setupMockAdapter({
        startRun: vi.fn().mockReturnValue(new Promise((r) => { resolveRun = r; })),
      });

      const result = await runsService.executeRun(basePayload());

      const run = await runsRepo.findRunById(result.runId);
      expect(run).toBeTruthy();
      expect(run!.status).toBe("running");

      // Resolve so test cleanup doesn't hang
      resolveRun({ status: "succeeded", summary: "Done" });
      await flushBackground();
    });

    it("background .then() updates status to succeeded", async () => {
      createWorkspace(db, { id: "ws1" });
      setupMockAdapter();

      const result = await runsService.executeRun(basePayload());
      await flushBackground();

      const run = await runsRepo.findRunById(result.runId);
      expect(run!.status).toBe("succeeded");
    });

    it("background .then() updates status to canceled when adapter returns canceled", async () => {
      createWorkspace(db, { id: "ws1" });
      setupMockAdapter({
        startRun: vi.fn().mockResolvedValue({
          status: "canceled",
          summary: "Canceled by user",
        }),
      });

      const result = await runsService.executeRun(basePayload());
      await flushBackground();

      const run = await runsRepo.findRunById(result.runId);
      expect(run!.status).toBe("canceled");
    });

    it("background .then() updates status to failed when adapter returns failed", async () => {
      createWorkspace(db, { id: "ws1" });
      setupMockAdapter({
        startRun: vi.fn().mockResolvedValue({
          status: "failed",
          summary: "Something went wrong",
        }),
      });

      const result = await runsService.executeRun(basePayload());
      await flushBackground();

      const run = await runsRepo.findRunById(result.runId);
      expect(run!.status).toBe("failed");
      expect(run!.lastError).toBe("Something went wrong");
    });

    it("background .catch() marks run as failed", async () => {
      createWorkspace(db, { id: "ws1" });
      setupMockAdapter({
        startRun: vi.fn().mockRejectedValue(new Error("adapter crashed")),
      });

      const result = await runsService.executeRun(basePayload());
      await flushBackground();

      const run = await runsRepo.findRunById(result.runId);
      expect(run!.status).toBe("failed");
      expect(run!.lastError).toBe("adapter crashed");
    });

    it("fires title generation in background", async () => {
      createWorkspace(db, { id: "ws1" });
      const mockAdapter = setupMockAdapter();

      await runsService.executeRun(basePayload());
      await flushBackground();

      expect(mockAdapter.generateText).toHaveBeenCalledWith("User message: Fix the bug", expect.objectContaining({ signal: expect.any(AbortSignal) }));
    });

    it("retires a pending title even after the turn finishes and ignores its reply after restart", async () => {
      createWorkspace(db, { id: "ws1" });
      let finish!: (title: string) => void;
      const lateTitle = new Promise<string>((resolve) => { finish = resolve; });
      const adapter = setupMockAdapter({ generateText: vi.fn(() => lateTitle) });
      const { runId } = await runsService.executeRun(basePayload());
      await runSessionRegistry.whenIdle(runId);
      const signal = (adapter.generateText.mock.calls as unknown as Array<[string, { signal: AbortSignal }]>)[0][1].signal;
      try {
        await runSessionRegistry.shutdownAll();
        expect(signal.aborted).toBe(true);
      } finally {
        runSessionRegistry.open();
        finish("Stale title");
      }
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect((await runsRepo.findRunById(runId))?.title).not.toBe("Stale title");
      const next = setupMockAdapter();
      const result = await runsService.executeRun(basePayload());
      await runSessionRegistry.whenIdle(result.runId);
      expect(next.generateText).toHaveBeenCalledOnce();
      expect((await runsRepo.findRunById(result.runId))?.title).toBe("Generated Title");
    });

    describe("automatic titles", () => {
      const nativeTitle = (runId: string, title: string) => runsRepo.updateRun(runId, { title }, { automaticTitle: "native" });
      const titleOf = async (runId: string) => (await runsRepo.findRunById(runId))?.title;
      beforeEach(() => { createWorkspace(db, { id: "ws1" }); });

      it("uses the title model saved for the chat's provider and keeps it over the provider's own name", async () => {
        db.update(providers).set({ config: JSON.stringify({ textGeneration: { model: "title-model", effort: "low" } }) })
          .where(eq(providers.id, "claude_code")).run();
        const adapter = setupMockAdapter({ nativeTitles: true });
        const { runId } = await runsService.executeRun(basePayload());
        await vi.waitFor(async () => expect(await titleOf(runId)).toBe("Generated Title"));
        expect(adapter.generateText).toHaveBeenCalledExactlyOnceWith("User message: Fix the bug",
          expect.objectContaining({ model: "title-model", effort: "low" }));
        await nativeTitle(runId, "Native Name");
        expect(await titleOf(runId)).toBe("Generated Title");
      });

      it("lets the provider's own name replace an automatic title but never a typed one", async () => {
        setupMockAdapter();
        const { runId } = await runsService.executeRun(basePayload());
        await vi.waitFor(async () => expect(await titleOf(runId)).toBe("Generated Title"));
        await nativeTitle(runId, "Native Name");
        expect(await titleOf(runId)).toBe("Native Name");
        await runsService.updateRun(runId, { title: "My name" });
        await nativeTitle(runId, "Later Native Name");
        expect(await titleOf(runId)).toBe("My name");
      });

      it("names a chat that starts with only a file after that file, and one with nothing to name not at all", async () => {
        const adapter = setupMockAdapter();
        await runsService.executeRun({ ...basePayload(), goal: "", attachments: [
          { type: "document", name: "Invoice March.txt", mimeType: "text/plain", data: Buffer.from("x").toString("base64") }] as never });
        await flushBackground();
        expect(adapter.generateText).toHaveBeenCalledExactlyOnceWith(
          expect.stringContaining("[file: Invoice March.txt]"), expect.anything());
        const failing = setupMockAdapter({ generateText: vi.fn().mockRejectedValue(new Error("offline")) });
        const { runId } = await runsService.executeRun({ ...basePayload(), goal: "", initialContext: [{ kind: "file", ref: "docs/Plan.md" }] });
        await flushBackground();
        expect(await titleOf(runId)).toBe("Plan.md");
        failing.generateText.mockClear();
        await runsService.executeRun({ ...basePayload(), goal: "" });
        await flushBackground();
        expect(failing.generateText).not.toHaveBeenCalled();
      });

      it("keeps a title typed while generation is running", async () => {
        let finish!: (title: string) => void;
        const adapter = setupMockAdapter({ generateText: vi.fn(() => new Promise<string>((resolve) => { finish = resolve; })) });
        const { runId } = await runsService.executeRun(basePayload());
        await vi.waitFor(() => expect(adapter.generateText).toHaveBeenCalledOnce());
        await runsService.updateRun(runId, { title: "My name" });
        finish("Generated Title");
        await flushBackground();
        expect(await titleOf(runId)).toBe("My name");
      });

      it.each([
        { native: "Native Name", expected: "Native Name", generated: 0 },
        { native: null, expected: "Generated Title", generated: 1 },
      ])("waits for a provider that names its own chats: $native", async ({ native, expected, generated }) => {
        let elapse!: () => void;
        titleWait.mockImplementationOnce(() => new Promise<void>((resolve) => { elapse = resolve; }));
        const adapter = setupMockAdapter({ nativeTitles: true });
        const { runId } = await runsService.executeRun(basePayload());
        await vi.waitFor(() => expect(elapse).toBeTypeOf("function"));
        expect(await titleOf(runId)).toBe("Fix the bug");
        expect(adapter.generateText).not.toHaveBeenCalled();
        if (native) await nativeTitle(runId, native);
        elapse();
        await flushBackground();
        expect(await titleOf(runId)).toBe(expected);
        expect(adapter.generateText).toHaveBeenCalledTimes(generated);
      });
    });

    it("uses fallback title when the provider cannot generate text", async () => {
      createWorkspace(db, { id: "ws1" });
      setupMockAdapter({ generateText: undefined });

      const result = await runsService.executeRun(basePayload());
      await flushBackground();

      const run = await runsRepo.findRunById(result.runId);
      expect(run!.title).toBe("Fix the bug");
    });

    it("captures git base ref at run start", async () => {
      createWorkspace(db, { id: "ws1", rootPath: "/tmp/test-repo" });
      setupMockAdapter();
      vi.mocked(gitService.getHeadSha).mockResolvedValue("abc123");

      await runsService.executeRun(basePayload());
      expect(gitService.getHeadSha).toHaveBeenCalledWith("/tmp/test-repo");
      await flushBackground();
    });

    it("handles outer try-catch when insertRun throws", async () => {
      createWorkspace(db, { id: "ws1" });
      setupMockAdapter();
      vi.spyOn(runsRepo, "insertRun").mockRejectedValueOnce(new Error("insert failed"));

      await expect(runsService.executeRun(basePayload())).rejects.toThrow("insert failed");
    });
  });

  // ─────────────────────────────────────────────────────────────
  // Adapter-event projection (was handleRunEvent on the service)
  //
  // Tests for projection logic moved to run-session.test.ts when the
  // logic moved from runsService.handleRunEvent into RunSession.project.
  // See follow-up task. Smoke tests cover regressions in the meantime.
  // ─────────────────────────────────────────────────────────────

  // ─────────────────────────────────────────────────────────────
  // abortRun
  // ─────────────────────────────────────────────────────────────
  describe("abortRun", () => {
    it("returns error when run not found", async () => {
      await expect(runsService.abortRun("nonexistent")).rejects.toThrow("Run not found");
    });

    it("returns error when run is not running", async () => {
      createRun(db, { id: "r1", status: "succeeded" });

      await expect(runsService.abortRun("r1")).rejects.toThrow("not running");
    });

    it("cancels a queued run, which has no session to interrupt", async () => {
      createRun(db, { id: "r1", status: "queued" });

      await runsService.abortRun("r1");

      const run = await runsRepo.findRunById("r1");
      expect(run!.status).toBe("canceled");
      expect(run!.lastError).toContain("before it started");
    });

    it("returns error when run is failed", async () => {
      createRun(db, { id: "r1", status: "failed" });

      await expect(runsService.abortRun("r1")).rejects.toThrow("not running");
    });

    it("delegates to session.abort when a live session is registered", async () => {
      createRun(db, { id: "r1", status: "running" });
      const sessionAbort = vi.fn().mockResolvedValue(undefined);
      runSessionRegistry.register("r1", {
        runId: "r1",
        phase: "active",
        project: vi.fn(),
        abort: sessionAbort,
        finalize: vi.fn(),
        updateBaseRef: vi.fn(),
      });

      await runsService.abortRun("r1");
      expect(sessionAbort).toHaveBeenCalledOnce();
      runSessionRegistry.unregister("r1");
    });

    it("marks status canceled directly when no live session (process-restart edge case)", async () => {
      createRun(db, { id: "r1", status: "running" });
      // No session registered — DB says running but in-memory state is gone.

      await runsService.abortRun("r1");

      const run = await runsRepo.findRunById("r1");
      expect(run!.status).toBe("canceled");
      expect(run!.lastError).toContain("no live session");
    });

    it("returns error on outer catch", async () => {
      vi.spyOn(runsRepo, "findRunById").mockRejectedValueOnce(new Error("db error"));
      await expect(runsService.abortRun("r1")).rejects.toThrow("db error");
    });
  });

  // ─────────────────────────────────────────────────────────────
  // canResumeRun
  // ─────────────────────────────────────────────────────────────
  describe("canResumeRun", () => {
    it("returns false when run not found", async () => {
      expect(await runsService.canResumeRun("nonexistent")).toBe(false);
    });

    it("returns false for running status", async () => {
      createRun(db, { id: "r1", status: "running" });

      const result = await runsService.canResumeRun("r1");
      expect(result).toBe(false);
    });

    it("returns false for queued status", async () => {
      createRun(db, { id: "r1", status: "queued" });

      const result = await runsService.canResumeRun("r1");
      expect(result).toBe(false);
    });

    it("returns false when provider not found", async () => {
      createProvider(db, { id: "temp_prov" });
      createRun(db, { id: "r1", status: "succeeded", providerId: "temp_prov" });
      vi.spyOn(
        await import("../providers/providers.repo").then(m => m.providersRepo),
        "findById"
      ).mockResolvedValueOnce(null);

      const result = await runsService.canResumeRun("r1");
      expect(result).toBe(false);
    });

    it("returns false when adapter has no canResumeSession", async () => {
      createRun(db, { id: "r1", status: "succeeded" });
      vi.mocked(createWorkAdapter).mockReturnValue({} as any);

      const result = await runsService.canResumeRun("r1");
      expect(result).toBe(false);
    });

    it("returns true when adapter says session is resumable", async () => {
      createRun(db, { id: "r1", status: "succeeded" });
      vi.mocked(createWorkAdapter).mockReturnValue({
        canResumeSession: vi.fn().mockResolvedValue(true),
      } as any);

      const result = await runsService.canResumeRun("r1");
      expect(result).toBe(true);
    });

    it("returns false when adapter says session is not resumable", async () => {
      createRun(db, { id: "r1", status: "failed" });
      vi.mocked(createWorkAdapter).mockReturnValue({
        canResumeSession: vi.fn().mockResolvedValue(false),
      } as any);

      const result = await runsService.canResumeRun("r1");
      expect(result).toBe(false);
    });

    it("returns error on outer catch", async () => {
      vi.spyOn(runsRepo, "findRunById").mockRejectedValueOnce(new Error("db error"));
      await expect(runsService.canResumeRun("r1")).rejects.toThrow("db error");
    });

    it("works for canceled run", async () => {
      createRun(db, { id: "r1", status: "canceled" });
      vi.mocked(createWorkAdapter).mockReturnValue({
        canResumeSession: vi.fn().mockResolvedValue(true),
      } as any);

      const result = await runsService.canResumeRun("r1");
      expect(result).toBe(true);
    });
  });

  // ─────────────────────────────────────────────────────────────
  // continueRun
  // ─────────────────────────────────────────────────────────────
  describe("steer input delivery", () => {
    it("does not steer a session stopped during input preparation", async () => {
      createRun(db, { id: "stopped-steer", providerId: "claude_code", accountId: "default", status: "running" });
      const session = createRunSession({ runId: "stopped-steer", accountId: "default", providerId: "claude_code",
        execution: { workspaceId: null, cwd: "/tmp/mains-test" }, initialPromptContent: "initial" });
      const steerRun = vi.fn().mockResolvedValue({ turnId: "old-turn" });
      vi.mocked(createWorkAdapter).mockReturnValue({ steerRun, abortRun: vi.fn() } as any);
      const provider = (await providersService.getById("claude_code"))!;
      const reading = vi.spyOn(providersService, "getById").mockImplementationOnce(async () => {
        await session.abort();
        return provider;
      });
      try {
        await expect(runsService.steerRun({ runId: session.runId, accountId: "default",
          clientUserMessageId: "late-input", message: "guidance after Stop" })).rejects.toThrow("active turn changed");
        expect(steerRun).not.toHaveBeenCalled();
        expect(runSessionRegistry.get(session.runId)).toBe(session);
      } finally {
        reading.mockRestore();
        await session.finalize({ status: "canceled" });
      }
    });

    it("rejects a stale async answer when an ordinary input is accepted during native preflight", async () => {
      createProvider(db, { id: "codex" });
      createRun(db, { id: "question-race", providerId: "codex", accountId: "default", status: "running" });
      const artifactId = await runsRepo.insertArtifact({ runId: "question-race", kind: "report", content: "Environment?",
        metadata: { source: "codex_async_questions", questions: [{ title: "Environment?", options: null }] } });
      const active = { phase: "active" as const, runId: "question-race", project: vi.fn(), abort: vi.fn(), finalize: vi.fn(), updateBaseRef: vi.fn() };
      runSessionRegistry.register(active.runId, active);
      const steerRun = vi.fn();
      vi.mocked(createWorkAdapter).mockReturnValue({ steerRun } as any);
      const provider = (await providersService.getById("codex"))!;
      const reading = vi.spyOn(providersService, "getById").mockImplementationOnce(async () => {
        await insertRunInputArtifact(active.runId, { type: "artifact", kind: "user-prompt", content: "A different task" });
        return provider;
      });
      try {
        await expect(runsService.steerRun({ runId: active.runId, accountId: "default",
          clientUserMessageId: asyncQuestionMessageId(artifactId), message: "Staging",
          asyncQuestionReply: { artifactId, answers: ["Staging"] } })).rejects.toThrow("newer message was sent");
        expect(steerRun).not.toHaveBeenCalled();
        expect((await runsRepo.findRunById(active.runId))?.status).toBe("running");
        expect(runSessionRegistry.get(active.runId)).toBe(active);
      } finally { reading.mockRestore(); runSessionRegistry.unregister(active.runId); }
    });

    it.each(["codex", "claude_code"])("forwards %s active input without model or directory overrides", async (providerId) => {
      if (providerId === "codex") createProvider(db, { id: providerId });
      createRun(db, { id: "steer-run", providerId, accountId: "default", status: "running" });
      runSessionRegistry.register("steer-run", { runId: "steer-run", phase: "active", project: vi.fn(), abort: vi.fn(), finalize: vi.fn(), updateBaseRef: vi.fn() });
      const steerRun = vi.fn().mockResolvedValue({ turnId: "native-turn" });
      vi.mocked(createWorkAdapter).mockReturnValue({ steerRun } as any);
      try {
        await expect(runsService.steerRun({ runId: "steer-run", accountId: "default", clientUserMessageId: "input", message: "change direction" })).resolves.toEqual({ runId: "steer-run", turnId: "native-turn" });
        expect(steerRun).toHaveBeenCalledWith(expect.objectContaining({ runId: "steer-run", message: "change direction", clientUserMessageId: "input" }));
        expect(steerRun.mock.calls[0][0]).not.toHaveProperty("model");
        expect(steerRun.mock.calls[0][0]).not.toHaveProperty("execution");
        expect(await runsRepo.findTurnsByRun("steer-run")).toEqual([]);
      } finally { runSessionRegistry.unregister("steer-run"); }
    });

    it("saves a mentioned chat before the agent receives the message, so ReadChat can open it", async () => {
      createRun(db, { id: "steer-run", providerId: "claude_code", accountId: "default", status: "running" });
      createRun(db, { id: "mentioned", title: "Fix login", status: "succeeded" });
      createRunArtifact(db, { runId: "mentioned", kind: "report", content: "Renewed the token", metadata: JSON.stringify({ source: "assistant.message" }) });
      runSessionRegistry.register("steer-run", { runId: "steer-run", phase: "active", project: vi.fn(), abort: vi.fn(), finalize: vi.fn(), updateBaseRef: vi.fn() });
      const read = vi.fn();
      const steerRun = vi.fn(async (request) => {
        read(await runsService.readMentionedChat("steer-run", { chatId: "mentioned" }));
        return { turnId: "native-turn", request };
      });
      vi.mocked(createWorkAdapter).mockReturnValue({ steerRun } as any);
      try {
        await runsService.steerRun({ runId: "steer-run", accountId: "default", clientUserMessageId: "input", message: "See @chat-mentioned",
          additionalContext: [
            { kind: "note", metadata: { source: "chat_mention", runId: "mentioned", title: "Old title", providerId: "claude_code" } },
            { kind: "note", content: "Another note" },
          ] });
        expect(read).toHaveBeenCalledWith(expect.objectContaining({ messages: [{ role: "agent", text: "Renewed the token" }] }));
        expect(steerRun.mock.calls[0][0].context[0]).toMatchObject({ ref: "Fix login", content: expect.stringContaining("Renewed the token") });
        expect((await runsRepo.findContextByRun("steer-run")).map((row) => row.ref)).toEqual(["Fix login"]);
      } finally { runSessionRegistry.unregister("steer-run"); }
    });

    it("recovers an accepted native message once across concurrent delivery checks", async () => {
      createProvider(db, { id: "codex" });
      createRun(db, { id: "uncertain-run", providerId: "codex", accountId: "default", status: "succeeded" });
      const getInputStatus = vi.fn().mockResolvedValue({ accepted: true, turnId: "native-turn" });
      vi.mocked(createWorkAdapter).mockReturnValue({ getInputStatus } as any);
      const payload = { runId: "uncertain-run", accountId: "default", clientUserMessageId: "input",
        delivery: "steer" as const, input: { message: "accepted guidance", contextSkills: [{ name: "skill" }] } };
      await expect(Promise.all([runsService.getInputStatus(payload), runsService.getInputStatus(payload)])).resolves.toEqual([{ accepted: true }, { accepted: true }]);
      const artifacts = await runsRepo.findArtifactsByRun("uncertain-run");
      expect(artifacts).toHaveLength(1);
      expect(artifacts[0]).toMatchObject({ content: "accepted guidance", metadata: { clientUserMessageId: "input", providerTurnId: "native-turn", delivery: "steer", skills: [{ name: "skill" }] } });
      expect(await runsRepo.findTurnsByRun("uncertain-run")).toEqual([]);
      getInputStatus.mockClear();
      await expect(runsService.getInputStatus(payload)).resolves.toEqual({ accepted: true });
      expect(getInputStatus).not.toHaveBeenCalled();
    });

    it.each(["codex", "claude_code"])("never retargets %s input onto a replacement session during preflight", async (providerId) => {
      if (providerId === "codex") createProvider(db, { id: providerId });
      createRun(db, { id: "replaced-turn", providerId, accountId: "default", status: "running" });
      const active = { phase: "active" as const, runId: "replaced-turn", project: vi.fn(), abort: vi.fn(), finalize: vi.fn(), updateBaseRef: vi.fn() };
      runSessionRegistry.register(active.runId, active);
      const steerRun = vi.fn(); vi.mocked(createWorkAdapter).mockReturnValue({ steerRun } as any);
      const provider = (await providersService.getById(providerId))!;
      const reading = vi.spyOn(providersService, "getById").mockImplementationOnce(async () => {
        runSessionRegistry.unregister(active.runId);
        runSessionRegistry.register(active.runId, { ...active });
        return provider;
      });
      try {
        await expect(runsService.steerRun({ runId: active.runId, accountId: "default", clientUserMessageId: "late", message: "guidance" })).rejects.toThrow("active turn changed");
        expect(steerRun).not.toHaveBeenCalled();
      } finally { reading.mockRestore(); runSessionRegistry.unregister(active.runId); }
    });

    it("retains unconfirmed input without inventing transcript rows", async () => {
      createProvider(db, { id: "codex" });
      createRun(db, { id: "uncertain-run", providerId: "codex", accountId: "default" });
      vi.mocked(createWorkAdapter).mockReturnValue({ getInputStatus: vi.fn().mockResolvedValue({ accepted: false }) } as any);
      await expect(runsService.getInputStatus({ runId: "uncertain-run", accountId: "default", clientUserMessageId: "input", input: { message: "unconfirmed" } })).resolves.toEqual({ accepted: false });
      expect(await runsRepo.findArtifactsByRun("uncertain-run")).toEqual([]);
    });

    it("recovers a provider-reported continuation without labeling it as a steer", async () => {
      createRun(db, { id: "late-claude", providerId: "claude_code", accountId: "default", status: "succeeded" });
      vi.mocked(createWorkAdapter).mockReturnValue({ getInputStatus: vi.fn().mockResolvedValue({ accepted: true,
        turnId: "next-native-turn", delivery: "queue" }) } as any);
      await expect(runsService.getInputStatus({ runId: "late-claude", accountId: "default", clientUserMessageId: "late-input",
        delivery: "steer", input: { message: "late guidance" } })).resolves.toEqual({ accepted: true });
      expect(await runsRepo.findArtifactsByRun("late-claude")).toEqual([
        expect.objectContaining({ content: "late guidance", metadata: expect.objectContaining({ delivery: "queue", providerTurnId: "next-native-turn" }) }),
      ]);
    });
  });

  describe("continueRun", () => {
    function createContinuableRun(overrides: Parameters<typeof createRun>[1]) {
      return createRun(db, { status: "succeeded", ...overrides });
    }

    it("applies a Codex plan as an execution turn while preserving its sandbox settings", async () => {
      createProvider(db, { id: "codex" });
      const workspace = createWorkspace(db);
      const run = createContinuableRun({ providerId: "codex", accountId: "default", mode: "developer", workspaceId: workspace.id,
        configSnapshot: JSON.stringify({ conversationSettings: { model: "gpt-5", config: { planMode: true, sandboxMode: "workspace-write" } } }) });
      const plan = createToolCall(db, { runId: run.id, toolName: "Plan", input: JSON.stringify({ plan: "Review code" }), status: "done" });
      const continueRun = vi.fn(async ({ onInputAccepted }: { onInputAccepted: () => Promise<void> }) => {
        await onInputAccepted();
        return { status: "succeeded" };
      });
      setupContinueAdapter({ continueRun });
      await expect(runsService.decidePlan({ runId: run.id, accountId: "default", toolCallId: plan.id, decision: "apply" })).resolves.toEqual({ status: "applied" });
      expect(continueRun).toHaveBeenCalledWith(expect.objectContaining({
        clientUserMessageId: `plan-decision-${plan.id}`, configSnapshot: expect.objectContaining({ planMode: false, sandboxMode: "workspace-write" }),
      }), expect.any(Function));
      expect((await runsService.getRunById(run.id))?.configSnapshot?.conversationSettings).toMatchObject({ config: { planMode: false, sandboxMode: "workspace-write" } });
      await flushBackground();
    });

    it.each(["question", "plan"] as const)("does not deliver a %s stopped during continuation preparation", async (kind) => {
      createProvider(db, { id: "codex" });
      const run = createContinuableRun({ providerId: "codex", accountId: "default", mode: "chat" });
      let release!: () => void;
      let reached!: () => void;
      const gate = new Promise<void>((resolve) => { release = resolve; });
      const preparing = new Promise<void>((resolve) => { reached = resolve; });
      const adapter = setupContinueAdapter({ canResumeSession: vi.fn(async () => { reached(); await gate; return true; }) });
      const pending = kind === "question"
        ? runsService.answerAsyncQuestions({ runId: run.id, accountId: "default", answers: ["Staging"],
            artifactId: await runsRepo.insertArtifact({ runId: run.id, kind: "report", content: "Environment?",
              metadata: { source: "codex_async_questions", questions: [{ title: "Environment?", options: null }] } }) })
        : runsService.decidePlan({ runId: run.id, accountId: "default", decision: "apply",
            toolCallId: createToolCall(db, { runId: run.id, toolName: "Plan", status: "done" }).id });
      void pending.catch(() => {});
      try {
        await preparing;
        // The idle row has no native work to stop yet; the Stop still retires
        // the admitted decision that is preparing its continuation.
        await expect(runsService.abortRun(run.id)).rejects.toThrow("not running");
        release();
        await expect(pending).rejects.toThrow(/changed|dismissed/);
        expect(adapter.continueRun).not.toHaveBeenCalled();
        expect(runSessionRegistry.get(run.id)).toBeUndefined();
      } finally { release(); await pending.catch(() => {}); await flushBackground(); }
    });

    it("waits for session cleanup even after its run row becomes terminal", async () => {
      const workspace = createWorkspace(db);
      createContinuableRun({ id: "closing-run", workspaceId: workspace.id, accountId: "default", status: "running" });
      const adapter = setupContinueAdapter();
      let release!: () => void;
      let reached!: () => void;
      const cleanupGate = new Promise<void>((resolve) => { release = resolve; });
      const cleanupReached = new Promise<void>((resolve) => { reached = resolve; });
      const session = createRunSession({ runId: "closing-run", accountId: "default", providerId: "claude_code",
        execution: { workspaceId: workspace.id, cwd: workspace.rootPath }, initialPromptContent: "initial",
        onTurnClosed: async () => { reached(); await cleanupGate; } });
      await flushBackground();
      const closing = session.finalize({ status: "succeeded" });
      try {
        await cleanupReached;
        expect((await runsService.getRunById(session.runId))?.status).toBe("succeeded");
        let idle = false;
        const waiting = runSessionRegistry.whenIdle(session.runId).then(() => { idle = true; });
        let alsoClosed = false;
        const alsoClosing = session.finalize({ status: "canceled" }).then(() => { alsoClosed = true; });

        await expect(runsService.continueRun({ runId: session.runId, accountId: "default", message: "next" }))
          .rejects.toThrow("active response");
        expect(adapter.continueRun).not.toHaveBeenCalled();
        expect(idle).toBe(false);
        expect(alsoClosed).toBe(false);

        release();
        await Promise.all([closing, alsoClosing, waiting]);
        await expect(runsService.continueRun({ runId: session.runId, accountId: "default", message: "next" }))
          .resolves.toEqual({ runId: session.runId, resumed: true });
        expect(adapter.continueRun).toHaveBeenCalledOnce();
        await flushBackground();
      } finally {
        release();
        await closing;
      }
    });

    it("rejects a stale async answer before changing an idle run or starting its provider", async () => {
      createProvider(db, { id: "codex" });
      createContinuableRun({ id: "old-question", providerId: "codex", accountId: "default" });
      const artifactId = await runsRepo.insertArtifact({ runId: "old-question", kind: "report", content: "Environment?",
        metadata: { source: "codex_async_questions", questions: [{ title: "Environment?", options: null }] } });
      await insertRunInputArtifact("old-question", { type: "artifact", kind: "user-prompt", content: "New task" });
      const adapter = setupContinueAdapter();
      await expect(runsService.continueRun({ runId: "old-question", accountId: "default", message: "Staging",
        clientUserMessageId: asyncQuestionMessageId(artifactId), asyncQuestionReply: { artifactId, answers: ["Staging"] } }))
        .rejects.toThrow("newer message was sent");
      expect(adapter.continueRun).not.toHaveBeenCalled();
      expect((await runsRepo.findRunById("old-question"))?.status).toBe("succeeded");
      expect(runSessionRegistry.get("old-question")).toBeUndefined();
    });

    it("rejects concurrent continuation without failing the active run", async () => {
      createContinuableRun({ id: "live-run", accountId: "default", status: "running" });
      await expect(runsService.continueRun({ runId: "live-run", accountId: "default", message: "queued" })).rejects.toThrow("active response");
      expect((await runsRepo.findRunById("live-run"))?.status).toBe("running");
    });

    it.each(["codex", "claude_code"])("returns a %s queued continuation only after native input acceptance", async (providerId) => {
      createContinuableRun({ id: "queue-run", accountId: "default", providerId, mode: "work" });
      let accept!: (turnId: string) => Promise<void>;
      let finish!: (result: { status: "succeeded" }) => void;
      const pending = new Promise<{ status: "succeeded" }>((resolve) => { finish = resolve; });
      const adapter = setupContinueAdapter({ continueRun: vi.fn((request) => { accept = request.onInputAccepted; return pending; }) });
      let returned = false;
      const continuation = runsService.continueRun({ runId: "queue-run", accountId: "default", message: "next", clientUserMessageId: "client-id" });
      void continuation.then(() => { returned = true; });
      await vi.waitFor(() => expect(adapter.continueRun).toHaveBeenCalled());
      expect(returned).toBe(false);
      expect(adapter.continueRun.mock.calls[0][0]).toMatchObject({ clientUserMessageId: "client-id" });
      await accept("native-turn");
      await expect(continuation).resolves.toEqual({ runId: "queue-run", resumed: true });
      finish({ status: "succeeded" });
      await flushBackground();
    });

    function setupContinueAdapter(overrides: Record<string, unknown> = {}) {
      const mockAdapter = {
        continueRun: vi.fn().mockResolvedValue({
          status: "succeeded",
          summary: "Continued",
          stopReason: "end_turn",
        }),
        canResumeSession: vi.fn().mockResolvedValue(true),
        generateText: vi.fn().mockResolvedValue("Title"),
        abortRun: vi.fn(),
        deleteSession: vi.fn(),
        ...overrides,
      };
      vi.mocked(createWorkAdapter).mockReturnValue(mockAdapter as any);
      return mockAdapter;
    }

    it.each(["claude_code", "codex"] as const)("stages an idle app edit, then starts %s on the first prompt", async (providerId) => {
      createProvider(db, { id: providerId });
      const space = createSpace(db, { providerId, mode: "developer" });
      const html = Buffer.from("<h1>Break · 5 min</h1>");
      const update = { appId: randomUUID(), baseRevision: createHash("sha256").update(html).digest("hex") };
      let candidateId = 0;
      let unrelatedId = 0;
      const startRun = vi.fn<WorkRunAdapter["startRun"]>(async (request, onEvent) => {
        const cwd = request.execution.cwd;
        await emitUserPromptArtifact(onEvent, request.goal);
        await runsRepo.updateRun(request.runId, { sessionId: "editor-session" });
        writeFileSync(join(cwd, "app.html"), "<h1>Break · 7 min</h1>");
        writeFileSync(join(cwd, "other.html"), "<h1>New app</h1>");
        candidateId = (await runsService.registerApp(request.runId, "Timer", "app.html")).artifactId;
        unrelatedId = (await runsService.registerApp(request.runId, "Other", "other.html")).artifactId;
        return { status: "succeeded" };
      });
      const adapter = setupContinueAdapter({ startRun });
      const { runId } = await runsService.createHtmlAppEdit(providerId, { name: "Timer", html, ...update });
      const cwd = managedRunDir(runId, "work");
      try {
        expect((await runsService.getRunById(runId))).toMatchObject({
          mode: "work", providerId, title: "Edit Timer", spaceId: space.id,
          configSnapshot: { htmlAppEditRunId: runId },
        });
        expect(readFileSync(join(cwd, "app.html"))).toEqual(html);
        const history = await runsService.getHistoryPage({ runId });
        expect(history.artifacts).toMatchObject([{
          kind: "report", content: "What would you like to change in Timer?",
          metadata: { source: "html_app_edit_welcome" },
        }]);
        expect(runsRepo.readHandoffContext(runId).messages).toEqual([]);
        expect(await runsService.getTurnsByRun(runId)).toEqual([]);
        expect(await runsService.canResumeRun(runId)).toBe(true);
        expect(startRun).not.toHaveBeenCalled();

        const message = "Set the short break to 7 minutes.";
        await runsService.continueRun({ runId, accountId: "default", message });
        await vi.waitFor(async () => expect((await runsService.getRunById(runId))?.status).toBe("succeeded"));
        expect(adapter.canResumeSession).not.toHaveBeenCalled();
        expect(startRun).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
          goal: message, execution: { cwd, workspaceId: null }, extraInstructions: expect.stringContaining("call RegisterApp with entry app.html"),
        }), expect.any(Function));
        expect(await runsService.resolveRegisteredApp({ runId, artifactId: candidateId })).toMatchObject({ update });
        expect(await runsService.resolveRegisteredApp({ runId, artifactId: unrelatedId })).not.toHaveProperty("update");

        await runsService.continueRun({ runId, accountId: "default", message: "Show me what changed." });
        expect(adapter.continueRun).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ runId, message: "Show me what changed." }), expect.any(Function));
        await flushBackground();
      } finally {
        removeManagedRunDir(runId, "work");
      }
    });

    it("returns error when run not found", async () => {
      await expect(runsService.continueRun({ runId: "nonexistent", accountId: "default", message: "keep going", })).rejects.toThrow("Run not found");
    });

    it("returns error when run does not belong to account", async () => {
      createAccount(db, { id: "other" });
      createContinuableRun({ id: "r1", accountId: "other" });

      await expect(runsService.continueRun({ runId: "r1", accountId: "default", message: "continue", })).rejects.toThrow("Run does not belong to this account");
    });

    it("returns error when provider not found", async () => {
      createContinuableRun({ id: "r1", accountId: "default" });
      vi.spyOn(
        await import("../providers/providers.repo").then(m => m.providersRepo),
        "findById"
      ).mockResolvedValueOnce(null);

      await expect(runsService.continueRun({ runId: "r1", accountId: "default", message: "continue", })).rejects.toThrow("not found");
    });

    it("returns error when provider is disabled", async () => {
      createProvider(db, { id: "disabled_p", isEnabled: false, displayName: "Disabled" });
      createContinuableRun({ id: "r1", accountId: "default", providerId: "disabled_p" });

      await expect(runsService.continueRun({ runId: "r1", accountId: "default", message: "continue", })).rejects.toThrow("not enabled");
    });

    it("returns error when adapter has no continueRun", async () => {
      createWorkspace(db, { id: "ws1" });
      createContinuableRun({ id: "r1", accountId: "default", workspaceId: "ws1" });
      vi.mocked(createWorkAdapter).mockReturnValue({} as any);

      await expect(runsService.continueRun({ runId: "r1", accountId: "default", message: "continue", })).rejects.toThrow("Provider does not support session resumption");
    });

    it("returns error when canResumeSession returns false", async () => {
      createWorkspace(db, { id: "ws1" });
      createContinuableRun({ id: "r1", accountId: "default", workspaceId: "ws1" });
      setupContinueAdapter({
        canResumeSession: vi.fn().mockResolvedValue(false),
      });

      await expect(runsService.continueRun({ runId: "r1", accountId: "default", message: "continue", })).rejects.toThrow("cannot be resumed");
    });

    it("succeeds on happy path", async () => {
      createWorkspace(db, { id: "ws1" });
      createContinuableRun({ id: "r1", accountId: "default", workspaceId: "ws1" });
      setupContinueAdapter();

      const result = await runsService.continueRun({
        runId: "r1",
        accountId: "default",
        message: "do more",
      });
      expect(result.runId).toBe("r1");
      expect(result.resumed).toBe(true);
      await flushBackground();
    });

    it("calls adapter.continueRun with correct args", async () => {
      createWorkspace(db, { id: "ws1" });
      createContinuableRun({ id: "r1", accountId: "default", workspaceId: "ws1" });
      const mockAdapter = setupContinueAdapter();

      await runsService.continueRun({
        runId: "r1",
        accountId: "default",
        message: "extend work",
      });
      expect(mockAdapter.continueRun).toHaveBeenCalled();
      const callArgs = mockAdapter.continueRun.mock.calls[0][0];
      expect(callArgs.message).toBe("extend work");
      expect(callArgs.runId).toBe("r1");
      await flushBackground();
    });

    it("continues with the latest turn model when the caller omits one", async () => {
      createWorkspace(db, { id: "ws-model" });
      createContinuableRun({
        id: "run-model",
        accountId: "default",
        workspaceId: "ws-model",
        model: "gpt-5.6-sol",
      });
      createRunTurn(db, {
        runId: "run-model",
        turnIndex: 0,
        status: "completed",
        model: "gpt-5.6-sol",
      });
      createRunTurn(db, {
        runId: "run-model",
        turnIndex: 1,
        status: "completed",
        model: "gpt-5.6-terra",
      });
      const mockAdapter = setupContinueAdapter();

      await runsService.continueRun({
        runId: "run-model",
        accountId: "default",
        message: "keep going",
      });

      expect(mockAdapter.continueRun.mock.calls[0][0].model).toBe(
        "gpt-5.6-terra",
      );
      await flushBackground();
    });

    it("lets an explicit continue model override the latest turn model", async () => {
      createContinuableRun({
        id: "run-explicit-model",
        accountId: "default",
        mode: "work",
        model: "gpt-5.6-sol",
      });
      createRunTurn(db, {
        runId: "run-explicit-model",
        turnIndex: 0,
        status: "completed",
        model: "gpt-5.6-terra",
      });
      const mockAdapter = setupContinueAdapter();

      await runsService.continueRun({
        runId: "run-explicit-model",
        accountId: "default",
        message: "switch again",
        model: "gpt-5.6-luna",
      });

      expect(mockAdapter.continueRun.mock.calls[0][0].model).toBe(
        "gpt-5.6-luna",
      );
      await flushBackground();
    });

    it("updates run status to running", async () => {
      createWorkspace(db, { id: "ws1" });
      createContinuableRun({ id: "r1", accountId: "default", workspaceId: "ws1", status: "succeeded" });
      setupContinueAdapter();

      await runsService.continueRun({
        runId: "r1",
        accountId: "default",
        message: "continue",
      });

      // The run should be running now (before background promise resolves)
      // but after background it'll be succeeded again
      await flushBackground();
    });

    it("background .then() updates to succeeded", async () => {
      createWorkspace(db, { id: "ws1" });
      createContinuableRun({ id: "r1", accountId: "default", workspaceId: "ws1" });
      setupContinueAdapter();

      await runsService.continueRun({
        runId: "r1",
        accountId: "default",
        message: "continue",
      });
      await flushBackground();

      const run = await runsRepo.findRunById("r1");
      expect(run!.status).toBe("succeeded");
    });

    it("background .catch() marks run as failed", async () => {
      createWorkspace(db, { id: "ws1" });
      createContinuableRun({ id: "r1", accountId: "default", workspaceId: "ws1" });
      setupContinueAdapter({
        continueRun: vi.fn().mockRejectedValue(new Error("continue crashed")),
      });

      await runsService.continueRun({
        runId: "r1",
        accountId: "default",
        message: "continue",
      });
      await flushBackground();

      const run = await runsRepo.findRunById("r1");
      expect(run!.status).toBe("failed");
      expect(run!.lastError).toBe("continue crashed");
    });

    it("persists additional context when provided", async () => {
      createWorkspace(db, { id: "ws1" });
      createContinuableRun({ id: "r1", accountId: "default", workspaceId: "ws1" });
      setupContinueAdapter();

      await runsService.continueRun({
        runId: "r1",
        accountId: "default",
        message: "continue",
        additionalContext: [
          { kind: "file", ref: "extra.ts", content: "extra content" },
        ],
      });

      const ctx = await runsRepo.findContextByRun("r1");
      expect(ctx.length).toBeGreaterThanOrEqual(1);
      await flushBackground();
    });

    it("works when no workspace attached to run", async () => {
      createContinuableRun({ id: "r1", accountId: "default", mode: "work" });
      setupContinueAdapter();

      await runsService.continueRun({
        runId: "r1",
        accountId: "default",
        message: "continue",
      });
      await flushBackground();
    });

    it("skips canResumeSession check when adapter lacks it", async () => {
      createWorkspace(db, { id: "ws1" });
      createContinuableRun({ id: "r1", accountId: "default", workspaceId: "ws1" });
      setupContinueAdapter({ canResumeSession: undefined });

      await runsService.continueRun({
        runId: "r1",
        accountId: "default",
        message: "continue",
      });
      await flushBackground();
    });

    it("returns error on outer catch", async () => {
      createContinuableRun({ id: "r1", accountId: "default", mode: "work" });
      setupContinueAdapter();
      // Make updateRun throw during the "set running" step
      const originalUpdateRun = runsRepo.updateRun.bind(runsRepo);
      let callCount = 0;
      vi.spyOn(runsRepo, "updateRun").mockImplementation(async (...args) => {
        callCount++;
        if (callCount === 1) {
          throw new Error("update failed");
        }
        return originalUpdateRun(...args);
      });

      await expect(runsService.continueRun({ runId: "r1", accountId: "default", message: "continue", })).rejects.toThrow("update failed");
    });
  });

  // ─────────────────────────────────────────────────────────────
  // forkRun
  // ─────────────────────────────────────────────────────────────
  describe("forkRun", () => {
    function sourceWithReplies() {
      const source = createRun(db, { id: "source", title: "Example", status: "succeeded", sessionId: "thread",
        providerId: "codex", mode: "work", goal: "Question 1" });
      for (const index of [1, 2]) {
        const turn = createRunTurn(db, { runId: source.id, status: "completed", turnIndex: index - 1, model: `model-${index}`,
          metadata: JSON.stringify({ providerTurnId: `turn-${index}` }) });
        const attachmentId = `attachment-${index}`;
        runsRepo.retainAttachment(source.id, `key-${index}`, 0, { id: attachmentId, type: "document",
          name: `${index}.txt`, mimeType: "text/plain", byteSize: 5, storageKey: attachmentId, contentHash: attachmentId });
        createRunArtifact(db, { runId: source.id, kind: "user-prompt" as "report", content: `Question ${index}`,
          metadata: JSON.stringify({ source: "user", turnId: turn.id, clientUserMessageId: `delivery-${index}`, attachments: [{ attachmentId }] }) });
        createRunArtifact(db, { runId: source.id, kind: "report", content: `Reply ${index}`,
          metadata: JSON.stringify({ source: "agent_message", turnId: turn.id, streamId: "old", questions: [{}] }) });
        createRunArtifact(db, { runId: source.id, kind: "prompt_suggestion", content: "Keep going" });
      }
      return { sourceRunId: source.id, accountId: source.accountId };
    }

    it("branches Claude at a saved reply with only the matching history, then branches the inherited reply again", async () => {
      const source = createRun(db, { id: "claude-source", providerId: "claude_code", mode: "work",
        status: "succeeded", sessionId: "session", title: "Example" });
      const request = { sourceRunId: source.id, accountId: source.accountId };
      const replies = [1, 2].map(i => {
        const turn = createRunTurn(db, { runId: source.id, status: "completed", turnIndex: i - 1, model: `model-${i}` });
        const attachmentId = `file-${i}`;
        runsRepo.retainAttachment(source.id, `key-${i}`, 0, { id: attachmentId, type: "document",
          name: `${i}.txt`, mimeType: "text/plain", byteSize: 5, storageKey: attachmentId, contentHash: attachmentId });
        createRunArtifact(db, { runId: source.id, kind: "user-prompt" as "report", content: `Prompt ${i}`,
          metadata: JSON.stringify({ source: "user", turnId: turn.id, attachments: [{ attachmentId }] }) });
        return createRunArtifact(db, { runId: source.id, kind: "report", content: `Reply ${i}`, metadata: JSON.stringify({
          source: "assistant.message", messagePhase: "final_answer", turnId: turn.id,
          providerMessageId: `answer-${i}`, providerMessageUuid: `block-${i}`,
        }) });
      });
      const forkIdleSession = vi.fn().mockResolvedValueOnce({ sessionId: "branch" }).mockResolvedValueOnce({ sessionId: "nested" });
      const adapter = setupForkAdapter({ forkIdleSession });
      const { runId } = await runsService.forkRun({ ...request, lastMessageArtifactId: replies[0].id });
      expect(forkIdleSession.mock.calls[0][0]).toMatchObject({ model: "model-1",
        claudeReply: { sessionId: "session", messageId: "answer-1", text: "Reply 1", uuid: "block-1" } });
      expect(await runsRepo.findTurnsByRun(runId)).toEqual([]);
      const page = runsRepo.findHistoryPage({ runId, profile: "mobile" });
      expect(page.artifacts.map(row => row.content)).toEqual(["Prompt 1", "Reply 1"]);
      expect(page.artifacts[1].metadata).toMatchObject({ forkHistory: true, providerMessageId: "answer-1" });
      expect(page.artifacts[1].metadata).not.toHaveProperty("providerMessageUuid");
      expect(runsRepo.listAttachments(runId).map(item => item.id)).toEqual(["file-1"]);
      await runsService.forkRun({ ...request, sourceRunId: runId, lastMessageArtifactId: page.artifacts[1].id });
      expect(forkIdleSession.mock.calls[1][0].claudeReply).toEqual({
        sessionId: "branch", messageId: "answer-1", text: "Reply 1",
      });
      expect(adapter.forkRun).not.toHaveBeenCalled();
      expect(adapter.generateText).not.toHaveBeenCalled();
      expect((await runsRepo.findRunById(source.id))?.sessionId).toBe("session");
      expect(runsRepo.findHistoryPage({ runId: source.id }).artifacts).toHaveLength(4);
    });

    it("refuses foreign, unfinished and mixed Claude boundaries without creating a full fork", async () => {
      const codex = sourceWithReplies();
      const source = createRun(db, { id: "c", providerId: "claude_code", mode: "work", status: "succeeded", sessionId: "s" });
      const request = { sourceRunId: source.id, accountId: source.accountId };
      const turn = createRunTurn(db, { runId: source.id, status: "completed" });
      const forkIdleSession = vi.fn();
      setupForkAdapter({ forkIdleSession });
      for (const extra of [{ messagePhase: "commentary" }, { isFromSubagent: true }, { streaming: true },
        { turnId: 999999 }, { providerMessageId: null }, { voice: true }]) {
        const row = createRunArtifact(db, { runId: source.id, kind: "report", content: "Ignored", metadata: JSON.stringify({
          source: "assistant.message", providerMessageId: "id", turnId: turn.id, ...extra }) });
        await expect(runsService.forkRun({ ...request, lastMessageArtifactId: row.id })).rejects.toThrow(/completed Claude/);
      }
      const foreign = runsRepo.findHistoryPage({ runId: codex.sourceRunId }).artifacts[1].id;
      for (const payload of [{ ...codex }, { ...request }, { ...request, lastTurnId: "turn-1" }, { ...request, message: "Send" }]) {
        await expect(runsService.forkRun({ ...payload, lastMessageArtifactId: foreign })).rejects.toThrow(/Claude/);
      }
      await expect(runsService.forkRun({ ...request, lastMessageArtifactId: 0 })).rejects.toThrow(/Claude/);
      expect(forkIdleSession).not.toHaveBeenCalled();
    });

    it("opens an independent idle fork through a completed reply and only runs the user's own message", async () => {
      const source = sourceWithReplies();
      const forkIdleSession = vi.fn().mockResolvedValue({ sessionId: "branch-thread" });
      const continueRun = vi.fn().mockResolvedValue({ status: "succeeded", providerTurnId: "next" });
      const adapter = setupForkAdapter({ forkIdleSession, continueRun });
      const { runId } = await runsService.forkRun({ ...source, lastTurnId: "turn-1" });
      expect(forkIdleSession).toHaveBeenCalledWith(expect.objectContaining({ sourceRunId: "source", lastTurnId: "turn-1", model: "model-1" }));
      expect(forkIdleSession.mock.calls[0][0]).not.toHaveProperty("message");
      expect(adapter.forkRun).not.toHaveBeenCalled();
      expect(adapter.generateText).not.toHaveBeenCalled();
      expect(continueRun).not.toHaveBeenCalled();
      expect(runSessionRegistry.get(runId)).toBeUndefined();
      expect(await runsRepo.findRunById(runId)).toMatchObject({ status: "succeeded", sessionId: "branch-thread",
        title: "Fork of Example", goal: null, startedAt: null, endedAt: null, model: "model-1" });
      expect(await runsRepo.findTurnsByRun(runId)).toEqual([]);
      expect(await runsService.canResumeRun(runId)).toBe(true);
      for (const profile of [undefined, "mobile"] as const) {
        const page = runsRepo.findHistoryPage({ runId, profile });
        expect(page.artifacts.map((row) => row.content)).toEqual(["Question 1", "Reply 1"]);
        expect(page.artifacts[0].metadata).not.toHaveProperty("clientUserMessageId");
        expect(page.artifacts[1].metadata).toEqual({ forkHistory: true, forkProviderId: "codex", source: "agent_message", forkTurnId: "turn-1" });
      }
      expect(runsRepo.listAttachments(runId).map((item) => item.id)).toEqual(["attachment-1"]);
      expect(runsRepo.findHistoryPage({ runId: "source", profile: "mobile" }).turns[0].metadata).toMatchObject({ providerTurnId: "turn-1" });
      await runsService.continueRun({ runId, accountId: "default", message: "My own question" });
      await flushBackground();
      expect(continueRun).toHaveBeenCalledTimes(1);
      expect(continueRun.mock.calls[0][0]).toMatchObject({ runId, message: "My own question", hasForkHistory: true });
      expect((await runsRepo.findTurnsByRun(runId)).map((turn) => turn.promptContent)).toEqual(["My own question"]);
      expect((await runsRepo.findRunById(runId))?.goal).toBe("My own question");
      expect(await runsRepo.findRunById("source")).toMatchObject({ sessionId: "thread", status: "succeeded", goal: "Question 1" });
      expect(await runsRepo.findTurnsByRun("source")).toHaveLength(2);
    });

    it.each(["  ", "Continue from where this session left off."])("opens idle on an old client's placeholder (%s)", async (message) => {
      const source = sourceWithReplies();
      const forkIdleSession = vi.fn().mockResolvedValue({ sessionId: "idle-branch" });
      const adapter = setupForkAdapter({ forkIdleSession });
      const result = await runsService.forkRun({ ...source, message });
      expect((await runsRepo.findRunById(result.runId))?.goal).toBeNull();
      expect(forkIdleSession).toHaveBeenCalledOnce();
      expect(adapter.forkRun).not.toHaveBeenCalled();
      expect(adapter.generateText).not.toHaveBeenCalled();
    });

    it("keeps an idle Antigravity fork and its first continuation in the source checkout", async () => {
      const workspace = createWorkspace(db);
      const source = createRun(db, { id: "agy-source", providerId: "antigravity", mode: "developer",
        workspaceId: workspace.id, status: "succeeded", sessionId: "agy-session" });
      const forkIdleSession = vi.fn().mockResolvedValue({ sessionId: "agy-fork" });
      const continueRun = vi.fn().mockResolvedValue({ status: "succeeded" });
      setupForkAdapter({ forkIdleSession, continueRun });
      const execution = { workspaceId: workspace.id, cwd: workspace.rootPath };

      const { runId } = await runsService.forkRun({ sourceRunId: source.id, accountId: source.accountId });
      expect(forkIdleSession).toHaveBeenCalledWith(expect.objectContaining({ execution, sourceRunId: source.id }));
      expect(await runsRepo.findRunById(runId)).toMatchObject({ workspaceId: workspace.id, sessionId: "agy-fork", goal: null });
      expect(continueRun).not.toHaveBeenCalled();

      await runsService.continueRun({ runId, accountId: source.accountId, message: "Try another approach" });
      await flushBackground();
      expect(continueRun).toHaveBeenCalledWith(expect.objectContaining({ runId, execution }), expect.any(Function));
    });

    it("keeps the chats mentioned in the copied messages, and only those, readable in the fork", async () => {
      const source = sourceWithReplies();
      for (const id of ["early", "late"]) {
        createRun(db, { id, title: `Chat ${id}` });
        createRunArtifact(db, { runId: id, kind: "report", content: `Reply in ${id}`, metadata: JSON.stringify({ source: "assistant.message" }) });
      }
      const mentioned = { runId: "early", title: "Chat early", providerId: "claude_code" };
      for (const [content, chatMentions] of [["Question 1", [mentioned]], ["Question 2", [{ ...mentioned, runId: "late" }]]] as const) {
        const prompt = db.select().from(runArtifacts).where(eq(runArtifacts.content, content)).get()!;
        db.update(runArtifacts).set({ metadata: JSON.stringify({ ...JSON.parse(prompt.metadata!), chatMentions }) })
          .where(eq(runArtifacts.id, prompt.id)).run();
      }
      setupForkAdapter({ forkIdleSession: vi.fn().mockResolvedValue({ sessionId: "branch" }) });
      const { runId } = await runsService.forkRun({ ...source, lastTurnId: "turn-1" });
      expect(runsRepo.findHistoryPage({ runId }).artifacts[0].metadata).toMatchObject({ chatMentions: [mentioned] });
      await expect(runsService.readMentionedChat(runId, { chatId: "early" })).resolves.toMatchObject({ messages: [{ text: "Reply in early" }] });
      await expect(runsService.readMentionedChat(runId, { chatId: "late" })).rejects.toThrow("only read chats the user mentioned");
    });

    it("can branch an inherited reply after deleting the original and never copies later attachments", async () => {
      const source = sourceWithReplies();
      const forkIdleSession = vi.fn().mockResolvedValueOnce({ sessionId: "all" }).mockResolvedValueOnce({ sessionId: "partial" });
      setupForkAdapter({ forkIdleSession });
      const all = await runsService.forkRun(source);
      expect(runsRepo.findHistoryPage({ runId: all.runId }).artifacts.map((row) => row.content))
        .toEqual(["Question 1", "Reply 1", "Question 2", "Reply 2"]);
      await runsRepo.deleteRun("source");
      const partial = await runsService.forkRun({ ...source, sourceRunId: all.runId, lastTurnId: "turn-1" });
      expect(runsRepo.findHistoryPage({ runId: partial.runId }).artifacts.map((row) => row.content)).toEqual(["Question 1", "Reply 1"]);
      expect(runsRepo.listAttachments(partial.runId).map((item) => item.id)).toEqual(["attachment-1"]);
    });

    it("requires a settled foreground answer and preserves a recovered prompt without its delivery ID", async () => {
      const source = sourceWithReplies();
      const turn = createRunTurn(db, { runId: source.sourceRunId, status: "completed", turnIndex: 2,
        metadata: JSON.stringify({ providerTurnId: "turn-3" }) });
      createRunArtifact(db, { runId: source.sourceRunId, kind: "user-prompt" as "report", content: "Recovered question",
        metadata: JSON.stringify({ source: "user", providerTurnId: "turn-3", clientUserMessageId: "recovered" }) });
      const report = (content: string, metadata: Record<string, unknown>) => createRunArtifact(db, {
        runId: source.sourceRunId, kind: "report", content,
        metadata: JSON.stringify({ source: "agent_message", turnId: turn.id, ...metadata }),
      });
      report("Progress", { messagePhase: "commentary" });
      report("Child output", { parentToolUseId: "child" });
      report("Partial output", { streaming: true });
      const forkIdleSession = vi.fn().mockResolvedValue({ sessionId: "branch-thread" });
      setupForkAdapter({ forkIdleSession });
      const request = { ...source, lastTurnId: "turn-3" };
      await expect(runsService.forkRun(request)).rejects.toThrow(/completed turn/);
      expect(forkIdleSession).not.toHaveBeenCalled();
      report("Final answer", { messagePhase: "final_answer" });
      const { runId } = await runsService.forkRun(request);
      const page = runsRepo.findHistoryPage({ runId });
      expect(page.artifacts.slice(4).map((row) => row.content)).toEqual(["Recovered question", "Progress", "Final answer"]);
      expect(page.artifacts[4].metadata).toEqual({ source: "user", forkHistory: true, forkProviderId: "codex", forkTurnId: "turn-3" });
    });

    it("never acknowledges or recovers a parent's delivery into a fork", async () => {
      const source = sourceWithReplies();
      const getInputStatus = vi.fn().mockResolvedValueOnce({ accepted: true, turnId: "turn-1" })
        .mockResolvedValueOnce({ accepted: true, turnId: "branch-turn" });
      setupForkAdapter({ getInputStatus, forkIdleSession: vi.fn().mockResolvedValue({ sessionId: "branch-thread" }) });
      const { runId } = await runsService.forkRun({ ...source, lastTurnId: "turn-1" });
      const query = { runId, accountId: source.accountId, clientUserMessageId: "delivery-1", input: { message: "Question 1" } };
      await expect(runsService.getInputStatus(query)).resolves.toEqual({ accepted: false });
      expect(await runsRepo.findArtifactsByRun(runId)).toHaveLength(2);
      const own = { ...query, clientUserMessageId: "new-delivery", input: { message: "A real follow-up" } };
      await expect(runsService.getInputStatus(own)).resolves.toEqual({ accepted: true });
      await expect(runsService.getInputStatus(own)).resolves.toEqual({ accepted: true });
      expect(getInputStatus).toHaveBeenCalledTimes(2);
      expect((await runsRepo.findArtifactsByRun(runId)).map((item) => item.content))
        .toEqual(["Question 1", "Reply 1", "A real follow-up"]);
    });

    it("rejects stale, foreign and active boundaries instead of forking the full session", async () => {
      const source = sourceWithReplies();
      const forkIdleSession = vi.fn();
      setupForkAdapter({ forkIdleSession });
      for (const lastTurnId of ["", " ", "absent", "turn-3"]) {
        await expect(runsService.forkRun({ ...source, lastTurnId })).rejects.toThrow(/completed/);
      }
      await expect(runsService.forkRun({ ...source, lastTurnId: "turn-1", message: "silent?" })).rejects.toThrow();
      await runsRepo.updateRun("source", { status: "running" });
      await expect(runsService.forkRun(source)).rejects.toThrow();
      expect(forkIdleSession).not.toHaveBeenCalled();
      expect(await runsRepo.findAllRuns()).toHaveLength(1);
    });

    it("leaves no failed chat when the native fork fails or returns the source session", async () => {
      const source = sourceWithReplies();
      const forkIdleSession = vi.fn().mockRejectedValueOnce(new Error("Missing turn")).mockResolvedValueOnce({ sessionId: "thread" });
      setupForkAdapter({ forkIdleSession });
      await expect(runsService.forkRun({ ...source, lastTurnId: "turn-1" })).rejects.toThrow("Missing turn");
      await expect(runsService.forkRun(source)).rejects.toThrow("independent");
      expect(await runsRepo.findAllRuns()).toHaveLength(1);
      expect((await runsRepo.findRunById("source"))?.status).toBe("succeeded");
    });

    function setupForkAdapter(overrides: Record<string, unknown> = {}) {
      const mockAdapter = {
        forkRun: vi.fn().mockResolvedValue({
          status: "succeeded",
          summary: "Forked",
          stopReason: "end_turn",
        }),
        canResumeSession: vi.fn().mockResolvedValue(true),
        generateText: vi.fn().mockResolvedValue("Forked Title"),
        abortRun: vi.fn(),
        deleteSession: vi.fn(),
        ...overrides,
      };
      vi.mocked(createWorkAdapter).mockReturnValue(mockAdapter as any);
      return mockAdapter;
    }

    it("returns error when source run not found", async () => {
      await expect(runsService.forkRun({ sourceRunId: "nonexistent", accountId: "default", message: "fork this", })).rejects.toThrow("Source run not found");
    });

    it("returns error when source run does not belong to account", async () => {
      createAccount(db, { id: "other" });
      createRun(db, { id: "r1", accountId: "other" });

      await expect(runsService.forkRun({ sourceRunId: "r1", accountId: "default", message: "fork", })).rejects.toThrow("Source run does not belong to this account");
    });

    it("returns error when provider not found", async () => {
      createRun(db, { id: "r1", accountId: "default" });
      vi.spyOn(
        await import("../providers/providers.repo").then(m => m.providersRepo),
        "findById"
      ).mockResolvedValueOnce(null);

      await expect(runsService.forkRun({ sourceRunId: "r1", accountId: "default", message: "fork", })).rejects.toThrow("not found");
    });

    it("returns error when provider is disabled", async () => {
      createProvider(db, { id: "disabled_p2", isEnabled: false, displayName: "Disabled" });
      createRun(db, { id: "r1", accountId: "default", providerId: "disabled_p2" });

      await expect(runsService.forkRun({ sourceRunId: "r1", accountId: "default", message: "fork", })).rejects.toThrow("not enabled");
    });

    it("returns error when adapter has no forkRun", async () => {
      createRun(db, { id: "r1", accountId: "default" });
      vi.mocked(createWorkAdapter).mockReturnValue({ canResumeSession: vi.fn() } as any);

      await expect(runsService.forkRun({ sourceRunId: "r1", accountId: "default", message: "fork", })).rejects.toThrow("Provider does not support session forking");
    });

    it("returns error when canResumeSession returns false", async () => {
      createRun(db, { id: "r1", accountId: "default" });
      setupForkAdapter({
        canResumeSession: vi.fn().mockResolvedValue(false),
      });

      await expect(runsService.forkRun({ sourceRunId: "r1", accountId: "default", message: "fork", })).rejects.toThrow("cannot be forked");
    });

    it("succeeds on happy path", async () => {
      createWorkspace(db, { id: "ws1" });
      createRun(db, { id: "r1", accountId: "default", workspaceId: "ws1" });
      setupForkAdapter();

      const result = await runsService.forkRun({
        sourceRunId: "r1",
        accountId: "default",
        message: "fork and continue",
      });
      expect(result.runId).toBeTruthy();
      expect(result.sourceRunId).toBe("r1");
      await flushBackground();
    });

    it("creates new run record", async () => {
      createWorkspace(db, { id: "ws1" });
      createRun(db, { id: "r1", accountId: "default", workspaceId: "ws1" });
      setupForkAdapter();

      const result = await runsService.forkRun({
        sourceRunId: "r1",
        accountId: "default",
        message: "fork it",
      });

      const newRun = await runsRepo.findRunById(result.runId);
      expect(newRun).toBeTruthy();
      expect(newRun!.goal).toBe("fork it");
      await flushBackground();
    });

    it("clamps an elevated chat policy before persisting and starting a fork", async () => {
      createRun(db, {
        id: "chat-source",
        accountId: "default",
        providerId: "claude_code",
        mode: "chat",
        status: "succeeded",
        toolPolicySnapshot: JSON.stringify({
          allowedTools: null,
          disallowedTools: [],
        }),
      });
      const adapter = setupForkAdapter();

      const result = await runsService.forkRun({
        sourceRunId: "chat-source",
        accountId: "default",
        message: "fork safely",
      });
      await flushBackground();

      const policy = adapter.forkRun.mock.calls[0][0].toolPolicy;
      expect(policy.allowedTools).not.toContain("Bash");
      expect(policy.disallowedTools).toContain("Bash");
      expect((await runsService.getRunById(result.runId))?.toolPolicySnapshot).toEqual(
        policy,
      );
    });

    it("calls adapter.forkRun", async () => {
      createWorkspace(db, { id: "ws1" });
      createRun(db, { id: "r1", accountId: "default", workspaceId: "ws1" });
      const mockAdapter = setupForkAdapter();

      await runsService.forkRun({
        sourceRunId: "r1",
        accountId: "default",
        message: "fork",
      });
      expect(mockAdapter.forkRun).toHaveBeenCalled();
      const callArgs = mockAdapter.forkRun.mock.calls[0][0];
      expect(callArgs.sourceRunId).toBe("r1");
      expect(callArgs.message).toBe("fork");
      await flushBackground();
    });

    it("forks from the source's latest turn model", async () => {
      createRun(db, {
        id: "source-model",
        accountId: "default",
        mode: "work",
        model: "gpt-5.6-sol",
      });
      createRunTurn(db, {
        runId: "source-model",
        turnIndex: 0,
        status: "completed",
        model: "gpt-5.6-sol",
      });
      createRunTurn(db, {
        runId: "source-model",
        turnIndex: 1,
        status: "completed",
        model: "gpt-5.6-terra",
      });
      const mockAdapter = setupForkAdapter();

      const result = await runsService.forkRun({
        sourceRunId: "source-model",
        accountId: "default",
        message: "branch here",
      });

      expect(mockAdapter.forkRun.mock.calls[0][0].model).toBe(
        "gpt-5.6-terra",
      );
      expect((await runsRepo.findRunById(result.runId))?.model).toBe(
        "gpt-5.6-terra",
      );
      await flushBackground();
    });

    it("background .then() updates forked run to succeeded", async () => {
      createWorkspace(db, { id: "ws1" });
      createRun(db, { id: "r1", accountId: "default", workspaceId: "ws1" });
      setupForkAdapter();

      const result = await runsService.forkRun({
        sourceRunId: "r1",
        accountId: "default",
        message: "fork",
      });
      await flushBackground();
      const run = await runsRepo.findRunById(result.runId);
      expect(run!.status).toBe("succeeded");
    });

    it("background .catch() marks forked run as failed", async () => {
      createWorkspace(db, { id: "ws1" });
      createRun(db, { id: "r1", accountId: "default", workspaceId: "ws1" });
      setupForkAdapter({
        forkRun: vi.fn().mockRejectedValue(new Error("fork crashed")),
      });

      const result = await runsService.forkRun({
        sourceRunId: "r1",
        accountId: "default",
        message: "fork",
      });
      await flushBackground();
      const run = await runsRepo.findRunById(result.runId);
      expect(run!.status).toBe("failed");
      expect(run!.lastError).toBe("fork crashed");
    });

    it("skips canResumeSession check when adapter lacks it", async () => {
      createWorkspace(db, { id: "ws1" });
      createRun(db, { id: "r1", accountId: "default", workspaceId: "ws1" });
      setupForkAdapter({ canResumeSession: undefined });

      await runsService.forkRun({
        sourceRunId: "r1",
        accountId: "default",
        message: "fork",
      });
      await flushBackground();
    });

    it("works when no workspace attached to source run", async () => {
      createRun(db, { id: "r1", accountId: "default", mode: "work" });
      setupForkAdapter();

      await runsService.forkRun({
        sourceRunId: "r1",
        accountId: "default",
        message: "fork",
      });
      await flushBackground();
    });

    it("returns error on outer catch", async () => {
      createRun(db, { id: "r1", accountId: "default", mode: "work" });
      setupForkAdapter();
      vi.spyOn(runsRepo, "insertRun").mockRejectedValueOnce(new Error("insert failed"));

      await expect(runsService.forkRun({ sourceRunId: "r1", accountId: "default", message: "fork", })).rejects.toThrow("insert failed");
    });

    it("fires title generation in background for forked run", async () => {
      createWorkspace(db, { id: "ws1" });
      createRun(db, { id: "r1", accountId: "default", workspaceId: "ws1" });
      const mockAdapter = setupForkAdapter();

      await runsService.forkRun({
        sourceRunId: "r1",
        accountId: "default",
        message: "forked goal",
      });
      await flushBackground();

      expect(mockAdapter.generateText).toHaveBeenCalledWith("User message: forked goal", expect.objectContaining({ signal: expect.any(AbortSignal) }));
    });

    it("background .then() sets canceled status when adapter returns canceled", async () => {
      createWorkspace(db, { id: "ws1" });
      createRun(db, { id: "r1", accountId: "default", workspaceId: "ws1" });
      setupForkAdapter({
        forkRun: vi.fn().mockResolvedValue({
          status: "canceled",
          summary: "Canceled",
        }),
      });

      const result = await runsService.forkRun({
        sourceRunId: "r1",
        accountId: "default",
        message: "fork",
      });
      await flushBackground();
      const run = await runsRepo.findRunById(result.runId);
      expect(run!.status).toBe("canceled");
    });
  });

  // ─────────────────────────────────────────────────────────────
  // deleteRunSession
  // ─────────────────────────────────────────────────────────────
  describe("deleteRunSession", () => {
    it("returns error when run not found", async () => {
      await expect(runsService.deleteRunSession("nonexistent")).rejects.toThrow("Run not found");
    });

    it("returns success when provider not found", async () => {
      createRun(db, { id: "r1" });
      vi.spyOn(
        await import("../providers/providers.repo").then(m => m.providersRepo),
        "findById"
      ).mockResolvedValueOnce(null);

      await runsService.deleteRunSession("r1");
    });

    it("calls adapter.deleteSession when available", async () => {
      createRun(db, { id: "r1" });
      const mockAdapter = {
        deleteSession: vi.fn(),
      };
      vi.mocked(createWorkAdapter).mockReturnValue(mockAdapter as any);

      await runsService.deleteRunSession("r1");
      expect(mockAdapter.deleteSession).toHaveBeenCalledWith("r1");
    });

    it("succeeds when adapter has no deleteSession", async () => {
      createRun(db, { id: "r1" });
      vi.mocked(createWorkAdapter).mockReturnValue({} as any);

      await runsService.deleteRunSession("r1");
    });

    it("returns error on outer catch", async () => {
      vi.spyOn(runsRepo, "findRunById").mockRejectedValueOnce(new Error("db error"));
      await expect(runsService.deleteRunSession("r1")).rejects.toThrow("db error");
    });

    it("returns error when adapter.deleteSession throws", async () => {
      createRun(db, { id: "r1" });
      vi.mocked(createWorkAdapter).mockReturnValue({
        deleteSession: vi.fn().mockRejectedValue(new Error("delete failed")),
      } as any);

      await expect(runsService.deleteRunSession("r1")).rejects.toThrow("delete failed");
    });
  });
});
