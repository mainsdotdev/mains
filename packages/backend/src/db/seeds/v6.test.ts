import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LEGACY_COPILOT_PROVIDER_ID as retired, PROVIDER_IDS } from "@mains/contracts/provider-ids";
import { createAppSettings, createProvider, createRun, createRunArtifact, createRunTurn, createSpace, createWorkspace } from "../../../test/factories";
import { createTestDb } from "../../../test/setup-db";
import { appSettings, providers, pulses, runs, spaces } from "../schema";
import { runSeeds } from ".";
import { run } from "./v6";
import { providersService } from "../../modules/providers";
import { runsService } from "../../modules/runs/runs.service";
import { pulseService } from "../../modules/pulse/pulse.service";

let fixture: ReturnType<typeof createTestDb>;
vi.mock("../client", () => ({ getDb: () => fixture.db, getSqlite: () => fixture.sqlite }));

describe("retired Copilot data", () => {
  beforeEach(() => { fixture = createTestDb(); });
  afterEach(() => fixture.cleanup());

  it("does not install a provider or a space in a fresh database", async () => {
    const { db } = fixture;
    await runSeeds(db);
    expect(db.select().from(providers).where(eq(providers.id, retired)).get()).toBeUndefined();
    expect(db.select().from(spaces).where(eq(spaces.providerId, retired)).get()).toBeUndefined();
  });

  it("keeps the transcript readable and prevents new or resumed execution", async () => {
    const { db, sqlite } = fixture;
    createSpace(db, { id: "copilot", providerId: retired });
    createAppSettings(db, {
      seedVersion: 5, activeSpaceId: "copilot",
      atlasAutoTagging: JSON.stringify({ enabled: true, providerId: retired, model: "auto" }),
    });
    createRun(db, { id: "old", providerId: retired, spaceId: "copilot", status: "succeeded", sessionId: "native-id" });
    createRunTurn(db, { runId: "old", status: "completed" });
    createRunArtifact(db, { runId: "old", kind: "report", content: "İlk yanıt" });
    const before = db.select().from(runs).get();
    await runSeeds(db);
    await run(db);
    expect(db.select().from(providers).where(eq(providers.id, retired)).get()?.isEnabled).toBe(false);
    expect(db.select().from(spaces).get()?.isArchived).toBe(false);
    expect(db.select().from(appSettings).get()?.atlasAutoTagging).toBeNull();
    expect(await providersService.getById(retired)).toBeNull();
    expect((await providersService.getAll()).some((item) => item.id === retired)).toBe(false);
    const history = await runsService.getHistoryPage({ runId: "old" });
    expect(history.artifacts).toContainEqual(expect.objectContaining({ content: "İlk yanıt" }));
    expect(await runsService.canResumeRun("old")).toBe(false);
    await expect(runsService.createRun({ accountId: "default", id: "new", providerId: retired })).rejects.toThrow("read-only");
    await expect(runsService.continueRun({ accountId: "default", runId: "old", message: "Next" })).rejects.toThrow("read-only");
    await expect(runsService.updateRun("old", { sessionId: "replacement" })).rejects.toThrow("read-only");
    expect(db.select().from(runs).all()).toEqual([before]);
    expect(sqlite.pragma("foreign_key_check")).toEqual([]);
  });

  it("archives the unused default space and pauses only this computer's Copilot schedules", async () => {
    const { db } = fixture;
    createSpace(db, { id: "copilot", providerId: retired });
    const policy = JSON.stringify({ enabled: true, providerId: PROVIDER_IDS.codex, model: "current" });
    createAppSettings(db, { seedVersion: 5, backendId: "mine", activeSpaceId: "copilot", atlasAutoTagging: policy });
    createWorkspace(db, { id: "workspace" });
    createProvider(db, { id: retired });
    createProvider(db, { id: PROVIDER_IDS.codex });
    const task = {
      accountId: "default", ownerBackendId: "mine", workspaceId: "workspace",
      title: "Daily", prompt: "Review", frequency: "daily" as const,
      timezone: "UTC", model: "model", providerId: retired, nextRunAt: new Date(100000),
    };
    db.insert(pulses).values([
      { ...task, id: "old" },
      { ...task, id: "remote", ownerBackendId: "other" },
      { ...task, id: "current", providerId: PROVIDER_IDS.codex },
    ]).run();
    await runSeeds(db);
    expect(db.select().from(spaces).get()?.isArchived).toBe(true);
    expect(db.select().from(appSettings).get()).toMatchObject({ activeSpaceId: null, atlasAutoTagging: policy });
    const saved = (id: string) => db.select().from(pulses).where(eq(pulses.id, id)).get();
    expect(saved("old")).toMatchObject({ isActive: false, nextRunAt: null, providerId: retired, prompt: task.prompt });
    for (const id of ["remote", "current"]) expect(saved(id)?.isActive).toBe(true);
    expect(() => pulseService.update("old", { isActive: true })).toThrow("another provider");
  });
});
