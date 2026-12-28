import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createTestDb } from "../../../test/setup-db";
import { createAccount, createAppSettings } from "../../../test/factories";
import { installTestBackendRuntime } from "../../../test/backend-runtime";
import type { DatabaseInstance } from "../../db/types";
let db: DatabaseInstance, closeDb: () => void, restore: () => void, root: string, repo: string;
vi.mock("../../db/client", () => ({ getDb: () => db }));
import { assertWorkspaceCanExecute, workspaceService } from "./workspace.service";
import { drainWorkspaceSetups, startWorkspaceSetup, waitForWorkspaceSetup } from "./workspace-setup";
import { attachWorktreeLog, cancelWorktree, worktreeProgress } from "./worktree-progress";
import { openWorkspaceIntakes, shutdownWorkspaceIntakes } from "./workspace-intake-lifecycle";
import { dispatchMainsTool } from "../providers/adapters/mains-tools.registry";
import { projectsService } from "../projects/projects.service";
import { gitService } from "../git";
vi.setConfig({ testTimeout: 30_000 }); // Each case uses real Git and temporary SQLite.

beforeEach(async () => {
  ({ db, cleanup: closeDb } = createTestDb());
  root = await fs.mkdtemp(path.join(os.tmpdir(), "mains-workspace-intake-"));
  restore = installTestBackendRuntime({ getPath: (name) => path.join(root, name), getAppPath: () => root });
  createAccount(db, { id: "account" }); createAccount(db, { id: "other" });
  // Simulate an upgraded installation that previously opted into automatic worktrees.
  createAppSettings(db, { enableWorktrees: true });
  repo = path.join(root, "source"); await fs.mkdir(repo);
  execFileSync("git", ["init", "-b", "main"], { cwd: repo, stdio: "ignore" });
  execFileSync("git", ["config", "user.name", "Intake Test"], { cwd: repo });
  execFileSync("git", ["config", "user.email", "intake@example.test"], { cwd: repo });
  await fs.writeFile(path.join(repo, "README.md"), "keep me\n");
  execFileSync("git", ["add", "."], { cwd: repo });
  execFileSync("git", ["commit", "-m", "Initial"], { cwd: repo, stdio: "ignore" });
});
afterEach(async () => { await drainWorkspaceSetups(); vi.restoreAllMocks(); workspaceService.stopGitStateWatchers(); restore(); closeDb(); await fs.rm(root, { recursive: true, force: true }); });

