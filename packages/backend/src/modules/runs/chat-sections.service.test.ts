import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "../../../test/setup-db";
import { createAccount, createRun, createWorkspace } from "../../../test/factories";
import type { DatabaseInstance } from "../../db/types";
import { runs, workspaces } from "../../db/schema";

let db: DatabaseInstance;
let cleanup: () => void;
vi.mock("../../db/client", () => ({ getDb: () => db }));

import { chatSectionsService } from "./chat-sections.service";

const accountId = "default";
const providerId = "claude_code";

beforeEach(() => {
  ({ db, cleanup } = createTestDb());
  createAccount(db, { id: accountId });
});
afterEach(() => cleanup());

describe("Code chat sections", () => {
  it("pages an iPhone project across checkouts, respecting sections, pins, archives and provider visibility", () => {
    const first = createWorkspace(db), second = createWorkspace(db), archived = createWorkspace(db, { isArchived: true });
    const query = { accountId, workspaceIds: [first.id, second.id, archived.id] };
    const updatedAt = new Date("2026-11-20T12:00:00Z");
    const base = { mode: "developer" as const, workspaceId: first.id, updatedAt };
    for (let i = 0; i < 11; i++) createRun(db, { ...base, id: "member-" + i, workspaceId: i % 2 ? second.id : first.id });
    const member = createRun(db, base);
    const section = chatSectionsService.create({ accountId, runId: member.id, name: "Release" });
    createRun(db, { ...base, pinnedAt: updatedAt });
    createRun(db, { ...base, workspaceId: archived.id });
    createRun(db, { ...base, providerId: "codex" });
    createRun(db, { ...base, isArchived: true });
    const page = chatSectionsService.listMobileChats(query, "codex");
    expect(page.chats).toHaveLength(10);
    const more = chatSectionsService.listMobileChats({ ...query, cursor: page.nextCursor }, "codex");
    expect(more.nextCursor).toBeNull();
    const ids = [...page.chats, ...more.chats].map(row => row.id);
    expect(ids.sort()).toEqual(Array.from({ length: 11 }, (_, i) => "member-" + i).sort());
    expect(chatSectionsService.listMobileChats({ accountId, sectionId: section.id }).chats.map(row => row.id)).toEqual([member.id]);
    expect(() => chatSectionsService.listMobileChats({ ...query, accountId: "other" })).toThrow("Invalid account");
    expect(() => chatSectionsService.listMobileChats({ ...query, workspaceIds: [] })).toThrow("Invalid sidebar");
    expect(() => chatSectionsService.listMobileChats({ ...query, cursor: { id: "", updatedAt: 0 } })).toThrow("Invalid section");
  });

  it("groups chats across workspaces, keeps their runs, and returns them to their projects on deletion", () => {
    const first = createWorkspace(db);
    const second = createWorkspace(db);
    const one = createRun(db, { mode: "developer", workspaceId: first.id });
    const two = createRun(db, { mode: "developer", workspaceId: second.id });
    const section = chatSectionsService.create({ accountId, runId: one.id, name: " Features " });
    const identity = { accountId, sectionId: section.id };
    chatSectionsService.set({ ...identity, runId: two.id });
    expect(chatSectionsService.list(accountId)).toEqual([{ id: section.id, name: "Features" }]);
    expect(chatSectionsService.listChats({ ...identity, providerId }).chats.map((chat) => ({ id: chat.id, workspaceId: chat.workspaceId })))
      .toEqual(expect.arrayContaining([{ id: one.id, workspaceId: first.id }, { id: two.id, workspaceId: second.id }]));

    expect(chatSectionsService.rename({ ...identity, name: "Fixes" })).toEqual({ id: section.id, name: "Fixes" });
    chatSectionsService.delete(identity);
    expect(chatSectionsService.list(accountId)).toEqual([]);
    expect(db.select({ id: runs.id, workspaceId: runs.workspaceId, sectionId: runs.chatSectionId }).from(runs).all())
      .toEqual(expect.arrayContaining([
        { id: one.id, workspaceId: first.id, sectionId: null }, { id: two.id, workspaceId: second.id, sectionId: null },
      ]));
  });

  it("validates section names and ownership and rolls back failed create-and-assign", () => {
    const workspace = createWorkspace(db);
    const owned = createRun(db, { mode: "developer", workspaceId: workspace.id });
    const replica = createRun(db, { mode: "developer", workspaceId: workspace.id, ownerBackendId: "another-backend" });
    const workChat = createRun(db, { mode: "work" });
    createAccount(db, { id: "other" });
    expect(() => chatSectionsService.create({ accountId, runId: replica.id, name: "Replica" })).toThrow("unavailable");
    expect(() => chatSectionsService.create({ accountId, runId: workChat.id, name: "Work" })).toThrow("unavailable");
    expect(chatSectionsService.list(accountId)).toEqual([]);
    const section = chatSectionsService.create({ accountId, runId: owned.id, name: "Fixes" });
    expect(() => chatSectionsService.create({ accountId, runId: owned.id, name: " fixes " })).toThrow("already has this name");
    expect(() => chatSectionsService.rename({ accountId: "other", sectionId: section.id, name: "Moved" })).toThrow("Section not found");
    expect(() => chatSectionsService.set({ accountId: "other", sectionId: section.id, runId: owned.id })).toThrow("Section not found");
    expect(() => chatSectionsService.delete({ accountId: "other", sectionId: section.id })).toThrow("Section not found");
    expect(chatSectionsService.listChats({ accountId: "other", sectionId: section.id, providerId }).chats).toEqual([]);
    expect(chatSectionsService.list(accountId)).toEqual([section]);
  });

  it("includes every provider by default and honors transport visibility", () => {
    const workspace = createWorkspace(db);
    const first = createRun(db, { mode: "developer", workspaceId: workspace.id });
    const section = chatSectionsService.create({ accountId, runId: first.id, name: "Mixed" });
    const identity = { accountId, sectionId: section.id };
    createRun(db, { mode: "developer", workspaceId: workspace.id, providerId: "codex", chatSectionId: section.id });
    expect(chatSectionsService.listChats(identity).chats).toHaveLength(2);
    expect(chatSectionsService.listChats(identity, "codex").chats.map(run => run.id)).toEqual([first.id]);
  });

  it("pages older section members independently, searches across pages and yields to Pinned", () => {
    const workspace = createWorkspace(db);
    const first = createRun(db, { id: "chat-00", mode: "developer", workspaceId: workspace.id, title: "Önemli düzeltme" });
    const section = chatSectionsService.create({ accountId, runId: first.id, name: "Fixes" });
    const updatedAt = new Date("2026-11-20T12:00:00Z");
    db.update(runs).set({ updatedAt }).where(eq(runs.id, first.id)).run();
    for (let index = 1; index <= 12; index += 1) {
      createRun(db, { id: "chat-" + String(index).padStart(2, "0"), mode: "developer",
        workspaceId: workspace.id, chatSectionId: section.id, updatedAt });
    }
    createRun(db, { mode: "developer", workspaceId: workspace.id, providerId: "codex", chatSectionId: section.id, updatedAt });
    db.update(runs).set({ pinnedAt: updatedAt }).where(eq(runs.id, "chat-12")).run();

    const query = { accountId, providerId, sectionId: section.id };
    const page = chatSectionsService.listChats(query);
    expect(page.chats.map((chat) => chat.id)).toEqual([
      "chat-11", "chat-10", "chat-09", "chat-08", "chat-07", "chat-06", "chat-05", "chat-04", "chat-03", "chat-02",
    ]);
    expect(chatSectionsService.listChats({ ...query, cursor: page.nextCursor }).chats.map((chat) => chat.id)).toEqual(["chat-01", "chat-00"]);
    expect(chatSectionsService.listChats({ ...query, search: "önemli" }).chats.map((chat) => chat.id)).toEqual([first.id]);
    db.update(runs).set({ pinnedAt: null }).where(eq(runs.id, "chat-12")).run();
    expect(chatSectionsService.listChats(query).chats[0].id).toBe("chat-12");

    chatSectionsService.set({ accountId, runId: first.id, sectionId: null });
    expect(chatSectionsService.listChats({ ...query, search: "önemli" }).chats).toEqual([]);
    db.update(workspaces).set({ isArchived: true }).where(eq(workspaces.id, workspace.id)).run();
    expect(chatSectionsService.listChats(query).chats).toEqual([]);
  });
});
