import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_RUN_HANDOFF_MESSAGE, RUN_HANDOFF_AGENT_UNAVAILABLE, RUN_HANDOFF_MODEL_UNAVAILABLE,
  RUN_HANDOFF_STALE, runHandoffSourceId, type StartRunHandoffPayload,
} from "@mains/contracts/run-handoff";
import { SUPPORTED_PROVIDER_IDS } from "@mains/contracts/provider-ids";
import { createTestDb } from "../../../test/setup-db";
import { createCollection, createRunTurn, createProvider, createRun, createRunArtifact, createRunContext, createSpace, createToolCall, createWorkspace } from "../../../test/factories";
import { installTestBackendRuntime } from "../../../test/backend-runtime";
import { getLocalBackendId } from "../../db/backend-identity";
import { providers, runSessionHistory, spaces } from "../../db/schema";
import type { DatabaseInstance } from "../../db/types";
import { atlasService } from "../atlas";
import { providersService } from "../providers";
import { statsRepo } from "../stats/stats.repo";
import { resolveDashboardRange } from "../stats/stats.range";
import { runsService } from "./runs.service";
import { runForPairedDevice } from "./runs.device-projection";
import { runsRepo } from "./runs.repo";
import { mobileHandoffTargets } from "./run-handoff";
import { runQueueProjections } from "./run-queue-projection";
import { insertRunInputArtifact } from "./run-input-artifact";
import { runSessionRegistry } from "./run-session-registry";

const adapter = vi.hoisted(() => ({ startRun: vi.fn(), continueRun: vi.fn(), canResumeSession: vi.fn(), detachSession: vi.fn(), forkIdleSession: vi.fn() }));
vi.mock("../../db/client", () => ({ getDb: () => db }));
vi.mock("../providers/adapters", async (load) => ({
  ...await load<typeof import("../providers/adapters")>(),
  createWorkAdapter: () => adapter,
  getWorkAdapter: () => adapter,
}));

let db: DatabaseInstance;
let cleanup: () => void;
let restoreRuntime: () => void;
let temp: string;
let worktree: string;
const workspaceId = "source-worktree";
const sourceRunId = "source-chat";
const requestId = "request-0000000001";

