import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { createTestDb } from "../../../test/setup-db";
import {
  createAccount,
  createProvider,
  createWorkspace,
  createRun,
  createRunTurn,
} from "../../../test/factories";
import type { DatabaseInstance } from "../../db/types";
import type Database from "better-sqlite3";
import type { RunEphemeralEvent } from "@mains/contracts/runs";

// Initial-turn insertion + sleep-blocker + baseRef capture are fire-and-forget
// in the session constructor. Tests await this flush before asserting initial
// state or projecting events that depend on it.
const flushBackground = () => new Promise((r) => setTimeout(r, 50));

let db: DatabaseInstance;
let _sqlite: Database.Database;
let cleanup: () => void;

vi.mock("../../db/client", () => ({
  getDb: () => db,
}));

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
}));

vi.mock("../providers/adapters", async () => ({
  createWorkAdapter: vi.fn(),
  couldModifyFiles: vi.fn().mockReturnValue(false),
  // The real classifier: turn-change attribution depends on what it names.
  toolWrites: (
    await vi.importActual<
      typeof import("../providers/adapters/adapter.shared")
    >("../providers/adapters/adapter.shared")
  ).toolWrites,
}));

// gitService is throw-style: getHeadSha resolves a plain sha / rejects, and
// captureDiffSnapshot resolves a DiffSnapshot / rejects (all-or-throw). The
// snapshot internals are covered by the git module's own real-repo tests.
vi.mock("../git/git.service", () => ({
  gitService: {
    getHeadSha: vi.fn(),
    captureDiffSnapshot: vi.fn(),
    snapshotWorkingTree: vi.fn(),
    diffTrees: vi.fn(),
    locateWorktree: vi.fn(),
  },
}));

vi.mock("../workspace", async () => ({
  ...await vi.importActual("../workspace/workspace-diff-lifecycle"),
  workspaceService: {
    getDiffByRun: vi.fn().mockResolvedValue(null),
  },
  recordWorkspaceDiff: vi.fn().mockResolvedValue(undefined),
  clearWorkspaceDiff: vi.fn().mockResolvedValue(false),
}));

import { createRunSession } from "./run-session";
import { runSessionRegistry } from "./run-session-registry";
import { runsRepo } from "./runs.repo";
import { createWorkAdapter, couldModifyFiles } from "../providers/adapters";
import { gitService } from "../git/git.service";
import { APP_WRITER, worktreeWrites } from "../git";
import { registerEventSink } from "../../ipc-kit/event-bus";
import { CHANNELS } from "@mains/contracts/channels";
import {
  createClaudePermissionModeRef,
  mapSDKMessage,
} from "../providers/adapters/claude/claude.driver";
import {
  createCodexEventMapper,
  createCodexEventRunState,
} from "../providers/adapters/codex/codex-event-mapper";

