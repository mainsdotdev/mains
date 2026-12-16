import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { createTestDb } from "../../../test/setup-db";
import {
  createAccount,
  createCollection,
  createProvider,
  createWorkspace,
  createRun,
  createSpace,
  createRunTurn,
  createToolCall,
} from "../../../test/factories";
import type { DatabaseInstance } from "../../db/types";
import type Database from "better-sqlite3";

let db: DatabaseInstance;
let _sqlite: Database.Database;
let cleanup: () => void;

vi.mock("../../db/client", () => ({
  getDb: () => db,
}));

import { runsRepo } from "./runs.repo";
import { assistants, assistantTeams } from "../../db/schema";

describe("runsRepo", () => {
  beforeEach(() => {
    ({ db, sqlite: _sqlite, cleanup } = createTestDb());
    createAccount(db, { id: "default" });
    createProvider(db, { id: "claude_code" });
  });

  afterEach(() => {
    cleanup();
  });

  // ─────────────────────────────────────────────────────────────
  // Run Operations
  // ─────────────────────────────────────────────────────────────
  describe("findAllRuns", () => {
    it("returns empty array when no runs", async () => {
      const result = await runsRepo.findAllRuns();
      expect(result).toEqual([]);
    });

    it("returns non-archived runs by default", async () => {
      createRun(db, { id: "r1" });
      createRun(db, { id: "r2" });
      // Manually archive one
      _sqlite.exec(`UPDATE runs SET is_archived = 1 WHERE id = 'r2'`);

      const result = await runsRepo.findAllRuns();
      expect(result).toHaveLength(1);
      expect(result[0].id).toBe("r1");
    });

    it("includes archived when flag set", async () => {
      createRun(db, { id: "r1" });
      createRun(db, { id: "r2" });
      _sqlite.exec(`UPDATE runs SET is_archived = 1 WHERE id = 'r2'`);

      const result = await runsRepo.findAllRuns(100, true);
      expect(result).toHaveLength(2);
    });

    it("respects limit", async () => {
      for (let i = 0; i < 5; i++) {
        createRun(db, { id: `r${i}` });
      }
      const result = await runsRepo.findAllRuns(3);
      expect(result).toHaveLength(3);
    });
  });

  describe("findArchivedRuns", () => {
    it("returns archived runs only", async () => {
      createRun(db, { id: "r1" });
      createRun(db, { id: "r2", isArchived: true });

      const result = await runsRepo.findArchivedRuns();

      expect(result.map((run) => run.id)).toEqual(["r2"]);
    });
  });

  describe("findRunById", () => {
    it("returns run by id", async () => {
      createRun(db, { id: "r1" });
      const result = await runsRepo.findRunById("r1");
      expect(result).not.toBeNull();
      expect(result!.id).toBe("r1");
    });

    it("parses JSON fields", async () => {
      createRun(db, { id: "r1" });
      _sqlite.exec(`UPDATE runs SET config_snapshot = '{"temp":0.5}', tool_policy_snapshot = '{"allow":["Bash"]}' WHERE id = 'r1'`);

      const result = await runsRepo.findRunById("r1");
      expect(result!.configSnapshot).toEqual({ temp: 0.5 });
      expect(result!.toolPolicySnapshot).toEqual({ allow: ["Bash"] });
    });

    it("returns null for non-existent", async () => {
      const result = await runsRepo.findRunById("non-existent");
      expect(result).toBeNull();
    });
  });

  describe("findRunsByAccount", () => {
    it("returns runs for account", async () => {
      createRun(db, { id: "r1", accountId: "default" });
      createAccount(db, { id: "other" });
      createRun(db, { id: "r2", accountId: "other" });

      const result = await runsRepo.findRunsByAccount("default");
      expect(result).toHaveLength(1);
      expect(result[0].id).toBe("r1");
    });
  });

  describe("findRunsByWorkspace", () => {
    it("hides assistant conversations before limiting workspace chats while retaining their repo and lifecycle identity", async () => {
      const ws = createWorkspace(db, { id: "assistant-workspace" });
      db.insert(assistantTeams).values({ id: "team", accountId: "default", name: "Mains" }).run();
      db.insert(assistants).values({ id: "assistant", accountId: "default", teamId: "team", name: "TestFlight", instructions: "Check releases", spaceId: "claude", providerId: "claude_code", mode: "work", model: "model", effort: "high", settings: "{}", spaceSnapshot: "{}" }).run();
      createRun(db, { id: "source-chat", workspaceId: ws.id, createdAt: new Date("2026-11-01") });
      createRun(db, { id: "assistant-chat", assistantId: "assistant", workspaceId: ws.id, createdAt: new Date("2026-11-15") });
      expect((await runsRepo.findRunsByWorkspace(ws.id, { limit: 1 })).map(run => run.id)).toEqual(["source-chat"]);
      expect(await runsRepo.findRunById("assistant-chat")).toMatchObject({ assistantId: "assistant", workspaceId: ws.id });
      expect(await runsRepo.findRunIdsByWorkspaceId(ws.id)).toEqual(expect.arrayContaining(["source-chat", "assistant-chat"]));
    });
    it("returns runs for workspace", async () => {
      const ws = createWorkspace(db, { id: "ws1" });
      createRun(db, { id: "r1", workspaceId: ws.id });
      createRun(db, { id: "r2" });

      const result = await runsRepo.findRunsByWorkspace("ws1");
      expect(result).toHaveLength(1);
    });

    it("filters workspace runs by provider and mode before applying the limit", async () => {
      const ws = createWorkspace(db, { id: "ws-experience" });
      createRun(db, {
        id: "claude-developer",
        workspaceId: ws.id,
        providerId: "claude_code",
        mode: "developer",
      });
      createRun(db, {
        id: "claude-work",
        workspaceId: ws.id,
        providerId: "claude_code",
        mode: "work",
      });
      createRun(db, {
        id: "cursor-work",
        workspaceId: ws.id,
        providerId: "cursor",
        mode: "work",
      });

      const result = await runsRepo.findRunsByWorkspace(ws.id, {
        providerId: "claude_code",
        mode: "work",
        limit: 1,
      });

      expect(result.map((run) => run.id)).toEqual(["claude-work"]);
    });

    it("includes older owned pins alongside the newest workspace chats when requested", async () => {
      const workspace = createWorkspace(db);
      const other = createWorkspace(db);
      const base = { workspaceId: workspace.id, mode: "developer" as const };
      const old = new Date("2026-10-01");
      const fresh = new Date("2026-11-15");
      createRun(db, { ...base, id: "newest", createdAt: fresh });
      createRun(db, { ...base, id: "pin", createdAt: old, pinnedAt: fresh });
      createRun(db, { ...base, id: "ordinary", createdAt: old });
      createRun(db, { ...base, id: "archived-pin", createdAt: old, pinnedAt: fresh, isArchived: true });
      createRun(db, { ...base, id: "other-workspace-pin", workspaceId: other.id, createdAt: old, pinnedAt: fresh });
      createRun(db, { ...base, id: "other-mode-pin", mode: "work", createdAt: old, pinnedAt: fresh });

      const options = { mode: base.mode, limit: 1 };
      expect((await runsRepo.findRunsByWorkspace(workspace.id, options)).map((run) => run.id)).toEqual(["newest"]);
      expect((await runsRepo.findRunsByWorkspace(workspace.id, { ...options, includePinned: true })).map((run) => run.id))
        .toEqual(["newest", "pin"]);
    });
  });

  describe("findRecentRunsByExperience", () => {
    it("returns distinct previous providers in last-use order, skipping current and hidden providers", async () => {
      const scope = { accountId: "default", mode: "developer" as const };
      const workspace = createWorkspace(db, { id: "handoff-project" });
      const run = createRun(db, { ...scope, workspaceId: workspace.id, providerId: "claude_code", status: "running" });
      for (const [turnIndex, handoffProviderId] of ["codex", "cursor", "claude_code", "codex"].entries()) {
        createRunTurn(db, { runId: run.id, turnIndex, metadata: JSON.stringify({ handoffProviderId }) });
      }
      createRunTurn(db, { runId: run.id, turnIndex: 4 });
      expect((await runsRepo.findRecentRunsByExperience(scope))[0].previousProviderIds).toEqual(["cursor", "codex"]);
      expect((await runsRepo.findAllRuns())[0].previousProviderIds).toEqual(["cursor", "codex"]);
      expect((await runsRepo.findAllRuns(100, false, "cursor"))[0].previousProviderIds).toEqual(["codex"]);
      expect((await runsRepo.findPendingRuns("cursor"))[0].previousProviderIds).toEqual(["codex"]);
      expect((await runsRepo.findRunsByWorkspace(workspace.id))[0].previousProviderIds).toEqual(["cursor", "codex"]);
      expect((await runsRepo.findRecentRunsByExperience(scope, "codex"))[0].previousProviderIds).toEqual(["cursor"]);
      expect((await runsRepo.findRunById(run.id, "cursor"))?.previousProviderIds).toEqual(["codex"]);
    });

    it("combines providers before limiting, retaining the mode and transport visibility", async () => {
      const scope = { accountId: "default", mode: "work" as const };
      const first = createRun(db, { ...scope, providerId: "claude_code", updatedAt: new Date(1000) });
      const second = createRun(db, { ...scope, providerId: "codex", updatedAt: new Date(2000) });
      createRun(db, { ...scope, mode: "chat", providerId: "codex" });
      expect((await runsRepo.findRecentRunsByExperience(scope)).map(run => run.id)).toEqual([second.id, first.id]);
      expect((await runsRepo.findRecentRunsByExperience({ ...scope, limit: 1 }, "codex")).map(run => run.id)).toEqual([first.id]);
    });

    it("filters Page and Space before limiting results, retaining older Page chats among unrelated recent runs", async () => {
      const space = createSpace(db, { id: "page-space", providerId: "claude_code", mode: "work" });
      const otherSpace = createSpace(db, { id: "other-space", name: "Other Space", providerId: "claude_code", mode: "work" });
      createRun(db, { id: "old-page-chat", mode: "work", spaceId: space.id,
        configSnapshot: JSON.stringify({ atlasPageId: "page-one" }), updatedAt: new Date("2026-01-01") });
      createRun(db, { id: "other-page", mode: "work", spaceId: space.id,
        configSnapshot: JSON.stringify({ atlasPageId: "page-two" }), updatedAt: new Date("2026-10-01") });
      createRun(db, { id: "other-space", mode: "work", spaceId: otherSpace.id,
        configSnapshot: JSON.stringify({ atlasPageId: "page-one" }), updatedAt: new Date("2026-10-02") });
      createRun(db, { id: "ordinary-chat", mode: "work", spaceId: space.id, updatedAt: new Date("2026-10-03") });
      const result = await runsRepo.findRecentRunsByExperience({ accountId: "default", providerId: "claude_code",
        mode: "work", spaceId: space.id, atlasPageId: "page-one", limit: 1 });
      expect(result.map((run) => run.id)).toEqual(["old-page-chat"]);
    });

    it("restores the most recently used Page chat even when an older chat is pinned", async () => {
      const configSnapshot = JSON.stringify({ atlasPageId: "page-one" });
      createRun(db, { id: "pinned-old-page-chat", mode: "work", configSnapshot,
        updatedAt: new Date("2026-01-01"), pinnedAt: new Date("2026-10-01") });
      createRun(db, { id: "latest-page-chat", mode: "work", configSnapshot, updatedAt: new Date("2026-10-02") });
      const result = await runsRepo.findRecentRunsByExperience({ accountId: "default", providerId: "claude_code",
        mode: "work", atlasPageId: "page-one", limit: 1 });
      expect(result.map((run) => run.id)).toEqual(["latest-page-chat"]);
    });

    it("scopes rows by account, provider, mode, and archive state", async () => {
      createAccount(db, { id: "other" });
      createRun(db, {
        id: "match",
        accountId: "default",
        providerId: "claude_code",
        mode: "work",
      });
      createRun(db, {
        id: "other-account",
        accountId: "other",
        providerId: "claude_code",
        mode: "work",
      });
      createRun(db, { id: "other-mode", mode: "chat" });
      createRun(db, { id: "archived", mode: "work", isArchived: true });

      const result = await runsRepo.findRecentRunsByExperience({
        accountId: "default",
        providerId: "claude_code",
        mode: "work",
      });

      expect(result.map((run) => run.id)).toEqual(["match"]);
    });

    it("hoists pinned chats above the newest ones", async () => {
      createRun(db, {
        id: "fresh",
        mode: "work",
        updatedAt: new Date("2026-09-20T12:00:00Z"),
      });
      createRun(db, {
        id: "pinned-old",
        mode: "work",
        updatedAt: new Date("2026-01-01T00:00:00Z"),
        pinnedAt: new Date("2026-09-01T00:00:00Z"),
      });
      createRun(db, {
        id: "pinned-recent",
        mode: "work",
        updatedAt: new Date("2026-02-01T00:00:00Z"),
        pinnedAt: new Date("2026-09-10T00:00:00Z"),
      });

      const result = await runsRepo.findRecentRunsByExperience({
        accountId: "default",
        providerId: "claude_code",
        mode: "work",
      });

      // Pinned first, newest pin on top; everything else by activity.
      expect(result.map((run) => run.id)).toEqual([
        "pinned-recent",
        "pinned-old",
        "fresh",
      ]);
    });

    it("keeps a pinned chat inside the limit window", async () => {
      createRun(db, {
        id: "pinned",
        mode: "work",
        updatedAt: new Date("2026-01-01T00:00:00Z"),
        pinnedAt: new Date("2026-09-01T00:00:00Z"),
      });
      for (let i = 0; i < 3; i++) {
        createRun(db, {
          id: `noise-${i}`,
          mode: "work",
          updatedAt: new Date(`2026-09-0${i + 1}T00:00:00Z`),
        });
      }

      const result = await runsRepo.findRecentRunsByExperience({
        accountId: "default",
        providerId: "claude_code",
        mode: "work",
        limit: 2,
      });

      expect(result[0].id).toBe("pinned");
    });
  });

  describe("moveToCollection", () => {
    it("moves a run between a Collection and standalone", async () => {
      createCollection(db, { id: "collection-1" });
      createRun(db, { id: "run-1", mode: "work" });

      expect(
        (await runsRepo.moveToCollection("run-1", "collection-1"))
          ?.collectionId,
      ).toBe("collection-1");
      expect((await runsRepo.moveToCollection("run-1", null))?.collectionId).toBeNull();
    });

    it("leaves updatedAt alone — filing a chat is not activity", async () => {
      // The sidebar prints and sorts on this column; a move must not send an
      // untouched chat to the top of Recents reading "now".
      createCollection(db, { id: "collection-1" });
      createRun(db, { id: "run-1", mode: "work" });
      const before = (await runsRepo.findRunById("run-1"))?.updatedAt;

      const moved = await runsRepo.moveToCollection("run-1", "collection-1");

      expect(moved?.updatedAt).toEqual(before);
    });
  });

  describe("setPinned", () => {
    it("pins and releases a chat", async () => {
      createRun(db, { id: "run-1", mode: "work" });
      const pinnedAt = new Date("2026-09-20T09:00:00Z");

      expect((await runsRepo.setPinned("run-1", pinnedAt))?.pinnedAt).toEqual(
        pinnedAt,
      );
      expect((await runsRepo.setPinned("run-1", null))?.pinnedAt).toBeNull();
    });

    it("leaves updatedAt alone — pinning is not activity", async () => {
      createRun(db, { id: "run-1", mode: "work" });
      const before = (await runsRepo.findRunById("run-1"))?.updatedAt;

      const pinned = await runsRepo.setPinned("run-1", new Date());

      expect(pinned?.updatedAt).toEqual(before);
    });
  });

  describe("findRunsByStatus", () => {
    it("returns runs with matching status", async () => {
      createRun(db, { id: "r1", status: "running" });
      createRun(db, { id: "r2", status: "succeeded" });
      createRun(db, { id: "r3", status: "running" });

      const result = await runsRepo.findRunsByStatus("default", "running");
      expect(result).toHaveLength(2);
    });
  });

  describe("insertRun", () => {
    it("creates a new run", async () => {
      const id = await runsRepo.insertRun({
        id: "new-run",
        accountId: "default",
        providerId: "claude_code",
        title: "Test Run",
        goal: "Fix the bug",
      });

      expect(id).toBe("new-run");
      const found = await runsRepo.findRunById("new-run");
      expect(found!.title).toBe("Test Run");
      expect(found!.goal).toBe("Fix the bug");
      expect(found!.status).toBe("queued");
    });

    it("stores JSON config and tool policy", async () => {
      await runsRepo.insertRun({
        id: "r1",
        accountId: "default",
        providerId: "claude_code",
        configSnapshot: { temperature: 0.7 },
        toolPolicySnapshot: { allowList: ["Bash", "Read"] },
      });

      const found = await runsRepo.findRunById("r1");
      expect(found!.configSnapshot).toEqual({ temperature: 0.7 });
      expect(found!.toolPolicySnapshot).toEqual({ allowList: ["Bash", "Read"] });
    });
  });

  describe("updateRun", () => {
    it("updates run fields", async () => {
      createRun(db, { id: "r1" });

      const result = await runsRepo.updateRun("r1", {
        title: "Updated",
        status: "running",
        model: "claude-3",
        sessionId: "session-123",
      });

      expect(result!.title).toBe("Updated");
      expect(result!.status).toBe("running");
      expect(result!.model).toBe("claude-3");
      expect(result!.sessionId).toBe("session-123");
    });

    it("updates error and stop reason", async () => {
      createRun(db, { id: "r1" });

      const result = await runsRepo.updateRun("r1", {
        status: "failed",
        lastError: "Connection timeout",
        stopReason: "error",
      });

      expect(result!.lastError).toBe("Connection timeout");
      expect(result!.stopReason).toBe("error");
    });
  });

  describe("deleteRun", () => {
    it("deletes run", async () => {
      createRun(db, { id: "r1" });
      await runsRepo.deleteRun("r1");
      const result = await runsRepo.findRunById("r1");
      expect(result).toBeNull();
    });
  });

  describe("deleteRunsByWorkspaceId", () => {
    it("deletes all runs for workspace", async () => {
      const ws = createWorkspace(db, { id: "ws1" });
      createRun(db, { id: "r1", workspaceId: ws.id });
      createRun(db, { id: "r2", workspaceId: ws.id });
      createRun(db, { id: "r3" });

      await runsRepo.deleteRunsByWorkspaceId("ws1");
      const all = await runsRepo.findAllRuns();
      expect(all).toHaveLength(1);
      expect(all[0].id).toBe("r3");
    });
  });

  describe("archiveRun", () => {
    it("archives a run", async () => {
      createRun(db, { id: "r1" });

      const result = await runsRepo.archiveRun("r1");
      expect(result!.isArchived).toBe(true);
    });
  });

  describe("unarchiveRun", () => {
    it("restores an archived run", async () => {
      createRun(db, { id: "r1", isArchived: true });

      const result = await runsRepo.unarchiveRun("r1");

      expect(result!.isArchived).toBe(false);
    });
  });

  // ─────────────────────────────────────────────────────────────
  // Run Context Operations
  // ─────────────────────────────────────────────────────────────
  describe("findContextByRun", () => {
    it("returns empty when no context", async () => {
      const result = await runsRepo.findContextByRun("r1");
      expect(result).toEqual([]);
    });

    it("returns context items for run", async () => {
      const run = createRun(db, { id: "r1" });
      await runsRepo.insertContext({
        runId: run.id,
        kind: "file",
        ref: "src/index.ts",
        content: "file content",
      });
      await runsRepo.insertContext({
        runId: run.id,
        kind: "diff",
        content: "diff content",
      });

      const result = await runsRepo.findContextByRun("r1");
      expect(result).toHaveLength(2);
      expect(result[0].kind).toBe("file");
    });
  });

  describe("insertContext", () => {
    it("returns autoincrement id", async () => {
      const run = createRun(db, { id: "r1" });
      const id = await runsRepo.insertContext({
        runId: run.id,
        kind: "terminal",
        content: "$ npm test",
      });
      expect(id).toBeGreaterThan(0);
    });

    it("stores metadata as JSON", async () => {
      const run = createRun(db, { id: "r1" });
      await runsRepo.insertContext({
        runId: run.id,
        kind: "file",
        metadata: { language: "typescript" },
      });

      const items = await runsRepo.findContextByRun("r1");
      expect(items[0].metadata).toEqual({ language: "typescript" });
    });
  });

  describe("deleteContext", () => {
    it("deletes context item", async () => {
      const run = createRun(db, { id: "r1" });
      const id = await runsRepo.insertContext({
        runId: run.id,
        kind: "file",
      });
      await runsRepo.deleteContext(id);
      const result = await runsRepo.findContextByRun("r1");
      expect(result).toEqual([]);
    });
  });

  // ─────────────────────────────────────────────────────────────
  // Run Artifact Operations
  // ─────────────────────────────────────────────────────────────
  describe("findArtifactsByRun", () => {
    it("returns empty when no artifacts", async () => {
      const result = await runsRepo.findArtifactsByRun("r1");
      expect(result).toEqual([]);
    });

    it("returns artifacts for run", async () => {
      const run = createRun(db, { id: "r1" });
      await runsRepo.insertArtifact({
        runId: run.id,
        kind: "file",
        path: "src/index.ts",
        content: "export default {}",
      });

      const result = await runsRepo.findArtifactsByRun("r1");
      expect(result).toHaveLength(1);
      expect(result[0].path).toBe("src/index.ts");
    });
  });

  describe("insertArtifact", () => {
    it("returns autoincrement id", async () => {
      const run = createRun(db, { id: "r1" });
      const id = await runsRepo.insertArtifact({
        runId: run.id,
        kind: "patch",
        content: "patch content",
      });
      expect(id).toBeGreaterThan(0);
    });

    it("stores metadata as JSON", async () => {
      const run = createRun(db, { id: "r1" });
      await runsRepo.insertArtifact({
        runId: run.id,
        kind: "log",
        metadata: { lines: 42 },
      });

      const items = await runsRepo.findArtifactsByRun("r1");
      expect(items[0].metadata).toEqual({ lines: 42 });
    });
  });

  describe("deleteArtifact", () => {
    it("deletes artifact", async () => {
      const run = createRun(db, { id: "r1" });
      const id = await runsRepo.insertArtifact({
        runId: run.id,
        kind: "file",
      });
      await runsRepo.deleteArtifact(id);
      const result = await runsRepo.findArtifactsByRun("r1");
      expect(result).toEqual([]);
    });
  });

  // ─────────────────────────────────────────────────────────────
  // Tool Call Operations
  // ─────────────────────────────────────────────────────────────
  describe("findToolCallsByRun", () => {
    it("returns empty when no tool calls", async () => {
      const result = await runsRepo.findToolCallsByRun("r1");
      expect(result).toEqual([]);
    });

    it("returns tool calls for run", async () => {
      const run = createRun(db, { id: "r1" });
      createToolCall(db, { runId: run.id, toolName: "Bash" });
      createToolCall(db, { runId: run.id, toolName: "Read" });

      const result = await runsRepo.findToolCallsByRun("r1");
      expect(result).toHaveLength(2);
    });
  });

  describe("insertToolCall", () => {
    it("reads only task identities for Claude resumption, scoped to the owning run", async () => {
      createRun(db, { id: "r1" });
      createRun(db, { id: "r2" });
      const id = await runsRepo.insertToolCall({ accountId: "default", runId: "r1", toolId: "spawn", toolName: "Agent" });
      await runsRepo.updateToolCall(id, { input: { prompt: "Large private prompt" }, output: "Large private result", metadata: {
        task: { taskId: "child", providerRunId: "002", parentTaskId: "parent", taskType: "local_agent", subagentType: "Explore", isBackgrounded: true, ambient: false, phase: "completed", status: "failed" },
      } });
      const legacy = await runsRepo.insertToolCall({ accountId: "default", runId: "r1", toolId: "legacy", toolName: "Agent" });
      await runsRepo.updateToolCall(legacy, { metadata: { subagent: { agentId: "legacy-agent", agentType: "general-purpose" } } });
      await runsRepo.insertToolCall({ accountId: "default", runId: "r1", toolId: "read", toolName: "Read" });
      const other = await runsRepo.insertToolCall({ accountId: "default", runId: "r2", toolId: "other", toolName: "Agent" });
      await runsRepo.updateToolCall(other, { metadata: { task: { taskId: "other-agent" } } });
      expect(await runsRepo.findClaudeTaskAnchorsByRun("r1")).toEqual([
        { toolUseId: "spawn", taskId: "child", providerRunId: "002", parentTaskId: "parent", taskType: "local_agent", subagentType: "Explore",
          isBackgrounded: 1, ambient: 0, status: "failed", phase: "completed" },
        { toolUseId: "legacy", taskId: "legacy-agent", providerRunId: null, parentTaskId: null, taskType: null, subagentType: "general-purpose",
          isBackgrounded: null, ambient: null, status: null, phase: null },
      ]);
    });

    it("creates a tool call and returns id", async () => {
      const run = createRun(db, { id: "r1" });
      const id = await runsRepo.insertToolCall({
        accountId: "default",
        runId: run.id,
        toolName: "Bash",
        input: { command: "ls -la" },
      });

      expect(id).toBeGreaterThan(0);
    });
  });

  describe("updateToolCall", () => {
    it("updates tool call fields", async () => {
      const run = createRun(db, { id: "r1" });
      const tc = createToolCall(db, { runId: run.id, toolName: "Bash" });

      await runsRepo.updateToolCall(tc.id, {
        status: "done",
        output: { result: "success" },
        latencyMs: 150,
      });

      const calls = await runsRepo.findToolCallsByRun("r1");
      const updated = calls.find((c) => c.id === tc.id);
      expect(updated!.status).toBe("done");
      expect(updated!.output).toEqual({ result: "success" });
      expect(updated!.latencyMs).toBe(150);
    });

    it("merges tool metadata so a plan decision survives provider completion", async () => {
      const run = createRun(db, { id: "r1" });
      const tc = createToolCall(db, { runId: run.id, toolName: "ExitPlanMode" });

      await runsRepo.updateToolCall(tc.id, {
        metadata: { planStatus: "applied" },
      });
      await runsRepo.updateToolCall(tc.id, {
        metadata: { phase: "complete", toolCallId: "tool-plan" },
      });

      const calls = await runsRepo.findToolCallsByRun("r1");
      const updated = calls.find((c) => c.id === tc.id);
      expect(updated!.metadata).toEqual({
        planStatus: "applied",
        phase: "complete",
        toolCallId: "tool-plan",
      });
    });
  });

  // ─────────────────────────────────────────────────────────────
  // Run Turn Operations
  // ─────────────────────────────────────────────────────────────
  describe("findTurnsByRun", () => {
    it("returns empty when no turns", async () => {
      const result = await runsRepo.findTurnsByRun("r1");
      expect(result).toEqual([]);
    });

    it("returns turns ordered by turnIndex", async () => {
      const run = createRun(db, { id: "r1" });
      createRunTurn(db, { runId: run.id, turnIndex: 1 });
      createRunTurn(db, { runId: run.id, turnIndex: 0 });

      const result = await runsRepo.findTurnsByRun("r1");
      expect(result).toHaveLength(2);
      expect(result[0].turnIndex).toBe(0);
      expect(result[1].turnIndex).toBe(1);
    });
  });

  describe("findActiveTurnByRun", () => {
    it("returns null when no active turns", async () => {
      const result = await runsRepo.findActiveTurnByRun("r1");
      expect(result).toBeNull();
    });

    it("returns active turn", async () => {
      const run = createRun(db, { id: "r1" });
      createRunTurn(db, { runId: run.id, turnIndex: 0, status: "completed" });
      createRunTurn(db, { runId: run.id, turnIndex: 1, status: "active" });

      const result = await runsRepo.findActiveTurnByRun("r1");
      expect(result).not.toBeNull();
      expect(result!.turnIndex).toBe(1);
    });
  });

  describe("insertTurn", () => {
    it("creates a turn and returns id", async () => {
      const run = createRun(db, { id: "r1" });
      const id = await runsRepo.insertTurn({
        runId: run.id,
        turnIndex: 0,
        promptContent: "Fix this bug",
      });

      expect(id).toBeGreaterThan(0);

      const turns = await runsRepo.findTurnsByRun("r1");
      expect(turns[0].promptContent).toBe("Fix this bug");
      expect(turns[0].status).toBe("active");
    });
  });

  describe("updateTurn", () => {
    it("updates turn fields", async () => {
      const run = createRun(db, { id: "r1" });
      const turnId = await runsRepo.insertTurn({
        runId: run.id,
        turnIndex: 0,
      });

      await runsRepo.updateTurn(turnId, {
        status: "completed",
        responseContent: "Done!",
        inputTokens: 100,
        outputTokens: 50,
        costMicros: 1500,
        model: "claude-3-opus",
      });

      const turns = await runsRepo.findTurnsByRun("r1");
      const updated = turns[0];
      expect(updated.status).toBe("completed");
      expect(updated.responseContent).toBe("Done!");
      expect(updated.inputTokens).toBe(100);
      expect(updated.outputTokens).toBe(50);
      expect(updated.costMicros).toBe(1500);
      expect(updated.model).toBe("claude-3-opus");
    });

    it("stores model usage as JSON", async () => {
      const run = createRun(db, { id: "r1" });
      const turnId = await runsRepo.insertTurn({
        runId: run.id,
        turnIndex: 0,
      });

      await runsRepo.updateTurn(turnId, {
        modelUsage: {
          "claude-3-opus": {
            costUSD: 0.5,
            inputTokens: 1000,
            outputTokens: 500,
            cacheReadInputTokens: 0,
            cacheCreationInputTokens: 0,
          },
        },
      });

      const turns = await runsRepo.findTurnsByRun("r1");
      expect(turns[0].modelUsage).toEqual({
        "claude-3-opus": {
          costUSD: 0.5,
          inputTokens: 1000,
          outputTokens: 500,
          cacheReadInputTokens: 0,
          cacheCreationInputTokens: 0,
        },
      });
    });
  });

  describe("appendResponseContent", () => {
    it("appends to existing content", async () => {
      const run = createRun(db, { id: "r1" });
      const turnId = await runsRepo.insertTurn({
        runId: run.id,
        turnIndex: 0,
      });

      await runsRepo.updateTurn(turnId, { responseContent: "Hello " });
      await runsRepo.appendResponseContent(turnId, "World");

      const turns = await runsRepo.findTurnsByRun("r1");
      expect(turns[0].responseContent).toBe("Hello World");
    });

    it("handles null initial content", async () => {
      const run = createRun(db, { id: "r1" });
      const turnId = await runsRepo.insertTurn({
        runId: run.id,
        turnIndex: 0,
      });

      await runsRepo.appendResponseContent(turnId, "First chunk");

      const turns = await runsRepo.findTurnsByRun("r1");
      expect(turns[0].responseContent).toBe("First chunk");
    });
  });

  describe("deleteTurnsByRun", () => {
    it("deletes all turns for run", async () => {
      const run = createRun(db, { id: "r1" });
      createRunTurn(db, { runId: run.id, turnIndex: 0 });
      createRunTurn(db, { runId: run.id, turnIndex: 1 });

      await runsRepo.deleteTurnsByRun("r1");
      const result = await runsRepo.findTurnsByRun("r1");
      expect(result).toEqual([]);
    });
  });
});
