import { describe, it, expect, beforeAll, afterAll, onTestFinished, vi } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createServer } from "node:http";
import { WORKSPACE_CLONE_CANCELED } from "@mains/contracts/workspace-intake";
import { cloneRepositoryName } from "@mains/contracts/workspace-intake";
import { ResourceCleanupError } from "../../runtime/resource-lifecycle";
import { installTestBackendRuntime } from "../../../test/backend-runtime";
import { augmentPathForPackagedApp } from "../providers/providers.utils";

// ─────────────────────────────────────────────────────────────
// git module tests — real temporary repos, no simple-git mock.
//
// The interface is the test surface: semantics-bearing methods (three-dot
// branch diff, auto-upstream push, worktree import, snapshot synthesis) are
// exercised against actual git behavior. Pure pass-through methods get no
// dedicated tests. See CONTEXT.md "git test surface".
// ─────────────────────────────────────────────────────────────

// Every test here shells out to the real git binary (often several times per
// test: init, commit, clone, fetch, push). Under full-suite load those spawns
// queue behind other workers and the default 5s runner timeout turns into
// flaky failures — in isolation the file passes comfortably. The bump is a
// kill-switch for hung processes, not a performance target.
vi.setConfig({ testTimeout: 30_000 });

// gitService reads host paths for the worktrees dir and initRepo's default
// parent; point both at the test sandbox.
const paths = vi.hoisted(() => ({ base: "" }));

import { gitService } from "./git.service";
import {
  hashContent,
  buildPerFileDiffHashes,
  parsePerFileDiffStats,
} from "./git-snapshot";
import { worktreeWrites } from "./worktree-writes";

let sandbox: string;
let restoreRuntime: () => void;

/** Run git in a repo (isolated from the user's global/system config). */
function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf-8" }).trim();
}

let repoCounter = 0;

/** Fresh repo on `main` with a committed README and a local identity. */
function makeRepo(): string {
  const repo = path.join(sandbox, `repo-${++repoCounter}`);
  fs.mkdirSync(repo, { recursive: true });
  git(repo, "init", "-b", "main");
  git(repo, "config", "user.email", "test@mains.local");
  git(repo, "config", "user.name", "Mains Test");
  fs.writeFileSync(path.join(repo, "README.md"), "# test\n");
  git(repo, "add", ".");
  git(repo, "commit", "-m", "init");
  return repo;
}

function write(repo: string, file: string, content: string): void {
  fs.writeFileSync(path.join(repo, file), content);
}