describe("RunSession", () => {
  beforeEach(() => {
    const setup = createTestDb();
    db = setup.db;
    _sqlite = setup.sqlite;
    cleanup = setup.cleanup;

    createAccount(db, { id: "default" });
    createProvider(db, { id: "claude_code" });
    createWorkspace(db, { id: "w1", rootPath: "/tmp/w1" });
    createRun(db, {
      id: "r1",
      accountId: "default",
      providerId: "claude_code",
      workspaceId: "w1",
      status: "running",
    });

    // Default: not a git repo — captureBaseRef leaves baseRef null
    vi.mocked(gitService.getHeadSha).mockRejectedValue(
      new Error("not a git repo"),
    );
    // Default: the working tree never changes, so no turn records changes.
    vi.mocked(gitService.snapshotWorkingTree)
      .mockReset()
      .mockResolvedValue("tree-same");
    vi.mocked(gitService.diffTrees).mockReset();
    // Default: no worktree, so no run is ever told apart from a parallel one.
    vi.mocked(gitService.locateWorktree).mockReset();
    vi.mocked(createWorkAdapter).mockReset();
    vi.mocked(couldModifyFiles).mockReturnValue(false);
  });

  afterEach(() => {
    // Drain any sessions left in the registry (idempotent finalize won't be
    // called from the test, so unregister directly).
    for (const session of [...runSessionRegistry.active()]) {
      runSessionRegistry.unregister(session.runId);
    }
    cleanup?.();
    vi.clearAllMocks();
  });

  function makeSession(
    overrides: Partial<Parameters<typeof createRunSession>[0]> = {},
  ) {
    return createRunSession({
      runId: "r1",
      accountId: "default",
      providerId: "claude_code",
      execution: { workspaceId: "w1", cwd: "/tmp/w1" },
      initialPromptContent: "do the thing",
      ...overrides,
    });
  }

  // ─────────────────────────────────────────────────────────────
  // Construction
  // ─────────────────────────────────────────────────────────────
  it("announces a live PR creation once, after saving its tool result", async () => {
    const created: unknown[] = [];
    const off = registerEventSink({ kind: "test-pr", send(channel, payload) {
      if (channel === CHANNELS.runs.pullRequestCreated) created.push(payload);
    } });
    try {
      const session = makeSession();
      await session.project({ type: "tool_call", toolName: "Bash", input: { command: "gh pr create --body-file /tmp/pr.md" }, metadata: { phase: "start", toolCallId: "create-pr" } });
      const result = { type: "tool_call" as const, toolName: "Bash", output: { stdout: "https://github.com/acme/widget/pull/176" }, metadata: { phase: "complete", toolCallId: "create-pr" } };
      await session.project(result);
      await session.project(result);
      const calls = await runsRepo.findToolCallsByRun("r1");
      expect(calls[0].status).toBe("done");
      expect(created).toEqual([{ runId: "r1", workspaceId: "w1", mode: "developer", toolCallId: calls[0].id, url: "https://github.com/acme/widget/pull/176" }]);
    } finally { off(); }
  });

  it("keeps the creating run's original Work ownership without a workspace", async () => {
    createRun(db, { id: "work-run", workspaceId: null, mode: "work", accountId: "default", providerId: "claude_code", status: "running" });
    const created: any[] = [];
    const off = registerEventSink({ kind: "test-pr", send(channel, payload) { if (channel === CHANNELS.runs.pullRequestCreated) created.push(payload); } });
    try {
      const session = makeSession({ runId: "work-run", execution: { workspaceId: null, cwd: "/tmp/work" } });
      await session.project({ type: "tool_call", toolName: "bash", input: { command: "gh pr create" }, metadata: { phase: "start", toolCallId: "work-pr" } });
      await session.project({ type: "tool_call", toolName: "bash", output: "https://github.com/acme/widget/pull/176", metadata: { phase: "end", toolCallId: "work-pr", success: true } });
      expect(created).toEqual([expect.objectContaining({ runId: "work-run", workspaceId: null, mode: "work" })]);
    } finally { off(); }
  });

  it("does not announce a PR from prose, historical completions, failed creates or parallel reads", async () => {
    const created: unknown[] = [];
    const off = registerEventSink({ kind: "test-pr", send(channel, payload) { if (channel === CHANNELS.runs.pullRequestCreated) created.push(payload); } });
    try {
      const session = makeSession();
      const url = "https://github.com/acme/widget/pull/176";
      await session.project({ type: "artifact", kind: "report", content: "Existing PR: " + url });
      await session.project({ type: "tool_call", toolName: "Bash", input: { command: "gh pr create" }, output: url, metadata: { phase: "complete", toolCallId: "historical" } });
      await session.project({ type: "tool_call", toolName: "Bash", input: { command: "gh pr create" }, metadata: { phase: "start", toolCallId: "failed-pr" } });
      await session.project({ type: "tool_call", toolName: "Bash", input: { command: "gh pr view 176" }, metadata: { phase: "start", toolCallId: "read-pr" } });
      await session.project({ type: "tool_call", toolName: "Bash", output: url, metadata: { phase: "complete", toolCallId: "read-pr" } });
      await session.project({ type: "tool_call", toolName: "Bash", output: url, error: "Already exists", metadata: { phase: "complete", toolCallId: "failed-pr", exitCode: 1 } });
      expect(created).toEqual([]);
    } finally { off(); }
  });

  it("snapshots selected outputs once after the turn is committed, before finalization returns", async () => {
    const onTurnClosed = vi.fn(async (id: string) => {
      expect(id).toBe("r1");
      const turns = await runsRepo.findTurnsByRun(id);
      expect(turns[0].status).toBe("completed"); expect(turns[0].endedAt).toBeTruthy();
    });
    const session = makeSession({ onTurnClosed }); await flushBackground();
    await session.finalize({ status: "succeeded" }); await session.finalize({ status: "succeeded" });
    expect(onTurnClosed).toHaveBeenCalledTimes(1);
  });
  it("keeps a late tool completion in the turn where the call started", async () => {
    const session = makeSession();
    await session.project({
      type: "tool_call",
      toolName: "Write",
      input: { path: "first.md" },
      metadata: { phase: "start", toolCallId: "late-tool" },
    });
    const [first] = await runsRepo.findTurnsByRun("r1");
    await session.project({
      type: "artifact",
      kind: "user-prompt",
      content: "Follow up",
      metadata: { kind: "user-prompt" },
    });
    await session.project({
      type: "tool_call",
      toolName: "Write",
      output: { path: "first.md" },
      metadata: { phase: "complete", toolCallId: "late-tool" },
    });
    expect(await runsRepo.findToolCallsByRun("r1")).toEqual([
      expect.objectContaining({
        metadata: expect.objectContaining({ turnId: first.id }),
        status: "done",
      }),
    ]);
  });
  it.each(["partial_answer", "final_answer"] as const)(
    "confirms %s for existing split report blocks without changing content, order or other messages",
    async (phase) => {
      const session = makeSession();
      await flushBackground();
      createRun(db, {
        id: "r2",
        accountId: "default",
        providerId: "claude_code",
        workspaceId: "w1",
      });
      for (const [content, providerMessageId, isFromSubagent] of [
        ["Progress", "progress", false],
        ["First part", "final", false],
        ["Second part", "final", false],
        ["Child", "final", true],
      ] as const) {
        await session.project({
          type: "artifact",
          kind: "report",
          content,
          metadata: {
            providerMessageId,
            messagePhase: "commentary",
            isFromSubagent,
            source: "assistant.message",
          },
        });
      }
      await runsRepo.insertArtifact({
        runId: "r2",
        kind: "report",
        content: "Other run",
        metadata: { providerMessageId: "final", messagePhase: "commentary" },
      });
      const before = await runsRepo.findArtifactsByRun("r1");
      await session.project({
        type: "message_phase",
        messageId: "final",
        phase,
      });
      const after = await runsRepo.findArtifactsByRun("r1");
      expect(
        after.map((artifact) => [
          artifact.id,
          artifact.content,
          artifact.createdAt,
        ]),
      ).toEqual(
        before.map((artifact) => [
          artifact.id,
          artifact.content,
          artifact.createdAt,
        ]),
      );
      expect(after.map((artifact) => artifact.metadata?.messagePhase)).toEqual([
        "commentary",
        phase,
        phase,
        "commentary",
      ]);
      expect(after[1].metadata?.source).toBe("assistant.message");
      expect(
        (await runsRepo.findArtifactsByRun("r2"))[0].metadata?.messagePhase,
      ).toBe("commentary");
    },
  );

  it("waits for a pending report insert before applying its final phase", async () => {
    const session = makeSession();
    await flushBackground();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const original = runsRepo.insertArtifact.bind(runsRepo);
    const insert = vi
      .spyOn(runsRepo, "insertArtifact")
      .mockImplementation(async (params) => {
        await gate;
        return original(params);
      });
    try {
      const writing = session.project({
        type: "artifact",
        kind: "report",
        content: "Final answer",
        metadata: { providerMessageId: "final", messagePhase: "commentary" },
      });
      const confirming = session.project({
        type: "message_phase",
        messageId: "final",
        phase: "final_answer",
      });
      release();
      await Promise.all([writing, confirming]);
      expect(await runsRepo.findArtifactsByRun("r1")).toEqual([
        expect.objectContaining({
          content: "Final answer",
          metadata: expect.objectContaining({
            providerMessageId: "final",
            messagePhase: "final_answer",
            turnId: expect.any(Number),
          }),
        }),
      ]);
    } finally {
      release();
      insert.mockRestore();
    }
  });

  it("opens exactly one boundary for a Claude send consumed after the previous native result", async () => {
    const session = makeSession({ initialPromptContent: "original" }); await flushBackground();
    const before = await runsRepo.findTurnsByRun("r1");
    const input = { type: "artifact" as const, kind: "user-prompt", content: "late guidance",
      metadata: { delivery: "queue", clientUserMessageId: "late-input", providerTurnId: "next-native-turn" } };
    await Promise.all([session.project(input), session.project(input)]);
    const after = await runsRepo.findTurnsByRun("r1");
    expect(after).toHaveLength(before.length + 1);
    expect(after.at(-1)).toMatchObject({ promptContent: "late guidance" });
    const prompts = (await runsRepo.findArtifactsByRun("r1")).filter((artifact) => artifact.metadata?.clientUserMessageId === "late-input");
    expect(prompts).toHaveLength(1);
    expect(prompts[0].metadata).toMatchObject({ delivery: "queue", turnId: after.at(-1)!.id });
    await session.finalize({ status: "succeeded" });
  });

  it("reuses an accepted input's turn when its artifact write is retried", async () => {
    const session = makeSession();
    await session.project({ type: "artifact", kind: "user-prompt", content: "initial" });
    const input = { type: "artifact" as const, kind: "user-prompt", content: "Accepted follow-up",
      metadata: { delivery: "queue", clientUserMessageId: "retry-input", providerTurnId: "native-next" } };
    const insert = vi.spyOn(runsRepo, "insertArtifact").mockRejectedValueOnce(new Error("Disk temporarily unavailable"));
    try {
      await expect(session.project(input)).rejects.toThrow("Disk temporarily unavailable");
      await session.project(input);
      const turns = await runsRepo.findTurnsByRun("r1");
      expect(turns).toHaveLength(2);
      expect(turns.map((turn) => turn.turnIndex)).toEqual([0, 1]);
      expect((await runsRepo.findArtifactsByRun("r1")).filter((artifact) => artifact.metadata?.clientUserMessageId === "retry-input"))
        .toEqual([expect.objectContaining({ metadata: expect.objectContaining({ turnId: turns[1].id }) })]);
    } finally { insert.mockRestore(); await session.finalize({ status: "succeeded" }); }
  });

  it("does not acknowledge queued input against the old turn when the new turn cannot be saved", async () => {
    const session = makeSession();
    await session.project({ type: "artifact", kind: "user-prompt", content: "initial" });
    const insert = vi.spyOn(runsRepo, "insertTurn").mockRejectedValueOnce(new Error("Turn storage unavailable"));
    const input = { type: "artifact" as const, kind: "user-prompt", content: "Follow-up",
      metadata: { delivery: "queue", clientUserMessageId: "unsaved-turn" } };
    try {
      await expect(session.project(input)).rejects.toThrow("Turn storage unavailable");
      expect(await runsRepo.findInputArtifact("r1", "unsaved-turn")).toBeNull();
      await session.project(input);
      const turns = await runsRepo.findTurnsByRun("r1");
      expect(turns.map((turn) => turn.turnIndex)).toEqual([0, 1]);
      expect((await runsRepo.findInputArtifact("r1", "unsaved-turn"))?.metadata?.turnId).toBe(turns[1].id);
    } finally { insert.mockRestore(); await session.finalize({ status: "succeeded" }); }
  });

  it("retains the current turn when closing it fails before a queued boundary", async () => {
    const session = makeSession();
    await session.project({ type: "artifact", kind: "user-prompt", content: "initial" });
    const update = vi.spyOn(runsRepo, "updateTurn").mockRejectedValueOnce(new Error("Cannot close turn"));
    const input = { type: "artifact" as const, kind: "user-prompt", content: "Follow-up",
      metadata: { delivery: "queue", clientUserMessageId: "blocked-boundary" } };
    try {
      await expect(session.project(input)).rejects.toThrow("Cannot close turn");
      expect(await runsRepo.findTurnsByRun("r1")).toHaveLength(1);
      expect(await runsRepo.findInputArtifact("r1", "blocked-boundary")).toBeNull();
      await session.project(input);
      const turns = await runsRepo.findTurnsByRun("r1");
      expect(turns).toHaveLength(2);
      expect(turns[0].status).toBe("completed");
    } finally { update.mockRestore(); await session.finalize({ status: "succeeded" }); }
  });

  it("keeps a recovered input's model on its original turn after a later boundary", async () => {
    const session = makeSession();
    await session.project({ type: "artifact", kind: "user-prompt", content: "initial" });
    const original = { type: "artifact" as const, kind: "user-prompt", content: "First follow-up",
      metadata: { delivery: "queue", clientUserMessageId: "recover-old", model: "original-model" } };
    const insert = vi.spyOn(runsRepo, "insertArtifact").mockRejectedValueOnce(new Error("Cannot save prompt"));
    try {
      await expect(session.project(original)).rejects.toThrow("Cannot save prompt");
      await session.project({ ...original, content: "Next follow-up",
        metadata: { delivery: "queue", clientUserMessageId: "newer", model: "next-model" } });
      await session.project(original);
      const turns = await runsRepo.findTurnsByRun("r1");
      expect(turns).toHaveLength(3);
      expect(turns[1].model).toBe("original-model");
      expect(turns[2].model).toBe("next-model");
    } finally { insert.mockRestore(); await session.finalize({ status: "succeeded" }); }
  });

  it("persists steer input inside the current turn without a new Git boundary", async () => {
    const session = makeSession({ initialPromptContent: "original" });
    await flushBackground();
    const before = await runsRepo.findTurnsByRun("r1");
    const snapshots = vi.mocked(gitService.snapshotWorkingTree).mock.calls
      .length;
    await session.project({
      type: "artifact",
      kind: "user-prompt",
      content: "new guidance",
      metadata: {
        kind: "user-prompt",
        delivery: "steer",
        clientUserMessageId: "input-id",
        providerTurnId: "native-turn",
      },
    });
    await session.project({
      type: "artifact",
      kind: "user-prompt",
      content: "new guidance",
      metadata: {
        kind: "user-prompt",
        delivery: "steer",
        clientUserMessageId: "input-id",
        providerTurnId: "native-turn",
      },
    });
    const after = await runsRepo.findTurnsByRun("r1");
    expect(after.map((turn) => turn.id)).toEqual(before.map((turn) => turn.id));
    expect(after[0]?.promptContent).toBe("original");
    expect(vi.mocked(gitService.snapshotWorkingTree).mock.calls).toHaveLength(
      snapshots,
    );
    expect(await runsRepo.findArtifactsByRun("r1")).toEqual([
      expect.objectContaining({
        content: "new guidance",
        metadata: expect.objectContaining({ delivery: "steer" }),
      }),
    ]);
    await session.finalize({ status: "succeeded" });
  });

  it("stamps async questions with their originating turn and retires them on accepted ordinary input", async () => {
    const session = makeSession();
    await session.project({ type: "artifact", kind: "report", content: "Environment?",
      metadata: { source: "codex_async_questions", questions: [{ title: "Environment?", options: null }] } });
    const [question] = await runsRepo.findArtifactsByRun("r1");
    const turn = await runsRepo.findActiveTurnByRun("r1");
    expect(question.metadata?.turnId).toBe(turn!.id);
    await session.project({ type: "artifact", kind: "user-prompt", content: "Another task",
      metadata: { delivery: "steer", clientUserMessageId: "normal-input" } });
    const input = await runsRepo.findInputArtifact("r1", "normal-input");
    expect((await runsRepo.findArtifactById(question.id))?.metadata).toMatchObject({
      turnId: turn!.id, asyncQuestionState: { supersededBy: input!.id },
    });
    await session.finalize({ status: "succeeded" });
    expect((await runsRepo.findTurnsByRun("r1"))[0].status).toBe("completed");
  });

  describe("construction", () => {
    it("settles unfinished tools even when the final turn close fails", async () => {
      const session = makeSession();
      await session.project({ type: "tool_call", toolName: "Bash", input: { command: "work" },
        metadata: { phase: "start", toolCallId: "unfinished-at-close" } });
      const update = vi.spyOn(runsRepo, "updateTurn").mockRejectedValueOnce(new Error("Cannot close final turn"));
      try {
        await session.finalize({ status: "canceled" });
        const [tool] = await runsRepo.findToolCallsByRun("r1");
        expect(tool.status).toBe("error");
        expect(session.phase).toBe("closed");
      } finally { update.mockRestore(); }
    });

    it("prepares the initial turn barrier before publishing the live session", async () => {
      let projection: Promise<void> | undefined;
      const off = registerEventSink({ kind: "initial-turn-observer", send(channel, payload) {
        if (channel === CHANNELS.runs.statusChanged && (payload as { status: string }).status === "running") {
          projection = runSessionRegistry.get("r1")?.project({ type: "plan_update", providerTurnId: "native-first",
            steps: [{ step: "Observe the initial turn", status: "in_progress" }] });
        }
      } });
      const session = makeSession();
      try {
        expect(projection).toBeDefined(); await projection;
        const turns = await runsRepo.findTurnsByRun("r1");
        expect(turns).toHaveLength(1);
        expect(turns[0].metadata?.codexPlan).toMatchObject({ providerTurnId: "native-first" });
      } finally { off(); await session.finalize({ status: "succeeded" }); }
    });

    it("closes an acquired turn even when initial metadata persistence failed", async () => {
      const metadata = vi.spyOn(runsRepo, "patchTurnMetadata").mockRejectedValueOnce(new Error("Cannot save native turn identity"));
      const session = makeSession({ initialProviderTurnId: "native-initial" });
      try {
        await expect(session.project({ type: "artifact", kind: "user-prompt", content: "initial" })).rejects.toThrow("Cannot save native turn identity");
        await session.finalize({ status: "failed" });
        const turns = await runsRepo.findTurnsByRun("r1");
        expect(turns).toHaveLength(1);
        expect(turns[0]).toMatchObject({ status: "completed", endedAt: expect.any(Date) });
      } finally { metadata.mockRestore(); await session.finalize({ status: "failed" }); }
    });

    it("registers itself in the registry", () => {
      const session = makeSession();
      expect(runSessionRegistry.get("r1")).toBe(session);
    });

    it("creates an initial turn at index 0 for fresh runs", async () => {
      makeSession();
      await flushBackground();
      const turns = await runsRepo.findTurnsByRun("r1");
      expect(turns).toHaveLength(1);
      expect(turns[0].turnIndex).toBe(0);
    });

    it("skips every Workspace/git side effect without a Workspace", async () => {
      const session = makeSession({
        execution: { workspaceId: null, cwd: "/tmp/work-run" },
      });
      await flushBackground();
      await session.finalize({ status: "succeeded" });

      expect(gitService.getHeadSha).not.toHaveBeenCalled();
      expect(gitService.captureDiffSnapshot).not.toHaveBeenCalled();
      expect(gitService.snapshotWorkingTree).not.toHaveBeenCalled();
    });

    it("creates a turn at seedTurnIndex + 1 for continued runs", async () => {
      createRunTurn(db, { runId: "r1", turnIndex: 0 });
      createRunTurn(db, { runId: "r1", turnIndex: 1 });
      createRunTurn(db, { runId: "r1", turnIndex: 2 });

      makeSession({
        seedTurnIndex: 2,
        initialPromptContent: "continued message",
      });
      await flushBackground();

      const turns = await runsRepo.findTurnsByRun("r1");
      const indexes = turns.map((t) => t.turnIndex).sort();
      expect(indexes).toEqual([0, 1, 2, 3]);
    });
  });

  // ─────────────────────────────────────────────────────────────
  // Turn changes
  // ─────────────────────────────────────────────────────────────
  describe("turn changes", () => {
    const treeDiff = {
      diffText:
        "diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1 +1,2 @@\n-old\n+new\n+more\n",
      files: [
        {
          path: "a.ts",
          status: "modified" as const,
          additions: 2,
          deletions: 1,
          binary: false,
        },
      ],
      additions: 2,
      deletions: 1,
      truncated: false,
    };

    it("stores what the turn changed when it closes", async () => {
      vi.mocked(gitService.snapshotWorkingTree)
        .mockResolvedValueOnce("tree-start")
        .mockResolvedValueOnce("tree-end");
      vi.mocked(gitService.diffTrees).mockResolvedValue(treeDiff);

      const session = makeSession();
      await flushBackground();
      await session.finalize({ status: "succeeded" });

      expect(gitService.diffTrees).toHaveBeenCalledWith(
        "/tmp/w1",
        "tree-start",
        "tree-end",
      );
      const [turn] = await runsRepo.findTurnsByRun("r1");
      expect(turn.changes).toMatchObject({
        files: treeDiff.files,
        additions: 2,
        deletions: 1,
        truncated: false,
        undoneAt: null,
      });
      const stored = await runsRepo.findTurnChanges("r1", turn.id);
      expect(stored?.diffText).toBe(treeDiff.diffText);
    });

    it("stores nothing for a turn that left the tree as it was", async () => {
      const session = makeSession();
      await flushBackground();
      await session.finalize({ status: "succeeded" });

      expect(gitService.diffTrees).not.toHaveBeenCalled();
      const [turn] = await runsRepo.findTurnsByRun("r1");
      expect(turn.changes).toBeNull();
    });

    it("still closes the turn when the snapshot fails", async () => {
      vi.mocked(gitService.snapshotWorkingTree).mockRejectedValue(
        new Error("not a git repo"),
      );
      const session = makeSession();
      await flushBackground();
      await session.finalize({ status: "succeeded" });

      const [turn] = await runsRepo.findTurnsByRun("r1");
      expect(turn.status).toBe("completed");
      expect(turn.changes).toBeNull();
    });

    describe("sharing the worktree", () => {
      // The working tree both runs see; tests move it forward as files change.
      let tree: string;
      let topLevel: string;
      // What changed between the first tree and each later one.
      const changed: Record<string, string[]> = {};

      const editEvents = (toolCallId: string, filePath: string) =>
        (["start", "complete"] as const).map((phase) => ({
          type: "tool_call",
          toolName: "Edit",
          input: { file_path: filePath },
          metadata: { phase, toolCallId },
        }));

      async function edit(
        session: ReturnType<typeof makeSession>,
        id: string,
        filePath: string,
      ) {
        for (const event of editEvents(id, filePath))
          await session.project(event as any);
      }

      beforeEach(() => {
        createRun(db, {
          id: "r2",
          accountId: "default",
          providerId: "claude_code",
          workspaceId: "w1",
          status: "running",
        });
        tree = "t0";
        // A worktree of its own per test: the ledger is module state.
        topLevel = `/tmp/w1-${Math.random()}`;
        vi.mocked(gitService.locateWorktree).mockResolvedValue({
          topLevel,
          prefix: "",
        });
        vi.mocked(gitService.snapshotWorkingTree).mockImplementation(
          async () => tree,
        );
        vi.mocked(gitService.diffTrees).mockImplementation(
          async (_cwd, _from, to, paths) => {
            const files = (changed[to] ?? [])
              .filter((p) => !paths || paths.includes(p))
              .map((p) => ({
                path: p,
                status: "modified" as const,
                additions: 1,
                deletions: 1,
                binary: false,
              }));
            return {
              diffText: files
                .map((f) => `diff --git a/${f.path} b/${f.path}\n`)
                .join(""),
              files,
              additions: files.length,
              deletions: files.length,
              truncated: false,
            };
          },
        );
      });

      const storedPaths = async (runId: string) => {
        const [turn] = await runsRepo.findTurnsByRun(runId);
        return turn.changes?.files.map((f) => f.path) ?? null;
      };

      it("leaves the other run's edits off a turn that edited nothing", async () => {
        // The reported case: a review turn runs a typecheck while another run
        // edits files in the same worktree.
        const review = makeSession();
        const editor = makeSession({ runId: "r2" });
        await flushBackground();

        await review.project({
          type: "tool_call",
          toolName: "Bash",
          input: { command: "npm run typecheck" },
          metadata: { phase: "start", toolCallId: "tc-typecheck" },
        } as any);
        await edit(editor, "tc-edit", "/tmp/w1/pulse-list.tsx");
        changed.t1 = ["pulse-list.tsx"];
        tree = "t1";

        await editor.finalize({ status: "succeeded" });
        await review.finalize({ status: "succeeded" });

        expect(await storedPaths("r2")).toEqual(["pulse-list.tsx"]);
        expect(await storedPaths("r1")).toBeNull();
      });

      it("keeps only this run's own files, from a patch narrowed to them", async () => {
        const mine = makeSession();
        const theirs = makeSession({ runId: "r2" });
        await flushBackground();

        await edit(mine, "tc-a", "/tmp/w1/a.ts");
        await edit(theirs, "tc-b", "b.ts");
        changed.t2 = ["a.ts", "b.ts"];
        tree = "t2";

        await mine.finalize({ status: "succeeded" });
        await theirs.finalize({ status: "succeeded" });

        expect(await storedPaths("r1")).toEqual(["a.ts"]);
        expect(await storedPaths("r2")).toEqual(["b.ts"]);
        expect(gitService.diffTrees).toHaveBeenCalledWith(
          "/tmp/w1",
          "t0",
          "t2",
          ["a.ts"],
        );
        const [turn] = await runsRepo.findTurnsByRun("r1");
        const stored = await runsRepo.findTurnChanges("r1", turn.id);
        expect(stored?.diffText).toBe("diff --git a/a.ts b/a.ts\n");
      });

      it("marks a file both runs edited as shared", async () => {
        const mine = makeSession();
        const theirs = makeSession({ runId: "r2" });
        await flushBackground();

        await edit(mine, "tc-a", "a.ts");
        await edit(theirs, "tc-b", "a.ts");
        changed.t3 = ["a.ts"];
        tree = "t3";

        await theirs.finalize({ status: "succeeded" });
        await mine.finalize({ status: "succeeded" });

        const [turn] = await runsRepo.findTurnsByRun("r1");
        expect(turn.changes?.files).toEqual([
          expect.objectContaining({ path: "a.ts", shared: true }),
        ]);
      });

      it("does not claim a file whose edit failed, so a peer's edit to it stays off", async () => {
        const mine = makeSession();
        const theirs = makeSession({ runId: "r2" });
        await flushBackground();

        await mine.project({
          type: "tool_call",
          toolName: "Edit",
          input: { file_path: "a.ts" },
          metadata: { phase: "start", toolCallId: "tc-a" },
        } as any);
        // Completion without input: the claim comes from the start event, and
        // the error withdraws it.
        await mine.project({
          type: "tool_call",
          toolName: "Edit",
          error: "old_string not found",
          metadata: { phase: "complete", toolCallId: "tc-a" },
        } as any);
        await edit(theirs, "tc-b", "a.ts");
        changed.t5 = ["a.ts"];
        tree = "t5";

        await theirs.finalize({ status: "succeeded" });
        await mine.finalize({ status: "succeeded" });

        expect(await storedPaths("r1")).toBeNull();
        expect(await storedPaths("r2")).toEqual(["a.ts"]);
      });

      it("claims a file named only at start once the call succeeds", async () => {
        const mine = makeSession();
        const theirs = makeSession({ runId: "r2" });
        await flushBackground();

        await mine.project({
          type: "tool_call",
          toolName: "Write",
          input: { file_path: "new.ts" },
          metadata: { phase: "start", toolCallId: "tc-w" },
        } as any);
        await mine.project({
          type: "tool_call",
          toolName: "Write",
          metadata: { phase: "complete", toolCallId: "tc-w" },
        } as any);
        changed.t6 = ["new.ts"];
        tree = "t6";

        await mine.finalize({ status: "succeeded" });
        await theirs.finalize({ status: "succeeded" });

        expect(await storedPaths("r1")).toEqual(["new.ts"]);
      });

      it("leaves what the app itself wrote during the turn off the card", async () => {
        // A pull in the git panel while a run works alone.
        const session = makeSession();
        await flushBackground();
        await edit(session, "tc-a", "a.ts");
        worktreeWrites.record(
          topLevel,
          APP_WRITER,
          { paths: ["pulled.ts", "a.ts"], unnamed: false },
          Date.now(),
        );
        changed.t7 = ["a.ts", "pulled.ts"];
        tree = "t7";

        await session.finalize({ status: "succeeded" });

        const [turn] = await runsRepo.findTurnsByRun("r1");
        expect(turn.changes?.files).toEqual([
          expect.objectContaining({ path: "a.ts", shared: true }),
        ]);
      });

      it("keeps every change when the run had the worktree to itself", async () => {
        // Alone, nothing to sort out: a file the user or a codegen step wrote
        // still counts, exactly as before.
        const session = makeSession();
        await flushBackground();
        changed.t4 = ["edited-by-hand.ts"];
        tree = "t4";

        await session.finalize({ status: "succeeded" });

        expect(await storedPaths("r1")).toEqual(["edited-by-hand.ts"]);
        expect(gitService.diffTrees).toHaveBeenCalledTimes(1);
      });
    });
  });

  // ─────────────────────────────────────────────────────────────
  // project — log events
  // ─────────────────────────────────────────────────────────────
  describe("project — log events", () => {
    it("inserts a log artifact", async () => {
      const session = makeSession();
      await flushBackground();

      await session.project({
        type: "log",
        message: "Starting work...",
        level: "info",
        ts: Date.now(),
      } as any);

      const artifacts = await runsRepo.findArtifactsByRun("r1");
      const log = artifacts.find((a) => a.kind === "log");
      expect(log).toBeTruthy();
      expect(log!.content).toBe("Starting work...");
    });

    it("keeps the driver's metadata so the renderer can identify the log", async () => {
      // Without this the renderer can only tell one log from another by matching
      // its wording — the shape heuristic that hid every bracketed warning.
      const session = makeSession();
      await flushBackground();

      await session.project({
        type: "log",
        message: "[api] authentication failed — sign in again",
        level: "error",
        ts: 7,
        metadata: { source: "assistant_error", error: "authentication_failed" },
      } as any);

      const artifacts = await runsRepo.findArtifactsByRun("r1");
      const log = artifacts.find((a) => a.kind === "log");
      expect(log!.metadata).toEqual({
        source: "assistant_error",
        error: "authentication_failed",
        level: "error",
        ts: 7,
      });
    });

    it("does not let driver metadata shadow level or ts", async () => {
      const session = makeSession();
      await flushBackground();

      await session.project({
        type: "log",
        message: "spoof attempt",
        level: "warn",
        ts: 7,
        metadata: { level: "info", ts: 1 },
      } as any);

      const artifacts = await runsRepo.findArtifactsByRun("r1");
      const log = artifacts.find((a) => a.kind === "log");
      expect(log!.metadata).toMatchObject({ level: "warn", ts: 7 });
    });

    it("updates run title when threadTitle is in metadata", async () => {
      const session = makeSession();
      await flushBackground();

      await session.project({
        type: "log",
        message: "thread name update",
        level: "info",
        ts: Date.now(),
        metadata: { threadTitle: "My Codex Thread" },
      } as any);

      const run = await runsRepo.findRunById("r1");
      expect(run!.title).toBe("My Codex Thread");
    });
  });

  // ─────────────────────────────────────────────────────────────
  // project — tool_call events
  // ─────────────────────────────────────────────────────────────
  describe("project — tool_call events", () => {
    it("projects concurrent duplicate starts and their completion into one terminal row", async () => {
      const session = makeSession();
      const start = { type: "tool_call" as const, toolName: "Read", input: { path: "a.ts" },
        metadata: { phase: "start", toolCallId: "duplicate-start" } };
      await Promise.all([session.project(start), session.project(start), session.project({
        ...start, output: { content: "saved result" }, metadata: { ...start.metadata, phase: "end" },
      })]);
      const calls = await runsRepo.findToolCallsByRun("r1");
      expect(calls).toHaveLength(1);
      expect(calls[0]).toMatchObject({ status: "done", output: { content: "saved result" } });
    });
    it("retries a failed result write without losing the running call or closing a sibling", async () => {
      const session = makeSession();
      await session.project({ type: "tool_call", toolName: "Read", metadata: { phase: "start", toolCallId: "retry-result" } });
      const write = vi.spyOn(runsRepo, "updateToolCall").mockRejectedValueOnce(new Error("Database busy"));
      const completion = { type: "tool_call" as const, toolName: "Read", output: { content: "recovered" },
        metadata: { phase: "end", toolCallId: "retry-result" } };
      try {
        await expect(session.project(completion)).rejects.toThrow("Database busy");
        await session.project(completion);
        expect((await runsRepo.findToolCallsByRun("r1"))[0]).toMatchObject({ status: "done", output: { content: "recovered" } });
      } finally { write.mockRestore(); }
    });
    it.each([false, true])(
      "retains omitted MCP results and text after a database read, app=%s",
      async (hasApp) => {
        const session = makeSession();
        await flushBackground();
        const cs = {
          runId: "r1",
          state: { hasAssistantContent: false },
          toolCallIndex: new Map(),
          permissionMode: createClaudePermissionModeRef("default"),
          ...(hasApp
            ? {
                mcpApps: {
                  catalog: {
                    known: new Set(),
                    apps: new Map([
                      [
                        "mcp__demo__lookup",
                        {
                          server: "demo",
                          tool: "lookup",
                          resourceUri: "ui://demo/results",
                        },
                      ],
                    ]),
                  },
                },
              }
            : {}),
        } as any;
        const base = { session_id: "sdk", parent_tool_use_id: null };
        const messages = [
          {
            ...base,
            type: "assistant",
            uuid: "start",
            message: {
              role: "assistant",
              content: [
                {
                  type: "tool_use",
                  id: "lookup",
                  name: "mcp__demo__lookup",
                  input: { query: "results" },
                },
              ],
            },
          },
          {
            ...base,
            type: "user",
            uuid: "result",
            tool_use_result: {
              structuredContentOmitted: true,
              resourceLinks: [
                { uri: "result://full-data", name: "Full result" },
              ],
            },
            message: {
              role: "user",
              content: [
                {
                  type: "tool_result",
                  tool_use_id: "lookup",
                  content: "Available summary",
                },
              ],
            },
          },
        ];
        for (const msg of messages)
          for (const event of mapSDKMessage(msg as any, cs))
            await session.project(event);
        await session.finalize({ status: "succeeded" });
        const [saved] = await runsRepo.findToolCallsByRun("r1");
        expect(saved).toMatchObject({
          status: "done",
          output: {
            content: [{ type: "text", text: "Available summary" }],
            structuredContentOmitted: true,
            resourceLinks: [{ uri: "result://full-data", name: "Full result" }],
          },
        });
        expect(saved.output).not.toHaveProperty("structuredContent");
        expect(saved.error).toBeNull();
      },
    );

    it("keeps a detached Claude tool running and saves only its eventual output", async () => {
      const session = makeSession();
      await flushBackground();
      const cs = {
        runId: "r1",
        state: { hasAssistantContent: false },
        toolCallIndex: new Map(),
        permissionMode: createClaudePermissionModeRef("default"),
      } as any;
      const base = { session_id: "sdk-session", parent_tool_use_id: null };
      const messages = [
        {
          ...base,
          type: "assistant",
          uuid: "start",
          message: {
            role: "assistant",
            content: [
              {
                type: "tool_use",
                id: "web-1",
                name: "WebFetch",
                input: { url: "https://docs.test" },
              },
            ],
          },
        },
        {
          ...base,
          type: "user",
          uuid: "detached",
          tool_use_result: { detachedToolCall: true },
          message: {
            role: "user",
            content: [
              {
                type: "tool_result",
                tool_use_id: "web-1",
                content: "Result will follow",
              },
            ],
          },
        },
      ];
      for (const msg of messages)
        for (const event of mapSDKMessage(msg as any, cs))
          await session.project(event);
      const [waiting] = await runsRepo.findToolCallsByRun("r1");
      expect(waiting).toMatchObject({
        status: "running",
        endedAt: null,
        output: null,
      });

      const msg = {
        ...base,
        type: "user",
        uuid: "real-result",
        message: {
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: "web-1",
              content: "Actual page",
            },
          ],
        },
      };
      for (const event of mapSDKMessage(msg as any, cs))
        await session.project(event);
      const [complete] = await runsRepo.findToolCallsByRun("r1");
      expect(complete.id).toBe(waiting.id);
      expect(complete).toMatchObject({ status: "done", output: "Actual page" });
      expect(complete.endedAt).not.toBeNull();
    });

    it("inserts a running tool_call on start", async () => {
      const session = makeSession();
      await flushBackground();

      await session.project({
        type: "tool_call",
        toolName: "Bash",
        input: { command: "ls" },
        metadata: { phase: "start", toolCallId: "tc-1" },
      } as any);

      const calls = await runsRepo.findToolCallsByRun("r1");
      expect(calls).toHaveLength(1);
      expect(calls[0].toolName).toBe("Bash");
      expect(calls[0].status).toBe("running");
    });

    it("updates tool_call to done on end after start", async () => {
      const session = makeSession();
      await flushBackground();

      await session.project({
        type: "tool_call",
        toolName: "Bash",
        input: { command: "ls" },
        metadata: { phase: "start", toolCallId: "tc-1" },
      } as any);

      await session.project({
        type: "tool_call",
        toolName: "Bash",
        output: { stdout: "file.ts" },
        metadata: { phase: "end", toolCallId: "tc-1" },
        startedAt: 1000,
        endedAt: 2500,
      } as any);

      const calls = await runsRepo.findToolCallsByRun("r1");
      expect(calls).toHaveLength(1);
      expect(calls[0].status).toBe("done");
      expect(calls[0].latencyMs).toBe(1500);
    });

    it("updates tool_call to error when end carries an error", async () => {
      const session = makeSession();
      await flushBackground();

      await session.project({
        type: "tool_call",
        toolName: "Read",
        metadata: { phase: "start", toolCallId: "tc-2" },
      } as any);

      await session.project({
        type: "tool_call",
        toolName: "Read",
        error: "file not found",
        metadata: { phase: "end", toolCallId: "tc-2" },
      } as any);

      const calls = await runsRepo.findToolCallsByRun("r1");
      expect(calls[0].status).toBe("error");
    });

    it("treats complete phase the same as end", async () => {
      const session = makeSession();
      await flushBackground();

      await session.project({
        type: "tool_call",
        toolName: "Edit",
        metadata: { phase: "start", toolCallId: "tc-3" },
      } as any);

      await session.project({
        type: "tool_call",
        toolName: "Edit",
        output: { ok: true },
        metadata: { phase: "complete", toolCallId: "tc-3" },
      } as any);

      const calls = await runsRepo.findToolCallsByRun("r1");
      expect(calls[0].status).toBe("done");
    });

    it("persists an explicitly canceled tool completion as canceled", async () => {
      const session = makeSession();
      await flushBackground();

      await session.project({
        type: "tool_call",
        toolName: "spawnAgent",
        metadata: { phase: "start", toolCallId: "tc-interrupted" },
      } as any);
      await session.project({
        type: "tool_call",
        toolName: "spawnAgent",
        terminalStatus: "canceled",
        metadata: { phase: "complete", toolCallId: "tc-interrupted" },
      } as any);

      const calls = await runsRepo.findToolCallsByRun("r1");
      expect(calls[0].status).toBe("canceled");
    });

    it("silently drops tool_call/end with no matching start", async () => {
      const session = makeSession();
      await flushBackground();

      await session.project({
        type: "tool_call",
        toolName: "Bash",
        metadata: { phase: "end", toolCallId: "unknown" },
      } as any);

      const calls = await runsRepo.findToolCallsByRun("r1");
      expect(calls).toHaveLength(0);
    });

    it("matches end to start by toolName fallback when toolCallId is missing", async () => {
      const session = makeSession();
      await flushBackground();

      await session.project({
        type: "tool_call",
        toolName: "Grep",
        metadata: { phase: "start" },
        startedAt: 1000,
      } as any);

      await session.project({
        type: "tool_call",
        toolName: "Grep",
        output: { lines: ["match"] },
        metadata: { phase: "end" },
        startedAt: 1000,
        endedAt: 1500,
      } as any);

      const calls = await runsRepo.findToolCallsByRun("r1");
      expect(calls).toHaveLength(1);
      expect(calls[0].status).toBe("done");
    });

    it("closes the right call by exact id when same-named tools run in parallel", async () => {
      const session = makeSession();
      await flushBackground();

      // Two Reads in flight at once (e.g. a subagent reading two files).
      await session.project({
        type: "tool_call",
        toolName: "Read",
        metadata: { phase: "start", toolCallId: "tc-a" },
      } as any);
      await session.project({
        type: "tool_call",
        toolName: "Read",
        metadata: { phase: "start", toolCallId: "tc-b" },
      } as any);

      // Complete only the second one.
      await session.project({
        type: "tool_call",
        toolName: "Read",
        metadata: { phase: "complete", toolCallId: "tc-b" },
      } as any);

      // Ordered by insertion: [0] = tc-a (still running), [1] = tc-b (done).
      const calls = await runsRepo.findToolCallsByRun("r1");
      expect(calls).toHaveLength(2);
      expect(calls[0].status).toBe("running");
      expect(calls[1].status).toBe("done");
    });

    it("ignores a duplicate completion for a resolved id (no sibling close)", async () => {
      // A subagent tool can be completed twice — once via the PostToolUse hook,
      // once via the tool_result content block. The duplicate must be a no-op,
      // never fall back to name matching and wrongly close a parallel sibling.
      const session = makeSession();
      await flushBackground();

      await session.project({
        type: "tool_call",
        toolName: "Read",
        metadata: { phase: "start", toolCallId: "tc-a" },
      } as any);
      await session.project({
        type: "tool_call",
        toolName: "Read",
        metadata: { phase: "start", toolCallId: "tc-b" },
      } as any);

      // Resolve tc-a, then a duplicate completion for tc-a.
      await session.project({
        type: "tool_call",
        toolName: "Read",
        metadata: { phase: "complete", toolCallId: "tc-a" },
      } as any);
      await session.project({
        type: "tool_call",
        toolName: "Read",
        metadata: { phase: "complete", toolCallId: "tc-a" },
      } as any);

      // tc-b must remain running — the duplicate must not have closed it.
      const calls = await runsRepo.findToolCallsByRun("r1");
      expect(calls).toHaveLength(2);
      expect(calls[0].status).toBe("done"); // tc-a
      expect(calls[1].status).toBe("running"); // tc-b untouched
    });

    it("schedules a live diff when end is for a file-modifying tool", async () => {
      vi.mocked(couldModifyFiles).mockReturnValue(true);
      vi.mocked(gitService.getHeadSha).mockResolvedValue("sha1");
      vi.mocked(gitService.captureDiffSnapshot).mockResolvedValue({
        baseRef: "sha1",
        diffText: "",
        files: [],
        untrackedFiles: [],
        shortstat: "",
      });

      const session = makeSession();
      await flushBackground();
      vi.mocked(gitService.captureDiffSnapshot).mockClear();

      await session.project({
        type: "tool_call",
        toolName: "Edit",
        metadata: { phase: "start", toolCallId: "tc-mod" },
      } as any);

      await session.project({
        type: "tool_call",
        toolName: "Edit",
        metadata: { phase: "end", toolCallId: "tc-mod" },
      } as any);

      // Live diff is debounced (300ms). Wait past the debounce.
      await new Promise((r) => setTimeout(r, 400));

      expect(vi.mocked(gitService.captureDiffSnapshot)).toHaveBeenCalled();
    });

    it("keeps a skipped Write canceled in mobile history without scheduling a live diff", async () => {
      vi.mocked(couldModifyFiles).mockReturnValue(true);
      vi.mocked(gitService.getHeadSha).mockResolvedValue("sha1");
      const session = makeSession();
      await flushBackground();
      vi.mocked(gitService.captureDiffSnapshot).mockClear();
      const base = { type: "tool_call" as const, toolName: "Write", input: { file_path: "a.txt", content: "hello" } };
      await session.project({ ...base, metadata: { phase: "start", toolCallId: "skip" } });
      await session.project({ ...base, terminalStatus: "canceled", metadata: {
        phase: "complete", toolCallId: "skip", skippedAfterQuestion: true, detail: "x".repeat(17000),
      } });
      const page = runsRepo.findHistoryPage({ runId: "r1", profile: "mobile" });
      expect(page.toolCalls).toMatchObject([{ status: "canceled", metadata: { skippedAfterQuestion: true } }]);
      await new Promise((r) => setTimeout(r, 400));
      expect(vi.mocked(gitService.captureDiffSnapshot)).not.toHaveBeenCalled();
    });

    it("does not schedule a live diff when end has an error", async () => {
      vi.mocked(couldModifyFiles).mockReturnValue(true);
      vi.mocked(gitService.getHeadSha).mockResolvedValue("sha1");

      const session = makeSession();
      await flushBackground();
      vi.mocked(gitService.captureDiffSnapshot).mockClear();

      await session.project({
        type: "tool_call",
        toolName: "Edit",
        metadata: { phase: "start", toolCallId: "tc-err" },
      } as any);

      await session.project({
        type: "tool_call",
        toolName: "Edit",
        error: "broke",
        metadata: { phase: "end", toolCallId: "tc-err" },
      } as any);

      await new Promise((r) => setTimeout(r, 400));
      expect(vi.mocked(gitService.captureDiffSnapshot)).not.toHaveBeenCalled();
    });
  });

  // ─────────────────────────────────────────────────────────────
  // project — artifact events
  // ─────────────────────────────────────────────────────────────
  // The subagent panel's whole data model hangs on these two columns
  // round-tripping: the spawning call's provider id and the child's link to
  // it. Projected through the real repo into the real (in-memory) DB.
  describe("project — subagent parent linkage", () => {
    it("persists independent MCP task outcomes and files after their tool acknowledgements", async () => {
      const session = makeSession();
      const cs = { runId: "r1", state: { hasAssistantContent: false }, toolCallIndex: new Map(), taskIndex: new Map(),
        permissionMode: createClaudePermissionModeRef("default") } as any;
      const project = async (message: Record<string, unknown>) => {
        for (const event of mapSDKMessage({ session_id: "sdk", uuid: "u", parent_tool_use_id: null, ...message } as any, cs))
          await session.project(event);
      };
      await project({ type: "assistant", message: { role: "assistant", content: ["one", "two"].map((id) => (
        { type: "tool_use", id, name: "mcp__reports__export", input: { id } }
      )) } });
      for (const id of ["one", "two"]) {
        await project({ type: "system", subtype: "task_started", task_id: `task-${id}`, run_id: "001",
          tool_use_id: id, task_type: "mcp_task", description: `Export ${id}` });
        await project({ type: "user", message: { role: "user", content: [
          { type: "tool_result", tool_use_id: id, content: "Running in background" },
        ] } });
      }
      await project({ type: "system", subtype: "task_progress", task_id: "task-one", run_id: "001", summary: "Writing rows" });
      const pending = await runsRepo.findToolCallsByRun("r1");
      expect(pending).toHaveLength(2);
      expect(pending[0].metadata?.task).toMatchObject({ taskType: "mcp_task", status: "running", summary: "Writing rows" });
      const resourceLinks = [{ uri: "https://example.test/one.csv", name: "Export one", mimeType: "text/csv" }];
      await project({ type: "system", subtype: "task_updated", task_id: "task-one", run_id: "001", patch: { status: "completed" } });
      await project({ type: "system", subtype: "task_notification", task_id: "task-one", run_id: "001", status: "completed",
        summary: "Exported 3 rows", output_file: "/tmp/one.output", resource_links: resourceLinks });
      await project({ type: "system", subtype: "task_notification", task_id: "task-two", run_id: "001", status: "failed",
        summary: "Service unavailable" });
      await session.finalize({ status: "succeeded" });
      const calls = await runsRepo.findToolCallsByRun("r1");
      expect(calls[0].metadata?.task).toMatchObject({ taskId: "task-one", status: "completed", summary: "Exported 3 rows",
        outputFile: "/tmp/one.output", resourceLinks });
      expect(calls[1].metadata?.task).toMatchObject({ taskId: "task-two", status: "failed", error: "Service unavailable" });
      expect(calls.every((call) => !call.metadata?.subagent)).toBe(true);
    });

    it.each(["succeeded", "failed", "canceled"] as const)("does not infer MCP task success when its observer ends with %s", async (status) => {
      const session = makeSession();
      await session.project({ type: "tool_call", toolName: "mcp__reports__export", metadata: { phase: "start", toolCallId: "export" } });
      await session.project({ type: "task", phase: "started", taskId: "report", toolCallId: "export", taskType: "mcp_task",
        providerRunId: "001", status: "running", isBackgrounded: true, backgroundActive: true });
      await session.finalize({ status });
      expect((await runsRepo.findToolCallsByRun("r1"))[0].metadata?.task).toMatchObject({
        taskId: "report", status: "stopped", backgroundActive: false,
      });
    });

    it("clears a previous MCP execution's resource links when it resumes", async () => {
      const session = makeSession();
      await session.project({ type: "tool_call", toolName: "mcp__reports__export", metadata: { phase: "start", toolCallId: "export" } });
      const task = { type: "task" as const, taskId: "report", toolCallId: "export", taskType: "mcp_task" };
      await session.project({ ...task, phase: "completed", providerRunId: "001", status: "completed",
        resourceLinks: [{ uri: "https://example.test/old.csv", name: "Old" }] });
      await session.project({ ...task, phase: "started", providerRunId: "002", status: "running" });
      await session.project({ ...task, phase: "completed", providerRunId: "001", status: "completed",
        resourceLinks: [{ uri: "https://example.test/old.csv", name: "Late old result" }] });
      expect((await runsRepo.findToolCallsByRun("r1"))[0].metadata?.task).toMatchObject({ providerRunId: "002", status: "running" });
      expect((await runsRepo.findToolCallsByRun("r1"))[0].metadata?.task).not.toHaveProperty("resourceLinks");
    });

    it.each([undefined, "002"])("does not reopen a settled subagent with execution %s from a late running event", async (providerRunId) => {
      const session = makeSession();
      await session.project({ type: "tool_call", toolName: "Agent", metadata: { phase: "start", toolCallId: "late-running" } });
      const agent = { type: "subagent" as const, agentType: "Explore", parentToolUseId: "late-running", providerRunId };
      await session.project({ ...agent, phase: "completed", result: "Finished" });
      await session.project({ ...agent, phase: "running" });
      expect((await runsRepo.findToolCallsByRun("r1"))[0].metadata?.subagent).toMatchObject({ phase: "completed", result: "Finished" });
    });
    it("reopens task metadata for a new execution even when its subagent event arrived first", async () => {
      const session = makeSession();
      await session.project({ type: "tool_call", toolName: "Agent", metadata: { phase: "start", toolCallId: "crossed-resume" } });
      await session.project({ type: "task", phase: "completed", toolCallId: "crossed-resume", taskId: "agent",
        providerRunId: "002", status: "failed", error: "Old failure" });
      await session.project({ type: "subagent", phase: "running", agentType: "Explore", parentToolUseId: "crossed-resume", providerRunId: "003" });
      expect(((await runsRepo.findToolCallsByRun("r1"))[0].metadata?.task as Record<string, unknown>)?.error).toBeUndefined();
      await session.project({ type: "task", phase: "started", toolCallId: "crossed-resume", taskId: "agent",
        providerRunId: "003", status: "running" });
      const task = (await runsRepo.findToolCallsByRun("r1"))[0].metadata?.task as Record<string, unknown>;
      expect(task).toMatchObject({ phase: "started", status: "running", providerRunId: "003" });
      expect(task.error).toBeUndefined();
    });
    it("keeps a resumed subagent's execution when its previous result arrives late", async () => {
      const session = makeSession();
      await session.project({ type: "tool_call", toolName: "Agent", metadata: { phase: "start", toolCallId: "resumed-agent" } });
      await session.project({ type: "subagent", phase: "failed", agentType: "Explore", parentToolUseId: "resumed-agent",
        providerRunId: "002", error: "Previous failure" });
      await session.project({ type: "subagent", phase: "running", agentType: "Explore", parentToolUseId: "resumed-agent", providerRunId: "003" });
      await session.project({ type: "subagent", phase: "completed", agentType: "Explore", parentToolUseId: "resumed-agent",
        providerRunId: "002", result: "Late previous result" });
      const state = (await runsRepo.findToolCallsByRun("r1"))[0].metadata?.subagent as Record<string, unknown>;
      expect(state).toMatchObject({ phase: "running", providerRunId: "003" });
      expect(state.error).toBeUndefined(); expect(state.result).toBeUndefined();
    });
    it("does not reopen a completed native task when a late running update arrives", async () => {
      const session = makeSession();
      await session.project({ type: "tool_call", toolName: "Agent", metadata: { phase: "start", toolCallId: "settled-task" } });
      await session.project({ type: "task", phase: "completed", toolCallId: "settled-task", taskId: "agent", providerRunId: "002",
        status: "completed", summary: "Finished", usage: { totalTokens: 42 } });
      await session.project({ type: "task", phase: "updated", toolCallId: "settled-task", taskId: "agent", providerRunId: "002",
        status: "running", backgroundActive: false, summary: "Stale progress", error: "Stale error" });
      expect((await runsRepo.findToolCallsByRun("r1"))[0].metadata?.task).toMatchObject({
        phase: "completed", status: "completed", summary: "Finished", usage: { totalTokens: 42 }, backgroundActive: false,
      });
      expect(((await runsRepo.findToolCallsByRun("r1"))[0].metadata?.task as Record<string, unknown>).error).toBeUndefined();
    });
    it("persists native task hierarchy and links child reports to their immediate agent", async () => {
      const session = makeSession();
      await flushBackground();
      const cs = {
        runId: "r1",
        state: { hasAssistantContent: false },
        toolCallIndex: new Map(),
        taskIndex: new Map(),
        permissionMode: createClaudePermissionModeRef("default"),
      } as any;
      async function project(msg: Record<string, unknown>) {
        for (const event of mapSDKMessage(
          { session_id: "sdk", uuid: "u", ...msg } as any,
          cs,
        ))
          await session.project(event);
      }
      await project({
        type: "assistant",
        parent_tool_use_id: null,
        message: {
          role: "assistant",
          content: [
            { type: "tool_use", id: "parent-call", name: "Agent", input: {} },
            { type: "tool_use", id: "child-call", name: "Agent", input: {} },
          ],
        },
      });
      await project({
        type: "system",
        subtype: "task_started",
        task_id: "parent",
        run_id: "001",
        tool_use_id: "parent-call",
        task_type: "local_agent",
      });
      await project({
        type: "system",
        subtype: "task_notification",
        task_id: "parent",
        run_id: "001",
        status: "completed",
      });
      await project({
        type: "system",
        subtype: "task_started",
        task_id: "child",
        run_id: "002",
        tool_use_id: "child-call",
        task_type: "local_agent",
        parent_task_id: "parent",
      });
      await project({
        type: "assistant",
        parent_tool_use_id: null,
        agent_id: "child",
        message: {
          role: "assistant",
          content: [
            { type: "text", text: "Nested report" },
            { type: "tool_use", id: "read", name: "Read", input: {} },
          ],
        },
      });
      const calls = await runsRepo.findToolCallsByRun("r1");
      expect(calls.find((call) => call.toolId === "child-call")).toMatchObject({
        parentToolCallId: "parent-call",
        metadata: {
          isFromSubagent: true,
          task: {
            taskId: "child",
            providerRunId: "002",
            parentTaskId: "parent",
          },
        },
      });
      expect(calls.find((call) => call.toolId === "read")).toMatchObject({
        parentToolCallId: "child-call",
      });
      expect(await runsRepo.findArtifactsByRun("r1")).toContainEqual(
        expect.objectContaining({
          content: "Nested report",
          metadata: expect.objectContaining({
            agentId: "child",
            parentToolUseId: "child-call",
            isFromSubagent: true,
          }),
        }),
      );
      // Membership can remove a parent relationship without an outcome change.
      await project({
        type: "system",
        subtype: "background_tasks_changed",
        tasks: [
          {
            task_id: "child",
            run_id: "002",
            task_type: "local_agent",
            description: "Child",
            ambient: false,
          },
        ],
      });
      const child = (await runsRepo.findToolCallsByRun("r1")).find(
        (call) => call.toolId === "child-call",
      );
      expect(child?.parentToolCallId).toBeNull();
      expect(child?.metadata?.parentToolUseId).toBeUndefined();
      expect(child?.metadata?.task).toMatchObject({
        status: "running",
        backgroundActive: true,
      });
      await session.finalize({ status: "succeeded" });
    });

    it("hydrates native execution ordering and clears the old outcome when the same agent runs again", async () => {
      const id = await runsRepo.insertToolCall({
        accountId: "default",
        runId: "r1",
        providerId: "claude_code",
        toolId: "spawn",
        toolName: "Agent",
        status: "done",
      });
      await runsRepo.updateToolCall(id, {
        metadata: {
          subagent: {
            phase: "failed",
            providerRunId: "002",
            agentId: "agent",
            model: "sonnet",
            error: "Old failure",
            result: "Old result",
          },
          task: {
            phase: "completed",
            taskId: "agent",
            taskType: "local_agent",
            providerRunId: "002",
            status: "failed",
            error: "Old failure",
            outputFile: "/tmp/old.log",
            summary: "Old summary",
          },
        },
      });
      const session = makeSession();
      await flushBackground();
      await session.project({
        type: "task",
        phase: "completed",
        taskId: "agent",
        toolCallId: "spawn",
        providerRunId: "001",
        status: "completed",
      });
      expect(
        (await runsRepo.findToolCallsByRun("r1"))[0].metadata?.task,
      ).toMatchObject({ providerRunId: "002", status: "failed" });
      await session.project({
        type: "task",
        phase: "started",
        taskId: "agent",
        toolCallId: "spawn",
        providerRunId: "003",
        taskType: "local_agent",
        status: "running",
      });
      await session.project({
        type: "subagent",
        phase: "completed",
        agentType: "Explore",
        parentToolUseId: "spawn",
        providerRunId: "002",
        result: "Late old result",
      });
      const call = (await runsRepo.findToolCallsByRun("r1"))[0];
      expect(call.metadata?.task).toMatchObject({
        providerRunId: "003",
        status: "running",
        phase: "started",
      });
      for (const key of ["error", "outputFile", "summary"])
        expect((call.metadata?.task as any)?.[key]).toBeUndefined();
      expect(call.metadata?.subagent).toMatchObject({
        providerRunId: "003",
        phase: "running",
        model: "sonnet",
        agentId: "agent",
      });
      expect((call.metadata?.subagent as any)?.result).toBeUndefined();
      expect((call.metadata?.subagent as any)?.error).toBeUndefined();
      await session.finalize({ status: "succeeded" });
    });

    it("persists full background replacement separately from the task's final outcome", async () => {
      const session = makeSession();
      await flushBackground();
      const cs = {
        runId: "r1",
        state: { hasAssistantContent: false },
        toolCallIndex: new Map(),
        taskIndex: new Map(),
        permissionMode: createClaudePermissionModeRef("default"),
      } as any;
      async function project(msg: Record<string, unknown>) {
        for (const event of mapSDKMessage(
          { session_id: "sdk", uuid: "u", ...msg } as any,
          cs,
        ))
          await session.project(event);
      }
      await project({
        type: "assistant",
        parent_tool_use_id: null,
        message: {
          role: "assistant",
          content: [
            { type: "tool_use", id: "spawn", name: "Agent", input: {} },
          ],
        },
      });
      const background = {
        task_id: "agent",
        run_id: "001",
        task_type: "local_agent",
        description: "Review",
      };
      await project({
        type: "system",
        subtype: "background_tasks_changed",
        tasks: [background],
      });
      await project({
        type: "system",
        subtype: "task_started",
        ...background,
        tool_use_id: "spawn",
      });
      await project({
        type: "system",
        subtype: "background_tasks_changed",
        tasks: [],
      });
      expect(
        (await runsRepo.findToolCallsByRun("r1"))[0].metadata?.task,
      ).toMatchObject({ status: "running", backgroundActive: false });
      await project({
        type: "system",
        subtype: "task_notification",
        task_id: "agent",
        run_id: "001",
        status: "failed",
        summary: "Actual failure",
      });
      await project({
        type: "system",
        subtype: "background_tasks_changed",
        tasks: [],
      });
      await session.finalize({ status: "succeeded" });
      expect(
        (await runsRepo.findToolCallsByRun("r1"))[0].metadata?.task,
      ).toMatchObject({
        status: "failed",
        error: "Actual failure",
        backgroundActive: false,
      });
    });

    it("persists provider call ids and parent linkage end-to-end", async () => {
      const session = makeSession();
      await flushBackground();

      await session.project({
        type: "tool_call",
        toolName: "Agent",
        metadata: { phase: "start", toolCallId: "toolu_parent" },
      } as any);
      await session.project({
        type: "tool_call",
        toolName: "Read",
        metadata: {
          phase: "start",
          toolCallId: "toolu_child",
          parentToolUseId: "toolu_parent",
          isFromSubagent: true,
        },
      } as any);

      const calls = await runsRepo.findToolCallsByRun("r1");
      const parent = calls.find((c) => c.toolId === "toolu_parent");
      const child = calls.find((c) => c.toolId === "toolu_child");
      expect(parent).toBeDefined();
      expect(parent?.parentToolCallId).toBeNull();
      expect(child?.parentToolCallId).toBe("toolu_parent");
    });
  });

  describe("project — artifact events", () => {
    it("keeps a new streamed answer in its queued turn while the prompt boundary is still preparing", async () => {
      const session = makeSession();
      await flushBackground();
      const queued = session.project({ type: "artifact", kind: "user-prompt", content: "Follow up",
        metadata: { source: "user", delivery: "queue", clientUserMessageId: "next-stream-turn" } });
      await session.project({ type: "artifact", kind: "report", content: "New answer", ephemeral: true,
        streamId: "next-turn-stream", metadata: { source: "agent_message_streaming" } });
      await queued;
      await session.project({ type: "artifact", kind: "report", content: "New answer", streamId: "next-turn-stream" });
      const turns = await runsRepo.findTurnsByRun("r1");
      const answer = (await runsRepo.findArtifactsByRun("r1")).find((artifact) => artifact.content === "New answer");
      expect(turns).toHaveLength(2);
      expect(answer?.metadata?.turnId).toBe(turns.at(-1)!.id);
    });
    it("inserts an artifact for non-ephemeral events", async () => {
      const session = makeSession();
      await flushBackground();

      await session.project({
        type: "artifact",
        kind: "file",
        path: "/src/index.ts",
        content: "export {}",
        metadata: {},
      } as any);

      const artifacts = await runsRepo.findArtifactsByRun("r1");
      const file = artifacts.find((a) => a.kind === "file");
      expect(file).toBeTruthy();
      expect(file!.path).toBe("/src/index.ts");
    });

    it("streams Codex MCP progress without adding history rows or replacing the tool result", async () => {
      const session = makeSession();
      const state = createCodexEventRunState("thread", { workspaceId: "w1", rootPath: null, runId: "r1" });
      const mapper = createCodexEventMapper({ getRunState: () => state });
      const received: RunEphemeralEvent["event"][] = [];
      const off = registerEventSink({ kind: "test", send(channel, payload) {
        if (channel === CHANNELS.runs.ephemeralEvent) received.push((payload as RunEphemeralEvent).event);
      } });
      const item = { type: "mcpToolCall", server: "reports", tool: "export", id: "export-1" };
      const send = async (method: string, params: object) => {
        for (const event of mapper.mapNotification(method, { threadId: "thread", turnId: "turn", ...params }, "r1")) {
          await session.project(event);
        }
      };
      try {
        await send("item/started", { item });
        await send("item/mcpToolCall/progress", { itemId: item.id, message: "Reading" });
        await send("item/mcpToolCall/progress", { itemId: item.id, message: "Writing" });
        const [running] = await runsRepo.findToolCallsByRun("r1");
        expect(running).toMatchObject({ status: "running", metadata: { toolCallId: item.id, codexItemType: "mcp_tool_call" } });
        const result = { content: [{ type: "text", text: "Ready" }] };
        await send("item/completed", { item: { ...item, result } });
        await session.finalize({ status: "succeeded" });
        expect(received.map((event) => event.content)).toEqual(["Reading", "Writing", ""]);
        expect(new Set(received.map((event) => event.streamId)).size).toBe(1);
        expect(await runsRepo.findArtifactsByRun("r1")).toEqual([]);
        expect(await runsRepo.findToolCallsByRun("r1")).toMatchObject([{ id: running.id, status: "done", output: result }]);
      } finally { off(); }
    });

    it("does not insert an artifact for ephemeral events", async () => {
      const session = makeSession();
      await flushBackground();

      await session.project({
        type: "artifact",
        kind: "file",
        path: "/stream",
        content: "chunk",
        ephemeral: true,
        metadata: {},
      } as any);

      const artifacts = await runsRepo.findArtifactsByRun("r1");
      expect(artifacts.filter((a) => a.kind === "file")).toHaveLength(0);
    });

    it("starts a new turn on user-prompt artifact", async () => {
      const session = makeSession();
      await flushBackground();

      await session.project({
        type: "artifact",
        kind: "result",
        content: "follow-up question",
        metadata: { kind: "user-prompt" },
      } as any);

      const turns = await runsRepo.findTurnsByRun("r1");
      const indexes = turns.map((t) => t.turnIndex).sort();
      expect(indexes).toEqual([0, 1]);
      const prompt = (await runsRepo.findArtifactsByRun("r1")).find((artifact) => artifact.content === "follow-up question");
      expect(prompt?.metadata?.turnId).toBe(turns[1].id);
    });

    it("stores the resolved model on the active turn", async () => {
      const session = makeSession();

      // Project immediately to cover the acquisition/initial-turn insertion race.
      await session.project({
        type: "artifact",
        kind: "user-prompt",
        content: "do the thing",
        metadata: { source: "user", model: "gpt-5.6-terra" },
      } as any);

      const turns = await runsRepo.findTurnsByRun("r1");
      expect(turns).toHaveLength(1);
      expect(turns[0].model).toBe("gpt-5.6-terra");
    });
  });

  // ─────────────────────────────────────────────────────────────
  // project — other events
  // ─────────────────────────────────────────────────────────────
  describe("project — other events", () => {
    it("inserts a prompt_suggestion artifact", async () => {
      const session = makeSession();
      await flushBackground();

      await session.project({
        type: "prompt_suggestion",
        suggestion: "Try asking about X",
        ts: Date.now(),
      } as any);

      const artifacts = await runsRepo.findArtifactsByRun("r1");
      const ps = artifacts.find((a) => a.kind === "prompt_suggestion");
      expect(ps).toBeTruthy();
      expect(ps!.content).toBe("Try asking about X");
    });

    it("persists the latest structured plan on the active turn without replacing metadata", async () => {
      const session = makeSession();
      await flushBackground();
      const [activeTurn] = await runsRepo.findTurnsByRun("r1");
      await runsRepo.updateTurn(activeTurn.id, {
        metadata: { existing: "keep" },
      });

      await session.project({
        type: "plan_update",
        providerTurnId: "turn-provider-1",
        explanation: "Implementing",
        steps: [
          { step: "Inspect", status: "completed" },
          { step: "Implement", status: "in_progress" },
        ],
        ts: 123,
      });

      const [persistedTurn] = await runsRepo.findTurnsByRun("r1");
      expect(persistedTurn.metadata).toEqual({
        existing: "keep",
        codexPlan: {
          providerTurnId: "turn-provider-1",
          explanation: "Implementing",
          steps: [
            { step: "Inspect", status: "completed" },
            { step: "Implement", status: "in_progress" },
          ],
          updatedAt: 123,
        },
      });
    });

    it("waits for initial turn creation when a plan update arrives immediately", async () => {
      const session = makeSession();

      await session.project({
        type: "plan_update",
        providerTurnId: "turn-provider-early",
        steps: [{ step: "Start", status: "in_progress" }],
        ts: 456,
      });

      const [persistedTurn] = await runsRepo.findTurnsByRun("r1");
      expect(persistedTurn.metadata?.codexPlan).toEqual({
        providerTurnId: "turn-provider-early",
        steps: [{ step: "Start", status: "in_progress" }],
        updatedAt: 456,
      });
    });

    // Subagent and background-task detail attaches to the tool call that
    // spawned it, rather than creating a second row for the same work.
    it("attaches subagent detail to the spawning tool call's metadata", async () => {
      const session = makeSession();
      await flushBackground();

      await session.project({
        type: "tool_call",
        toolName: "Agent",
        input: { subagent_type: "general-purpose" },
        metadata: { phase: "start", toolCallId: "toolu_agent" },
      } as any);

      await session.project({
        type: "subagent",
        phase: "invoked",
        agentType: "general-purpose",
        agentId: "a26e6cd0",
        parentToolUseId: "toolu_agent",
        model: "gpt-6.1-sol",
        reasoningEffort: "ultra",
        role: "reviewer",
        agentPath: "/root/review",
        ts: 900,
      });

      await session.project({
        type: "subagent",
        phase: "completed",
        agentType: "general-purpose",
        agentId: "a26e6cd0",
        parentToolUseId: "toolu_agent",
        result: "Counted 42 files",
        ts: 999,
      } as any);

      const [call] = await runsRepo.findToolCallsByRun("r1");
      expect(call.metadata?.subagent).toEqual({
        phase: "completed",
        agentType: "general-purpose",
        agentId: "a26e6cd0",
        result: "Counted 42 files",
        updatedAt: 999,
        invokedAt: 900,
        model: "gpt-6.1-sol",
        reasoningEffort: "ultra",
        role: "reviewer",
        agentPath: "/root/review",
      });
    });

    // The regression that motivated resolvedToolCalls: a backgrounded command
    // reports its real outcome only after the foreground call already returned
    // "running in background", so the anchor must outlive tool call completion.
    it("attaches task detail after the spawning tool call already completed", async () => {
      const session = makeSession();
      await flushBackground();

      await session.project({
        type: "tool_call",
        toolName: "Bash",
        input: { command: "sleep 45 && echo finished-ok" },
        metadata: { phase: "start", toolCallId: "toolu_bash" },
      } as any);
      await session.project({
        type: "tool_call",
        toolName: "Bash",
        output: "Command running in background with ID: bflwfagyw",
        metadata: { phase: "complete", toolCallId: "toolu_bash" },
      } as any);

      await session.project({
        type: "task",
        phase: "completed",
        taskId: "bflwfagyw",
        toolCallId: "toolu_bash",
        status: "completed",
        summary: "sleep 45 && echo finished-ok",
        outputFile: "/tmp/claude-task-bflwfagyw.log",
        ts: 1234,
      } as any);

      const [call] = await runsRepo.findToolCallsByRun("r1");
      expect(call.status).toBe("done");
      expect(call.metadata?.task).toMatchObject({
        phase: "completed",
        taskId: "bflwfagyw",
        status: "completed",
        outputFile: "/tmp/claude-task-bflwfagyw.log",
      });
    });

    it("merges successive task phases instead of overwriting", async () => {
      const session = makeSession();
      await flushBackground();

      await session.project({
        type: "tool_call",
        toolName: "Agent",
        metadata: { phase: "start", toolCallId: "toolu_agent" },
      } as any);

      await session.project({
        type: "task",
        phase: "started",
        taskId: "t1",
        toolCallId: "toolu_agent",
        status: "running",
        taskType: "local_agent",
        ts: 1,
      } as any);
      await session.project({
        type: "task",
        phase: "progress",
        taskId: "t1",
        toolCallId: "toolu_agent",
        status: "running",
        lastToolName: "Bash",
        ts: 2,
      } as any);

      const [call] = await runsRepo.findToolCallsByRun("r1");
      // taskType came from the earlier phase and must survive the later patch.
      expect(call.metadata?.task).toMatchObject({
        phase: "progress",
        taskType: "local_agent",
        lastToolName: "Bash",
        updatedAt: 2,
      });
    });

    it("ignores task events whose tool call was never projected", async () => {
      const session = makeSession();
      await flushBackground();

      await session.project({
        type: "task",
        phase: "completed",
        taskId: "orphan",
        toolCallId: "toolu_unknown",
        status: "completed",
      } as any);

      expect(await runsRepo.findToolCallsByRun("r1")).toHaveLength(0);
    });

    it("treats status event as a no-op (no DB write)", async () => {
      const session = makeSession();
      await flushBackground();
      const before = await runsRepo.findArtifactsByRun("r1");

      await session.project({
        type: "status",
        status: "running",
      } as any);

      const after = await runsRepo.findArtifactsByRun("r1");
      expect(after).toHaveLength(before.length);
    });
  });

  // ─────────────────────────────────────────────────────────────
  // project — after finalize
  // ─────────────────────────────────────────────────────────────
  describe("project — after finalize", () => {
    it("silently drops events after finalize", async () => {
      const session = makeSession();
      await flushBackground();

      await session.finalize({ status: "succeeded" });

      await session.project({
        type: "log",
        message: "late event",
        level: "info",
        ts: Date.now(),
      } as any);

      const artifacts = await runsRepo.findArtifactsByRun("r1");
      expect(artifacts.find((a) => a.content === "late event")).toBeFalsy();
    });
  });

  // ─────────────────────────────────────────────────────────────
  // finalize
  // ─────────────────────────────────────────────────────────────
  describe("finalize", () => {
    it.each(["succeeded", "failed", "canceled"] as const)("replaces a live Codex draft and clears incomplete drafts before %s", async (status) => {
      const session = makeSession();
      const received: Array<RunEphemeralEvent["event"] | string> = [];
      const off = registerEventSink({
        kind: "test",
        send(channel, payload) {
          if (channel === "runs:ephemeralEvent") received.push((payload as RunEphemeralEvent).event);
          if (channel === "runs:statusChanged") received.push((payload as { status: string }).status);
        },
      });
      const preview = { type: "artifact" as const, kind: "report", ephemeral: true, requiresCompletedItem: true,
        streamId: "codex-message", metadata: { source: "agent_message_streaming" } };
      try {
        await session.project({ ...preview, content: "Preview" });
        await session.project({ ...preview, content: "Preview so far" });
        await session.project({ ...preview, streamId: "unfinished-message", content: "Incomplete draft" });
        expect(await runsRepo.findArtifactsByRun("r1")).toEqual([]);

        const { streamId } = received[0] as RunEphemeralEvent["event"];
        const unfinishedID = (received[2] as RunEphemeralEvent["event"]).streamId;
        await session.project({ type: "artifact", kind: "report", streamId: preview.streamId,
          content: "Codex blocked this response.", metadata: { source: "agent_message" } });
        await session.finalize({ status });

        expect(received).toEqual([
          expect.objectContaining({ content: "Preview", streamId }),
          expect.objectContaining({ content: "Preview so far", streamId }),
          expect.objectContaining({ content: "Incomplete draft", streamId: unfinishedID }),
          expect.objectContaining({ content: "Codex blocked this response.", streamId,
            metadata: expect.objectContaining({ source: "agent_message_streaming", streaming: false }) }),
          expect.objectContaining({ content: "", streamId: unfinishedID }),
          status,
        ]);
        expect(streamId).not.toBe(unfinishedID);
        expect(await runsRepo.findArtifactsByRun("r1")).toEqual([expect.objectContaining({
          content: "Codex blocked this response.", metadata: expect.objectContaining({ streamId, source: "agent_message" }),
        })]);
      } finally { off(); }
    });

    it("recovers the full final report after its database write fails", async () => {
      const session = makeSession();
      await session.project({ type: "artifact", kind: "report", ephemeral: true, streamId: "failed-report",
        content: "Partial", metadata: { source: "agent_message_streaming" } });
      const insert = vi.spyOn(runsRepo, "insertArtifact").mockRejectedValueOnce(new Error("Database busy"));
      try {
        await expect(session.project({ type: "artifact", kind: "report", streamId: "failed-report", content: "Complete final answer" })).rejects.toThrow("Database busy");
        await session.finalize({ status: "failed" });
        expect((await runsRepo.findArtifactsByRun("r1")).map((artifact) => artifact.content)).toEqual(["Complete final answer"]);
      } finally { insert.mockRestore(); }
    });
    it("does not retire a replacement stream when a duplicate previous final report arrives", async () => {
      const session = makeSession();
      const live = { type: "artifact" as const, kind: "report", streamId: "reused-final", ephemeral: true,
        metadata: { source: "agent_message_streaming" } };
      await session.project({ ...live, content: "First answer" });
      const final = { type: "artifact" as const, kind: "report", streamId: live.streamId, content: "First answer" };
      await session.project(final);
      await session.project({ ...live, content: "Second answer" });
      await session.project(final);
      await session.finalize({ status: "canceled" });
      expect((await runsRepo.findArtifactsByRun("r1")).map((artifact) => artifact.content)).toEqual(["First answer", "Second answer"]);
    });
    it("persists an identified final report once when the provider repeats completion", async () => {
      const session = makeSession();
      await session.project({ type: "artifact", kind: "report", ephemeral: true, streamId: "report-once",
        content: "Final answer", metadata: { source: "agent_message_streaming" } });
      const final = { type: "artifact" as const, kind: "report", streamId: "report-once", content: "Final answer" };
      await Promise.all([session.project(final), session.project(final)]);
      await session.project(final);
      const reports = (await runsRepo.findArtifactsByRun("r1")).filter((artifact) => artifact.kind === "report");
      expect(reports).toHaveLength(1);
    });
    it("preserves a reported zero USD cost and zero tokens on the completed turn", async () => {
      const session = makeSession();
      await flushBackground();
      await session.finalize({
        status: "succeeded",
        usage: {
          totalCostUsd: 0,
          inputTokens: 0,
          outputTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
        },
      });
      const [turn] = await runsRepo.findTurnsByRun("r1");
      expect(turn).toMatchObject({
        status: "completed",
        costMicros: 0,
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
      });
    });

    it.each([false, true])(
      "does not recover raw Codex follow-ups after their completed message (suggestions only: %s)",
      async (suggestionsOnly) => {
        const session = makeSession();
        await flushBackground();
        const state = createCodexEventRunState("thread-parent", { workspaceId: "w1", rootPath: null, runId: "r1" });
        const mapper = createCodexEventMapper({
          getRunState: () => state,
          onParentThreadStarted: vi.fn(),
          getDefaultModel: () => "gpt-fixture",
        });
        const directives = [
          '- :codex-followup[Metni güçlendir]{prompt="CV’min metnini daha kısa ve güçlü şekilde yeniden yaz."}',
          '- :codex-followup[Mobil role uyarla]{prompt="CV’mi mobil rol için düzenle."}',
          '- :codex-followup[Etkiyi ortaya çıkar]{prompt="Deneyimlerim hakkında hedefli sorular sor."}',
        ].join("\n");
        const text = suggestionsOnly
          ? directives
          : `CV için önerilerim.\n:codex-file-citation{purpose="source" path="/tmp/cv.pdf"}\n\n${directives}`;
        for (const event of mapper.mapNotification(
          "item/agentMessage/delta",
          {
            threadId: "thread-parent",
            itemId: "message-final",
            delta: text,
          },
          "r1",
        ))
          await session.project(event);
        for (const event of mapper.mapNotification(
          "item/completed",
          {
            threadId: "thread-parent",
            item: { id: "message-final", type: "agentMessage", text },
          },
          "r1",
        ))
          await session.project(event);
        await session.finalize({ status: "succeeded" });

        const artifacts = await runsRepo.findArtifactsByRun("r1");
        expect(
          artifacts
            .filter((artifact) => artifact.kind === "report")
            .map((artifact) => artifact.content),
        ).toEqual(
          suggestionsOnly ? [] : ["CV için önerilerim. [cv.pdf](/tmp/cv.pdf)"],
        );
        expect(
          artifacts
            .slice(-3)
            .map((artifact) => [artifact.kind, artifact.metadata?.label]),
        ).toEqual(
          ["Metni güçlendir", "Mobil role uyarla", "Etkiyi ortaya çıkar"].map(
            (label) => ["prompt_suggestion", label],
          ),
        );
        if (!suggestionsOnly) {
          expect(artifacts[0].metadata?.streamId).toEqual(
            expect.stringContaining("codex-msg-r1-message-final-"),
          );
        }
      },
    );

    it.each(["canceled", "failed", "succeeded"] as const)(
      "preserves the latest streamed answer before publishing %s",
      async (status) => {
        const session = makeSession();
        await flushBackground();
        const atStatus: Array<ReturnType<typeof runsRepo.findArtifactsByRun>> =
          [];
        const off = registerEventSink({
          kind: "test",
          send: (channel, payload) => {
            if (
              channel === "runs:statusChanged" &&
              (payload as { status: string }).status === status
            ) {
              atStatus.push(runsRepo.findArtifactsByRun("r1"));
            }
          },
        });
        try {
          for (const content of [
            "First chunk",
            "Received answer ".repeat(1000),
          ]) {
            await session.project({
              type: "artifact",
              kind: "report",
              content,
              ephemeral: true,
              streamId: "native-message",
              metadata: { source: "agent_message_streaming" },
            });
          }
          expect(await runsRepo.findArtifactsByRun("r1")).toEqual([]);
          await session.finalize({ status });
          await session.finalize({ status });
          const artifacts = await runsRepo.findArtifactsByRun("r1");
          expect(artifacts).toHaveLength(1);
          expect(artifacts[0]).toMatchObject({
            kind: "report",
            content: "Received answer ".repeat(1000),
            metadata: {
              streaming: false,
              interrupted: status !== "succeeded",
              streamId: expect.stringContaining("native-message-"),
            },
          });
          expect(atStatus).toHaveLength(1);
          expect(await atStatus[0]).toEqual(artifacts);
        } finally {
          off();
        }
      },
    );

    it("does not recover completed messages, cleared previews, thinking, or tool status", async () => {
      const session = makeSession();
      await flushBackground();
      await session.project({
        type: "artifact",
        kind: "report",
        content: "Complete",
        ephemeral: true,
        streamId: "done",
        metadata: { source: "agent_message_streaming" },
      });
      await session.project({
        type: "artifact",
        kind: "report",
        content: "Complete answer",
        metadata: { source: "assistant.message" },
      });
      await session.project({
        type: "artifact",
        kind: "report",
        content: "Cleared",
        ephemeral: true,
        streamId: "cleared",
        metadata: { source: "agent_message_streaming" },
      });
      await session.project({
        type: "artifact",
        kind: "report",
        content: "",
        ephemeral: true,
        streamId: "cleared",
        metadata: { source: "agent_message_streaming" },
      });
      for (const source of [
        "agent_thinking_streaming",
        "agent_thought_streaming",
        "codex_cmd_streaming",
        "codex_plan_streaming",
      ]) {
        await session.project({
          type: "artifact",
          kind: "report",
          content: "Status",
          ephemeral: true,
          streamId: source,
          metadata: { source },
        });
      }
      await session.finalize({ status: "canceled" });
      expect(await runsRepo.findArtifactsByRun("r1")).toEqual([
        expect.objectContaining({
          content: "Complete answer",
          metadata: expect.objectContaining({
            streamId: expect.stringContaining("done-"),
          }),
        }),
      ]);
    });

    it("gives reused provider block ids a new identity and preserves the interrupted block", async () => {
      const session = makeSession();
      await flushBackground();
      for (const content of ["First answer", "Second answer"]) {
        await session.project({
          type: "artifact",
          kind: "report",
          content,
          ephemeral: true,
          streamId: "reused-block",
          metadata: { source: "agent_message_streaming" },
        });
        if (content === "First answer")
          await session.project({
            type: "artifact",
            kind: "report",
            content,
            metadata: { source: "assistant.message" },
          });
      }
      await session.finalize({ status: "canceled" });
      const artifacts = await runsRepo.findArtifactsByRun("r1");
      expect(artifacts.map((artifact) => artifact.content)).toEqual([
        "First answer",
        "Second answer",
      ]);
      expect(artifacts[0].metadata?.streamId).not.toBe(
        artifacts[1].metadata?.streamId,
      );
      expect(artifacts[1].metadata?.interrupted).toBe(true);
    });

    it("waits for an in-flight final message insert instead of duplicating the live answer", async () => {
      const session = makeSession();
      await flushBackground();
      await session.project({
        type: "artifact",
        kind: "report",
        content: "Partial",
        ephemeral: true,
        streamId: "message",
        metadata: { source: "agent_message_streaming" },
      });
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const original = runsRepo.insertArtifact.bind(runsRepo);
      const insert = vi
        .spyOn(runsRepo, "insertArtifact")
        .mockImplementation(async (params) => {
          await gate;
          return original(params);
        });
      try {
        const writing = session.project({
          type: "artifact",
          kind: "report",
          content: "Full answer",
          metadata: { streamId: "message" },
        });
        const finishing = session.finalize({ status: "canceled" });
        expect((await runsRepo.findRunById("r1"))?.status).toBe("running");
        release();
        await Promise.all([writing, finishing]);
        expect(insert).toHaveBeenCalledTimes(1);
        expect(await runsRepo.findArtifactsByRun("r1")).toEqual([
          expect.objectContaining({ content: "Full answer" }),
        ]);
      } finally {
        release();
        insert.mockRestore();
      }
    });
    it("retains a new message when a reused native stream id arrives during the previous final write", async () => {
      const session = makeSession();
      await flushBackground();
      const live = { type: "artifact" as const, kind: "report", ephemeral: true, streamId: "reused-inflight",
        metadata: { source: "agent_message_streaming" } };
      await session.project({ ...live, content: "First answer" });
      let release!: () => void;
      const gate = new Promise<void>((resolve) => { release = resolve; });
      const original = runsRepo.insertArtifact.bind(runsRepo);
      const insert = vi.spyOn(runsRepo, "insertArtifact").mockImplementationOnce(async (input) => { await gate; return original(input); });
      const final = session.project({ type: "artifact", kind: "report", streamId: live.streamId,
        content: "First answer", metadata: { source: "assistant.message" } });
      try {
        await vi.waitFor(() => expect(insert).toHaveBeenCalledTimes(1));
        await session.project({ ...live, content: "Second answer" });
        release(); await final;
        await session.finalize({ status: "canceled" });
        const reports = (await runsRepo.findArtifactsByRun("r1")).filter((artifact) => artifact.kind === "report");
        expect(reports.map((artifact) => artifact.content)).toEqual(["First answer", "Second answer"]);
        expect(reports[0].metadata?.streamId).not.toBe(reports[1].metadata?.streamId);
      } finally { release(); await final; insert.mockRestore(); }
    });

    it("updates run status to the result status", async () => {
      const session = makeSession();
      await flushBackground();

      await session.finalize({ status: "succeeded" });

      const run = await runsRepo.findRunById("r1");
      expect(run!.status).toBe("succeeded");
      expect(run!.endedAt).toBeTruthy();
    });

    it("writes lastError on failed finalize", async () => {
      const session = makeSession();
      await flushBackground();

      await session.finalize({ status: "failed", summary: "kaboom" });

      const run = await runsRepo.findRunById("r1");
      expect(run!.status).toBe("failed");
      expect(run!.lastError).toBe("kaboom");
    });

    it("is idempotent — second call is a no-op", async () => {
      const session = makeSession();
      await flushBackground();

      await session.finalize({ status: "succeeded" });
      await session.finalize({
        status: "failed",
        summary: "second call should not win",
      });

      const run = await runsRepo.findRunById("r1");
      expect(run!.status).toBe("succeeded");
    });

    it("unregisters from the registry", async () => {
      const session = makeSession();
      expect(runSessionRegistry.get("r1")).toBe(session);
      await flushBackground();

      await session.finalize({ status: "succeeded" });
      expect(runSessionRegistry.get("r1")).toBeUndefined();
    });

    it("drains an accepted tool event before publishing completion and releasing its session", async () => {
      const session = makeSession();
      await flushBackground();
      let release!: () => void;
      let entered!: () => void;
      const gate = new Promise<void>((resolve) => { release = resolve; });
      const started = new Promise<void>((resolve) => { entered = resolve; });
      const original = runsRepo.insertToolCall.bind(runsRepo);
      const insert = vi.spyOn(runsRepo, "insertToolCall").mockImplementation(async (payload) => {
        entered();
        await gate;
        return original(payload);
      });
      const writing = session.project({ type: "tool_call", toolName: "Bash",
        metadata: { phase: "start", toolCallId: "pending-write" } });
      await started;
      const closing = session.finalize({ status: "succeeded" });
      try {
        await flushBackground();
        expect((await runsRepo.findRunById("r1"))?.status).toBe("running");
        expect(runSessionRegistry.get("r1")).toBe(session);
        release();
        await Promise.all([writing, closing]);
        expect(await runsRepo.findToolCallsByRun("r1")).toEqual([
          expect.objectContaining({ status: "done" }),
        ]);
        expect(runSessionRegistry.get("r1")).toBeUndefined();
      } finally {
        release();
        await Promise.all([writing, closing]);
        insert.mockRestore();
      }
    });

    it("closes orphaned tool calls as done on succeeded finalize", async () => {
      const session = makeSession();
      await flushBackground();

      await session.project({
        type: "tool_call",
        toolName: "Bash",
        metadata: { phase: "start", toolCallId: "tc-orphan" },
      } as any);
      // Never sent end event

      await session.finalize({ status: "succeeded" });

      const calls = await runsRepo.findToolCallsByRun("r1");
      expect(calls).toHaveLength(1);
      expect(calls[0].status).toBe("done");
    });

    it("closes orphaned tool calls as error on failed finalize", async () => {
      const session = makeSession();
      await flushBackground();

      await session.project({
        type: "tool_call",
        toolName: "Bash",
        metadata: { phase: "start", toolCallId: "tc-orphan" },
      } as any);

      await session.finalize({ status: "failed", summary: "boom" });

      const calls = await runsRepo.findToolCallsByRun("r1");
      expect(calls[0].status).toBe("error");
    });

    // A spawn-style call (Codex) is "done" the moment the agent starts, so an
    // aborted run would otherwise leave its subagent metadata at "invoked" —
    // showing a running agent forever in the session panel.
    it.each([
      ["succeeded", "completed"],
      ["canceled", "stopped"],
      ["failed", "stopped"],
    ] as const)(
      "settles unfinished subagents on %s finalize as %s",
      async (runStatus, expectedPhase) => {
        const session = makeSession();
        await flushBackground();

        await session.project({
          type: "tool_call",
          toolName: "spawnAgent",
          metadata: { phase: "start", toolCallId: "spawn-1" },
        } as any);
        await session.project({
          type: "tool_call",
          toolName: "spawnAgent",
          output: {},
          metadata: { phase: "complete", toolCallId: "spawn-1" },
        } as any);
        await session.project({
          type: "subagent",
          phase: "invoked",
          agentType: "security_review",
          parentToolUseId: "spawn-1",
        } as any);

        await session.finalize(
          runStatus === "failed"
            ? { status: runStatus, summary: "boom" }
            : { status: runStatus },
        );

        const calls = await runsRepo.findToolCallsByRun("r1");
        const subagent = (calls[0].metadata as Record<string, any>)?.subagent;
        expect(subagent?.phase).toBe(expectedPhase);
      },
    );

    // The resumed-agent case: after a continue, an agent's live state lives on
    // its SendMessage continuation row, which carries `metadata.task` and no
    // `metadata.subagent` at all. Settling only the latter left those rows
    // reading "running" forever — and the panel folds a continuation's state
    // onto the agent it continues, so the whole agent looked alive after the
    // run that resumed it was stopped.
    it.each([
      ["succeeded", "completed"],
      ["canceled", "stopped"],
    ] as const)(
      "settles an unfinished task lifecycle on %s finalize as %s",
      async (runStatus, expectedStatus) => {
        const session = makeSession();
        await flushBackground();

        await session.project({
          type: "tool_call",
          toolName: "SendMessage",
          input: { to: "agent-1", message: "Resume, finish the review" },
          metadata: { phase: "start", toolCallId: "send-1" },
        } as any);
        await session.project({
          type: "task",
          phase: "started",
          toolCallId: "send-1",
          taskId: "task-1",
          status: "running",
          taskType: "local_agent",
          subagentType: "security_review",
        } as any);

        await session.finalize({ status: runStatus });

        const calls = await runsRepo.findToolCallsByRun("r1");
        const task = (calls[0].metadata as Record<string, any>)?.task;
        expect(task?.status).toBe(expectedStatus);
        // The sweep patches, never replaces — identity fields survive.
        expect(task?.subagentType).toBe("security_review");
      },
    );

    it("re-arms an existing Codex spawn row from a continued session", async () => {
      const initial = makeSession();
      await flushBackground();

      await initial.project({
        type: "tool_call",
        toolName: "spawnAgent",
        metadata: { phase: "start", toolCallId: "spawn-1" },
      } as any);
      await initial.project({
        type: "tool_call",
        toolName: "spawnAgent",
        output: {},
        metadata: { phase: "complete", toolCallId: "spawn-1" },
      } as any);
      await initial.project({
        type: "subagent",
        phase: "invoked",
        agentType: "scout",
        agentId: "thread-child",
        parentToolUseId: "spawn-1",
      } as any);
      await initial.finalize({ status: "canceled" });

      const continued = makeSession();
      await flushBackground();
      await continued.project({
        type: "subagent",
        phase: "running",
        agentType: "scout",
        agentId: "thread-child",
        parentToolUseId: "spawn-1",
      } as any);

      let calls = await runsRepo.findToolCallsByRun("r1");
      expect((calls[0].metadata as Record<string, any>)?.subagent?.phase).toBe(
        "running",
      );

      await continued.project({
        type: "subagent",
        phase: "completed",
        agentType: "scout",
        agentId: "thread-child",
        parentToolUseId: "spawn-1",
        result: "Continued child result",
      } as any);
      calls = await runsRepo.findToolCallsByRun("r1");
      expect(
        (calls[0].metadata as Record<string, any>)?.subagent,
      ).toMatchObject({
        phase: "completed",
        result: "Continued child result",
      });
    });

    it.each(["completed", "failed", "killed", "stopped"] as const)(
      "leaves a task the provider already resolved as %s alone",
      async (status) => {
        const session = makeSession();
        await flushBackground();

        await session.project({
          type: "tool_call",
          toolName: "Bash",
          metadata: { phase: "start", toolCallId: "bash-1" },
        } as any);
        await session.project({
          type: "task",
          phase: "completed",
          toolCallId: "bash-1",
          taskId: "task-1",
          status,
        } as any);

        await session.finalize({ status: "canceled" });

        const calls = await runsRepo.findToolCallsByRun("r1");
        expect((calls[0].metadata as Record<string, any>)?.task?.status).toBe(
          status,
        );
      },
    );

    it("leaves a failed task's own error intact on finalize", async () => {
      const session = makeSession();
      await flushBackground();

      await session.project({
        type: "tool_call",
        toolName: "Agent",
        metadata: { phase: "start", toolCallId: "agent-1" },
      } as any);
      await session.project({
        type: "task",
        phase: "progress",
        toolCallId: "agent-1",
        taskId: "task-1",
        error: "agent exploded",
      } as any);

      await session.finalize({ status: "canceled" });

      const calls = await runsRepo.findToolCallsByRun("r1");
      const task = (calls[0].metadata as Record<string, any>)?.task;
      expect(task?.error).toBe("agent exploded");
      expect(task?.status).toBeUndefined();
    });

    it("leaves already-settled subagents alone on finalize", async () => {
      const session = makeSession();
      await flushBackground();

      await session.project({
        type: "tool_call",
        toolName: "spawnAgent",
        metadata: { phase: "start", toolCallId: "spawn-1" },
      } as any);
      await session.project({
        type: "subagent",
        phase: "failed",
        agentType: "security_review",
        parentToolUseId: "spawn-1",
        error: "agent exploded",
      } as any);

      await session.finalize({ status: "succeeded" });

      const calls = await runsRepo.findToolCallsByRun("r1");
      const subagent = (calls[0].metadata as Record<string, any>)?.subagent;
      expect(subagent?.phase).toBe("failed");
      expect(subagent?.error).toBe("agent exploded");
    });
  });

  // ─────────────────────────────────────────────────────────────
  // abort
  // ─────────────────────────────────────────────────────────────
  describe("abort", () => {
    it("keeps Stop authoritative when a provider emits late events and reports success", async () => {
      vi.mocked(createWorkAdapter).mockReturnValue({ abortRun: vi.fn().mockResolvedValue(undefined) } as any);
      const session = makeSession();
      await flushBackground();

      await session.abort();
      await session.project({ type: "artifact", kind: "report", content: "Late provider response" });
      await session.finalize({ status: "succeeded" });

      expect((await runsRepo.findRunById("r1"))?.status).toBe("canceled");
      expect(await runsRepo.findArtifactsByRun("r1")).not.toEqual(
        expect.arrayContaining([expect.objectContaining({ content: "Late provider response" })]),
      );
      expect(runSessionRegistry.get("r1")).toBeUndefined();
    });

    it("retains a native acceptance receipt arriving during Stop without accepting more output", async () => {
      vi.mocked(createWorkAdapter).mockReturnValue({ abortRun: vi.fn().mockResolvedValue(undefined) } as any);
      const session = makeSession();
      await flushBackground();
      await session.abort();
      const receipt = { type: "artifact" as const, kind: "user-prompt", content: "Already accepted guidance",
        metadata: { clientUserMessageId: "accepted-before-stop", providerTurnId: "native-turn", delivery: "steer" } };

      await session.project(receipt);
      await session.project(receipt);
      await session.project({ type: "artifact", kind: "report", content: "Late response" });
      await session.finalize({ status: "succeeded" });

      expect(await runsRepo.findArtifactsByRun("r1")).toEqual([
        expect.objectContaining({ content: receipt.content, metadata: expect.objectContaining(receipt.metadata) }),
      ]);
      expect(await runsRepo.findTurnsByRun("r1")).toHaveLength(1);
      expect((await runsRepo.findRunById("r1"))?.status).toBe("canceled");
    });

    it("calls adapter.abortRun", async () => {
      const abortRun = vi.fn().mockResolvedValue(undefined);
      vi.mocked(createWorkAdapter).mockReturnValue({ abortRun } as any);

      const session = makeSession();
      await flushBackground();

      await session.abort();

      expect(abortRun).toHaveBeenCalledWith("r1");
    });

    it("is idempotent — second call does not re-signal the adapter", async () => {
      const abortRun = vi.fn().mockResolvedValue(undefined);
      vi.mocked(createWorkAdapter).mockReturnValue({ abortRun } as any);

      const session = makeSession();
      await flushBackground();

      await session.abort();
      await session.abort();

      expect(abortRun).toHaveBeenCalledTimes(1);
    });

    it("does not throw when adapter.abortRun rejects", async () => {
      const abortRun = vi
        .fn()
        .mockRejectedValue(new Error("adapter explosion"));
      vi.mocked(createWorkAdapter).mockReturnValue({ abortRun } as any);

      const session = makeSession();
      await flushBackground();

      await expect(session.abort()).resolves.not.toThrow();
    });

    it("does not signal after finalize", async () => {
      const abortRun = vi.fn().mockResolvedValue(undefined);
      vi.mocked(createWorkAdapter).mockReturnValue({ abortRun } as any);

      const session = makeSession();
      await flushBackground();

      await session.finalize({ status: "succeeded" });
      await session.abort();

      expect(abortRun).not.toHaveBeenCalled();
    });

    it("succeeds when adapter has no abortRun method", async () => {
      vi.mocked(createWorkAdapter).mockReturnValue({} as any);

      const session = makeSession();
      await flushBackground();

      await expect(session.abort()).resolves.not.toThrow();
    });
  });

  // ─────────────────────────────────────────────────────────────
  // updateBaseRef
  // ─────────────────────────────────────────────────────────────
  describe("updateBaseRef", () => {
    const trackingSnapshot = () => {
      vi.mocked(gitService.captureDiffSnapshot).mockImplementation(
        async (_rootPath, baseRef) => ({
          baseRef,
          diffText: "diff",
          files: ["file.ts"],
          untrackedFiles: [],
          shortstat: "1 file changed",
        }),
      );
    };
    const lastSnapshotRef = () => {
      const calls = vi.mocked(gitService.captureDiffSnapshot).mock.calls;
      return calls[calls.length - 1][1];
    };

    it("anchors snapshots to HEAD, not the run-start sha", async () => {
      // The stored diff means "not committed yet". A commit mid-run therefore
      // has to leave it — whether it came from the commit tool, a Bash
      // `git commit`, or a terminal outside the app. Only the first would call
      // updateBaseRef; all three move HEAD, so HEAD is what we follow.
      vi.mocked(gitService.getHeadSha).mockResolvedValue("original-sha");
      trackingSnapshot();

      const session = makeSession();
      await flushBackground(); // initial baseRef captured

      vi.mocked(gitService.getHeadSha).mockResolvedValue("post-commit-sha");

      await session.finalize({ status: "succeeded" });

      expect(lastSnapshotRef()).toBe("post-commit-sha");
    });

    it("falls back to the session baseRef when HEAD is unreadable", async () => {
      // A git hiccup degrades to the old behaviour instead of dropping the diff.
      vi.mocked(gitService.getHeadSha).mockResolvedValue("original-sha");
      trackingSnapshot();

      const session = makeSession();
      await flushBackground();

      session.updateBaseRef("new-sha");
      vi.mocked(gitService.getHeadSha).mockRejectedValue(new Error("git gone"));

      await session.finalize({ status: "succeeded" });

      expect(lastSnapshotRef()).toBe("new-sha");
    });

    it("is a no-op after finalize", async () => {
      const session = makeSession();
      await flushBackground();

      await session.finalize({ status: "succeeded" });

      expect(() => session.updateBaseRef("new-sha")).not.toThrow();
    });
  });
});