function git(cwd: string, ...args: string[]) {
  return execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

beforeEach(() => {
  ({ db, cleanup } = createTestDb());
  temp = mkdtempSync(join(tmpdir(), "mains-handoff-"));
  restoreRuntime = installTestBackendRuntime({ getPath: () => temp });
  git(temp, "init", "-b", "main");
  git(temp, "-c", "user.name=Mains Test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false",
    "commit", "--allow-empty", "-m", "Initial");
  worktree = join(temp, "feature-tree");
  git(temp, "worktree", "add", "-b", "test/feature", worktree);
  writeFileSync(join(worktree, "edit.ts"), "export const value = 1;\n");
  for (const providerId of SUPPORTED_PROVIDER_IDS) {
    createProvider(db, { id: providerId, displayName: providerId, isEnabled: true });
    createSpace(db, { id: `space-${providerId}`, providerId, name: providerId, mode: "developer" });
  }
  createWorkspace(db, { id: workspaceId, rootPath: worktree, ownerBackendId: getLocalBackendId(db) });
  createRun(db, { id: sourceRunId, workspaceId, providerId: "claude_code", spaceId: "space-claude_code",
    status: "succeeded", mode: "developer", goal: "Implement the export action" });
  vi.spyOn(providersService, "detectInstalled").mockResolvedValue({
    claude: true, codex: true, cursor: true, opencode: true, antigravity: true,
  });
  vi.spyOn(providersService, "getAccountInfo").mockResolvedValue({ account: { type: "apiKey" }, requiresOpenaiAuth: false });
  vi.spyOn(providersService, "getModels").mockImplementation(async (id) => [{
    id: `${id}-model`, displayName: `${id} model`, supportedEffortLevels: ["medium", "high"],
  }]);
  adapter.detachSession.mockReset();
  adapter.continueRun.mockReset().mockResolvedValue({ status: "succeeded" });
  adapter.canResumeSession.mockReset().mockResolvedValue(false);
  adapter.forkIdleSession.mockReset();
  adapter.startRun.mockReset().mockResolvedValue({ status: "succeeded" });
});

afterEach(async () => {
  await runSessionRegistry.whenIdle(`handoff-${requestId}`);
  await runSessionRegistry.whenIdle(sourceRunId);
  vi.restoreAllMocks();
  restoreRuntime();
  cleanup();
  rmSync(temp, { force: true, recursive: true });
});

async function request(): Promise<StartRunHandoffPayload> {
  const preview = await runsService.previewHandoff(sourceRunId);
  return { sourceRunId, targetSpaceId: "space-opencode", revision: preview.revision,
    model: "opencode-model", effort: "high", message: "Finish the export tests", requestId };
}

describe("Code provider handoff", () => {
  it("captures current context on the backend and starts one target run with the selected model and effort", async () => {
    await insertRunInputArtifact(sourceRunId, { type: "artifact", kind: "user-prompt", content: "Preserve CSV output." });
    createRunArtifact(db, { runId: sourceRunId, kind: "report", content: `The action exists. ${"intermediate detail ".repeat(300)} Final remaining check: run the CSV tests.` });
    createRunArtifact(db, { runId: sourceRunId, kind: "report", content: "A private subagent note",
      metadata: JSON.stringify({ isFromSubagent: true }) });
    createToolCall(db, { runId: sourceRunId, status: "error", input: JSON.stringify({ command: "npm test" }),
      output: JSON.stringify({ exitCode: 1, stdout: "Raw log remains in the source" }) });
    createToolCall(db, { runId: sourceRunId, toolName: "CreatePlan", status: "done", input: JSON.stringify({ plan: "Add export tests" }),
      metadata: JSON.stringify({ planStatus: "applied" }) });
    createRunContext(db, { runId: sourceRunId, kind: "file", ref: "src/export.ts" });
    createRunContext(db, { runId: sourceRunId, kind: "selection", ref: "src/export.ts#R5",
      content: "User comment: Preserve stable field ordering.", metadata: JSON.stringify({ source: "review" }) });
    const preview = await runsService.previewHandoff(sourceRunId);
    expect(preview.targets.map((target) => target.providerId).sort()).toEqual(["antigravity", "codex", "cursor", "opencode"]);
    expect(preview).not.toHaveProperty("context");
    expect(preview.branch).toBe("test/feature");
    expect(adapter.startRun).not.toHaveBeenCalled();

    const payload = await request();
    writeFileSync(join(worktree, "added-after-dialog.ts"), "export {};");
    const [started, duplicate] = await Promise.all([
      runsService.startHandoff(payload), runsService.startHandoff(payload),
    ]);
    expect(duplicate).toEqual(started);
    expect(started).toEqual({ runId: `handoff-${requestId}`, workspaceId,
      providerId: "opencode", spaceId: "space-opencode" });
    expect(adapter.startRun).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      execution: expect.objectContaining({ cwd: worktree, workspaceId }),
      goal: "Finish the export tests",
      model: "opencode-model",
      configSnapshot: expect.objectContaining({ effortLevel: "high", thinkingMode: true }),
    }), expect.any(Function));
    const context = adapter.startRun.mock.calls[0][0].context[0].content as string;
    for (const expected of ["Implement the export action", "Preserve CSV output.", "The action exists.", "Final remaining check: run the CSV tests.",
      'Untracked: "edit.ts"', 'Untracked: "added-after-dialog.ts"', "npm test · exit code 1", "Add export tests", "src/export.ts",
      "Preserve stable field ordering."]) {
      expect(context).toContain(expected);
    }
    expect(context.length).toBeLessThanOrEqual(32_000);
    expect(context).not.toMatch(/private subagent note|Raw log remains/);
    const newChat = await runsService.getRunById(started.runId);
    expect(runHandoffSourceId(newChat?.configSnapshot)).toBe(sourceRunId);

    expect(await runsService.startHandoff(payload)).toEqual(started);
    expect(adapter.startRun).toHaveBeenCalledTimes(1);
    await expect(runsService.startHandoff({ ...payload, message: "A different instruction" })).rejects.toThrow(/different handoff/);

    await runSessionRegistry.whenIdle(started.runId);
    const next = await runsService.previewHandoff(started.runId);
    const chained = await runsService.startHandoff({ sourceRunId: started.runId, revision: next.revision,
      targetSpaceId: "space-codex", model: "codex-model", effort: "medium", requestId: "request-0000000002" });
    try {
      const input = adapter.startRun.mock.calls[1][0];
      expect(input.goal).toBe(DEFAULT_RUN_HANDOFF_MESSAGE);
      expect(input.configSnapshot).toMatchObject({ modelReasoningEffort: "medium", thinkingMode: true });
      expect(input.context[0].content).toContain("Original request\nImplement the export action");
      expect(input.context[0].content).toContain("Preserve CSV output.");
      expect(input.context[0].content).not.toContain("Earlier handoff (excerpt)");
    } finally {
      await runSessionRegistry.whenIdle(chained.runId);
    }
  });

  it("rejects a stale preview and an active source without starting a new run", async () => {
    const payload = await request();
    git(worktree, "switch", "-c", "test/changed");
    await expect(runsService.startHandoff(payload)).rejects.toThrow(RUN_HANDOFF_STALE);
    await runsRepo.updateRun(sourceRunId, { status: "running" });
    await expect(runsService.previewHandoff(sourceRunId)).rejects.toThrow();
    expect(adapter.startRun).not.toHaveBeenCalled();
    expect(await runsService.getRunById(`handoff-${requestId}`)).toBeNull();
  });

  it("uses enabled Code-capable providers and starts the target in Code even from a Space saved in Work", async () => {
    db.update(providers).set({ isEnabled: false }).where(eq(providers.id, "cursor")).run();
    db.update(spaces).set({ isArchived: true }).where(eq(spaces.id, "space-antigravity")).run();
    db.update(spaces).set({ mode: "work", model: "target-claude-model" }).where(eq(spaces.id, "space-claude_code")).run();
    const origin = createRun(db, { workspaceId, providerId: "opencode", spaceId: "space-opencode",
      status: "succeeded", mode: "developer", goal: "Continue this task" });
    const preview = await runsService.previewHandoff(origin.id);
    expect(preview.targets.map((target) => target.providerId).sort()).toEqual(["claude_code", "codex"]);
    expect(preview.targets.find((target) => target.providerId === "claude_code")?.model).toBe("target-claude-model");

    const launched = await runsService.startHandoff({
      sourceRunId: origin.id, targetSpaceId: "space-claude_code", revision: preview.revision,
      model: "claude_code-model", effort: "medium", requestId,
    });
    expect(launched).toMatchObject({ workspaceId, providerId: "claude_code", spaceId: "space-claude_code" });
    expect(adapter.startRun).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      mode: "developer", model: "claude_code-model", execution: expect.objectContaining({ cwd: worktree }),
    }), expect.any(Function));
  });

  it("hands a Claude chat to signed-in Codex when its model provider requires OpenAI auth", async () => {
    vi.mocked(providersService.getAccountInfo).mockImplementation(async (id) => id === "codex"
      ? { account: { type: "chatgpt", email: null, planType: "pro" }, requiresOpenaiAuth: true }
      : { account: { type: "apiKey" }, requiresOpenaiAuth: false });

    const preview = await runsService.previewHandoff(sourceRunId);
    expect(preview.targets).toContainEqual(expect.objectContaining({ providerId: "codex", spaceId: "space-codex" }));

    const launched = await runsService.startHandoff({
      sourceRunId, targetSpaceId: "space-codex", revision: preview.revision,
      model: "codex-model", effort: "medium", requestId,
    });
    expect(launched).toMatchObject({ workspaceId, providerId: "codex", spaceId: "space-codex" });
    expect(adapter.startRun).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      mode: "developer", model: "codex-model", execution: expect.objectContaining({ cwd: worktree }),
    }), expect.any(Function));
  });

  it("filters missing and signed-out providers and rechecks credentials and model capabilities before starting", async () => {
    vi.mocked(providersService.detectInstalled).mockResolvedValue({ claude: true, codex: true, cursor: false, opencode: true, antigravity: true });
    const ready = { account: { type: "apiKey" as const }, requiresOpenaiAuth: false };
    vi.mocked(providersService.getAccountInfo).mockImplementation(async (id) => id === "antigravity"
      ? { account: null, requiresOpenaiAuth: false } : ready);
    const preview = await runsService.previewHandoff(sourceRunId);
    expect(preview.targets.map((target) => target.providerId).sort()).toEqual(["codex", "opencode"]);
    expect(providersService.getAccountInfo).not.toHaveBeenCalledWith("cursor");
    const payload = { sourceRunId, targetSpaceId: "space-opencode", revision: preview.revision, model: "opencode-model", effort: "xhigh", requestId };
    await expect(runsService.startHandoff(payload)).rejects.toThrow(RUN_HANDOFF_MODEL_UNAVAILABLE);
    vi.mocked(providersService.getAccountInfo).mockResolvedValue({ account: null, requiresOpenaiAuth: false });
    await expect(runsService.startHandoff({ ...payload, effort: "high" })).rejects.toThrow(RUN_HANDOFF_AGENT_UNAVAILABLE);
    expect(adapter.startRun).not.toHaveBeenCalled();
  });

  it("verifies Cursor API-key and OpenCode free model catalogs", async () => {
    db.update(providers).set({ config: JSON.stringify({ apiKey: "test-key" }) }).where(eq(providers.id, "cursor")).run();
    vi.mocked(providersService.detectInstalled).mockResolvedValue({ claude: true, codex: true, cursor: true, opencode: true });
    vi.mocked(providersService.getAccountInfo).mockImplementation(async (id) => ({
      account: null,
      requiresOpenaiAuth: id === "codex",
      ...(id === "opencode" ? { cli: { version: "1.0.0", channel: null, outdated: false } } : {}),
    }));
    const preview = await runsService.previewHandoff(sourceRunId);
    expect(preview.targets.map((target) => target.providerId).sort()).toEqual(["cursor", "opencode"]);
    vi.mocked(providersService.getModels).mockResolvedValue([]);
    const unavailable = await runsService.previewHandoff(sourceRunId);
    expect(unavailable.targets).toEqual([]);
  });
});

