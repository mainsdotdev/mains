import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { accountService, DEFAULT_ACCOUNT } from "../account";
import { atlasService } from "../atlas";
import { fileExplorerService } from "../fileExplorer";
import { workspaceService } from "../workspace";
import { searchRepo } from "./search.repo";
import { searchService, searchSnippet } from "./search.service";

describe("searchService", () => {
  beforeEach(() => {
    vi.spyOn(atlasService, "searchLibrary").mockReturnValue([]);
    vi.spyOn(searchRepo, "findMates").mockReturnValue([]);
    vi.spyOn(searchRepo, "findPlaybooks").mockReturnValue([]);
  });
  afterEach(() => vi.restoreAllMocks());

  it("returns relative matches and permits folder mentions only when requested", async () => {
    const dir = await realpath(await mkdtemp(path.join(tmpdir(), "mains-workspace-search-")));
    try {
      const root = path.join(dir, "repo");
      const docs = path.join(root, "docs");
      await mkdir(docs, { recursive: true });
      const regular = path.join(docs, "Release Notes.md");
      const outside = path.join(dir, "outside.md");
      await Promise.all([writeFile(regular, "file"), writeFile(outside, "outside")]);
      await symlink(dir, path.join(root, "link"), "junction");
      vi.spyOn(accountService, "getAccount").mockResolvedValue(DEFAULT_ACCOUNT);
      const workspace: NonNullable<Awaited<ReturnType<typeof workspaceService.get>>> = {
        id: "workspace", rootPath: root, accountId: DEFAULT_ACCOUNT.id, name: "Repo", projectId: "project",
        repoUrl: null, baseBranch: null, metadata: null, status: "todo", isArchived: false, sortOrder: 0,
        pinnedAt: null, createdAt: new Date(), updatedAt: new Date(), ownerBackendId: "local", isReplica: false,
      };
      const lookup = vi.spyOn(workspaceService, "get").mockResolvedValue(workspace);
      const input = { workspaceId: workspace.id, query: "docs/release" };
      const file = { path: "docs/Release Notes.md", type: "file" };
      await expect(searchService.workspaceFiles(input)).resolves.toEqual([file]);
      await expect(searchService.workspaceFiles({ ...input, query: "docs", includeDirectories: true })).resolves.toEqual([
        { path: "docs", type: "directory" }, file,
      ]);

      const fileCandidates = [regular, outside, path.join(root, "link", "outside.md"), path.join(root, "deleted.md")].map(fullPath => ({
        name: path.basename(fullPath), fullPath, type: "file" as const, hasChildren: false,
      }));
      const directoryCandidates = [docs, path.join(root, "link"), regular].map(fullPath => ({
        name: path.basename(fullPath), fullPath, type: "directory" as const, hasChildren: true,
      }));

      const search = vi.spyOn(fileExplorerService, "searchFiles").mockResolvedValue([...directoryCandidates, ...fileCandidates]);
      await expect(searchService.workspaceFiles({ ...input, includeDirectories: true })).resolves.toEqual([{ path: "docs", type: "directory" }, file]);
      expect(search).toHaveBeenLastCalledWith({ rootPath: root, query: input.query, max: 50, includeDirectories: true });
      search.mockClear();
      for (const fields of [{ isArchived: true }, { isReplica: true }, { accountId: "other" }]) {
        lookup.mockResolvedValue({ ...workspace, ...fields });
        await expect(searchService.workspaceFiles(input)).rejects.toThrow("Choose an active local workspace");
      }
      expect(search).not.toHaveBeenCalled();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("projects a bounded phone search page without paths, settings or full message bodies", async () => {
    const row = { id: "old-run", title: "Old telescope", goal: "Telescope notes", providerId: "codex", mode: "work", context: "Science",
      updatedAt: 1700000000000, createdAt: 1600000000000, rank: 4, artifactId: 42, messageTime: 1600000001000, matchSnippet: "A telescope observation" };
    const read = vi.spyOn(searchRepo, "findConversations").mockReturnValue([row, { ...row, id: "next-run" }]);
    const page = await searchService.conversations({ accountId: " account-1 ", query: " telescope ", limit: 1 });
    expect(read).toHaveBeenCalledWith({ accountId: "account-1", query: "telescope", limit: 2, cursor: undefined });
    expect(page.items).toEqual([{ runId: "old-run", title: "Old telescope", providerId: "codex", mode: "work", context: "Science", updatedAt: row.updatedAt,
      snippet: "A telescope observation", messageCursor: { timestamp: row.messageTime, source: "artifact", id: 42 } }]);
    expect(page.nextCursor).toEqual({ rank: 4, createdAt: row.createdAt, runId: row.id });
    await expect(searchService.conversations({ accountId: "account-1", query: "x", cursor: { rank: 9, createdAt: 1, runId: "r" } })).rejects.toThrow("Invalid search cursor");
    read.mockClear();
    expect(await searchService.conversations({ accountId: "account-1", query: "  " })).toEqual({ items: [], nextCursor: null });
    expect(read).not.toHaveBeenCalled();
  });

  it("does not touch storage for an empty query", async () => {
    const workspaceSpy = vi.spyOn(searchRepo, "findWorkspaces");

    await expect(searchService.query({ query: "   " })).resolves.toEqual([]);
    expect(workspaceSpy).not.toHaveBeenCalled();
  });

  it("clamps the per-kind limit and scopes every read to the account", async () => {
    const workspaces = vi.spyOn(searchRepo, "findWorkspaces").mockReturnValue([]);
    const runs = vi.spyOn(searchRepo, "findRuns").mockReturnValue([]);
    const messages = vi.spyOn(searchRepo, "findMessages").mockReturnValue([]);
    const documents = vi.spyOn(searchRepo, "findDocuments").mockReturnValue([]);

    await searchService.query({
      query: "  launch plan  ",
      accountId: "account-1",
      limitPerKind: 999,
    });

    const expected = {
      accountId: "account-1",
      query: "launch plan",
      limit: 25,
    };
    expect(workspaces).toHaveBeenCalledWith(expected);
    expect(runs).toHaveBeenCalledWith(expected);
    expect(messages).toHaveBeenCalledWith(expected);
    expect(documents).toHaveBeenCalledWith(expected);
    expect(atlasService.searchLibrary).toHaveBeenCalledWith(expected);
    expect(searchRepo.findMates).toHaveBeenCalledWith(expected);
    expect(searchRepo.findPlaybooks).toHaveBeenCalledWith(expected);
  });

  it("returns a compact navigation projection for runs and documents", async () => {
    vi.spyOn(searchRepo, "findWorkspaces").mockReturnValue([]);
    vi.spyOn(searchRepo, "findRuns").mockReturnValue([
      {
        id: "run-1",
        title: "Launch plan",
        goal: "Prepare the launch plan for next week",
        workspaceId: null,
        collectionId: "collection-1",
        spaceId: "space-1",
        providerId: "codex",
        mode: "work",
        workspaceName: null,
        collectionName: "Product",
        updatedAt: 1_700_000_000,
      },
    ]);
    vi.spyOn(searchRepo, "findMessages").mockReturnValue([]);
    vi.spyOn(searchRepo, "findDocuments").mockReturnValue([
      {
        artifactId: 42,
        id: "run-1",
        path: "/tmp/final-launch-plan.docx",
        content: "A concise launch plan with owners and milestones.",
        createdAt: 1_700_000_100,
        title: "Launch plan",
        goal: "Prepare the launch plan",
        workspaceId: null,
        collectionId: "collection-1",
        spaceId: "space-1",
        providerId: "codex",
        mode: "work",
        workspaceName: null,
        collectionName: "Product",
        updatedAt: 1_700_000_000,
      },
    ]);

    const results = await searchService.query({ query: "launch" });

    expect(results).toEqual([
      expect.objectContaining({
        id: "run-1",
        kind: "run",
        title: "Launch plan",
        collectionId: "collection-1",
        providerId: "codex",
        mode: "work",
        updatedAt: 1_700_000_000_000,
      }),
      expect.objectContaining({
        id: "document:42",
        kind: "document",
        title: "final-launch-plan.docx",
        runId: "run-1",
        path: "/tmp/final-launch-plan.docx",
        updatedAt: 1_700_000_100_000,
      }),
    ]);
  });

  it("merges full-text message matches into one result per run", async () => {
    vi.spyOn(searchRepo, "findWorkspaces").mockReturnValue([]);
    vi.spyOn(searchRepo, "findRuns").mockReturnValue([
      {
        id: "run-1",
        title: "Gyroscope demo",
        goal: "Build an interactive physics demo",
        workspaceId: "workspace-1",
        collectionId: null,
        spaceId: "space-1",
        providerId: "codex",
        mode: "developer",
        workspaceName: "Mains",
        collectionName: null,
        updatedAt: 1_700_000_000,
      },
    ]);
    vi.spyOn(searchRepo, "findMessages").mockReturnValue([
      {
        artifactId: 9,
        id: "run-1",
        matchSnippet: "reverse the spin to reverse its direction",
        speaker: "Agent",
        messageCreatedAt: 1_700_000_100,
        relevance: -2.5,
        title: "Gyroscope demo",
        goal: "Build an interactive physics demo",
        workspaceId: "workspace-1",
        collectionId: null,
        spaceId: "space-1",
        providerId: "codex",
        mode: "developer",
        workspaceName: "Mains",
        collectionName: null,
        updatedAt: 1_700_000_000,
      },
      {
        artifactId: 10,
        id: "run-2",
        matchSnippet: "spin rate changes precession",
        speaker: "You",
        messageCreatedAt: 1_700_000_200,
        relevance: -1.5,
        title: "Physics notes",
        goal: null,
        workspaceId: null,
        collectionId: "collection-1",
        spaceId: "space-1",
        providerId: "codex",
        mode: "chat",
        workspaceName: null,
        collectionName: "Research",
        updatedAt: 1_700_000_200,
      },
    ]);
    vi.spyOn(searchRepo, "findDocuments").mockReturnValue([]);

    const results = await searchService.query({ query: "spin" });

    expect(results).toHaveLength(2);
    expect(results[0]).toEqual(
      expect.objectContaining({
        id: "run-1",
        snippet: "Agent: reverse the spin to reverse its direction",
      }),
    );
    expect(results[1]).toEqual(
      expect.objectContaining({
        id: "run-2",
        snippet: "You: spin rate changes precession",
      }),
    );
  });
});

describe("searchSnippet", () => {
  it("centres and bounds a match in long content", () => {
    const content = `${"before ".repeat(30)}needle ${"after ".repeat(30)}`;
    const snippet = searchSnippet(content, "needle");

    expect(snippet).toContain("needle");
    expect(snippet?.startsWith("…")).toBe(true);
    expect(snippet?.endsWith("…")).toBe(true);
    expect(snippet!.length).toBeLessThanOrEqual(172);
  });
});
