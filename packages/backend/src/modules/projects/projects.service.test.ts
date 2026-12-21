import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { createTestDb } from "../../../test/setup-db";
import {
  createAccount,
  createProject,
  createRun,
  createWorkspace,
} from "../../../test/factories";
import type { DatabaseInstance } from "../../db/types";
import type Database from "better-sqlite3";

let db: DatabaseInstance;
let _sqlite: Database.Database;
let cleanup: () => void;

vi.mock("../../db/client", () => ({
  getDb: () => db,
}));

vi.mock("../git/git.service", () => ({
  gitService: {
    removeWorktree: vi.fn(),
  },
}));

vi.stubGlobal("crypto", {
  ...crypto,
  randomUUID: () => "mock-uuid-1234",
});

import { projectsService } from "./projects.service";
import { projectsRepo } from "./projects.repo";

describe("projectsService", () => {
  beforeEach(() => {
    ({ db, sqlite: _sqlite, cleanup } = createTestDb());
    createAccount(db, { id: "default" });
  });

  afterEach(() => {
    cleanup();
  });

  describe("list", () => {
    it("returns empty list when no projects exist", async () => {
      const result = await projectsService.list();
      expect(result).toEqual([]);
    });

    it("returns all non-archived projects", async () => {
      createProject(db, { id: "p1", name: "Project A" });
      createProject(db, { id: "p2", name: "Project B" });

      const result = await projectsService.list();
      expect(result).toHaveLength(2);
    });
  });

  describe("get", () => {
    it("returns the project when found", async () => {
      createProject(db, { id: "p1", name: "Found" });

      const result = (await projectsService.get("p1"))!;
      expect(result.name).toBe("Found");
    });

    it("returns error when not found", async () => {
      expect(await projectsService.get("nonexistent")).toBeNull();
    });
  });

  describe("listByAccount", () => {
    it("returns projects for the account", async () => {
      createProject(db, { id: "p1", accountId: "default" });

      const result = await projectsService.listByAccount("default");
      expect(result).toHaveLength(1);
    });
  });

  describe("reorder", () => {
    it("persists a complete account-scoped project order", async () => {
      createProject(db, { id: "first", sortOrder: 0 });
      createProject(db, { id: "second", sortOrder: 1 });

      await projectsService.reorder({
        accountId: "default",
        orderedIds: ["second", "first"],
      });

      expect((await projectsRepo.findById("second"))?.sortOrder).toBe(0);
      expect((await projectsRepo.findById("first"))?.sortOrder).toBe(1);
      await expect(projectsService.reorder({
        accountId: "default",
        orderedIds: ["second", "second"],
      })).rejects.toThrow("Invalid project order");
      await expect(projectsService.reorder({
        accountId: "default",
        orderedIds: ["second"],
      })).rejects.toThrow("every active project");
    });
  });

  describe("findByRemoteOrigin", () => {
    it("finds project by normalized origin", async () => {
      createProject(db, {
        id: "p1",
        accountId: "default",
        remoteOrigin: "github.com/user/repo",
      });

      const result = (await projectsService.findByRemoteOrigin(
        "default",
        "https://github.com/user/repo.git",
      ))!;
      expect(result.id).toBe("p1");
    });

    it("returns error when not found", async () => {
      expect(
        await projectsService.findByRemoteOrigin("default", "github.com/nope/nope"),
      ).toBeNull();
    });
  });

  describe("findOrCreate", () => {
    it("creates a new project if none exists", async () => {
      const result = await projectsService.findOrCreate({
        accountId: "default",
        name: "New",
        rootPath: "/tmp/new",
        remoteOrigin: "https://github.com/test/new.git",
      });
      expect(result.name).toBe("New");
      expect(result.remoteOrigin).toBe("github.com/test/new");
    });

    it("returns existing project if same origin exists", async () => {
      createProject(db, {
        id: "existing",
        accountId: "default",
        name: "Existing",
        remoteOrigin: "github.com/test/dup",
      });

      const result = await projectsService.findOrCreate({
        accountId: "default",
        name: "Duplicate",
        rootPath: "/tmp/dup",
        remoteOrigin: "https://github.com/test/dup.git",
      });
      expect(result.id).toBe("existing");
      expect(result.name).toBe("Existing");
    });
  });

  describe("create", () => {
    it("creates a project successfully", async () => {
      const result = await projectsService.create({
        accountId: "default",
        name: "Created",
        rootPath: "/tmp/created",
        remoteOrigin: "https://github.com/test/created.git",
      });
      expect(result.name).toBe("Created");
    });

    it("rejects duplicate remote origin", async () => {
      createProject(db, {
        accountId: "default",
        remoteOrigin: "github.com/test/unique",
      });

      await expect(
        projectsService.create({
          accountId: "default",
          name: "Dup",
          rootPath: "/tmp/dup",
          remoteOrigin: "https://github.com/test/unique.git",
        }),
      ).rejects.toThrow("Project with this remote origin already exists");
    });
  });

  describe("update", () => {
    it("updates project fields", async () => {
      createProject(db, { id: "u1", name: "Old" });

      const result = await projectsService.update("u1", { name: "New" });
      expect(result.name).toBe("New");
    });
  });

  describe("delete", () => {
    it("uses the same deep lifecycle as remove", async () => {
      createProject(db, { id: "d1", rootPath: "/tmp/project-delete" });
      createWorkspace(db, { id: "delete-ws", projectId: "d1" });
      createRun(db, { id: "delete-run", workspaceId: "delete-ws" });

      await projectsService.delete("d1");

      expect(await projectsService.get("d1")).toBeNull();
      expect(
        _sqlite.prepare("SELECT id FROM workspaces WHERE id = 'delete-ws'").get(),
      ).toBeUndefined();
      expect(
        _sqlite.prepare("SELECT id FROM runs WHERE id = 'delete-run'").get(),
      ).toBeUndefined();
    });
  });

  describe("archive", () => {
    it("archives a project", async () => {
      createProject(db, { id: "a1" });

      const result = await projectsService.archive("a1");
      expect(result.isArchived).toBe(true);
    });

    it("returns error when project not found", async () => {
      await expect(projectsService.archive("nonexistent")).rejects.toThrow();
    });
  });

  describe("remove", () => {
    it("returns error when project not found", async () => {
      await expect(projectsService.remove("nonexistent")).rejects.toThrow("Project not found");
    });

    it("removes project and associated workspaces/runs", async () => {
      createProject(db, { id: "p1", rootPath: "/tmp/project1" });
      createWorkspace(db, { id: "ws1", projectId: "p1", rootPath: "/tmp/ws1" });
      createRun(db, { id: "r1", workspaceId: "ws1" });

      await projectsService.remove("p1");

      expect(await projectsService.get("p1")).toBeNull();
      expect(
        _sqlite.prepare("SELECT id FROM workspaces WHERE id = 'ws1'").get(),
      ).toBeUndefined();
      expect(
        _sqlite.prepare("SELECT id FROM runs WHERE id = 'r1'").get(),
      ).toBeUndefined();
    });
  });

  describe("update - edge cases", () => {
    it("returns error when project not found", async () => {
      await expect(projectsService.update("nonexistent", { name: "X" })).rejects.toThrow("Project not found");
    });
  });

  // ─────────────────────────────────────────────────────────────
  // Error paths
  // ─────────────────────────────────────────────────────────────
  describe("error handling", () => {
    it("list returns error on failure", async () => {
      vi.spyOn(projectsRepo, "findAll").mockRejectedValueOnce(new Error("db"));
      await expect(projectsService.list()).rejects.toThrow("db");
    });

    it("get returns error on failure", async () => {
      vi.spyOn(projectsRepo, "findById").mockRejectedValueOnce(new Error("db"));
      await expect(projectsService.get("p1")).rejects.toThrow("db");
    });

    it("listByAccount returns error on failure", async () => {
      vi.spyOn(projectsRepo, "findByAccountId").mockRejectedValueOnce(new Error("db"));
      await expect(projectsService.listByAccount("default")).rejects.toThrow("db");
    });

    it("findByRemoteOrigin returns error on failure", async () => {
      vi.spyOn(projectsRepo, "findByRemoteOrigin").mockRejectedValueOnce(new Error("db"));
      await expect(projectsService.findByRemoteOrigin("default", "github.com/x/y")).rejects.toThrow("db");
    });

    it("create returns error on failure", async () => {
      vi.spyOn(projectsRepo, "findByRemoteOrigin").mockResolvedValueOnce(null);
      vi.spyOn(projectsRepo, "insert").mockRejectedValueOnce(new Error("db"));
      await expect(projectsService.create({ accountId: "default", name: "Fail", rootPath: "/fail", remoteOrigin: "github.com/fail/fail", })).rejects.toThrow("db");
    });

    it("delete returns error on failure", async () => {
      createProject(db, { id: "p1" });
      vi.spyOn(projectsRepo, "delete").mockRejectedValueOnce(new Error("db"));
      await expect(projectsService.delete("p1")).rejects.toThrow("db");
    });

    it("archive returns error on failure", async () => {
      vi.spyOn(projectsRepo, "archive").mockRejectedValueOnce(new Error("db"));
      await expect(projectsService.archive("p1")).rejects.toThrow("db");
    });
  });
});
