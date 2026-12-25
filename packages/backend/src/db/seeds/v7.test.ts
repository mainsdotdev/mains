import { eq } from "drizzle-orm";
import { expect, it } from "vitest";
import { providerModes } from "@mains/contracts/modes";
import { permissionModeIdsFor } from "@mains/contracts/run-settings";
import { createAppSettings } from "../../../test/factories";
import { createTestDb } from "../../../test/setup-db";
import { providers, spaces } from "../schema";
import { runSeeds } from "./index";
import { run } from "./v7";

it("upgrades v6 with a Code-only Pi space and preserves subsequent choices", async () => {
  const { db, cleanup } = createTestDb();
  try {
    createAppSettings(db, { seedVersion: 6 });
    await runSeeds(db);
    const provider = () => db.select().from(providers).where(eq(providers.id, "pi")).get();
    const space = () => db.select().from(spaces).where(eq(spaces.id, "pi")).get();
    expect(provider()).toMatchObject({ displayName: "Pi", isEnabled: true });
    expect(space()).toMatchObject({ providerId: "pi", mode: "developer", icon: "icon:pi" });
    expect(providerModes("pi")).toEqual(["developer"]);
    expect(permissionModeIdsFor("pi")).toEqual(["default", "full-access"]);
    expect(JSON.parse(provider()!.config!)).toMatchObject({ permissionMode: "full-access" });

    db.update(providers).set({ isEnabled: false }).where(eq(providers.id, "pi")).run();
    db.update(spaces).set({ name: "Private", isArchived: true }).where(eq(spaces.id, "pi")).run();
    await run(db);
    expect(provider()?.isEnabled).toBe(false);
    expect(space()).toMatchObject({ name: "Private", isArchived: true });
  } finally {
    cleanup();
  }
});

it("upgrades the old Pi default once and keeps other provider settings", async () => {
  const { db, cleanup } = createTestDb();
  try {
    createAppSettings(db, { seedVersion: 7 });
    await run(db);
    const pi = eq(providers.id, "pi");
    const ask = { permissionMode: "default", binary: "/custom/pi" };
    const config = () => JSON.parse(db.select().from(providers).where(pi).get()!.config!);
    db.update(providers).set({ config: JSON.stringify(ask) }).where(pi).run();
    await runSeeds(db);
    expect(config()).toEqual({ ...ask, permissionMode: "full-access" });

    db.update(providers).set({ config: JSON.stringify(ask) }).where(pi).run();
    await runSeeds(db);
    expect(config()).toEqual(ask);
  } finally {
    cleanup();
  }
});
