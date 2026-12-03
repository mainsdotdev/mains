import { and, eq, sql } from "drizzle-orm";
import { PROVIDER_IDS } from "@mains/contracts/provider-ids";
import { providers, spaces } from "../schema";
import { seedProviders } from "../data/providers";
import { seedSpaces } from "../data/spaces";
import type { DatabaseInstance } from "../types";

/**
 * Install Antigravity and upgrade any stock rows from the pre-release seed.
 */
export async function run(db: DatabaseInstance): Promise<void> {
  const provider = seedProviders.find((entry) => entry.id === PROVIDER_IDS.antigravity);
  const space = seedSpaces.find((entry) => entry.id === "antigravity");
  if (!provider || !space) throw new Error("Antigravity seed data is missing");

  const config = provider.config ? JSON.stringify(provider.config) : null;
  db.transaction((tx) => {
    tx.insert(providers).values({
      id: provider.id,
      kind: provider.kind,
      displayName: provider.displayName,
      isEnabled: provider.isEnabled ?? true,
      config,
      capabilities: provider.capabilities ? JSON.stringify(provider.capabilities) : null,
      defaultModel: provider.defaultModel ?? null,
    }).onConflictDoNothing().run();

    tx.insert(spaces).values({
      id: space.id,
      accountId: "default",
      name: space.name,
      slug: space.slug,
      providerId: space.providerId,
      mode: space.mode,
      icon: space.icon,
      systemPrompt: space.systemPrompt,
      themeConfig: JSON.stringify(space.themeConfig),
      sortOrder: space.sortOrder,
      isArchived: false,
    }).onConflictDoNothing().run();

    tx.update(providers)
      .set({ config, updatedAt: sql`(unixepoch())` })
      .where(and(eq(providers.id, provider.id), eq(providers.config, JSON.stringify({ mode: "default" }))))
      .run();
    tx.update(providers)
      .set({ displayName: provider.displayName, updatedAt: sql`(unixepoch())` })
      .where(and(eq(providers.id, provider.id), eq(providers.displayName, "Gemini")))
      .run();
    tx.update(spaces)
      .set({ name: space.name, updatedAt: sql`(unixepoch())` })
      .where(and(
        eq(spaces.id, space.id),
        eq(spaces.providerId, PROVIDER_IDS.antigravity),
        eq(spaces.name, "Gemini"),
        eq(spaces.slug, "gemini"),
      ))
      .run();
  });
}
