import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_RUN_HANDOFF_MESSAGE, RUN_HANDOFF_AGENT_UNAVAILABLE, RUN_HANDOFF_MODEL_UNAVAILABLE,
  RUN_HANDOFF_STALE, runHandoffSourceId, type StartRunHandoffPayload,
} from "@mains/contracts/run-handoff";
import { SUPPORTED_PROVIDER_IDS } from "@mains/contracts/provider-ids";
import { createTestDb } from "../../../test/setup-db";
import { createProvider, createRun, createRunArtifact, createRunContext, createSpace, createToolCall, createWorkspace } from "../../../test/factories";
import { installTestBackendRuntime } from "../../../test/backend-runtime";
import { getLocalBackendId } from "../../db/backend-identity";
import { providers, spaces } from "../../db/schema";
import type { DatabaseInstance } from "../../db/types";
import { providersService } from "../providers";
import { runsService } from "./runs.service";
import { runsRepo } from "./runs.repo";
import { insertRunInputArtifact } from "./run-input-artifact";
import { runSessionRegistry } from "./run-session-registry";

const adapter = vi.hoisted(() => ({ startRun: vi.fn() }));
vi.mock("../../db/client", () => ({ getDb: () => db }));
vi.mock("../providers/adapters", async (load) => ({
  ...await load<typeof import("../providers/adapters")>(),
  createWorkAdapter: () => adapter,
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
    claude: true, copilot: true, codex: true, cursor: true, opencode: true,
  });
  vi.spyOn(providersService, "getAccountInfo").mockResolvedValue({ account: { type: "apiKey" }, requiresOpenaiAuth: false });
  vi.spyOn(providersService, "getModels").mockImplementation(async (id) => [{
    id: `${id}-model`, displayName: `${id} model`, supportedEffortLevels: ["medium", "high"],
  }]);
  adapter.startRun.mockReset().mockResolvedValue({ status: "succeeded" });
});

afterEach(async () => {
  await runSessionRegistry.whenIdle(`handoff-${requestId}`);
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
    expect(preview.targets.map((target) => target.providerId).sort()).toEqual(["codex", "copilot_cli", "cursor", "opencode"]);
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
    db.update(spaces).set({ isArchived: true }).where(eq(spaces.id, "space-copilot_cli")).run();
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
    vi.mocked(providersService.detectInstalled).mockResolvedValue({ claude: true, copilot: true, codex: true, cursor: false, opencode: true });
    const ready = { account: { type: "apiKey" as const }, requiresOpenaiAuth: false };
    vi.mocked(providersService.getAccountInfo).mockImplementation(async (id) => id === "copilot_cli"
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

  it("admits a connected Copilot server and verifies Cursor API-key and OpenCode free model catalogs", async () => {
    db.update(providers).set({ config: JSON.stringify({ cliUrl: "localhost:9000" }) }).where(eq(providers.id, "copilot_cli")).run();
    db.update(providers).set({ config: JSON.stringify({ apiKey: "test-key" }) }).where(eq(providers.id, "cursor")).run();
    vi.mocked(providersService.detectInstalled).mockResolvedValue({ claude: true, copilot: false, codex: true, cursor: true, opencode: true });
    vi.mocked(providersService.getAccountInfo).mockImplementation(async (id) => ({
      account: id === "copilot_cli" ? { type: "copilot", login: "test" } : null,
      requiresOpenaiAuth: id === "codex",
      ...(id === "opencode" ? { cli: { version: "1.0.0", channel: null, outdated: false } } : {}),
    }));
    const preview = await runsService.previewHandoff(sourceRunId);
    expect(preview.targets.map((target) => target.providerId).sort()).toEqual(["copilot_cli", "cursor", "opencode"]);
    vi.mocked(providersService.getModels).mockResolvedValue([]);
    const unavailable = await runsService.previewHandoff(sourceRunId);
    expect(unavailable.targets.map((target) => target.providerId)).toEqual(["copilot_cli"]);
  });
});
