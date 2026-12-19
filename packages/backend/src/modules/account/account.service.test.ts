import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { accountAvatarFileName } from "@mains/contracts/account-avatar";
import { CHANNELS } from "@mains/contracts/channels";
import { createTestDb } from "../../../test/setup-db";
import { createAccount } from "../../../test/factories";
import { run as seedInitialData } from "../../db/seeds/v1";
import type { DatabaseInstance } from "../../db/types";
import type Database from "better-sqlite3";
import { invokeHandler } from "../../ipc-kit/handler-registry";
import { configureBackendRuntime, type ImagePreview } from "../../runtime/backend-runtime";
import { createNodeBackendRuntime } from "../../runtime/node-backend-runtime";
import { registerImageProxyIpc, unregisterImageProxyIpc } from "../imageProxy/imageProxy.ipc";
import { serveLocalImage } from "../imageProxy/imageProxy.local-serve";

let db: DatabaseInstance;
let _sqlite: Database.Database;
let cleanup: () => void;

vi.mock("../../db/client", () => ({
  getDb: () => db,
}));

import { accountService } from "./account.service";
import { accountRepo } from "./account.repo";

// Throw-style service: tests assert plain values and rejections — the
// ServiceResponse envelope only exists at the IPC seam (handle()).

describe("accountService", () => {
  beforeEach(() => {
    ({ db, sqlite: _sqlite, cleanup } = createTestDb());
  });

  afterEach(() => {
    cleanup();
  });

  describe("ensureAccount", () => {
    it("creates the default account when it does not exist", async () => {
      const account = await accountService.ensureAccount();
      expect(account).not.toBeNull();
      expect(account.id).toBe("default");
      expect(account.timezone).toBe("UTC");
    });

    it("returns existing account on subsequent calls", async () => {
      createAccount(db, { id: "default", displayName: "Existing" });

      const account = await accountService.ensureAccount();
      expect(account.displayName).toBe("Existing");
    });
  });

  describe("getAccount", () => {
    it("returns the formatted account", async () => {
      const account = await accountService.getAccount();
      expect(account.id).toBe("default");
      // formatAccountResponse defaults
      expect(account.timezone).toBe("UTC");
      expect(account.locale).toBe("en-US");
      expect(account.canImportGitHubProfile).toBe(true);
    });
  });

  describe("updateAccount", () => {
    it("updates with valid payload", async () => {
      const account = await accountService.updateAccount({
        displayName: "Updated Name",
      });
      expect(account.displayName).toBe("Updated Name");
    });

    it("throws for invalid payload", async () => {
      await expect(accountService.updateAccount(null)).rejects.toThrow();
    });

    it("throws for empty update", async () => {
      await expect(accountService.updateAccount({})).rejects.toThrow(
        "No fields to update",
      );
    });

    it("throws validation errors for invalid email", async () => {
      await expect(
        accountService.updateAccount({ email: "not-an-email" }),
      ).rejects.toThrow(/email: Invalid email/);
    });

    it("updates multiple fields", async () => {
      const account = await accountService.updateAccount({
        displayName: "New Name",
        email: "valid@test.com",
        bio: "Hello world",
      });
      expect(account.displayName).toBe("New Name");
      expect(account.email).toBe("valid@test.com");
    });
  });

  describe("profile changes", () => {
    const profile = { displayName: "Octocat", avatarUrl: "https://avatars.githubusercontent.com/u/1" };

    it("offers GitHub import for the seeded profile and leaves later manual changes intact on retry", async () => {
      await seedInitialData(db);
      await expect(accountService.getAccount()).resolves.toMatchObject({
        displayName: "User", avatarUrl: "", canImportGitHubProfile: true,
      });
      await expect(accountService.importGitHubProfile(profile)).resolves.toMatchObject({
        ...profile, canImportGitHubProfile: false,
      });
      await accountService.updateAccount({ displayName: "Mona", avatarUrl: "" });
      await expect(accountService.importGitHubProfile(profile)).resolves.toMatchObject({
        displayName: "Mona", avatarUrl: "", canImportGitHubProfile: false,
      });
    });

    it("preserves a customized profile", async () => {
      createAccount(db, { id: "default", displayName: "Existing" });
      await expect(accountService.importGitHubProfile(profile)).resolves.toMatchObject({
        displayName: "Existing", avatarUrl: "", canImportGitHubProfile: false,
      });
    });

    describe("uploaded profile pictures", () => {
      const bytes = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==", "base64");
      const normalized: ImagePreview = { bytes, mime: "image/png", width: 1, height: 1 };
      const resize = vi.fn(async () => normalized);
      let directory: string;
      let restore: () => void;

      beforeEach(async () => {
        directory = await mkdtemp(join(tmpdir(), "mains-account-avatar-test-"));
        restore = configureBackendRuntime(createNodeBackendRuntime({
          dataDir: directory, appVersion: "test", imagePreview: { resize },
        }));
        resize.mockClear();
        await seedInitialData(db);
        registerImageProxyIpc();
      });

      afterEach(async () => {
        unregisterImageProxyIpc();
        restore();
        await rm(directory, { recursive: true, force: true });
      });

      it("stores the image in user data and serves it through the signed image handler", async () => {
        const account = await accountService.importGitHubProfile({ displayName: "Edited", avatarUrl: "", avatarImage: bytes.toString("base64") });
        const fileName = accountAvatarFileName(account.avatarUrl)!;
        expect(account.displayName).toBe("Edited");
        expect(resize).toHaveBeenCalledWith(bytes, 256, true);
        expect(await readFile(join(directory, "profile", "avatars", fileName))).toEqual(bytes);
        expect((await accountService.getAccount()).avatarUrl).toBe(account.avatarUrl);

        const signed = await invokeHandler(CHANNELS.imageProxy.sign, [account.avatarUrl]);
        if (!signed.success) throw new Error(signed.error);
        const response = await serveLocalImage(new URL(String(signed.data)));
        expect(response.headers.get("content-type")).toBe("image/png");
        expect(Buffer.from(await response.arrayBuffer())).toEqual(bytes);
      });

      it("updates an existing account with an image alone and releases replaced uploads", async () => {
        await accountService.updateAccount({ displayName: "Alex", avatarUrl: profile.avatarUrl });
        const avatarImage = bytes.toString("base64");
        const first = await accountService.updateAccount({ avatarImage });
        expect(first.displayName).toBe("Alex");
        expect(first.avatarUrl).toMatch(/^mains-avatar:/);
        const avatars = join(directory, "profile", "avatars");
        expect(await readFile(join(avatars, accountAvatarFileName(first.avatarUrl)!))).toEqual(bytes);

        const next = await accountService.updateAccount({ displayName: "Taylor", avatarImage });
        expect(next.avatarUrl).not.toBe(first.avatarUrl);
        expect(await readdir(avatars)).toEqual([accountAvatarFileName(next.avatarUrl)]);
        expect(await accountService.getAccount()).toMatchObject({ displayName: "Taylor", avatarUrl: next.avatarUrl });

        await accountService.updateAccount({ avatarUrl: "" });
        expect(await readdir(avatars)).toEqual([]);
      });

      it("preserves the saved profile and discards a failed replacement", async () => {
        const avatarImage = bytes.toString("base64");
        const saved = await accountService.updateAccount({ displayName: "Alex", avatarImage });
        await expect(accountService.updateAccount({ displayName: "Changed", avatarImage: "invalid" }))
          .rejects.toThrow(/PNG or JPEG/);
        vi.spyOn(accountRepo, "update").mockRejectedValueOnce(new Error("db"));
        await expect(accountService.updateAccount({ avatarImage })).rejects.toThrow("db");
        expect(await accountService.getAccount()).toEqual(saved);
        expect(await readdir(join(directory, "profile", "avatars"))).toEqual([accountAvatarFileName(saved.avatarUrl)]);
      });

      it("rejects a non-image and preserves a profile edited while the avatar decodes", async () => {
        await expect(accountService.importGitHubProfile({ ...profile, avatarImage: "YXZhdGFy" })).rejects.toThrow(/PNG or JPEG/);
        expect(resize).not.toHaveBeenCalled();

        resize.mockImplementationOnce(async () => {
          await accountService.updateAccount({ displayName: "Custom" });
          return normalized;
        });
        await expect(accountService.importGitHubProfile({ ...profile, avatarImage: bytes.toString("base64") }))
          .resolves.toMatchObject({ displayName: "Custom", avatarUrl: "" });
        expect(await readdir(join(directory, "profile", "avatars"))).toEqual([]);
      });
    });
  });

  // ─────────────────────────────────────────────────────────────
  // Error paths
  // ─────────────────────────────────────────────────────────────
  describe("error handling", () => {
    it("getAccount propagates repo failures", async () => {
      vi.spyOn(accountRepo, "findById").mockRejectedValueOnce(new Error("db"));
      await expect(accountService.getAccount()).rejects.toThrow("db");
    });

    it("updateAccount propagates repo failures", async () => {
      vi.spyOn(accountRepo, "update").mockRejectedValueOnce(new Error("db"));
      await expect(
        accountService.updateAccount({ displayName: "X" }),
      ).rejects.toThrow("db");
    });
  });
});