describe("in-place handoff", () => {
  const change = { runId: sourceRunId, sourceProviderId: "claude_code", targetSpaceId: "space-codex" };

  function priorSessions() {
    return db.select().from(runSessionHistory).orderBy(runSessionHistory.id).all();
  }

  it("keeps distinct sessions when revisiting a provider and skips switches without a session", async () => {
    const back = { runId: sourceRunId, sourceProviderId: "codex", targetSpaceId: "space-claude_code" };
    await runsRepo.updateRun(sourceRunId, { sessionId: "first" });
    await runsService.handoffInPlace(change);
    await runsService.handoffInPlace(back);
    await runsRepo.updateRun(sourceRunId, { sessionId: "second" });
    await runsService.handoffInPlace(change);
    await runsRepo.updateRun(sourceRunId, { sessionId: "first" });
    expect(await runsService.handoffInPlace(back)).toMatchObject({ providerId: "claude_code", sessionId: null });
    // Re-encountering the same provider and session should not duplicate its record.
    await runsRepo.updateRun(sourceRunId, { sessionId: "second" });
    await runsService.handoffInPlace(change);
    expect(priorSessions()).toMatchObject([
      { runId: sourceRunId, providerId: "claude_code", sessionId: "first", handedOffAt: expect.any(Date) },
      { runId: sourceRunId, providerId: "claude_code", sessionId: "second" },
      { runId: sourceRunId, providerId: "codex", sessionId: "first" },
    ]);
    await runsRepo.deleteRun(sourceRunId);
    expect(priorSessions()).toEqual([]);
  });

  it("rolls back the provider change if the outgoing session cannot be saved", async () => {
    await runsRepo.updateRun(sourceRunId, { sessionId: "original" });
    db.run(sql`CREATE TRIGGER reject_history BEFORE INSERT ON run_session_history
      BEGIN SELECT RAISE(ABORT, 'history write failed'); END`);
    await expect(runsService.handoffInPlace(change)).rejects.toThrow();
    expect(await runsRepo.findRunById(sourceRunId)).toMatchObject({ providerId: "claude_code", sessionId: "original" });
    expect(priorSessions()).toEqual([]);
    expect(adapter.detachSession).not.toHaveBeenCalled();
  });

  it("does not detach or record a stale session if it changed during provider checks", async () => {
    await runsRepo.updateRun(sourceRunId, { sessionId: "original" });
    vi.mocked(providersService.getModels).mockImplementationOnce(async () => {
      await runsRepo.updateRun(sourceRunId, { sessionId: "replacement" });
      return [{ id: "codex-model", displayName: "codex" }];
    });
    await expect(runsService.handoffInPlace(change)).rejects.toThrow(RUN_HANDOFF_STALE);
    expect(await runsRepo.findRunById(sourceRunId)).toMatchObject({ providerId: "claude_code", sessionId: "replacement" });
    expect(priorSessions()).toEqual([]);
    expect(adapter.detachSession).not.toHaveBeenCalled();
  });

  it("keeps the forked Claude prompts and first Codex turn attributed after a handoff", async () => {
    await runsRepo.updateRun(sourceRunId, { sessionId: "claude-original" });
    const turn = createRunTurn(db, { runId: sourceRunId, turnIndex: 0, status: "completed" });
    await insertRunInputArtifact(sourceRunId, { type: "artifact", kind: "user-prompt", content: "Review the export",
      metadata: { turnId: turn.id } });
    const reply = createRunArtifact(db, { runId: sourceRunId, kind: "report", content: "The export is ready",
      metadata: JSON.stringify({ turnId: turn.id, source: "assistant.message", providerMessageId: "claude-reply" }) });
    adapter.canResumeSession.mockResolvedValue(true);
    adapter.forkIdleSession.mockResolvedValue({ sessionId: "claude-fork" });
    const { runId } = await runsService.forkRun({ sourceRunId, accountId: "default", lastMessageArtifactId: reply.id });

    await runsService.handoffInPlace({ ...change, runId });
    expect(priorSessions()).toMatchObject([{ runId, providerId: "claude_code", sessionId: "claude-fork" }]);
    const inherited = await runsService.getHistoryPage({ runId });
    expect(inherited.turns).toEqual([]);
    expect(inherited.artifacts.map(row => row.metadata?.forkProviderId)).toEqual(["claude_code", "claude_code"]);

    await runsService.continueRun({ runId, accountId: "default", message: "Check the tests" });
    await runSessionRegistry.whenIdle(runId);
    const page = await runsService.getHistoryPage({ runId });
    expect(page.turns.map(row => row.metadata?.forkPredecessorProviderId)).toEqual(["claude_code"]);
    expect((await runsRepo.findRunById(sourceRunId))?.providerId).toBe("claude_code");
  });

  it("recovers the Claude source of a legacy fork even when the first Codex prompt is paged separately", async () => {
    const { id: runId } = createRun(db, { providerId: "codex", spaceId: "space-codex", status: "succeeded", sessionId: "codex-fork" });
    const old = { runId, createdAt: new Date(1000) };
    createRunArtifact(db, { ...old, kind: "user-prompt" as "report", content: "Old prompt",
      metadata: JSON.stringify({ forkHistory: true }) });
    createRunArtifact(db, { ...old, kind: "report", content: "Old reply",
      metadata: JSON.stringify({ forkHistory: true, source: "assistant.message" }) });
    const turn = createRunTurn(db, { runId, turnIndex: 0, status: "completed", startedAt: new Date(2000) });
    const current = createRunArtifact(db, { runId, kind: "user-prompt" as "report", content: "First Codex prompt",
      createdAt: new Date(2000), metadata: JSON.stringify({ turnId: turn.id }) });

    const full = runsRepo.findHistoryPage({ runId });
    expect(full.artifacts.map(row => row.metadata?.forkProviderId)).toEqual(["claude_code", "claude_code", undefined]);
    const page = runsRepo.findHistoryPage({ runId, direction: "refresh",
      cursor: { timestamp: 2000, source: "artifact", id: current.id } });
    expect(page.artifacts.map(row => row.content)).toEqual(["First Codex prompt"]);
    expect(page.turns[0]?.metadata).toMatchObject({ forkPredecessorProviderId: "claude_code" });
  });

  it("offers only ready, mode-compatible phone targets without exposing worktree details", async () => {
    const options = await mobileHandoffTargets(sourceRunId, "antigravity");
    expect(options).toEqual({ runId: sourceRunId, sourceProviderId: "claude_code", sourceSpaceId: "space-claude_code",
      targets: expect.arrayContaining([{ providerId: "codex", spaceId: "space-codex" }]) });
    expect(options.targets.map(target => target.providerId)).not.toContain("antigravity");
    expect(options.targets.map(target => target.providerId)).not.toContain("claude_code");
    expect(JSON.stringify(options)).not.toContain(worktree);
    const chat = createRun(db, { mode: "chat", providerId: "codex", spaceId: "space-codex", status: "succeeded" });
    expect((await mobileHandoffTargets(chat.id)).targets).toEqual([{ providerId: "claude_code", spaceId: "space-claude_code" }]);
    const updated = await runsService.handoffInPlace({ runId: chat.id, sourceProviderId: "codex", sourceSpaceId: "space-codex",
      targetProviderId: "claude_code", targetSpaceId: "space-claude_code" }, undefined, true);
    expect(updated).toMatchObject({ id: chat.id, mode: "chat", providerId: "claude_code", sessionId: null });
    expect(adapter.startRun).not.toHaveBeenCalled();
  });

  it("binds the phone's consent to its chosen provider and checks the desktop queue at commit", async () => {
    const input = { ...change, targetProviderId: "codex", sourceSpaceId: "space-claude_code" };
    const switchProvider = (patch: Record<string, unknown>) => runsService.handoffInPlace({ ...input, ...patch }, undefined, true);
    await expect(switchProvider({ sourceSpaceId: null })).rejects.toThrow(RUN_HANDOFF_STALE);
    await expect(switchProvider({ targetProviderId: "cursor" })).rejects.toThrow(RUN_HANDOFF_STALE);
    await expect(switchProvider({ selection: {} })).rejects.toThrow("Invalid phone");
    await expect(switchProvider({ targetProviderId: undefined })).rejects.toThrow("Invalid phone");
    try {
      runQueueProjections.publish({ runId: sourceRunId, producerId: "desktop", revision: 1,
        messages: [{ id: "a", text: "Later", status: "queued", attachmentNames: [] }] });
      await expect(switchProvider({})).rejects.toThrow("queued messages");
      expect((await runsService.getRunById(sourceRunId))?.providerId).toBe("claude_code");
    } finally { runQueueProjections.clear(); }
    const switched = await switchProvider({});
    expect(switched).toMatchObject({ id: sourceRunId, mode: "developer", workspaceId, providerId: "codex" });
    expect(adapter.startRun).not.toHaveBeenCalled();
  });

  it("validates an explicit model and effort before leaving the disabled provider", async () => {
    db.update(spaces).set({ isArchived: true }).where(eq(spaces.id, "space-claude_code")).run();
    vi.mocked(providersService.getModels).mockResolvedValue([
      { id: "default", displayName: "Default", isDefault: true },
      { id: "chosen", displayName: "Chosen", supportedEffortLevels: ["medium", "high"], serviceTiers: [{ id: "fast", name: "Fast" }] },
    ]);
    const config = { sandboxMode: "read-only", permissionProfile: "", serviceTier: "fast", goalMode: true };
    const selection = { model: "chosen", effort: "high", thinkingMode: true, config };
    for (const stale of [{ model: "removed" }, { effort: "low" }, { effort: "ultracode" }]) {
      await expect(runsService.handoffInPlace({ ...change, selection: { ...selection, ...stale } }))
        .rejects.toThrow(RUN_HANDOFF_MODEL_UNAVAILABLE);
    }
    await expect(runsService.handoffInPlace({ ...change, selection: { ...selection, config: { sandboxMode: "agent" } } }))
      .rejects.toThrow("Unknown permission mode");
    expect(adapter.detachSession).not.toHaveBeenCalled();
    expect((await runsRepo.findRunById(sourceRunId))?.providerId).toBe("claude_code");
    const result = await runsService.handoffInPlace({ ...change, selection });
    expect(result.configSnapshot?.conversationSettings).toMatchObject({
      model: "chosen", config: { ...config, modelReasoningEffort: "high", thinkingMode: true },
    });
    await runsService.continueRun({ runId: sourceRunId, accountId: "default", message: "Use this model" });
    await runSessionRegistry.whenIdle(sourceRunId);
    expect(adapter.startRun.mock.calls[0][0]).toMatchObject({ runId: sourceRunId, model: "chosen", configSnapshot: config });
  });

  it("keeps Chat permissions and mode restrictions on a staged provider switch", async () => {
    const { id: runId } = createRun(db, { mode: "chat", providerId: "claude_code", spaceId: "space-claude_code",
      status: "succeeded", sessionId: "native" });
    const updated = await runsService.handoffInPlace({ ...change, runId, selection: {
      model: "codex-model", effort: "medium", thinkingMode: true,
      config: { permissionProfile: "other", sandboxMode: "workspace-write", goalMode: true, planMode: true },
    } });
    const expected = { permissionProfile: "", sandboxMode: "read-only", goalMode: false, planMode: false };
    expect(updated.configSnapshot).toMatchObject({ ...expected, conversationSettings: { config: expected } });
  });

  it("can leave a disabled provider but cannot hand back to it", async () => {
    db.update(spaces).set({ isArchived: true }).where(eq(spaces.id, "space-claude_code")).run();
    db.update(providers).set({ isEnabled: false }).where(eq(providers.id, "claude_code")).run();
    await expect(runsService.handoffInPlace(change)).resolves.toMatchObject({
      id: sourceRunId, providerId: "codex", spaceId: "space-codex", configSnapshot: { handoffPending: true },
    });
    expect(adapter.startRun).not.toHaveBeenCalled();
    await runsService.continueRun({ runId: sourceRunId, accountId: "default", message: "Continue here" });
    await runSessionRegistry.whenIdle(sourceRunId);
    expect(adapter.startRun.mock.calls[0][0]).toMatchObject({ runId: sourceRunId, goal: "Continue here", model: "codex-model" });
    await expect(runsService.handoffInPlace({ runId: sourceRunId, sourceProviderId: "codex", targetSpaceId: "space-claude_code" }))
      .rejects.toThrow(RUN_HANDOFF_AGENT_UNAVAILABLE);
  });

  it("rejects stale phone commands before starting or configuring the new provider", async () => {
    const expectedTarget = { providerId: change.sourceProviderId, spaceId: "space-claude_code" };
    const input = { runId: sourceRunId, accountId: "default", clientUserMessageId: "phone-queue", message: "Queued" };
    const switched = await runsService.handoffInPlace(change);
    expect(runForPairedDevice(switched).forkUnavailable).toBe(true);
    await expect(runsService.continueRun({ ...input, expectedTarget })).rejects.toThrow("provider or Space changed");
    await expect(runsService.continueRun({ ...input, expectedTarget: { providerId: "codex", spaceId: null } }))
      .rejects.toThrow("provider or Space changed");
    await expect(runsService.continueRun(input, undefined, "interactive", true)).rejects.toThrow("changed providers");
    await expect(runsService.getInputStatus({ ...input, input: { message: input.message, expectedTarget } }))
      .rejects.toThrow("provider or Space changed");
    await expect(runsService.steerRun({ ...input, expectedTarget })).rejects.toThrow("provider or Space changed");
    await expect(runsService.forkRun({ sourceRunId, accountId: "default", expectedTarget })).rejects.toThrow("provider or Space changed");
    await expect(runsService.updateConversationSettings(sourceRunId, { model: "old", config: {} }, expectedTarget))
      .rejects.toThrow("provider or Space changed");
    expect(adapter.startRun).not.toHaveBeenCalled();
    expect((await runsService.getRunById(sourceRunId))?.status).toBe("succeeded");
    await runsService.continueRun({ ...input, expectedTarget: { providerId: "codex", spaceId: change.targetSpaceId } });
    await runSessionRegistry.whenIdle(sourceRunId);
    expect(adapter.startRun).toHaveBeenCalledTimes(1);
  });

  it("preserves the original provider in phone history even after switching back", async () => {
    const { id: runId } = createRun(db, { mode: "work", providerId: "codex", spaceId: "space-codex", status: "succeeded", sessionId: "native" });
    const turn = createRunTurn(db, { runId, turnIndex: 0, status: "completed", metadata: JSON.stringify({ providerTurnId: "old" }) });
    createRunArtifact(db, { runId, kind: "report", content: "Answer", metadata: JSON.stringify({ turnId: turn.id, source: "agent_message" }) });
    await runsService.handoffInPlace({ runId, sourceProviderId: "codex", targetSpaceId: "space-claude_code" });
    await runsService.handoffInPlace({ runId, sourceProviderId: "claude_code", targetSpaceId: "space-codex" });
    const page = await runsService.getHistoryPage({ runId, profile: "mobile", conversationWindow: true });
    expect(page.turns[0].metadata).toEqual({ providerTurnId: "old", priorSession: true, handoffProviderId: "codex" });
    await runsService.handoffInPlace({ runId, sourceProviderId: "codex", targetSpaceId: "space-claude_code" });
    const hidden = await runsService.getHistoryPage({ runId, profile: "mobile", conversationWindow: true }, "codex");
    expect(hidden.turns[0].metadata).toEqual({ providerTurnId: "old", priorSession: true });
  });

  it("keeps mobile handoff boundaries and steer ownership for large prompts", async () => {
    const runId = sourceRunId;
    const before = createRunTurn(db, { runId, turnIndex: 0, model: "claude-opus-5-5", status: "completed" });
    await insertRunInputArtifact(runId, { type: "artifact", kind: "user-prompt", content: "First", metadata: { turnId: before.id } });
    await runsService.handoffInPlace(change);
    const after = createRunTurn(db, { runId, turnIndex: 1, model: "gpt-6.1-terra", status: "completed" });
    await insertRunInputArtifact(runId, { type: "artifact", kind: "user-prompt", content: "Next", metadata: { turnId: after.id } });
    await insertRunInputArtifact(runId, { type: "artifact", kind: "user-prompt", content: "Steer", metadata: {
      turnId: after.id, delivery: "steer", extra: "x".repeat(20_000),
    } });
    const page = await runsService.getHistoryPage({ runId, profile: "mobile", conversationWindow: true });
    expect(page.turns).toMatchObject([
      { id: before.id, model: "claude-opus-5-5", metadata: { priorSession: true, handoffProviderId: "claude_code" } },
      { id: after.id, model: "gpt-6.1-terra" },
    ]);
    const steer = page.artifacts.find((row) => row.content === "Steer");
    expect(steer?.metadata).toMatchObject({ turnId: after.id, delivery: "steer" });
    expect(steer?.metadata).not.toHaveProperty("extra");
  });

  it("distinguishes unsupported providers from deleted chats on older phones", async () => {
    const run = await runsService.handoffInPlace({ ...change, targetSpaceId: "space-antigravity" });
    expect(runForPairedDevice(run).forkUnavailable).toBe(true);
    await expect(runsService.getRunById(sourceRunId, "antigravity")).rejects.toThrow("Update Mains");
    expect(await runsService.getRunById("deleted", "antigravity")).toBeNull();
    await runsService.setRunPinned({ accountId: "default", runId: sourceRunId, pinned: true }, true);
    expect(await runsService.listPinnedChats(true, "antigravity")).toEqual([]);
  });

  it("keeps the chat idle and starts only the next message with bounded context, then resumes normally", async () => {
    await runsRepo.updateRun(sourceRunId, { title: "My export", sessionId: "old-claude",
      configSnapshot: { permissionMode: "bypassPermissions", outputStyle: "old", additionalDirectories: [worktree] } });
    createRunTurn(db, { runId: sourceRunId, turnIndex: 0, model: "claude-model", status: "completed" });
    createToolCall(db, { runId: sourceRunId, toolName: "Read" });
    createRunArtifact(db, { runId: sourceRunId, kind: "report", content: "Export is ready." });
    createRunArtifact(db, { runId: sourceRunId, kind: "report", content: "Private worker output",
      metadata: JSON.stringify({ isFromSubagent: true }) });
    const result = await runsService.handoffInPlace(change);
    expect(result).toMatchObject({ id: sourceRunId, title: "My export", workspaceId, mode: "developer", previousProviderIds: ["claude_code"],
      sessionId: null, status: "succeeded", spaceId: "space-codex", providerId: "codex", model: "codex-model",
      configSnapshot: { handoffPending: true, additionalDirectories: [realpathSync(worktree)],
        conversationSettings: { model: "codex-model", config: { modelReasoningEffort: "medium" } } } });
    expect(result.configSnapshot).not.toHaveProperty("permissionMode");
    expect(result.configSnapshot).not.toHaveProperty("outputStyle");
    expect(adapter.detachSession).toHaveBeenCalledExactlyOnceWith(sourceRunId);
    expect(adapter.startRun).not.toHaveBeenCalled();
    expect(await runsService.canResumeRun(sourceRunId)).toBe(true);
    expect(await runsRepo.findTurnsByRun(sourceRunId)).toHaveLength(1);
    await expect(runsService.handoffInPlace(change)).rejects.toThrow(RUN_HANDOFF_STALE);

    adapter.startRun.mockImplementationOnce(async () => {
      await runsRepo.updateRun(sourceRunId, { sessionId: "new-codex" });
      return { status: "succeeded" };
    });
    await runsService.continueRun({ runId: sourceRunId, accountId: "default", message: "Check the export." });
    await runSessionRegistry.whenIdle(sourceRunId);
    expect(adapter.startRun).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      runId: sourceRunId, goal: "Check the export.", model: "codex-model", execution: { cwd: worktree, workspaceId },
    }), expect.any(Function));
    const note = adapter.startRun.mock.calls[0][0].context[0].content;
    expect(note).toContain("Export is ready.");
    expect(note).toContain("edit.ts");
    expect(note).not.toContain("Private worker output");
    expect((await runsRepo.findRunById(sourceRunId))?.configSnapshot).not.toHaveProperty("handoffPending");
    await runsRepo.updateRun(sourceRunId, { title: "New native title" }, { automaticTitle: "native" });
    expect((await runsRepo.findRunById(sourceRunId))?.title).toBe("My export");
    expect((await runsService.updateRun(sourceRunId, { title: "Renamed" })).title).toBe("Renamed");
    expect((await runsRepo.findTurnsByRun(sourceRunId)).map((turn) => turn.turnIndex)).toEqual([0, 1]);
    adapter.canResumeSession.mockResolvedValue(true);
    await runsService.continueRun({ runId: sourceRunId, accountId: "default", message: "Thanks" });
    await runSessionRegistry.whenIdle(sourceRunId);
    expect(adapter.continueRun).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      runId: sourceRunId, message: "Thanks", context: undefined,
    }), expect.any(Function));
    expect((await runsService.handoffInPlace({ runId: sourceRunId, sourceProviderId: "codex",
      targetSpaceId: "space-claude_code" }))).toMatchObject({ id: sourceRunId, sessionId: null, model: "claude_code-model", previousProviderIds: ["codex"] });
    expect(priorSessions()).toMatchObject([
      { runId: sourceRunId, providerId: "claude_code", sessionId: "old-claude" },
      { runId: sourceRunId, providerId: "codex", sessionId: "new-codex" },
    ]);
    expect((await runsRepo.findTurnsByRun(sourceRunId)).map(turn => turn.metadata?.handoffProviderId))
      .toEqual(["claude_code", "codex", "codex"]);
    const claude = resolveDashboardRange("claude_code");
    const codex = resolveDashboardRange("codex");
    expect((await statsRepo.listActivityRows(claude)).map((row) => row.model)).toEqual(["claude-model"]);
    expect(await statsRepo.listActivityRows(codex)).toHaveLength(2);
    expect(await statsRepo.listToolRows(claude)).toHaveLength(1);
    expect(await statsRepo.listToolRows(codex)).toHaveLength(0);
  });

  it.each(["work", "chat"] as const)("preserves %s mode and collection without a worktree", async (mode) => {
    const { id: collectionId } = createCollection(db);
    const { id: runId } = createRun(db, { mode, collectionId, sessionId: "native", status: "succeeded",
      spaceId: "space-claude_code", goal: "Draft the report" });
    await expect(runsService.handoffInPlace({ ...change, runId, targetSpaceId: "space-cursor" }))
      .rejects.toThrow(RUN_HANDOFF_AGENT_UNAVAILABLE);
    const updated = await runsService.handoffInPlace({ ...change, runId });
    expect(updated).toMatchObject({ id: runId, mode, workspaceId: null, collectionId, providerId: "codex", sessionId: null });
    if (mode === "chat") expect(updated.configSnapshot).toMatchObject({ sandboxMode: "read-only", goalMode: false });
    await runsService.continueRun({ runId, accountId: "default", message: "Shorten it" });
    await runSessionRegistry.whenIdle(runId);
    const request = adapter.startRun.mock.calls[0][0];
    expect(request).toMatchObject({ runId, goal: "Shorten it", mode, execution: { workspaceId: null } });
    expect(request.context[0].content).toContain("Draft the report");
    expect(request.context[0].content).not.toContain("Current worktree");
  });

  it("keeps the same Atlas Page chat and passes its context on the next message", async () => {
    const page = await atlasService.createPage({ accountId: "default", title: "Outline", markdown: "Original draft" });
    const atlasPageId = page.item.id;
    const { id: runId } = createRun(db, { mode: "work", providerId: "claude_code", spaceId: "space-claude_code",
      goal: "Draft the report", status: "succeeded", sessionId: "native", configSnapshot: JSON.stringify({ atlasPageId }) });
    const updated = await runsService.handoffInPlace({ ...change, runId });
    expect(updated).toMatchObject({ id: runId, mode: "work", providerId: "codex", spaceId: "space-codex",
      configSnapshot: { atlasPageId, handoffPending: true } });
    expect(adapter.startRun).not.toHaveBeenCalled();
    expect(adapter.continueRun).not.toHaveBeenCalled();

    await runsService.continueRun({ runId, accountId: "default", message: "Shorten it", atlasPageId });
    await runSessionRegistry.whenIdle(runId);
    const request = adapter.startRun.mock.calls[0][0];
    expect(request).toMatchObject({ runId, goal: "Shorten it", configSnapshot: { atlasPageId } });
    expect(request.context[0].content).toContain("Draft the report");
    expect(request.extraInstructions).toContain("pageId: " + atlasPageId);
    const chats = await runsService.listRecentRuns({ accountId: "default", mode: "work", atlasPageId });
    expect(chats.map((chat) => chat.id)).toEqual([runId]);
  });

  it("refuses active or unavailable targets and preserves the old session on failure", async () => {
    await runsRepo.updateRun(sourceRunId, { status: "running", sessionId: "old" });
    await expect(runsService.handoffInPlace(change)).rejects.toThrow();
    await runsRepo.updateRun(sourceRunId, { status: "succeeded" });
    vi.mocked(providersService.getModels).mockResolvedValue([]);
    await expect(runsService.handoffInPlace(change)).rejects.toThrow(RUN_HANDOFF_MODEL_UNAVAILABLE);
    expect(await runsRepo.findRunById(sourceRunId)).toMatchObject({ providerId: "claude_code", sessionId: "old" });
    expect(priorSessions()).toEqual([]);
    expect(adapter.detachSession).not.toHaveBeenCalled();
  });
});
