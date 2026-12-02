import { and, desc, eq, inArray } from "drizzle-orm";
import type { HomeCardCompletion, HomeCardFeedSettings, HomeCardImage, HomeCardProviderId, HomeCardSource, MobileHomeCards } from "@mains/contracts/mobile-home-cards";
import { getDb } from "../../db/client";
import { accounts, appSettings, homeCardArtwork, homeCardCompletions, homeCardFeeds } from "../../db/schema";

export type HomeCardPreparationFailureStage = "model_catalog" | "text_generation" | "presentation";

type HomeCardPreparationMetadata = {
  startedAt: number;
  elapsedMs: number;
  model?: string;
  candidateCount: number;
};

export type HomeCardPreparationFailure = HomeCardPreparationMetadata & {
  stage: HomeCardPreparationFailureStage;
  reason: "model_unavailable" | "timeout" | "binary_unavailable" | "process_exit" | "empty_output"
    | "invalid_json" | "invalid_response" | "response_too_large" | "no_usable_cards" | "unexpected_error";
  exitCode?: number;
};

export interface HomeCardState {
  revision: string;
  raw: MobileHomeCards;
  ranked?: MobileHomeCards;
  fingerprint?: string;
  modelId?: string;
  styleDigest?: string;
  slot?: string;
  lastScanAt?: number;
  refillSlot?: string;
  refillPending?: boolean;
  refillPendingAt?: number;
  rerank?: boolean;
  pendingSources?: HomeCardSource[];
  startupRetrySlot?: string;
  lastPreparation?: HomeCardPreparationMetadata & { stage: "complete" | HomeCardPreparationFailureStage; visibleWithoutArtworkSubject?: number };
  lastPreparationFailure?: HomeCardPreparationFailure;
}

export function createHomeCardStore(providerId: HomeCardProviderId) {
  return {
    owner() {
      return getDb().select({ id: accounts.id, language: accounts.locale })
        .from(appSettings).innerJoin(accounts, eq(appSettings.accountId, accounts.id))
        .where(eq(appSettings.id, "default")).get();
    },
    load(accountId: string) {
      const row = getDb().select().from(homeCardFeeds)
        .where(and(eq(homeCardFeeds.accountId, accountId), eq(homeCardFeeds.providerId, providerId))).get();
      return row && { settings: row.settings as HomeCardFeedSettings, state: row.state as HomeCardState };
    },
    save(accountId: string, settings: HomeCardFeedSettings, state: HomeCardState) {
      getDb().insert(homeCardFeeds).values({ accountId, providerId, settings, state }).onConflictDoUpdate({
        target: [homeCardFeeds.accountId, homeCardFeeds.providerId], set: { settings, state },
      }).run();
    },
    completionKeys(accountId: string) {
      return getDb().select({ source: homeCardCompletions.source, id: homeCardCompletions.itemId,
        contentVersion: homeCardCompletions.contentVersion }).from(homeCardCompletions)
        .where(and(eq(homeCardCompletions.accountId, accountId), eq(homeCardCompletions.providerId, providerId))).all();
    },
    setDone(accountId: string, change: HomeCardCompletion) {
      const values = { accountId, providerId, source: change.source, itemId: change.id, contentVersion: change.contentVersion };
      if (change.done) getDb().insert(homeCardCompletions).values(values).onConflictDoNothing().run();
      else getDb().delete(homeCardCompletions).where(and(eq(homeCardCompletions.accountId, accountId),
        eq(homeCardCompletions.providerId, providerId), eq(homeCardCompletions.source, change.source),
        eq(homeCardCompletions.itemId, change.id))).run();
    },
    readArtwork(accountId: string, keys: string[]) {
      if (!keys.length) return new Map<string, HomeCardImage>();
      const rows = getDb().select().from(homeCardArtwork).where(and(eq(homeCardArtwork.accountId, accountId),
        eq(homeCardArtwork.providerId, providerId), inArray(homeCardArtwork.key, keys))).all();
      return new Map(rows.map((row) => [row.key, { mime: row.mime, data: row.bytes.toString("base64"),
        width: row.width, height: row.height }]));
    },
    saveArtwork(accountId: string, key: string, image: HomeCardImage) {
      const values = { mime: image.mime, bytes: Buffer.from(image.data, "base64"), width: image.width,
        height: image.height, lastUsedAt: Date.now() };
      getDb().insert(homeCardArtwork).values({ accountId, providerId, key, ...values }).onConflictDoUpdate({
        target: [homeCardArtwork.accountId, homeCardArtwork.providerId, homeCardArtwork.key], set: values,
      }).run();
      const owner = and(eq(homeCardArtwork.accountId, accountId), eq(homeCardArtwork.providerId, providerId));
      const old = getDb().select({ key: homeCardArtwork.key }).from(homeCardArtwork).where(owner)
        .orderBy(desc(homeCardArtwork.lastUsedAt), desc(homeCardArtwork.key)).all().slice(64);
      if (old.length) getDb().delete(homeCardArtwork).where(and(owner, inArray(homeCardArtwork.key, old.map((row) => row.key)))).run();
    },
    transaction<T>(work: () => T): T { return getDb().transaction(work); },
  };
}
