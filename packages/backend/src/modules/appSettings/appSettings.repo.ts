import { and, eq, sql } from "drizzle-orm";
import { PROVIDER_IDS } from "@mains/contracts/provider-ids";
import {
  SEEDED_SPACE_IDS,
  isSeededSpaceId,
  type OnboardingSpaceSelection,
} from "@mains/contracts/spaces";
import { getDb } from "../../db/client";
import { appSettings, accounts, providers, spaces } from "../../db/schema";
import { ACCOUNT_ID } from "./appSettings.constants";
import type { AppSettingsPatch, AppSettingsRecord } from "./appSettings.dto";

// ─────────────────────────────────────────────────────────────
// Repository - Drizzle queries
// ─────────────────────────────────────────────────────────────
export const appSettingsRepo = {
  async findById(id: string): Promise<AppSettingsRecord | null> {
    const db = getDb();
    const result = await db.query.appSettings.findFirst({
      where: eq(appSettings.id, id),
    });
    return result ?? null;
  },

  async createDefaultAccount(): Promise<void> {
    const db = getDb();
    const existing = await db.query.accounts.findFirst({
      where: eq(accounts.id, ACCOUNT_ID),
    });

    if (!existing) {
      await db.insert(accounts).values({ id: ACCOUNT_ID }).onConflictDoNothing();
    }
  },

  async create(data: { id: string; accountId: string }): Promise<void> {
    const db = getDb();
    await db.insert(appSettings).values(data).onConflictDoNothing();
  },

  async update(
    id: string,
    patch: AppSettingsPatch,
  ): Promise<AppSettingsRecord | null> {
    const db = getDb();
    await db
      .update(appSettings)
      .set({ ...patch, updatedAt: sql`(unixepoch())` })
      .where(eq(appSettings.id, id));

    return this.findById(id);
  },

  completeOnboarding(id: string, { providerSpaces, notifyOnRunComplete }: OnboardingSpaceSelection) {
    return getDb().transaction((tx) => {
      const accountSpaces = tx.select({
        id: spaces.id,
        providerId: spaces.providerId,
        isArchived: spaces.isArchived,
        isEnabled: providers.isEnabled,
        kind: providers.kind,
      }).from(spaces)
        .leftJoin(providers, eq(spaces.providerId, providers.id))
        .where(eq(spaces.accountId, ACCOUNT_ID)).all();

      let activeSpaceId: string | undefined;
      for (const variant of SEEDED_SPACE_IDS) {
        const spaceId = providerSpaces[variant];
        if (!spaceId) continue;
        const space = accountSpaces.find((candidate) => candidate.id === spaceId);
        if (
          !space ||
          space.providerId !== PROVIDER_IDS[variant] ||
          !space.isEnabled ||
          space.kind !== "agent_runtime" ||
          (space.isArchived && space.id !== variant)
        ) {
          throw new Error("A selected provider is no longer available");
        }
        activeSpaceId ??= spaceId;
      }
      if (!activeSpaceId) throw new Error("Choose at least one available provider");

      // Settings uses these same Space visibility flags for the agent switches.
      const spaceVisibility: { id: string; isArchived: boolean }[] = [];
      for (const space of accountSpaces) {
        if (!isSeededSpaceId(space.id) || space.providerId !== PROVIDER_IDS[space.id]) continue;
        const selectedSpaceId = providerSpaces[space.id];
        const isArchived = !selectedSpaceId || (space.isArchived && selectedSpaceId !== space.id);
        if (isArchived !== space.isArchived) {
          tx.update(spaces).set({ isArchived })
            .where(and(eq(spaces.id, space.id), eq(spaces.accountId, ACCOUNT_ID))).run();
        }
        spaceVisibility.push({ id: space.id, isArchived });
      }

      const settings = tx.update(appSettings)
        .set({ notifyOnRunComplete, activeSpaceId, updatedAt: sql`(unixepoch())` })
        .where(eq(appSettings.id, id)).returning().get();
      if (!settings) throw new Error("Failed to save onboarding choices");
      return { settings, spaceVisibility };
    });
  },
};
