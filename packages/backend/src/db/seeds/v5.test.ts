import { eq } from "drizzle-orm";
import { expect, it } from "vitest";
import { createAccount, createAppSettings, createProvider, createSpace } from "../../../test/factories";
import { createTestDb } from "../../../test/setup-db";
import { appSettings, providers, spaces } from "../schema";
import { CURRENT_SEED_VERSION, runSeeds } from ".";
import { run } from "./v5";

it("adds the final Antigravity defaults in the v4-to-v5 upgrade", async () => {
  const { db, cleanup } = createTestDb();
  try {
    createAccount(db);
    createAppSettings(db, { seedVersion: 4 });

    await runSeeds(db);

    expect(CURRENT_SEED_VERSION).toBeGreaterThanOrEqual(5);
    expect(db.select().from(appSettings).get()).toMatchObject({ seedVersion: CURRENT_SEED_VERSION });
    expect(db.select().from(providers).where(eq(providers.id, "antigravity")).get())
      .toMatchObject({ displayName: "Antigravity", config: JSON.stringify({ mode: "auto" }) });
    expect(db.select().from(spaces).where(eq(spaces.id, "antigravity")).get())
      .toMatchObject({ name: "Antigravity", providerId: "antigravity", mode: "developer" });
  } finally {
    cleanup();
  }
});

it("can reapply v5 to the original pre-release defaults", async () => {
  const { db, cleanup } = createTestDb();
  try {
    createProvider(db, { id: "antigravity", displayName: "Gemini", config: JSON.stringify({ mode: "default" }) });
    createSpace(db, { id: "antigravity", providerId: "antigravity", name: "Gemini", slug: "gemini" });

    await run(db);
    await run(db);

    expect(db.select().from(providers).where(eq(providers.id, "antigravity")).get())
      .toMatchObject({ displayName: "Antigravity", config: JSON.stringify({ mode: "auto" }) });
    expect(db.select().from(spaces).where(eq(spaces.id, "antigravity")).get())
      .toMatchObject({ name: "Antigravity", slug: "gemini" });
  } finally {
    cleanup();
  }
});

it.each([
  { name: "Gemini", slug: "gemini", rename: true },
  { name: "My Code Space", slug: "gemini", rename: false },
  { name: "Gemini", slug: "my-code", rename: false },
])("upgrades the stock Antigravity labels with space $name ($slug)", async ({ name, slug, rename }) => {
  const { db, cleanup } = createTestDb();
  try {
    const config = JSON.stringify({ mode: "plan", effortLevel: "high" });
    createProvider(db, { id: "antigravity", displayName: "Gemini", config });
    createSpace(db, { id: "antigravity", providerId: "antigravity", name, slug, isArchived: true });
    createAppSettings(db, { seedVersion: 4, activeSpaceId: "antigravity" });

    await runSeeds(db);

    expect(db.select().from(providers).where(eq(providers.id, "antigravity")).get())
      .toMatchObject({ displayName: "Antigravity", config });
    expect(db.select().from(spaces).where(eq(spaces.id, "antigravity")).get())
      .toMatchObject({ name: rename ? "Antigravity" : name, slug, isArchived: true });
  } finally {
    cleanup();
  }
});