/** A real loopback Git remote, independent of filtered GIT_CONFIG_* overrides. */
async function serveGitRemote(repo: string) {
  git(repo, "update-server-info");
  const directory = path.join(repo, ".git");
  const server = createServer((request, response) => {
    const relative = new URL(request.url ?? "/", "http://127.0.0.1").pathname;
    const file = path.resolve(directory, `.${decodeURIComponent(relative)}`);
    if (!file.startsWith(directory + path.sep)) { response.writeHead(404).end(); return; }
    fs.readFile(file, (error, bytes) => {
      response.writeHead(error ? 404 : 200, { "Content-Type": "application/octet-stream" });
      response.end(error ? undefined : bytes);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  onTestFinished(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing test server port");
  return `http://127.0.0.1:${address.port}`;
}

/**
 * Stand in for a live run in the repo's worktree, so the app's own writes get
 * recorded; returns the files recorded since. Closed when the test ends.
 */
function watchWorktree(repo: string): () => Set<string> {
  const topLevel = fs.realpathSync.native(repo);
  const runId = `watcher-${++repoCounter}`;
  const since = Date.now();
  worktreeWrites.open(topLevel, runId, since);
  onTestFinished(() => worktreeWrites.close(topLevel, runId, Date.now()));
  return () => worktreeWrites.peersSince(topLevel, runId, since).paths;
}

beforeAll(() => {
  sandbox = fs.mkdtempSync(path.join(os.tmpdir(), "mains-git-test-"));
  paths.base = sandbox;
  restoreRuntime = installTestBackendRuntime({
    getPath: (name) => path.join(paths.base, name),
  });
});

afterAll(() => {
  restoreRuntime();
  fs.rmSync(sandbox, { recursive: true, force: true });
});

// ─────────────────────────────────────────────────────────────
// captureDiffSnapshot
// ─────────────────────────────────────────────────────────────

describe("getCommitPreviewDiff", () => {
  it("includes new files and net tracked changes without modifying the index", async () => {
    const repo = makeRepo();
    write(repo, "README.md", "# staged\n");
    git(repo, "add", "README.md");
    write(repo, "README.md", "# working\n");
    write(repo, "özet.md", "new file contents\n");
    write(repo, ".gitignore", "ignored.txt\n");
    write(repo, "ignored.txt", "ignored contents\n");
    const indexBefore = fs.readFileSync(path.join(repo, ".git/index"));
    const statusBefore = git(repo, "--no-optional-locks", "status", "--porcelain");

    const diff = await gitService.getCommitPreviewDiff(repo);

    expect(diff).toContain("+# working");
    expect(diff).not.toContain("+# staged");
    expect(diff).toContain("özet.md");
    expect(diff).toContain("+new file contents");
    expect(diff).not.toContain("ignored contents");
    expect(fs.readFileSync(path.join(repo, ".git/index"))).toEqual(indexBefore);
    expect(git(repo, "--no-optional-locks", "status", "--porcelain")).toBe(statusBefore);
    expect(git(repo, "diff", "--cached")).toContain("+# staged");
  });

  it("excludes unstaged edits and untracked files when staged-only is requested", async () => {
    const repo = makeRepo();
    write(repo, "README.md", "# staged\n");
    git(repo, "add", "README.md");
    write(repo, "README.md", "# working\n");
    write(repo, "new.txt", "new file\n");

    const diff = await gitService.getCommitPreviewDiff(repo, false);

    expect(diff).toContain("+# staged");
    expect(diff).not.toContain("+# working");
    expect(diff).not.toContain("new.txt");
  });

  it.each(["sha1", "sha256"])("previews the first commit in a %s repository without creating an index", async (format) => {
    const repo = path.join(sandbox, `repo-${++repoCounter}`);
    fs.mkdirSync(repo);
    git(repo, "init", "-b", "main", `--object-format=${format}`);
    write(repo, "new.txt", "first commit contents\n");

    const diff = await gitService.getCommitPreviewDiff(repo);

    expect(diff).toContain("+first commit contents");
    expect(fs.existsSync(path.join(repo, ".git/index"))).toBe(false);
    expect(git(repo, "status", "--porcelain")).toBe("?? new.txt");
  });
});

describe("getRecentSubjects", () => {
  it("lists subjects newest first, up to the limit", async () => {
    const repo = makeRepo();
    for (const subject of ["a", "b", "c"]) {
      git(repo, "commit", "--allow-empty", "-m", subject);
    }

    expect(await gitService.getRecentSubjects(repo, "HEAD", 10)).toEqual(["c", "b", "a", "init"]);
    expect(await gitService.getRecentSubjects(repo, "HEAD", 2)).toEqual(["c", "b"]);
  });

  it("leaves merge commits out and fills the limit with real ones", async () => {
    const repo = makeRepo();
    git(repo, "checkout", "-b", "topic");
    git(repo, "commit", "--allow-empty", "-m", "fix: on topic");
    git(repo, "checkout", "main");
    git(repo, "commit", "--allow-empty", "-m", "feat: on main");
    git(repo, "merge", "--no-ff", "-m", "Merge branch 'topic'", "topic");

    const subjects = await gitService.getRecentSubjects(repo, "HEAD", 3);

    expect(subjects).toHaveLength(3);
    expect(subjects).not.toContain("Merge branch 'topic'");
    expect(subjects).toEqual(
      expect.arrayContaining(["fix: on topic", "feat: on main", "init"]),
    );
  });

  it("reads the given ref, even when a file shares its name", async () => {
    const repo = makeRepo();
    git(repo, "checkout", "-b", "topic");
    git(repo, "commit", "--allow-empty", "-m", "fix: on topic");
    git(repo, "checkout", "main");
    write(repo, "topic", "not a ref\n");

    expect(await gitService.getRecentSubjects(repo, "topic", 10)).toEqual(["fix: on topic", "init"]);
    expect(await gitService.getRecentSubjects(repo, "main", 10)).toEqual(["init"]);
  });

  it("rejects on a branch with no commits yet, and on a ref that reads as an option", async () => {
    const repo = path.join(sandbox, `repo-${++repoCounter}`);
    fs.mkdirSync(repo);
    git(repo, "init", "-b", "main");

    await expect(gitService.getRecentSubjects(repo, "HEAD", 10)).rejects.toThrow();
    await expect(gitService.getRecentSubjects(makeRepo(), "--output=leak.txt", 10)).rejects.toThrow(
      "Invalid ref",
    );
  });
});

describe("captureDiffSnapshot", () => {
  it("returns an empty snapshot for a clean tree", async () => {
    const repo = makeRepo();
    const head = await gitService.getHeadSha(repo);

    const snap = await gitService.captureDiffSnapshot(repo, head);

    expect(snap.baseRef).toBe(head);
    expect(snap.diffText).toBe("");
    expect(snap.files).toEqual([]);
    expect(snap.untrackedFiles).toEqual([]);
    expect(snap.shortstat).toBe("");
  });

  it("captures tracked modifications with shortstat", async () => {
    const repo = makeRepo();
    const head = await gitService.getHeadSha(repo);
    write(repo, "README.md", "# changed\n");

    const snap = await gitService.captureDiffSnapshot(repo, head);

    expect(snap.diffText).toContain("-# test");
    expect(snap.diffText).toContain("+# changed");
    expect(snap.files).toEqual(["README.md"]);
    expect(snap.untrackedFiles).toEqual([]);
    expect(snap.shortstat).toContain("1 file changed");
  });

  it("inlines small untracked files as synthetic hunks and merges the shortstat", async () => {
    const repo = makeRepo();
    const head = await gitService.getHeadSha(repo);
    write(repo, "new.txt", "hello\nworld\n");

    const snap = await gitService.captureDiffSnapshot(repo, head);

    expect(snap.diffText).toContain("diff --git a/new.txt b/new.txt");
    expect(snap.diffText).toContain("new file mode 100644");
    expect(snap.diffText).toContain("+hello");
    expect(snap.files).toContain("new.txt");
    expect(snap.untrackedFiles).toEqual(["new.txt"]);
    // git's shortstat omits untracked files; the snapshot merges them in — and
    // git itself is the oracle for the count, since staging the same file is
    // what the numbers claim to predict. Splitting on "\n" used to add one.
    git(repo, "add", "new.txt");
    expect(snap.shortstat).toBe(
      git(repo, "diff", "--cached", "--shortstat", head),
    );
    expect(parsePerFileDiffStats(snap.diffText).get("new.txt")).toEqual({
      additions: 2,
      deletions: 0,
      isNew: true,
      status: "added",
    });
  });

  it("stubs an empty untracked file rather than counting a phantom line", async () => {
    const repo = makeRepo();
    const head = await gitService.getHeadSha(repo);
    write(repo, "empty.txt", "");

    const snap = await gitService.captureDiffSnapshot(repo, head);

    expect(snap.diffText).toContain("(empty file)");
    expect(snap.shortstat).not.toMatch(/insertion/);
    expect(parsePerFileDiffStats(snap.diffText).get("empty.txt")).toEqual({
      additions: 0,
      deletions: 0,
      isNew: true,
      status: "added",
    });
  });

  it("stubs large untracked files instead of inlining them", async () => {
    const repo = makeRepo();
    const head = await gitService.getHeadSha(repo);
    write(repo, "big.bin", "x".repeat(300 * 1024));

    const snap = await gitService.captureDiffSnapshot(repo, head);

    expect(snap.diffText).toContain("Binary or large file");
    expect(snap.diffText).not.toContain("+xxx");
    expect(snap.untrackedFiles).toEqual(["big.bin"]);
  });

  // Read as UTF-8, an image's 0x0A bytes become "lines": a small .webp landed
  // in the panel as "+334" and inflated the workspace total with it. Size was
  // the only gate, so anything under 256KB was counted line by line.
  it("stubs small untracked binary files instead of counting their bytes as lines", async () => {
    const repo = makeRepo();
    const head = await gitService.getHeadSha(repo);
    fs.writeFileSync(
      path.join(repo, "cover.webp"),
      Buffer.from([0x52, 0x49, 0x46, 0x46, 0x00, 0x0a, 0x0a, 0x00, 0x0a]),
    );

    const snap = await gitService.captureDiffSnapshot(repo, head);

    expect(snap.diffText).toContain("Binary or large file");
    expect(snap.untrackedFiles).toEqual(["cover.webp"]);
    expect(snap.shortstat).not.toMatch(/insertion/);
    expect(parsePerFileDiffStats(snap.diffText).get("cover.webp")).toEqual({
      additions: 0,
      deletions: 0,
      isNew: true,
      status: "added",
    });
  });

  // Escaped names made the file list unreadable, and the synthetic-hunk builder
  // stat'ed the quoted string — so an untracked non-ASCII file rendered as
  // "(could not read file)" rather than its contents.
  it("reports non-ASCII paths verbatim and still inlines their content", async () => {
    const repo = makeRepo();
    const head = await gitService.getHeadSha(repo);
    fs.mkdirSync(path.join(repo, "raporlar"));
    write(repo, "raporlar/özet.md", "merhaba\n");

    const snap = await gitService.captureDiffSnapshot(repo, head);

    expect(snap.untrackedFiles).toContain("raporlar/özet.md");
    expect(snap.files).toContain("raporlar/özet.md");
    expect(snap.diffText).toContain("+merhaba");
    expect(snap.diffText).not.toContain("\\303\\266");
    expect(snap.diffText).not.toContain("could not read file");
  });

  it("includes a tracked file deleted from the working tree", async () => {
    const repo = makeRepo();
    const head = await gitService.getHeadSha(repo);
    fs.rmSync(path.join(repo, "README.md"));

    const snap = await gitService.captureDiffSnapshot(repo, head);

    expect(snap.files).toEqual(["README.md"]);
    expect(snap.diffText).toContain("deleted file");
    expect(parsePerFileDiffStats(snap.diffText).get("README.md")).toMatchObject({
      status: "deleted",
      isNew: false,
      additions: 0,
      deletions: 1,
    });
  });

  it("throws on an unknown baseRef instead of degrading to an empty diff (all-or-throw)", async () => {
    const repo = makeRepo();
    write(repo, "README.md", "# dirty\n");

    await expect(
      gitService.captureDiffSnapshot(repo, "deadbeefdeadbeefdeadbeefdeadbeefdeadbeef"),
    ).rejects.toThrow();
  });

  it("throws when the path is not a git repo", async () => {
    const dir = path.join(sandbox, "not-a-repo");
    fs.mkdirSync(dir, { recursive: true });

    await expect(gitService.captureDiffSnapshot(dir, "HEAD")).rejects.toThrow();
  });
});

// ─────────────────────────────────────────────────────────────
// importLocalRepo / importLocalRepoDirect
// ─────────────────────────────────────────────────────────────

describe("importLocalRepo", () => {
  it("creates a branch + worktree under the project's worktrees dir", async () => {
    const repo = makeRepo();

    const result = await gitService.importLocalRepo(repo, {
      projectName: "myproj",
    });

    expect(result.baseBranch).toBe("main");
    expect(result.branchName).toBe(result.worktreeName);
    expect(result.worktreePath).toBe(
      path.join(sandbox, "userData", "worktrees", "myproj", result.worktreeName),
    );
    expect(fs.existsSync(path.join(result.worktreePath, "README.md"))).toBe(true);
    // The import branch exists in the source repo.
    expect(git(repo, "branch", "--list", result.branchName)).toContain(
      result.branchName,
    );
    expect(result.originUrl).toBeNull();
  });

  it("honors a custom branch name", async () => {
    const repo = makeRepo();

    const result = await gitService.importLocalRepo(repo, {
      projectName: "myproj",
      branchName: "my-branch",
    });

    expect(result.branchName).toBe("my-branch");
    expect(result.worktreeName).toBe("my-branch");
  });

  it("creates the worktree branch from the explicit base, not the source checkout", async () => {
    const repo = makeRepo();
    git(repo, "checkout", "-b", "source-feature");
    write(repo, "feature-only.txt", "feature\n");
    git(repo, "add", ".");
    git(repo, "commit", "-m", "feature-only");

    const result = await gitService.importLocalRepo(repo, {
      projectName: "myproj",
      branchName: "from-main",
      baseBranch: "main",
    });

    expect(result.baseBranch).toBe("main");
    expect(fs.existsSync(path.join(result.worktreePath, "feature-only.txt"))).toBe(
      false,
    );
  });

  it("throws for a non-repo path", async () => {
    const dir = path.join(sandbox, "plain-dir");
    fs.mkdirSync(dir, { recursive: true });

    await expect(
      gitService.importLocalRepo(dir, { projectName: "p" }),
    ).rejects.toThrow(
      "Not a git repository",
    );
  });
});

describe("importLocalRepoDirect", () => {
  it("preserves distinct fetch and push paths containing spaces", async () => {
    const repo = makeRepo();
    const fetchUrl = path.join(sandbox, "Tasarım Ekibi", "kaynak.git");
    const pushUrl = path.join(sandbox, "Yayın Alanı", "hedef.git");
    git(repo, "remote", "add", "origin", fetchUrl);
    git(repo, "remote", "set-url", "--push", "origin", pushUrl);

    expect((await gitService.importLocalRepoDirect(repo)).originUrl).toBe(fetchUrl);
    expect(await gitService.getRemotes(repo)).toEqual([{ name: "origin", fetchUrl, pushUrl }]);
  });

  it("returns the active branch and origin metadata without creating a worktree", async () => {
    const repo = makeRepo();
    git(repo, "remote", "add", "origin", "https://github.com/foo/bar.git");

    const result = await gitService.importLocalRepoDirect(repo);

    expect(result.branchName).toBe("main");
    expect(result.baseBranch).toBe("main");
    expect(result.sourcePath).toBe(repo);
    expect(result.originUrl).toBe("https://github.com/foo/bar.git");
  });

  it("keeps the live checkout separate from the repository default branch", async () => {
    const repo = makeRepo();
    git(repo, "remote", "add", "origin", "https://github.com/foo/bar.git");
    git(repo, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
    git(repo, "checkout", "-b", "feature/live");

    const result = await gitService.importLocalRepoDirect(repo);

    expect(result.branchName).toBe("feature/live");
    expect(result.baseBranch).toBe("main");
  });
});

// ─────────────────────────────────────────────────────────────
// initRepo / cloneRepo
// ─────────────────────────────────────────────────────────────

describe("initRepo", () => {
  it("creates a fresh repo on main with an initial commit", async () => {
    const parent = path.join(sandbox, "init-parent");
    fs.mkdirSync(parent, { recursive: true });

    const result = await gitService.initRepo("fresh", parent);

    expect(result.rootPath).toBe(path.join(parent, "fresh"));
    expect(result.defaultBranch).toBe("main");
    expect(await gitService.getCurrentBranch(result.rootPath)).toBe("main");
    expect(git(result.rootPath, "log", "--oneline")).toContain("Initial commit");
  });

  it("throws when the folder already exists", async () => {
    const parent = path.join(sandbox, "init-parent-2");
    fs.mkdirSync(path.join(parent, "taken"), { recursive: true });

    await expect(gitService.initRepo("taken", parent)).rejects.toThrow(
      "Folder already exists",
    );
  });
});

describe("cloneRepo", () => {
  it.each(["clone", "init"])("preserves user files added to the %s reservation before publication", async (kind) => {
    const url = await serveGitRemote(makeRepo());
    const destination = path.join(sandbox, kind === "clone" ? cloneRepositoryName(url) : "init-with-user-files");
    const rmdir = fs.promises.rmdir.bind(fs.promises);
    let added = false;
    const publication = vi.spyOn(fs.promises, "rmdir").mockImplementation(async (location, ...args) => {
      if (String(location) === destination && !added) { added = true; await fs.promises.writeFile(path.join(destination, "keep.txt"), "User data"); }
      return rmdir(location, ...args);
    });
    let failure: unknown;
    try { failure = await (kind === "clone" ? gitService.cloneRepo(url, sandbox) : gitService.initRepo("init-with-user-files", sandbox)).catch((error: unknown) => error); }
    finally { publication.mockRestore(); }
    expect(["ENOTEMPTY", "EEXIST"]).toContain((failure as NodeJS.ErrnoException).code);
    expect(fs.readFileSync(path.join(destination, "keep.txt"), "utf8")).toBe("User data");
    expect(fs.existsSync(path.join(destination, ".git"))).toBe(false);
  });

  it("attempts every cleanup and exposes a retry when temporary cleanup fails", async () => {
    const url = await serveGitRemote(makeRepo());
    const destination = path.join(sandbox, cloneRepositoryName(url));
    const initial = fs.readdirSync(sandbox);
    const remove = fs.promises.rm.bind(fs.promises), rmdir = fs.promises.rmdir.bind(fs.promises);
    let failPublish = true, failCleanup = true;
    const publish = vi.spyOn(fs.promises, "rmdir").mockImplementation(async (location, ...args) => {
      if (String(location) === destination && failPublish) { failPublish = false; throw new Error("Publish failed"); }
      return rmdir(location, ...args);
    });
    const cleanup = vi.spyOn(fs.promises, "rm").mockImplementation(async (location, ...args) => {
      if (path.dirname(String(location)) === sandbox && String(location) !== destination && failCleanup) { failCleanup = false; throw new Error("Cleanup failed"); }
      return remove(location, ...args);
    });
    let failure: unknown;
    try { failure = await gitService.cloneRepo(url, sandbox).catch((error: unknown) => error); }
    finally { publish.mockRestore(); cleanup.mockRestore(); }
    expect(failure).toBeInstanceOf(ResourceCleanupError);
    expect(fs.existsSync(destination)).toBe(false);
    await (failure as ResourceCleanupError).close();
    expect(fs.readdirSync(sandbox).filter((name) => !initial.includes(name))).toEqual([]);
  });

  it("clones a loopback HTTP remote with Git's default security guards", async () => {
    const url = await serveGitRemote(makeRepo());
    const parent = path.join(sandbox, "http-clone");
    fs.mkdirSync(parent);
    const result = await gitService.cloneRepo(url, parent);
    expect(result.defaultBranch).toBe("main");
    expect(result.originUrl).toBe(url);
    expect(fs.readFileSync(path.join(result.clonedPath, "README.md"), "utf8").trim()).toBe("# test");
  });

  it("stops a real in-flight Git request and removes its partial checkout", async () => {
    let requestStarted!: () => void;
    const started = new Promise<void>((resolve) => { requestStarted = resolve; });
    const server = createServer(() => requestStarted());
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing test server port");
    const controller = new AbortController();
    const pending = gitService.cloneRepo(`http://127.0.0.1:${address.port}/slow.git`, sandbox, controller.signal);
    onTestFinished(async () => {
      controller.abort();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await pending.catch(() => {});
    });
    const rejected = expect(pending).rejects.toThrow(WORKSPACE_CLONE_CANCELED);
    await started;
    expect(fs.existsSync(path.join(sandbox, "slow"))).toBe(true);
    controller.abort();
    await rejected;
    expect(fs.existsSync(path.join(sandbox, "slow"))).toBe(false);
  });

  it("preserves an existing destination on failure and does no work when already canceled", async () => {
    const destination = path.join(sandbox, "owned");
    fs.mkdirSync(destination);
    fs.writeFileSync(path.join(destination, "keep.txt"), "existing files");
    const controller = new AbortController();
    await expect(gitService.cloneRepo("https://mains-test.invalid/owned.git", sandbox, controller.signal)).rejects.toMatchObject({ code: "EEXIST" });
    controller.abort();
    await expect(gitService.cloneRepo("https://mains-test.invalid/owned.git", sandbox, controller.signal)).rejects.toThrow(WORKSPACE_CLONE_CANCELED);
    expect(fs.readFileSync(path.join(destination, "keep.txt"), "utf8")).toBe("existing files");
  });

  it("preserves a replacement directory when an in-flight clone is canceled", async () => {
    let requestStarted!: () => void;
    const started = new Promise<void>((resolve) => { requestStarted = resolve; });
    const server = createServer(() => requestStarted());
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing test server port");
    const controller = new AbortController();
    const pending = gitService.cloneRepo(`http://127.0.0.1:${address.port}/replaced.git`, sandbox, controller.signal);
    onTestFinished(async () => {
      controller.abort(); server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await pending.catch(() => {});
    });
    const rejected = expect(pending).rejects.toThrow(WORKSPACE_CLONE_CANCELED);
    await started;
    const destination = path.join(sandbox, "replaced");
    fs.renameSync(destination, path.join(sandbox, "moved-partial-clone"));
    fs.mkdirSync(destination);
    fs.writeFileSync(path.join(destination, "keep.txt"), "User replacement");
    controller.abort(); await rejected;
    expect(fs.readFileSync(path.join(destination, "keep.txt"), "utf8")).toBe("User replacement");
  });

  it.runIf(process.platform === "win32")("clones with the stale PATH inherited from Windows Explorer", async () => {
    const source = makeRepo();
    const url = await serveGitRemote(source);
    const parent = path.join(sandbox, "Türkçe clone parent");
    fs.mkdirSync(parent);
    vi.stubEnv("PATH", path.join(process.env.SystemRoot ?? "C:\\Windows", "System32"));
    try {
      augmentPathForPackagedApp(true);
      const result = await gitService.cloneRepo(url, parent);
      expect(result.defaultBranch).toBe("main");
      expect(result.originUrl).toBe(url);
      expect(path.dirname(result.clonedPath)).toBe(parent);
      expect(fs.readFileSync(path.join(result.clonedPath, "README.md"), "utf8").trim()).toBe("# test");
      expect(await gitService.getCurrentBranch(result.clonedPath)).toBe("main");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("rejects option-injection and non-transport URLs", async () => {
    await expect(
      gitService.cloneRepo("-oProxyCommand=evil", sandbox),
    ).rejects.toThrow("Invalid repository URL");
    await expect(
      gitService.cloneRepo("file:///etc/passwd", sandbox),
    ).rejects.toThrow(/repository URLs are supported/);
    await expect(
      gitService.cloneRepo("/local/path", sandbox),
    ).rejects.toThrow(/repository URLs are supported/);
    await expect(
      gitService.cloneRepo("ext::sh -c whoami", sandbox),
    ).rejects.toThrow(/repository URLs are supported/);
  });
});

// ─────────────────────────────────────────────────────────────
// push — auto-upstream
// ─────────────────────────────────────────────────────────────

describe("push", () => {
  it("sets the upstream automatically when the branch has none", async () => {
    const origin = path.join(sandbox, "origin.git");
    fs.mkdirSync(origin);
    git(origin, "init", "--bare", "-b", "main");
    const repo = makeRepo();
    git(repo, "remote", "add", "origin", origin);

    const result = await gitService.push(repo);

    expect(result).toEqual({ branch: "main", remote: "origin" });
    // Upstream tracking is now configured…
    expect(git(repo, "rev-parse", "--abbrev-ref", "main@{upstream}")).toBe(
      "origin/main",
    );
    // …so a second push (new commit) succeeds without --set-upstream.
    write(repo, "b.txt", "b\n");
    git(repo, "add", ".");
    git(repo, "commit", "-m", "second");
    await expect(gitService.push(repo)).resolves.toEqual({
      branch: "main",
      remote: "origin",
    });
  });

  it("throws when there is no remote", async () => {
    const repo = makeRepo();
    await expect(gitService.push(repo)).rejects.toThrow();
  });
});

describe("pullFastForward", () => {
  /** A repo tracking a bare origin, plus a second clone to push from. */
  function makeTrackingPair(): { repo: string; other: string } {
    const origin = path.join(sandbox, `origin-${++repoCounter}.git`);
    fs.mkdirSync(origin);
    git(origin, "init", "--bare", "-b", "main");
    const repo = makeRepo();
    git(repo, "remote", "add", "origin", origin);
    git(repo, "push", "-u", "origin", "main");

    const other = path.join(sandbox, `other-${repoCounter}`);
    git(sandbox, "clone", origin, other);
    git(other, "config", "user.email", "other@mains.local");
    git(other, "config", "user.name", "Other");
    return { repo, other };
  }

  it("reports nothing received when the branch is already current", async () => {
    const { repo } = makeTrackingPair();
    const head = git(repo, "rev-parse", "HEAD");

    const result = await gitService.pullFastForward(repo);

    expect(result).toEqual({ received: 0, head });
  });

  it("counts the commits it fast-forwarded in", async () => {
    const { repo, other } = makeTrackingPair();
    write(other, "remote-1.txt", "1\n");
    git(other, "add", ".");
    git(other, "commit", "-m", "remote one");
    write(other, "remote-2.txt", "2\n");
    git(other, "add", ".");
    git(other, "commit", "-m", "remote two");
    git(other, "push", "origin", "main");

    const result = await gitService.pullFastForward(repo);

    expect(result.received).toBe(2);
    expect(fs.existsSync(path.join(repo, "remote-2.txt"))).toBe(true);
  });

  it("records the files that arrived while a run is live", async () => {
    const { repo, other } = makeTrackingPair();
    write(other, "remote-1.txt", "1\n");
    write(other, "README.md", "# changed upstream\n");
    git(other, "add", ".");
    git(other, "commit", "-m", "remote");
    git(other, "push", "origin", "main");
    const written = watchWorktree(repo);

    await gitService.pullFastForward(repo);

    expect(written()).toEqual(new Set(["remote-1.txt", "README.md"]));
  });

  // The whole reason for --ff-only: a refusal leaves the repo untouched
  // instead of mid-merge with a conflicted tree no UI here can resolve.
  it("refuses a diverged branch without changing anything", async () => {
    const { repo, other } = makeTrackingPair();
    write(other, "theirs.txt", "theirs\n");
    git(other, "add", ".");
    git(other, "commit", "-m", "theirs");
    git(other, "push", "origin", "main");
    write(repo, "mine.txt", "mine\n");
    git(repo, "add", ".");
    git(repo, "commit", "-m", "mine");
    const head = git(repo, "rev-parse", "HEAD");

    await expect(gitService.pullFastForward(repo)).rejects.toThrow();

    expect(git(repo, "rev-parse", "HEAD")).toBe(head);
    expect(git(repo, "status", "--porcelain")).toBe("");
    expect(fs.existsSync(path.join(repo, "theirs.txt"))).toBe(false);
  });
});

// ─────────────────────────────────────────────────────────────
// getBranchDiff / getBranchLog — base..HEAD semantics
// ─────────────────────────────────────────────────────────────

describe("getBranchDiff", () => {
  it("three-dot diff contains only the branch's own changes", async () => {
    const repo = makeRepo();
    // Branch work: change a.txt on feat.
    git(repo, "checkout", "-b", "feat");
    write(repo, "a.txt", "feat change\n");
    git(repo, "add", ".");
    git(repo, "commit", "-m", "feat: a");
    // Base moves on independently: b.txt lands on main after divergence.
    git(repo, "checkout", "main");
    write(repo, "b.txt", "main change\n");
    git(repo, "add", ".");
    git(repo, "commit", "-m", "main: b");
    git(repo, "checkout", "feat");

    const diff = await gitService.getBranchDiff(repo, "main");

    expect(diff).toContain("a.txt");
    // Two-dot would show main's b.txt as a deletion; three-dot must not.
    expect(diff).not.toContain("b.txt");
  });
});

describe("getMergeBase", () => {
  it("anchors a snapshot at the branch point, so it holds commits and uncommitted work", async () => {
    const repo = makeRepo();
    const branchPoint = git(repo, "rev-parse", "HEAD");
    git(repo, "checkout", "-b", "feat");
    write(repo, "committed.txt", "committed\n");
    git(repo, "add", ".");
    git(repo, "commit", "-m", "feat: committed");
    git(repo, "checkout", "main");
    write(repo, "base-only.txt", "main change\n");
    git(repo, "add", ".");
    git(repo, "commit", "-m", "main: moves on");
    git(repo, "checkout", "feat");
    write(repo, "README.md", "# edited\n");
    write(repo, "özet.txt", "untracked\n");

    const mergeBase = await gitService.getMergeBase(repo, "main");
    const snapshot = await gitService.captureDiffSnapshot(repo, mergeBase);

    expect(mergeBase).toBe(branchPoint);
    expect([...snapshot.files].sort()).toEqual(["README.md", "committed.txt", "özet.txt"].sort());
    expect(snapshot.diffText).toContain("+committed");
    expect(snapshot.diffText).toContain("+untracked");
    expect(snapshot.diffText).not.toContain("base-only.txt");
  });

  it("throws for a missing ref, an option-like ref and unrelated histories", async () => {
    const repo = makeRepo();
    await expect(gitService.getMergeBase(repo, "origin/main")).rejects.toThrow();
    await expect(gitService.getMergeBase(repo, "--all")).rejects.toThrow("Invalid ref");
    git(repo, "checkout", "--orphan", "island");
    git(repo, "commit", "-m", "unrelated root");
    await expect(gitService.getMergeBase(repo, "main")).rejects.toThrow("share no history");
  });
});

describe("listCommits / getCommitDiff", () => {
  it("lists the branch's own commits newest first, and recent history without a base", async () => {
    const repo = makeRepo();
    git(repo, "checkout", "-b", "feat");
    write(repo, "a.txt", "1\n");
    git(repo, "add", ".");
    git(repo, "commit", "-m", "feat: first\n\nBody text stays out of the list.");
    git(repo, "commit", "--allow-empty", "-m", "fix: ikinci değişiklik | ayraç");

    const own = await gitService.listCommits(repo, { since: "main", limit: 100 });
    expect(own.map((commit) => commit.subject)).toEqual(["fix: ikinci değişiklik | ayraç", "feat: first"]);
    expect(own[0]).toMatchObject({ sha: git(repo, "rev-parse", "HEAD"), author: "Mains Test" });
    expect(Number.isNaN(Date.parse(own[0].committedAt))).toBe(false);
    expect((await gitService.listCommits(repo, { limit: 100 })).map((commit) => commit.subject)).toHaveLength(3);
    expect(await gitService.listCommits(repo, { limit: 1 })).toHaveLength(1);
    await expect(gitService.listCommits(repo, { since: "origin/main", limit: 5 })).rejects.toThrow();
    await expect(gitService.listCommits(repo, { since: "--all", limit: 5 })).rejects.toThrow("Invalid ref");
  });

  it("shows only that commit, whatever came later or is still uncommitted", async () => {
    const repo = makeRepo();
    write(repo, "özet dosya.txt", "bir\n");
    git(repo, "add", ".");
    git(repo, "commit", "-m", "feat: add");
    const sha = git(repo, "rev-parse", "HEAD");
    write(repo, "later.txt", "later\n");
    git(repo, "add", ".");
    git(repo, "commit", "-m", "feat: later");
    write(repo, "README.md", "# dirty\n");

    const diff = await gitService.getCommitDiff(repo, sha);
    expect(diff.files).toEqual(["özet dosya.txt"]);
    expect(diff.diffText).toMatch(/^diff --git /);
    expect(diff.diffText).toContain("+bir");
    expect(diff.shortstat).toBe("1 file changed, 1 insertion(+)");
  });

  it("shows a root commit as new files even when git is told to hide it", async () => {
    const repo = makeRepo();
    git(repo, "config", "log.showRoot", "false");
    const diff = await gitService.getCommitDiff(repo, git(repo, "rev-parse", "HEAD"));
    expect(diff.files).toEqual(["README.md"]);
    expect(diff.diffText).toContain("+# test");
  });

  it("shows what a merge brought into the branch", async () => {
    const repo = makeRepo();
    git(repo, "checkout", "-b", "feat");
    write(repo, "feat.txt", "feat\n");
    git(repo, "add", ".");
    git(repo, "commit", "-m", "feat");
    git(repo, "checkout", "main");
    write(repo, "main.txt", "main\n");
    git(repo, "add", ".");
    git(repo, "commit", "-m", "main");
    git(repo, "checkout", "feat");
    git(repo, "merge", "--no-edit", "main");
    const diff = await gitService.getCommitDiff(repo, git(repo, "rev-parse", "HEAD"));
    expect(diff.files).toEqual(["main.txt"]);
    expect(diff.diffText.match(/^diff --git /gm)).toHaveLength(1);
  });

  it("accepts nothing but a full commit name", async () => {
    const repo = makeRepo();
    for (const sha of ["HEAD", "--output=/tmp/x", "abc123", ""]) {
      await expect(gitService.getCommitDiff(repo, sha)).rejects.toThrow("Invalid commit");
    }
    await expect(gitService.getCommitDiff(repo, "a".repeat(40))).rejects.toThrow();
  });
});

describe("getBranchLog", () => {
  it("lists only commits unique to the branch", async () => {
    const repo = makeRepo();
    git(repo, "checkout", "-b", "feat");
    write(repo, "a.txt", "1\n");
    git(repo, "add", ".");
    git(repo, "commit", "-m", "feat commit");

    const log = await gitService.getBranchLog(repo, "main");

    expect(log).toEqual(["feat commit"]);
  });

  it("returns more than 20 branch commits by default and honours an explicit limit", async () => {
    const repo = makeRepo();
    git(repo, "checkout", "-b", "feat");
    const subjects = Array.from({ length: 25 }, (_, i) => `feature change ${i + 1}`);
    for (const subject of subjects) git(repo, "commit", "--allow-empty", "-m", subject);
    git(repo, "checkout", "main");
    git(repo, "commit", "--allow-empty", "-m", "unrelated base change");
    git(repo, "checkout", "feat");

    expect(await gitService.getBranchLog(repo, "main")).toEqual([...subjects].reverse());
    expect(await gitService.getBranchLog(repo, "main", 3)).toEqual(subjects.slice(-3).reverse());
  });
});

// ─────────────────────────────────────────────────────────────
// discardPaths / renameBranch
// ─────────────────────────────────────────────────────────────

describe("discardPaths", () => {
  it("restores a committed file and leaves the others alone", async () => {
    const repo = makeRepo();
    write(repo, "README.md", "# dirty\n");
    write(repo, "untouched.txt", "keep me\n");

    await gitService.discardPaths(repo, ["README.md"]);

    expect(fs.readFileSync(path.join(repo, "README.md"), "utf-8")).toBe(
      "# test\n",
    );
    expect(fs.existsSync(path.join(repo, "untouched.txt"))).toBe(true);
  });

  // A file created since the last commit has no committed state to go back to,
  // so discarding it means removing it — from the index as well as the disk.
  it("deletes a file HEAD never had, staged or not", async () => {
    const repo = makeRepo();
    write(repo, "untracked.txt", "new\n");
    write(repo, "staged.txt", "new\n");
    git(repo, "add", "staged.txt");

    await gitService.discardPaths(repo, ["untracked.txt", "staged.txt"]);

    expect(fs.existsSync(path.join(repo, "untracked.txt"))).toBe(false);
    expect(fs.existsSync(path.join(repo, "staged.txt"))).toBe(false);
    expect((await gitService.getStatus(repo)).isClean).toBe(true);
  });

  it("handles a mix of both in one call", async () => {
    const repo = makeRepo();
    write(repo, "README.md", "# dirty\n");
    write(repo, "extra.txt", "new\n");

    await gitService.discardPaths(repo, ["README.md", "extra.txt"]);

    expect((await gitService.getStatus(repo)).isClean).toBe(true);
  });

  // git quotes and octal-escapes non-ASCII paths unless core.quotePath is off,
  // so "is this file in HEAD?" answered `"belgeler/\303\266zet.md"` while the
  // renderer asked about `belgeler/özet.md`. The mismatch read a committed file
  // as one HEAD never had — and discarding that means deleting it.
  it("restores a committed file whose name is non-ASCII", async () => {
    const repo = makeRepo();
    const file = "belgeler/özet.md";
    fs.mkdirSync(path.join(repo, "belgeler"));
    write(repo, file, "orijinal\n");
    git(repo, "add", ".");
    git(repo, "commit", "-m", "add özet");
    write(repo, file, "değişti\n");

    await gitService.discardPaths(repo, [file]);

    expect(fs.existsSync(path.join(repo, file))).toBe(true);
    expect(fs.readFileSync(path.join(repo, file), "utf-8")).toBe("orijinal\n");
    expect((await gitService.getStatus(repo)).isClean).toBe(true);
  });

  it("still deletes a non-ASCII file HEAD never had", async () => {
    const repo = makeRepo();
    write(repo, "yeni-şey.txt", "new\n");

    await gitService.discardPaths(repo, ["yeni-şey.txt"]);

    expect(fs.existsSync(path.join(repo, "yeni-şey.txt"))).toBe(false);
    expect((await gitService.getStatus(repo)).isClean).toBe(true);
  });

  it("is a no-op for an empty list", async () => {
    const repo = makeRepo();
    write(repo, "README.md", "# dirty\n");

    await gitService.discardPaths(repo, []);

    expect(fs.readFileSync(path.join(repo, "README.md"), "utf-8")).toBe(
      "# dirty\n",
    );
  });

  // These paths delete files, and they arrive over IPC.
  it.each(["../outside.txt", "/etc/hosts", "--force", "a/../../b"])(
    "refuses to touch %s",
    async (badPath) => {
      const repo = makeRepo();
      await expect(gitService.discardPaths(repo, [badPath])).rejects.toThrow(
        "Invalid repository path",
      );
    },
  );

  it("refuses the whole batch when one path is unsafe", async () => {
    const repo = makeRepo();
    write(repo, "README.md", "# dirty\n");

    await expect(
      gitService.discardPaths(repo, ["README.md", "../escape.txt"]),
    ).rejects.toThrow("Invalid repository path");
    // The safe path in the batch must not have been applied either.
    expect(fs.readFileSync(path.join(repo, "README.md"), "utf-8")).toBe(
      "# dirty\n",
    );
  });
});

describe("checkoutBranch", () => {
  it("moves the checkout to an existing branch", async () => {
    const repo = makeRepo();
    git(repo, "branch", "feature");

    await gitService.checkoutBranch(repo, "feature");

    expect(await gitService.getCurrentBranch(repo)).toBe("feature");
  });

  // Uncommitted work that doesn't collide comes along — the panel warns about
  // this rather than stashing behind the user's back.
  it("carries uncommitted changes to the new branch", async () => {
    const repo = makeRepo();
    git(repo, "branch", "feature");
    write(repo, "scratch.txt", "wip\n");

    await gitService.checkoutBranch(repo, "feature");

    expect(fs.readFileSync(path.join(repo, "scratch.txt"), "utf-8")).toBe("wip\n");
  });

  // git's own refusal is the error the user needs to see, so it propagates.
  it("rejects when the working tree would be overwritten", async () => {
    const repo = makeRepo();
    git(repo, "checkout", "-b", "feature");
    write(repo, "conflict.txt", "from feature\n");
    git(repo, "add", ".");
    git(repo, "commit", "-m", "feature file");
    git(repo, "checkout", "main");
    write(repo, "conflict.txt", "uncommitted\n");

    await expect(gitService.checkoutBranch(repo, "feature")).rejects.toThrow();
    expect(await gitService.getCurrentBranch(repo)).toBe("main");
  });

  it("rejects a branch name that would parse as a git option", async () => {
    const repo = makeRepo();
    await expect(gitService.checkoutBranch(repo, "--orphan")).rejects.toThrow(
      "Invalid git ref",
    );
  });

  it("rejects an unknown branch", async () => {
    const repo = makeRepo();
    await expect(gitService.checkoutBranch(repo, "nope")).rejects.toThrow();
  });
});

describe("createBranch", () => {
  // The panel promises the work in progress travels with you. It does so for
  // free: the commit doesn't move, only the name pointing at it.
  it("lands on a new branch at the same commit, tree untouched", async () => {
    const repo = makeRepo();
    write(repo, "README.md", "# edited\n");
    write(repo, "scratch.txt", "wip\n");
    const headBefore = git(repo, "rev-parse", "HEAD");

    await gitService.createBranch(repo, "feature/carry");

    expect(await gitService.getCurrentBranch(repo)).toBe("feature/carry");
    expect(git(repo, "rev-parse", "HEAD")).toBe(headBefore);
    expect(fs.readFileSync(path.join(repo, "README.md"), "utf-8")).toBe(
      "# edited\n",
    );
    expect(fs.readFileSync(path.join(repo, "scratch.txt"), "utf-8")).toBe(
      "wip\n",
    );
  });

  it("rejects a name already taken, leaving the checkout where it was", async () => {
    const repo = makeRepo();
    git(repo, "branch", "taken");

    await expect(gitService.createBranch(repo, "taken")).rejects.toThrow();
    expect(await gitService.getCurrentBranch(repo)).toBe("main");
  });

  it("rejects a branch name that would parse as a git option", async () => {
    const repo = makeRepo();
    await expect(gitService.createBranch(repo, "--orphan")).rejects.toThrow(
      "Invalid git ref",
    );
  });
});

describe("renameBranch", () => {
  it("renames the branch", async () => {
    const repo = makeRepo();

    await gitService.renameBranch(repo, "main", "trunk");

    expect(await gitService.getCurrentBranch(repo)).toBe("trunk");
  });
});

// ─────────────────────────────────────────────────────────────
// stage → staged diff → commit round-trip
// ─────────────────────────────────────────────────────────────

describe("stageFiles / getStagedDiff / commit", () => {
  it("stages everything, exposes the index diff, and commits it", async () => {
    const repo = makeRepo();
    write(repo, "c.txt", "content\n");

    await gitService.stageFiles(repo);
    const staged = await gitService.getStagedDiff(repo);
    expect(staged).toContain("c.txt");

    const result = await gitService.commit(repo, "add c");
    expect(result.hash).toBeTruthy();
    expect((await gitService.getStatus(repo)).isClean).toBe(true);
    expect(git(repo, "log", "-1", "--pretty=%s")).toBe("add c");
  });
});

// ─────────────────────────────────────────────────────────────
// getBranches — raw names (deduping is the caller's concern)
// ─────────────────────────────────────────────────────────────

describe("getBranches", () => {
  it("lists local branches with the current one", async () => {
    const repo = makeRepo();
    git(repo, "branch", "extra");

    const result = await gitService.getBranches(repo);

    expect(result.current).toBe("main");
    expect(result.all).toContain("main");
    expect(result.all).toContain("extra");
  });
});

// ─────────────────────────────────────────────────────────────
// Pure diff-text helpers
// ─────────────────────────────────────────────────────────────

describe("buildPerFileDiffHashes", () => {
  const chunk = (name: string, body: string) =>
    `diff --git a/${name} b/${name}\n--- a/${name}\n+++ b/${name}\n@@ -1 +1 @@\n${body}\n`;

  it("maps each file to a hash of its own chunk", () => {
    const diff = chunk("a.ts", "+x") + chunk("b.ts", "+y");
    const hashes = buildPerFileDiffHashes(diff);

    expect([...hashes.keys()]).toEqual(["a.ts", "b.ts"]);
    expect(hashes.get("a.ts")).toBe(hashContent(chunk("a.ts", "+x")));
    expect(hashes.get("a.ts")).not.toBe(hashes.get("b.ts"));
  });

  it("returns an empty map for empty input", () => {
    expect(buildPerFileDiffHashes("").size).toBe(0);
  });
});

describe("parsePerFileDiffStats", () => {
  const chunk = (name: string, body: string) =>
    `diff --git a/${name} b/${name}\n--- a/${name}\n+++ b/${name}\n@@ -1 +1 @@\n${body}\n`;

  it("counts added and removed lines per file", () => {
    const diff =
      chunk("a.ts", "+one\n+two\n-gone") + chunk("b.ts", "-only\n-removals");

    const stats = parsePerFileDiffStats(diff);

    expect(stats.get("a.ts")).toEqual({
      additions: 2,
      deletions: 1,
      isNew: false,
      status: "modified",
    });
    expect(stats.get("b.ts")).toEqual({
      additions: 0,
      deletions: 2,
      isNew: false,
      status: "modified",
    });
  });

  // The `+++`/`---` file headers start with the same characters as content
  // lines; counting them would inflate every file by one each way.
  it("ignores the file headers", () => {
    expect(parsePerFileDiffStats(chunk("a.ts", "+x"))).toEqual(
      new Map([["a.ts", { additions: 1, deletions: 0, isNew: false, status: "modified" }]]),
    );
  });

  it("indexes a rename under both paths", () => {
    const diff = `diff --git a/old.ts b/new.ts\n--- a/old.ts\n+++ b/new.ts\n@@ -1 +1 @@\n+x\n`;

    const stats = parsePerFileDiffStats(diff);

    expect(stats.get("new.ts")).toEqual({
      additions: 1,
      deletions: 0,
      isNew: false,
      status: "renamed",
      oldPath: "old.ts",
    });
    expect(stats.get("old.ts")).toEqual(stats.get("new.ts"));
  });

  it("reports a file with no line changes as zero rather than omitting it", () => {
    const stats = parsePerFileDiffStats(
      `diff --git a/big.bin b/big.bin\nnew file\nBinary or large file (900000 bytes)`,
    );

    expect(stats.get("big.bin")).toEqual({
      additions: 0,
      deletions: 0,
      isNew: true,
      status: "added",
    });
  });

  // Discarding a file that HEAD never had deletes it, so the flag that marks
  // one has to survive the round trip from a real snapshot.
  it("flags files that did not exist at the base ref", async () => {
    const repo = makeRepo();
    write(repo, "README.md", "# edited\n");
    write(repo, "fresh.ts", "export const x = 1;\n");
    write(repo, "staged.ts", "export const y = 2;\n");
    git(repo, "add", "staged.ts");
    const head = git(repo, "rev-parse", "HEAD");

    const snapshot = await gitService.captureDiffSnapshot(repo, head);
    const stats = parsePerFileDiffStats(snapshot.diffText);

    expect(stats.get("fresh.ts")?.isNew).toBe(true);
    expect(stats.get("staged.ts")?.isNew).toBe(true);
    expect(stats.get("README.md")?.isNew).toBe(false);
  });

  it("returns an empty map for empty input", () => {
    expect(parsePerFileDiffStats("").size).toBe(0);
  });
});

describe("listNonIgnoredFiles", () => {
  it("lists tracked and untracked files but not gitignored ones", async () => {
    const repo = makeRepo();
    write(repo, ".gitignore", "ignored.txt\nbuild/\n");
    write(repo, "ignored.txt", "x");
    fs.mkdirSync(path.join(repo, "build"));
    write(repo, "build/out.js", "x");
    fs.mkdirSync(path.join(repo, "src"));
    write(repo, "src/app.ts", "x");
    // Nested .gitignore rules must apply too.
    write(repo, "src/.gitignore", "local.ts\n");
    write(repo, "src/local.ts", "x");

    const files = await gitService.listNonIgnoredFiles(repo);
    expect(files).toContain("README.md");
    expect(files).toContain("src/app.ts");
    expect(files).toContain(".gitignore");
    expect(files).not.toContain("ignored.txt");
    expect(files).not.toContain("build/out.js");
    expect(files).not.toContain("src/local.ts");
  });

  it("omits tracked files deleted from the working tree", async () => {
    const repo = makeRepo();
    fs.rmSync(path.join(repo, "README.md"));

    const files = await gitService.listNonIgnoredFiles(repo);
    expect(files).not.toContain("README.md");
  });
});

// ─────────────────────────────────────────────────────────────
// Working-tree snapshots (turn changes)
// ─────────────────────────────────────────────────────────────

/** Repo with a committed base the turn tests edit: three text files. */
function makeTurnRepo(): string {
  const repo = makeRepo();
  write(repo, "keep.ts", "a\nb\nc\n");
  write(repo, "gone.ts", "bye\n");
  write(repo, "move-me.ts", "line1\nline2\nline3\nline4\n");
  git(repo, "add", ".");
  git(repo, "commit", "-m", "base");
  return repo;
}

/** A turn's worth of edits: modify, delete, move, add text, add binary. */
function makeTurnEdits(repo: string): void {
  write(repo, "keep.ts", "a\nB\nc\n");
  fs.rmSync(path.join(repo, "gone.ts"));
  fs.renameSync(path.join(repo, "move-me.ts"), path.join(repo, "moved.ts"));
  write(repo, "new.ts", "x\ny\n");
  fs.writeFileSync(path.join(repo, "pixel.bin"), Buffer.from([0, 1, 2, 0, 255]));
}

describe("snapshotWorkingTree", () => {
  it("captures untracked and unstaged changes without touching the index", async () => {
    const repo = makeTurnRepo();
    write(repo, "staged.ts", "staged\n");
    git(repo, "add", "staged.ts");

    const before = await gitService.snapshotWorkingTree(repo);
    write(repo, "keep.ts", "changed\n");
    write(repo, "fresh.ts", "new\n");
    const after = await gitService.snapshotWorkingTree(repo);

    expect(after).not.toBe(before);
    expect(git(repo, "diff", "--cached", "--name-only")).toBe("staged.ts");
    expect(git(repo, "status", "--porcelain")).toContain("?? fresh.ts");
  });

  // Git trusts an index entry whose stat still matches the file, unless the
  // index was written no later than the file last changed ("racily clean") —
  // then it re-reads the content. The snapshot runs on a copy of the index, so
  // that check has to see the real index's time, not the copy's.
  it("sees a same-size edit made in the second the index was written", async () => {
    const repo = makeTurnRepo();
    // Take ctime out of the comparison: only mtime can be pinned from here.
    git(repo, "config", "core.trustctime", "false");
    const keep = path.join(repo, "keep.ts");
    const indexFile = path.join(repo, ".git", "index");
    const second = new Date((Math.floor(Date.now() / 1000) - 100) * 1000);
    fs.utimesSync(keep, second, second);
    git(repo, "update-index", "--refresh");
    // The index was written in the same second the file last changed.
    fs.utimesSync(indexFile, second, second);

    const before = await gitService.snapshotWorkingTree(repo);
    write(repo, "keep.ts", "a\nB\nc\n");
    fs.utimesSync(keep, second, second);
    const after = await gitService.snapshotWorkingTree(repo);

    expect(after).not.toBe(before);
  });

  it("returns the same tree when nothing changed", async () => {
    const repo = makeTurnRepo();
    write(repo, "dirty.ts", "carried over\n");

    const first = await gitService.snapshotWorkingTree(repo);
    const second = await gitService.snapshotWorkingTree(repo);
    expect(second).toBe(first);
  });

  it("ignores gitignored files", async () => {
    const repo = makeTurnRepo();
    write(repo, ".gitignore", "ignored.log\n");
    write(repo, "ignored.log", "one\n");

    const before = await gitService.snapshotWorkingTree(repo);
    write(repo, "ignored.log", "two\n");
    const after = await gitService.snapshotWorkingTree(repo);
    expect(after).toBe(before);
  });

  it("refuses a working tree with too many untracked files", async () => {
    const repo = makeTurnRepo();
    const dir = path.join(repo, "node_modules_not_ignored");
    fs.mkdirSync(dir);
    for (let i = 0; i <= 5_000; i++) {
      fs.writeFileSync(path.join(dir, `f${i}.js`), "");
    }

    await expect(gitService.snapshotWorkingTree(repo)).rejects.toThrow(
      /Too many untracked files/,
    );
  });
});

describe("diffTrees", () => {
  it("reports each file's status and line counts", async () => {
    const repo = makeTurnRepo();
    const before = await gitService.snapshotWorkingTree(repo);
    makeTurnEdits(repo);
    const after = await gitService.snapshotWorkingTree(repo);

    const diff = await gitService.diffTrees(repo, before, after);
    const byPath = Object.fromEntries(diff.files.map((f) => [f.path, f]));

    expect(byPath["keep.ts"]).toMatchObject({ status: "modified", additions: 1, deletions: 1 });
    expect(byPath["gone.ts"]).toMatchObject({ status: "deleted", additions: 0, deletions: 1 });
    expect(byPath["moved.ts"]).toMatchObject({
      status: "renamed",
      oldPath: "move-me.ts",
      additions: 0,
      deletions: 0,
    });
    expect(byPath["new.ts"]).toMatchObject({ status: "added", additions: 2, deletions: 0 });
    expect(byPath["pixel.bin"]).toMatchObject({ status: "added", binary: true, additions: 0 });
    expect(diff.additions).toBe(3);
    expect(diff.deletions).toBe(2);
    expect(diff.truncated).toBe(false);
    expect(diff.diffText).toContain("diff --git a/keep.ts b/keep.ts");
  });

  it("keeps non-ASCII paths readable", async () => {
    const repo = makeTurnRepo();
    fs.mkdirSync(path.join(repo, "belgeler"));
    const before = await gitService.snapshotWorkingTree(repo);
    write(repo, "belgeler/özet.md", "merhaba\n");
    const after = await gitService.snapshotWorkingTree(repo);

    const diff = await gitService.diffTrees(repo, before, after);
    expect(diff.files.map((f) => f.path)).toEqual(["belgeler/özet.md"]);
  });

  it("narrows to the given paths, taken literally, and keeps a move whole", async () => {
    const repo = makeTurnRepo();
    const before = await gitService.snapshotWorkingTree(repo);
    makeTurnEdits(repo);
    write(repo, "a[1].ts", "not a glob\n");
    write(repo, "a1.ts", "not the literal filename\n");
    const after = await gitService.snapshotWorkingTree(repo);

    const diff = await gitService.diffTrees(repo, before, after, [
      "keep.ts",
      "moved.ts",
      "move-me.ts",
      "a[1].ts",
    ]);
    expect(diff.files.map((f) => f.path).sort()).toEqual(["a[1].ts", "keep.ts", "moved.ts"]);
    expect(diff.files.find((f) => f.path === "moved.ts")).toMatchObject({
      status: "renamed",
      oldPath: "move-me.ts",
    });
    expect(diff.diffText).not.toContain("new.ts");
    expect(diff.diffText).not.toContain("a1.ts");
    expect(diff.additions).toBe(2);
    expect(diff.deletions).toBe(1);

    // The narrowed patch still undoes just its own files.
    await gitService.applyPatch(repo, diff.diffText, { reverse: true });
    expect(fs.readFileSync(path.join(repo, "keep.ts"), "utf-8")).toBe("a\nb\nc\n");
    expect(fs.existsSync(path.join(repo, "new.ts"))).toBe(true);
  });

  it("returns nothing for an empty path list rather than everything", async () => {
    const repo = makeTurnRepo();
    const before = await gitService.snapshotWorkingTree(repo);
    makeTurnEdits(repo);
    const after = await gitService.snapshotWorkingTree(repo);

    const diff = await gitService.diffTrees(repo, before, after, []);
    expect(diff.files).toEqual([]);
    expect(diff.diffText).toBe("");
  });
});

describe("locateWorktree", () => {
  it("reports the worktree root and where a subdirectory sits in it", async () => {
    const repo = makeRepo();
    fs.mkdirSync(path.join(repo, "apps", "desktop"), { recursive: true });

    const atRoot = await gitService.locateWorktree(repo);
    expect(atRoot).toEqual({ topLevel: fs.realpathSync.native(repo), prefix: "" });

    const inSubdir = await gitService.locateWorktree(path.join(repo, "apps", "desktop"));
    expect(inSubdir).toEqual({ topLevel: fs.realpathSync.native(repo), prefix: "apps/desktop/" });
  });
});

describe("canApplyPatch / applyPatch", () => {
  it("reverse-applies a turn, restoring edits, deletions, moves, and new files", async () => {
    const repo = makeTurnRepo();
    const before = await gitService.snapshotWorkingTree(repo);
    makeTurnEdits(repo);
    const after = await gitService.snapshotWorkingTree(repo);
    const { diffText } = await gitService.diffTrees(repo, before, after);

    expect(await gitService.canApplyPatch(repo, diffText, { reverse: true })).toBe(true);
    await gitService.applyPatch(repo, diffText, { reverse: true });

    expect(fs.readFileSync(path.join(repo, "keep.ts"), "utf-8")).toBe("a\nb\nc\n");
    expect(fs.readFileSync(path.join(repo, "gone.ts"), "utf-8")).toBe("bye\n");
    expect(fs.existsSync(path.join(repo, "new.ts"))).toBe(false);
    expect(fs.existsSync(path.join(repo, "pixel.bin"))).toBe(false);
    expect(fs.existsSync(path.join(repo, "moved.ts"))).toBe(false);
    expect(git(repo, "status", "--porcelain")).toBe("");
  });

  it("refuses when a touched file changed afterwards, and writes nothing", async () => {
    const repo = makeTurnRepo();
    const before = await gitService.snapshotWorkingTree(repo);
    makeTurnEdits(repo);
    const after = await gitService.snapshotWorkingTree(repo);
    const { diffText } = await gitService.diffTrees(repo, before, after);

    // A later edit to the very line the turn changed.
    write(repo, "keep.ts", "a\nZ\nc\n");

    expect(await gitService.canApplyPatch(repo, diffText, { reverse: true })).toBe(false);
    await expect(
      gitService.applyPatch(repo, diffText, { reverse: true }),
    ).rejects.toThrow();
    // Atomic: the files the turn touched that still matched are untouched too.
    expect(fs.existsSync(path.join(repo, "new.ts"))).toBe(true);
    expect(fs.readFileSync(path.join(repo, "keep.ts"), "utf-8")).toBe("a\nZ\nc\n");
  });
});

// ─────────────────────────────────────────────────────────────
// The app's own writes on the worktree write ledger
// ─────────────────────────────────────────────────────────────

describe("worktree write ledger", () => {
  it("records the files a branch switch rewrote", async () => {
    const repo = makeRepo();
    git(repo, "checkout", "-b", "feature");
    write(repo, "feature.txt", "f\n");
    fs.mkdirSync(path.join(repo, "src"));
    write(repo, "src/only-here.ts", "x\n");
    git(repo, "add", ".");
    git(repo, "commit", "-m", "feature");
    git(repo, "checkout", "main");
    const written = watchWorktree(repo);

    await gitService.checkoutBranch(repo, "feature");

    expect(written()).toEqual(new Set(["feature.txt", "src/only-here.ts"]));
  });

  it("records discarded files relative to the worktree root", async () => {
    const repo = makeRepo();
    fs.mkdirSync(path.join(repo, "pkg"));
    write(repo, "pkg/new.txt", "new\n");
    write(repo, "README.md", "# dirty\n");
    const written = watchWorktree(repo);

    await gitService.discardPaths(path.join(repo, "pkg"), ["new.txt"]);
    await gitService.discardPaths(repo, ["README.md"]);

    expect(written()).toEqual(new Set(["pkg/new.txt", "README.md"]));
  });

  it("records every file an applied patch touched, both sides of a move", async () => {
    const repo = makeTurnRepo();
    const before = await gitService.snapshotWorkingTree(repo);
    makeTurnEdits(repo);
    const after = await gitService.snapshotWorkingTree(repo);
    const { diffText } = await gitService.diffTrees(repo, before, after);
    const written = watchWorktree(repo);

    await gitService.applyPatch(repo, diffText, { reverse: true });

    expect(written()).toEqual(
      new Set(["keep.ts", "gone.ts", "move-me.ts", "moved.ts", "new.ts", "pixel.bin"]),
    );
  });

  it("records nothing while no run is live", async () => {
    const repo = makeRepo();
    write(repo, "README.md", "# dirty\n");
    await gitService.discardPaths(repo, ["README.md"]);

    // A session that starts afterwards finds a clean slate.
    const written = watchWorktree(repo);
    expect(written()).toEqual(new Set());
  });
});
