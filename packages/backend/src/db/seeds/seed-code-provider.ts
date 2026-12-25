import type { ProviderId } from "@mains/contracts/provider-ids";
import { providers, spaces } from "../schema";
import { seedProviders } from "../data/providers";
import { seedSpaces } from "../data/spaces";
import type { DatabaseInstance } from "../types";

/** Idempotent upgrade for a new provider and its default Code space. */
export function seedCodeProvider(db: DatabaseInstance, id: ProviderId): void {
  const provider = seedProviders.find((entry) => entry.id === id);
  const space = seedSpaces.find((entry) => entry.providerId === id);
  if (!provider || !space) throw new Error("Missing provider seed data for " + id);

  db.insert(providers).values({
    id: provider.id,
    kind: provider.kind,
    displayName: provider.displayName,
    isEnabled: provider.isEnabled ?? true,
    config: provider.config ? JSON.stringify(provider.config) : null,
    capabilities: provider.capabilities ? JSON.stringify(provider.capabilities) : null,
    defaultModel: provider.defaultModel ?? null,
  }).onConflictDoNothing().run();

  db.insert(spaces).values({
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
}