describe("workspace intake registration", () => {
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  async function chatDraft(includeChanges = false) {
    const source = await workspaceService.createFromSource({ accountId: "account", source: { kind: "folder", path: repo } });
    git("checkout", "-b", "feature/chat");
    await fs.writeFile(path.join(repo, ".gitignore"), "ignored.txt\n");
    git("add", ".");
    git("commit", "-m", "Feature");
    return {
      accountId: "account",
      source: { kind: "chat-worktree" as const, projectId: source.projectId, workspaceId: source.id,
        expectedBranch: "feature/chat", operationId: randomUUID(), includeChanges },
    };
  }

  it.each([false, true])("forks the selected HEAD once without touching the source or index (copy = %s)", async (copy) => {
    const payload = await chatDraft(copy);
    await fs.writeFile(path.join(repo, "README.md"), "staged\n");
    git("add", "README.md");
    await fs.writeFile(path.join(repo, "README.md"), "working\n");
    await fs.writeFile(path.join(repo, "new.bin"), Buffer.from([0, 255, 2]));
    await fs.writeFile(path.join(repo, "ignored.txt"), "private");
    const changes = git("status", "--porcelain");
    const [first, second] = await Promise.all([1, 2].map(() => workspaceService.createFromSource(payload)));
    expect(first.id).toBe(payload.source.operationId);
    expect(second.id).toBe(first.id);
    expect(first.baseBranch).toBe("feature/chat");
    expect(first.projectId).toBe(payload.source.projectId);
    expect((await projectsService.listByAccount("account"))[0].defaultBranch).toBe("main");
    expect(await gitService.getCurrentBranch(first.rootPath)).not.toBe("feature/chat");
    expect(await gitService.getHeadSha(first.rootPath)).toBe(git("rev-parse", "HEAD"));
    expect(await fs.readFile(path.join(first.rootPath, "README.md"), "utf8")).toBe(copy ? "working\n" : "keep me\n");
    if (copy) expect(await fs.readFile(path.join(first.rootPath, "new.bin"))).toEqual(Buffer.from([0, 255, 2]));
    else await expect(fs.stat(path.join(first.rootPath, "new.bin"))).rejects.toMatchObject({ code: "ENOENT" });
    await expect(fs.stat(path.join(first.rootPath, "ignored.txt"))).rejects.toMatchObject({ code: "ENOENT" });
    await fs.writeFile(path.join(first.rootPath, "README.md"), "edited after launch");
    expect((await workspaceService.createFromSource(payload)).id).toBe(first.id);
    expect(await fs.readFile(path.join(first.rootPath, "README.md"), "utf8")).toBe("edited after launch");
    expect(git("branch", "--show-current")).toBe("feature/chat");
    expect(git("show", ":README.md")).toBe("staged");
    expect(git("status", "--porcelain")).toBe(changes);
    expect(await workspaceService.listByAccount("account")).toHaveLength(2);
  });

  it.each([false, true])("streams bounded output and cancels the right setup process (wait=%s)", async (waitForSetup) => {
    const payload = await chatDraft();
    const request = { accountId: payload.accountId, workspaceId: payload.source.operationId };
    const script = path.join(root, "cancel-setup.cjs");
    await fs.writeFile(script, `
      console.log("x".repeat(18000));
      console.log("NPM_TOKEN=very-private-value");
      console.error("installing packages");
      setTimeout(() => process.exit(1), 12000);
    `);
    await projectsService.update(payload.source.projectId, {
      waitForSetup, setupScript: `"${process.execPath}" "${script}"`,
    });
    const preparing = workspaceService.createFromSource(payload);
    await vi.waitFor(() => expect(worktreeProgress({ ...request, details: true })?.output).toContain("installing packages"), { timeout: 6000 });
    const progress = worktreeProgress(request)!;
    expect(progress).toMatchObject({ stage: "setup", baseBranch: "feature/chat", head: git("rev-parse", "HEAD") });
    expect(progress.output).toBeUndefined();
    const output = worktreeProgress({ ...request, details: true })?.output;
    expect(output?.length).toBeLessThanOrEqual(12000);
    expect(output).not.toContain("very-private-value");
    expect(worktreeProgress({ ...request, accountId: "other", details: true })).toBeNull();
    const cancel = { ...request, attemptId: progress.attemptId };
    expect(cancelWorktree({ ...cancel, attemptId: randomUUID() })).toBe(false);
    expect(cancelWorktree({ ...cancel, accountId: "other" })).toBe(false);
    const target = (await workspaceService.get(request.workspaceId))!;
    const write = vi.fn();
    if (!waitForSetup) {
      expect((await preparing).worktreeAttemptId).toBe(progress.attemptId);
      attachWorktreeLog(target, progress.attemptId, write);
      await fs.writeFile(path.join(target.rootPath, "agent-edit"), "keep");
    }
    expect(cancelWorktree(cancel)).toBe(true);
    if (waitForSetup) await expect(preparing).rejects.toThrow("Worktree preparation canceled");
    else expect(await waitForWorkspaceSetup(target.id)).toBe("failed");
    expect(worktreeProgress(request)).toMatchObject({ stage: "finished", result: "canceled" });
    expect(cancelWorktree(cancel)).toBe(false);
    await projectsService.update(payload.source.projectId, { setupScript: "echo done > installed" });
    if (waitForSetup) {
      expect((await workspaceService.createFromSource(payload)).rootPath).toBe(target.rootPath);
    } else {
      expect(write).toHaveBeenLastCalledWith(expect.objectContaining({ result: "canceled" }));
      await workspaceService.retrySetup({ workspaceId: target.id, attemptId: progress.attemptId });
      expect(cancelWorktree(cancel)).toBe(false);
      expect(await waitForWorkspaceSetup(target.id)).toBe("ready");
      expect(await fs.readFile(path.join(target.rootPath, "agent-edit"), "utf8")).toBe("keep");
      expect(write).toHaveBeenLastCalledWith(expect.objectContaining({ result: "ready" }));
      expect(JSON.stringify(write.mock.calls)).not.toContain("installing packages");
    }
    expect(await fs.readFile(path.join(target.rootPath, "installed"), "utf8")).toContain("done");
    expect(worktreeProgress(request)?.result).toBe("ready");
  });

  it("cancels at a safe Git boundary and reuses the checkout on resend", async () => {
    const payload = await chatDraft(true);
    const request = { accountId: payload.accountId, workspaceId: payload.source.operationId };
    const original = gitService.importLocalRepo.bind(gitService);
    const checkout = vi.spyOn(gitService, "importLocalRepo").mockImplementation(async (...args) => {
      const progress = worktreeProgress(request)!;
      expect(progress.stage).toBe("checkout");
      expect(cancelWorktree({ ...request, attemptId: progress.attemptId })).toBe(true);
      return original(...args);
    });
    await projectsService.update(payload.source.projectId, { setupScript: "echo done > installed" });
    await expect(workspaceService.createFromSource(payload)).rejects.toThrow("Worktree preparation canceled");
    const target = (await workspaceService.get(request.workspaceId))!;
    await expect(fs.stat(path.join(target.rootPath, "installed"))).rejects.toMatchObject({ code: "ENOENT" });
    expect((await workspaceService.createFromSource(payload)).rootPath).toBe(target.rootPath);
    expect(await waitForWorkspaceSetup(target.id)).toBe("ready");
    expect(checkout).toHaveBeenCalledTimes(1);
  });

  it("releases the checkout while setup runs and lets only dependent work wait", async () => {
    const payload = await chatDraft();
    const script = path.join(root, "slow-setup.cjs");
    const release = path.join(root, "release");
    await fs.writeFile(script, `
      const fs = require("node:fs");
      fs.appendFileSync("attempts", "x");
      const deadline = Date.now() + 10000;
      const watch = setInterval(() => {
        if (fs.existsSync(${JSON.stringify(release)})) {
          fs.writeFileSync("ready", "yes");
          clearInterval(watch);
        } else if (Date.now() > deadline) process.exit(1);
      }, 20);
    `);
    await projectsService.update(payload.source.projectId, { setupScript: `"${process.execPath}" "${script}"` });
    const target = await workspaceService.createFromSource(payload);
    const ctx = { workspaceId: target.id, rootPath: target.rootPath, runId: "agent" };
    const waiting = dispatchMainsTool("WaitForWorkspaceSetup", {}, ctx);
    let resolved = false;
    void waiting.then(() => { resolved = true; });
    try {
      expect(target.setup?.state).toBe("running");
      expect(() => assertWorkspaceCanExecute(target)).not.toThrow();
      expect((await workspaceService.list()).find(w => w.id === target.id)?.setup).toEqual(target.setup);
      expect(await waitForWorkspaceSetup(payload.source.workspaceId)).toBe("ready");
      expect((await workspaceService.createFromSource(payload)).setup).toEqual(target.setup);
      await vi.waitFor(async () => expect(await fs.readFile(path.join(target.rootPath, "attempts"), "utf8")).toBe("x"));
      await fs.writeFile(path.join(target.rootPath, "agent-edit"), "work started");
      expect(resolved).toBe(false);
    } finally {
      await fs.writeFile(release, "");
    }
    expect(await waiting).toEqual({ content: [{ type: "text", text: JSON.stringify({ state: "ready" }) }] });
    expect((await workspaceService.get(target.id))?.setup).toBeUndefined();
    expect(await fs.readFile(path.join(target.rootPath, "ready"), "utf8")).toBe("yes");
    expect(await fs.readFile(path.join(target.rootPath, "attempts"), "utf8")).toBe("x");
    expect(git("status", "--porcelain")).toBe("");
  });

  it("keeps chat available on failure and retries only the matching attempt in place", async () => {
    const payload = await chatDraft();
    await projectsService.update(payload.source.projectId, { setupScript: "exit 1" });
    const target = await workspaceService.createFromSource(payload);
    expect(await waitForWorkspaceSetup(target.id)).toBe("failed");
    const failed = await workspaceService.get(target.id);
    expect(failed?.setup).toEqual({ state: "failed", attemptId: expect.any(String) });
    expect(() => assertWorkspaceCanExecute(failed!)).not.toThrow();
    const retry = { workspaceId: target.id, attemptId: failed!.setup!.attemptId };
    const updated = await workspaceService.update(target.id, { rootPath: target.rootPath, status: "in_progress" });
    expect(updated.setup).toEqual(failed?.setup);
    await expect(workspaceService.retrySetup({ ...retry, attemptId: randomUUID() })).rejects.toThrow("no longer available");
    await projectsService.update(payload.source.projectId, { setupScript: "echo success >> attempts" });
    expect((await workspaceService.createFromSource(payload)).setup).toEqual(failed?.setup);
    const retries = await Promise.allSettled([workspaceService.retrySetup(retry), workspaceService.retrySetup(retry)]);
    expect(retries.filter(r => r.status === "fulfilled")).toHaveLength(1);
    expect(await waitForWorkspaceSetup(target.id)).toBe("ready");
    await expect(workspaceService.retrySetup(retry)).rejects.toThrow("no longer available");
    expect((await workspaceService.get(target.id))?.setup).toBeUndefined();
    expect((await fs.readFile(path.join(target.rootPath, "attempts"), "utf8")).trim()).toBe("success");
    expect(await workspaceService.listByAccount("account")).toHaveLength(2);
  });

  it("clears a failure without executing a removed script and ignores a wait flag with no setup", async () => {
    const payload = await chatDraft();
    await projectsService.update(payload.source.projectId, { setupScript: "exit 1" });
    const target = await workspaceService.createFromSource(payload);
    expect(await waitForWorkspaceSetup(target.id)).toBe("failed");
    await projectsService.update(payload.source.projectId, { setupScript: null, waitForSetup: true });
    await workspaceService.retrySetup({ workspaceId: target.id, attemptId: target.setup!.attemptId });
    expect(await waitForWorkspaceSetup(target.id)).toBe("ready");
    expect(worktreeProgress({ accountId: payload.accountId, workspaceId: target.id }))
      .toMatchObject({ stage: "finished", result: "ready", setup: "none" });
    const next = await workspaceService.createFromSource({
      ...payload, source: { ...payload.source, operationId: randomUUID() },
    });
    expect(next.setup).toBeUndefined();
    expect(() => assertWorkspaceCanExecute(next)).not.toThrow();
  });

  it("refuses to retry setup in a replacement directory", async () => {
    const payload = await chatDraft();
    await projectsService.update(payload.source.projectId, { setupScript: "exit 1" });
    const target = await workspaceService.createFromSource(payload);
    expect(await waitForWorkspaceSetup(target.id)).toBe("failed");
    await fs.rename(target.rootPath, target.rootPath + "-old");
    await fs.mkdir(target.rootPath);
    const retry = { workspaceId: target.id, attemptId: target.setup!.attemptId };
    await expect(workspaceService.retrySetup(retry)).rejects.toThrow("directory or project changed");
  });

  it("bounds agent waits, keeps setup alive for the next call, and drains it on shutdown", async () => {
    const payload = await chatDraft();
    const workspace = await workspaceService.get(payload.source.workspaceId);
    let finish!: () => void;
    const pending = new Promise<void>(resolve => { finish = resolve; });
    startWorkspaceSetup(workspace!, () => pending, false);
    vi.useFakeTimers();
    let stopped = false;
    const closing = shutdownWorkspaceIntakes().then(() => { stopped = true; });
    try {
      const wait = waitForWorkspaceSetup(workspace!.id);
      await vi.advanceTimersByTimeAsync(15_000);
      expect(await wait).toBe("running");
      expect(stopped).toBe(false);
      expect(openWorkspaceIntakes).toThrow("cleanup is still pending");
    } finally {
      vi.useRealTimers();
      finish();
      await closing;
      openWorkspaceIntakes();
    }
    expect(await waitForWorkspaceSetup(workspace!.id)).toBe("ready");
  });

  it("holds archive until setup settles and drops the failed attempt on retirement", async () => {
    const payload = await chatDraft();
    const target = await workspaceService.createFromSource(payload);
    let fail!: (error: Error) => void;
    const pending = new Promise<void>((_, reject) => { fail = reject; });
    startWorkspaceSetup(target, () => pending, true);
    expect(() => assertWorkspaceCanExecute(target)).toThrow("Wait for workspace setup");
    const attemptId = (await workspaceService.get(target.id))!.setup!.attemptId;
    const retiring = workspaceService.archive(target.id);
    try {
      await new Promise(resolve => setImmediate(resolve));
      expect((await workspaceService.get(target.id))?.isArchived).toBe(false);
    } finally {
      fail(new Error("Setup failed while archiving"));
    }
    expect((await retiring).isArchived).toBe(true);
    await workspaceService.unarchive(target.id);
    expect((await workspaceService.get(target.id))?.setup).toBeUndefined();
    await expect(workspaceService.retrySetup({ workspaceId: target.id, attemptId })).rejects.toThrow("no longer available");
  });

  it("waits for setup, resumes a failed script in the same checkout, and never runs successful setup twice", async () => {
    const payload = await chatDraft(true);
    const script = path.join(root, "setup.cjs");
    await fs.writeFile(script, `
      const fs = require("node:fs");
      fs.appendFileSync("attempts", "attempt\\n");
      if (!fs.existsSync("retry")) { fs.writeFileSync("retry", ""); process.exit(1); }
      fs.writeFileSync("ready", "ready\\n");
    `);
    await projectsService.update(payload.source.projectId, {
      waitForSetup: true,
      setupScript: `"${process.execPath}" "${script}"`,
    });
    await expect(workspaceService.createFromSource(payload)).rejects.toThrow("Worktree setup failed");
    const target = await workspaceService.get(payload.source.operationId);
    expect(target?.rootPath).toBeTruthy();
    const result = await workspaceService.createFromSource(payload);
    expect(result.rootPath).toBe(target?.rootPath);
    expect(await fs.readFile(path.join(result.rootPath, "ready"), "utf8")).toBe("ready\n");
    await workspaceService.createFromSource(payload);
    expect(await fs.readFile(path.join(result.rootPath, "attempts"), "utf8")).toBe("attempt\nattempt\n");
    expect(await workspaceService.listByAccount("account")).toHaveLength(2);
  });

  it("refuses stale selections and foreign projects before acquiring a worktree", async () => {
    const payload = await chatDraft();
    const original = git("worktree", "list");
    git("switch", "main");
    await expect(workspaceService.createFromSource(payload)).rejects.toThrow("branch changed");
    await expect(workspaceService.createFromSource({ accountId: "other", source: {
      ...payload.source, operationId: randomUUID(),
    } })).rejects.toThrow("does not belong");
    git("switch", "feature/chat");
    expect(git("worktree", "list")).toBe(original);
  });

  it("forks a linked workspace at its own commit and retains the original repository for cleanup", async () => {
    const payload = await chatDraft();
    const parent = await workspaceService.createFromSource(payload);
    execFileSync("git", ["commit", "--allow-empty", "-m", "Only on the linked branch"], { cwd: parent.rootPath });
    const expectedBranch = await gitService.getCurrentBranch(parent.rootPath);
    const child = await workspaceService.createFromSource({
      accountId: "account",
      source: { ...payload.source, workspaceId: parent.id, expectedBranch, operationId: randomUUID() },
    });
    expect(child.baseBranch).toBe(expectedBranch);
    expect(await gitService.getHeadSha(child.rootPath)).toBe(await gitService.getHeadSha(parent.rootPath));
    expect(await gitService.getHeadSha(child.rootPath)).not.toBe(git("rev-parse", "HEAD"));
    expect(child.metadata?.worktree).toMatchObject({ enabled: true, sourcePath: repo });
  });

  it("rejects a replaced directory on retry and does not recreate a deleted workspace", async () => {
    const payload = await chatDraft();
    const workspace = await workspaceService.createFromSource(payload);
    const saved = workspace.rootPath + "-original";
    await fs.rename(workspace.rootPath, saved);
    await fs.mkdir(workspace.rootPath);
    await fs.writeFile(path.join(workspace.rootPath, "mine"), "preserve");
    await expect(workspaceService.createFromSource(payload)).rejects.toThrow("replaced");
    expect(await fs.readFile(path.join(workspace.rootPath, "mine"), "utf8")).toBe("preserve");
    await fs.rename(workspace.rootPath, workspace.rootPath + "-replacement");
    await fs.rename(saved, workspace.rootPath);
    await workspaceService.delete(workspace.id);
    await expect(workspaceService.createFromSource(payload)).rejects.toThrow("removed");
    expect(await workspaceService.get(workspace.id)).toBeNull();
  });

  it("shares project creation when different checkouts of the same origin arrive concurrently", async () => {
    const second = path.join(root, "second"); await fs.cp(repo, second, { recursive: true });
    vi.spyOn(gitService, "isGitRepo").mockResolvedValue(true);
    vi.spyOn(gitService, "importLocalRepoDirect").mockImplementation(async (sourcePath) => ({ sourcePath, branchName: "main", baseBranch: "main", tracking: null, ahead: 0, behind: 0, originUrl: "https://example.test/shared.git" }));
    const [first, other] = await Promise.all([repo, second].map((location) => workspaceService.createFromSource({ accountId: "account", source: { kind: "folder", path: location } })));
    expect(first.projectId).toBe(other.projectId);
    expect(await projectsService.listByAccount("account")).toHaveLength(1);
    expect(await workspaceService.listByAccount("account")).toHaveLength(2);
  });

  it.each(["folder", "clone", "init", "worktree"] as const)("registers %s independently of the legacy worktree preference", async (kind) => {
    let projectId = "";
    if (kind === "worktree") projectId = (await workspaceService.createFromSource({ accountId: "account", source: { kind: "folder", path: repo } })).projectId;
    if (kind === "clone") vi.spyOn(gitService, "cloneRepo").mockResolvedValue({ clonedPath: repo, defaultBranch: "main", originUrl: "https://example.test/source.git" });
    const source = kind === "folder" ? { kind, path: repo }
      : kind === "clone" ? { kind, cloneId: "successful-clone", url: "https://example.test/source.git", targetPath: root }
        : kind === "init" ? { kind, name: "fresh", parentPath: root } : { kind, projectId };
    const workspace = await workspaceService.createFromSource({ accountId: "account", source });
    expect(workspace.accountId).toBe("account");
    expect(workspace.baseBranch).toBe("main");
    expect((await projectsService.listByAccount("account"))).toHaveLength(1);
    expect((await workspaceService.listByAccount("account"))).toHaveLength(kind === "worktree" ? 2 : 1);
    expect(await gitService.isGitRepo(workspace.rootPath)).toBe(true);
    expect(workspace.metadata?.worktree?.enabled).toBe(kind === "worktree");
    if (kind !== "worktree") {
      expect(workspace.rootPath).toBe(kind === "init" ? path.join(root, "fresh") : repo);
      expect(git("-C", workspace.rootPath, "worktree", "list", "--porcelain").match(/^worktree /gm)).toHaveLength(1);
    }
  });

  it("opens the picked folder on its current branch with staged and unstaged edits intact", async () => {
    git("checkout", "-b", "feature/in-progress");
    await fs.writeFile(path.join(repo, "README.md"), "staged\n");
    git("add", "README.md");
    await fs.writeFile(path.join(repo, "README.md"), "still editing\n");

    const workspace = await workspaceService.createFromSource({
      accountId: "account",
      source: { kind: "folder", path: repo },
    });

    expect(workspace.rootPath).toBe(repo);
    expect(git("branch", "--show-current")).toBe("feature/in-progress");
    expect(git("show", ":README.md")).toBe("staged");
    expect(await fs.readFile(path.join(workspace.rootPath, "README.md"), "utf8")).toBe("still editing\n");
  });

  it("creates and renames a worktree from a phone without retargeting a stale branch", async () => {
    createAccount(db, { id: "default" });
    const source = await workspaceService.createFromSource({ accountId: "default", source: { kind: "folder", path: repo } });
    await workspaceService.manageMobileWorkspace(source.id, { action: "newWorktree" });
    const worktree = (await workspaceService.listByAccount("default")).find(row => row.id !== source.id);
    expect(worktree?.projectId).toBe(source.projectId);
    if (!worktree) throw new Error("Worktree was not registered");
    const branch = await gitService.getCurrentBranch(worktree.rootPath);

    await expect(workspaceService.manageMobileWorkspace(worktree.id, {
      action: "renameBranch", expectedBranch: "other-branch", branch: "feature/mobile-sidebar",
    })).rejects.toThrow("The checked-out branch changed");
    expect(await gitService.getCurrentBranch(worktree.rootPath)).toBe(branch);

    await workspaceService.manageMobileWorkspace(worktree.id, {
      action: "renameBranch", expectedBranch: branch, branch: "feature/mobile-sidebar",
    });
    expect(await gitService.getCurrentBranch(worktree.rootPath)).toBe("feature/mobile-sidebar");
    expect(await gitService.getCurrentBranch(source.rootPath)).toBe("main");

    await workspaceService.manageMobileWorkspace(worktree.id, { action: "delete" });
    expect(await workspaceService.get(worktree.id)).toBeNull();
    expect(await fs.readFile(path.join(worktree.rootPath, "README.md"), "utf8")).toBe("keep me\n");
  });

  it("holds a picked folder through database registration instead of creating duplicate records", async () => {
    let entered!: () => void, release!: () => void;
    const registering = new Promise<void>((resolve) => { entered = resolve; });
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const create = workspaceService.create.bind(workspaceService);
    vi.spyOn(workspaceService, "create").mockImplementationOnce(async (input) => { entered(); await gate; return create(input); });
    const payload = { accountId: "account", source: { kind: "folder" as const, path: repo } };
    const pending = workspaceService.createFromSource(payload);
    await registering;
    try { await expect(workspaceService.createFromSource(payload)).rejects.toThrow("already in progress"); }
    finally { release(); await pending; }
    expect(await workspaceService.listByAccount("account")).toHaveLength(1);
    expect(await projectsService.listByAccount("account")).toHaveLength(1);
  });

  it("preserves a successful clone after registration failure and retries only registration", async () => {
    const acquire = vi.spyOn(gitService, "cloneRepo").mockResolvedValue({ clonedPath: repo, defaultBranch: "main", originUrl: "https://example.test/source.git" });
    vi.spyOn(workspaceService, "create").mockRejectedValueOnce(new Error("Database unavailable"));
    const source = { kind: "clone" as const, cloneId: "service-registration-retry", attemptId: "first", url: "https://example.test/source.git", targetPath: root };
    await expect(workspaceService.createFromSource({ accountId: "account", source })).rejects.toThrow("Database unavailable");
    expect(await workspaceService.listByAccount("account")).toEqual([]);
    await fs.writeFile(path.join(repo, "user.txt"), "User data after clone");
    const workspace = await workspaceService.createFromSource({ accountId: "account", source: { ...source, attemptId: "retry" } });
    expect(workspace.rootPath).toBe(repo);
    expect(acquire).toHaveBeenCalledTimes(1);
    expect(await workspaceService.listByAccount("account")).toHaveLength(1);
    expect(await projectsService.listByAccount("account")).toHaveLength(1);
    expect(await fs.readFile(path.join(repo, "user.txt"), "utf8")).toBe("User data after clone");
  });

  it("recovers its own committed workspace if failure arrives after the row was inserted", async () => {
    const acquire = vi.spyOn(gitService, "cloneRepo").mockResolvedValue({ clonedPath: repo, defaultBranch: "main", originUrl: "https://example.test/source.git" });
    const create = workspaceService.create.bind(workspaceService);
    const registration = vi.spyOn(workspaceService, "create").mockImplementationOnce(async (input) => {
      await create(input); throw new Error("Reply failed after insert");
    });
    const source = { kind: "clone" as const, cloneId: "committed-registration", url: "https://example.test/source.git", targetPath: root };
    await expect(workspaceService.createFromSource({ accountId: "account", source })).rejects.toThrow("Reply failed after insert");
    const existing = await workspaceService.listByAccount("account"); expect(existing).toHaveLength(1);
    const retried = await workspaceService.createFromSource({ accountId: "account", source });
    expect(retried.id).toBe(existing[0].id);
    expect(acquire).toHaveBeenCalledTimes(1); expect(registration).toHaveBeenCalledTimes(1);
  });

  it.each([false, true])("reuses the prepared checkout after registration failure (committed: %s)", async (committed) => {
    const acquire = vi.spyOn(gitService, "cloneRepo").mockResolvedValue({ clonedPath: repo, defaultBranch: "main", originUrl: "https://example.test/source.git" });
    const prepare = vi.spyOn(gitService, "importLocalRepoDirect");
    const create = workspaceService.create.bind(workspaceService);
    vi.spyOn(workspaceService, "create").mockImplementationOnce(async (input) => {
      if (committed) await create(input);
      throw new Error("Registration failed");
    });
    const source = { kind: "clone" as const, cloneId: `checkout-retry-${committed}`, url: "https://example.test/source.git", targetPath: root };
    await expect(workspaceService.createFromSource({ accountId: "account", source })).rejects.toThrow("Registration failed");
    await fs.writeFile(path.join(repo, "user.txt"), "Checkout edits");
    const originalPath = `${repo}.original`;
    await fs.rename(repo, originalPath); await fs.mkdir(repo);
    await fs.writeFile(path.join(repo, "replacement.txt"), "Replacement edits");
    await expect(workspaceService.createFromSource({ accountId: "account", source })).rejects.toThrow("Acquired clone directory changed");
    expect(await fs.readFile(path.join(repo, "replacement.txt"), "utf8")).toBe("Replacement edits");
    await fs.rm(repo, { recursive: true }); await fs.rename(originalPath, repo);
    const retried = await workspaceService.createFromSource({ accountId: "account", source });
    expect(retried.rootPath).toBe(repo);
    expect(acquire).toHaveBeenCalledTimes(1); expect(prepare).toHaveBeenCalledTimes(1);
    expect(await workspaceService.listByAccount("account")).toHaveLength(1);
    expect(await fs.readFile(path.join(repo, "user.txt"), "utf8")).toBe("Checkout edits");
  });

  it("rejects a non-repository folder without project records or user file changes", async () => {
    const folder = path.join(root, "not-git"); await fs.mkdir(folder); await fs.writeFile(path.join(folder, "keep.txt"), "User file");
    await expect(workspaceService.createFromSource({ accountId: "account", source: { kind: "folder", path: folder } })).rejects.toThrow("Not a git repository");
    expect(await projectsService.listByAccount("account")).toEqual([]);
    expect(await workspaceService.listByAccount("account")).toEqual([]);
    expect(await fs.readFile(path.join(folder, "keep.txt"), "utf8")).toBe("User file");
  });

  it("keeps committed workspace registration successful when initial diff capture fails", async () => {
    vi.spyOn(gitService, "getHeadSha").mockRejectedValueOnce(new Error("Diff unavailable"));
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const workspace = await workspaceService.createFromSource({ accountId: "account", source: { kind: "folder", path: repo } });
    expect((await workspaceService.listByAccount("account")).map((row) => row.id)).toEqual([workspace.id]);
  });

  it("rejects another account's worktree before filesystem or project mutation", async () => {
    const workspace = await workspaceService.createFromSource({ accountId: "account", source: { kind: "folder", path: repo } });
    const acquire = vi.spyOn(gitService, "importLocalRepo");
    await expect(workspaceService.createFromSource({ accountId: "other", source: { kind: "worktree", projectId: workspace.projectId } }))
      .rejects.toThrow("Project does not belong to this account");
    expect(acquire).not.toHaveBeenCalled();
    expect(await projectsService.listByAccount("other")).toEqual([]);
    expect(await workspaceService.listByAccount("other")).toEqual([]);
  });
});
