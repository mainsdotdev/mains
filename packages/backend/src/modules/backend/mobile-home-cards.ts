import { createHash, randomUUID } from "node:crypto";
import { CHANNELS } from "@mains/contracts/channels";
import { HOME_CARD_DISPLAY_LIMIT, HOME_CARD_IMAGE_MAX_BYTES, HOME_CARD_IMAGE_MAX_SIDE, HOME_CARD_MAX_SELECTED_SOURCES,
  HOME_CARD_PER_SOURCE_LIMIT, HOME_CARD_REFRESH_HOURS, HOME_CARD_SOURCES, isHomeCardGenerationModel, isHomeCardSource,
  type HomeCardCompletion, type HomeCardFeed, type HomeCardFeedSettings, type HomeCardImage,
  type HomeCardSource, type MobileHomeCard, type MobileHomeCards } from "@mains/contracts/mobile-home-cards";
import { PROVIDER_IDS } from "@mains/contracts/provider-ids";
import { emit } from "../../ipc-kit";
import { createSchedulerLifecycle } from "../../runtime/scheduler-lifecycle";
import { getBackendRuntime } from "../../runtime/backend-runtime";
import { createWorkAdapter } from "../providers/adapters";
import { homeCardArtworkStyleDigest } from "../providers/adapters/codex/codex-home-card-image";
import { providersRepo } from "../providers/providers.repo";
import { applyHomeCardPresentation, homeCardInput, homeCardInstructions } from "./mobile-home-card-presentation";
import { homeCardWindow, HOME_CARD_REFILL_DELAY_MS } from "./home-card-schedule";
import { homeCardStore, type HomeCardState } from "./home-card-store";

const lifecycle = createSchedulerLifecycle<void>();
const maxArtworkJobs = 3;
const artworkJobs = new Map<string, { controller: AbortController; work: Promise<void> }>();
const artworkFailures = new Set<string>();
let scanController: AbortController | undefined;
let styleDigest: string | undefined;
let artworkPlanning = false;
let planAgain = false;
let lastOwnerId: string | undefined;

type Entry = { source: HomeCardSource; card: MobileHomeCard };
type SavedFeed = { accountId: string; settings: HomeCardFeedSettings; state: HomeCardState };

const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

function systemTimeZone() {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}

function currentFeed(): SavedFeed | undefined {
  const owner = homeCardStore.owner();
  if (!owner) return undefined;
  const saved = homeCardStore.load(owner.id);
  const timeZone = systemTimeZone();
  const settings: HomeCardFeedSettings = saved?.settings ?? {
    enabled: false, sources: [...HOME_CARD_SOURCES], language: owner.language ?? "en", timeZone,
  };
  const model = isHomeCardGenerationModel(settings.model) ? settings.model : undefined;
  const enabled = settings.enabled && model !== undefined;
  const state = saved?.state ?? { revision: "unconfigured", raw: {} };
  // A phone with a saved deck must read the now-empty feed after reconnecting.
  if (settings.enabled && !enabled) state.revision = hash(["model-required", state.revision]);
  if (saved && saved.settings.timeZone !== timeZone) {
    // Slot IDs belong to the zone in which they were computed.
    state.slot = undefined;
    state.refillSlot = undefined;
    state.startupRetrySlot = undefined;
  }
  return {
    accountId: owner.id,
    settings: { enabled, sources: settings.sources, ...(model && { model }), language: settings.language, timeZone },
    state,
  };
}

function parseSettings(value: unknown): HomeCardFeedSettings {
  if (!value || typeof value !== "object") throw new Error("Invalid Home Cards settings");
  const { enabled, sources, model: requestedModel, language } = value as Record<string, unknown>;
  const model = isHomeCardGenerationModel(requestedModel) ? requestedModel : undefined;
  if (typeof enabled !== "boolean" || !Array.isArray(sources) || sources.length > HOME_CARD_MAX_SELECTED_SOURCES
    || !sources.every(isHomeCardSource) || new Set(sources).size !== sources.length
    || (requestedModel !== undefined && requestedModel !== "automatic" && requestedModel !== "previews" && !model)
    || typeof language !== "string" || !/^[A-Za-z0-9-]{1,40}$/u.test(language)) throw new Error("Invalid Home Cards settings");
  if (enabled && !model) throw new Error("Choose a generation model to enable Home Cards");
  return { enabled, sources, ...(model && { model }), language, timeZone: systemTimeZone() };
}

function version(card: MobileHomeCard) { return card.contentVersion ?? hash([card.title, card.summary]); }

function completionKey(change: { source: string; id: string }) {
  return JSON.stringify([change.source, change.id]);
}

function completed(accountId: string) { return new Set(homeCardStore.completionKeys(accountId).map(completionKey)); }

function keepCompletedPresentations(
  ranked: MobileHomeCards, previous: MobileHomeCards | undefined, raw: MobileHomeCards, done: Set<string>,
) {
  for (const source of Object.keys(ranked).filter(isHomeCardSource)) {
    const next = ranked[source];
    if (!next) continue;
    const retained = (previous?.[source]?.cards ?? []).filter(card =>
      done.has(completionKey({ source, id: card.id })) &&
      !next.cards.some(item => item.id === card.id) && raw[source]?.cards.some(item =>
        item.id === card.id && item.url === card.url && version(item) === version(card)));
    next.cards = [...next.cards, ...retained]
      .sort((a, b) => (a.presentation?.priority ?? 0) - (b.presentation?.priority ?? 0));
  }
}

function eligible(feed: SavedFeed, done: Set<string>): Entry[] {
  if (!feed.settings.enabled) return [];
  const snapshot = feed.state.ranked ?? feed.state.raw;
  const entries = feed.settings.sources.flatMap(source => (snapshot[source]?.cards ?? [])
    .filter(card => !done.has(completionKey({ source, id: card.id })))
    .slice(0, HOME_CARD_PER_SOURCE_LIMIT).map(card => ({ source, card })));
  const distinct = new Set<string>();
  const unique = (feed.state.ranked ? entries.sort((a, b) => (a.card.presentation?.priority ?? 0) - (b.card.presentation?.priority ?? 0)) : entries)
    .filter(({ card }) => {
      if (distinct.has(card.url)) return false;
      distinct.add(card.url);
      return true;
    });
  if (feed.state.ranked) return unique;
  // Keep source previews balanced before there is an agent ranking.
  const first = feed.settings.sources.flatMap(source => unique.find(item => item.source === source) ?? []);
  return [...first, ...unique.filter(item => !first.includes(item))];
}

function display(feed: SavedFeed, done = completed(feed.accountId)): Entry[] {
  const sourceLimit = feed.settings.sources.length > 1 ? 2 : HOME_CARD_DISPLAY_LIMIT;
  const entries = eligible(feed, done);
  const first = new Map<HomeCardSource, Entry>();
  for (const entry of entries) if (!first.has(entry.source)) first.set(entry.source, entry);
  const selected = new Set([...first.values()].slice(0, HOME_CARD_DISPLAY_LIMIT));
  const counts = new Map<HomeCardSource, number>();
  for (const { source } of selected) counts.set(source, 1);
  for (const entry of entries) {
    if (selected.size >= HOME_CARD_DISPLAY_LIMIT) break;
    if (selected.has(entry)) continue;
    const count = counts.get(entry.source) ?? 0;
    if (count >= sourceLimit) continue;
    selected.add(entry);
    counts.set(entry.source, count + 1);
  }
  return entries.filter(entry => selected.has(entry));
}

function imageKey(feed: SavedFeed, { source, card }: Entry): string | undefined {
  const subject = card.presentation?.artworkSubject;
  if (!subject || !feed.state.modelId || !feed.state.styleDigest) return;
  return hash([source, card.id, subject, feed.state.modelId, feed.state.styleDigest]);
}

function snapshot(feed: SavedFeed, cards = display(feed)): MobileHomeCards {
  const keyed = cards.map(entry => ({ ...entry, key: imageKey(feed, entry) }));
  const artwork = homeCardStore.readArtwork(feed.accountId, keyed.flatMap(({ key }) => key ? [key] : []));
  const result: MobileHomeCards = {};
  for (const source of new Set([...HOME_CARD_SOURCES, ...feed.settings.sources])) {
    const raw = feed.state.raw[source];
    const available = raw?.available;
    const plugin = raw?.plugin ?? (source === "gmail" || source === "linear" ? source : undefined);
    const visibleCards = keyed.filter(entry => entry.source === source).map<MobileHomeCard>(({ card, key }) => {
      const { presentation, ...item } = card;
      const visible = { ...item, contentVersion: version(card) };
      if (!presentation) return visible;
      const copy = { ...presentation };
      const image = key ? artwork.get(key) : undefined;
      // Omit pending artwork so the wire codec does not serialize an undefined marker.
      if (image) copy.image = image;
      else delete copy.image;
      return { ...visible, presentation: copy };
    });
    const pluginIcon = visibleCards.some(card => !card.presentation?.image) ? raw?.pluginIcon : undefined;
    result[source] = {
      updatedAt: raw?.updatedAt ?? new Date(0).toISOString(),
      ...(available !== undefined && { available }),
      ...(plugin && { plugin }),
      ...(pluginIcon && { pluginIcon }),
      cards: visibleCards,
    };
  }
  return result;
}

function visibleKey(value: MobileHomeCards) {
  return JSON.stringify(Object.entries(value).map(([source, snapshot]) =>
    [source, snapshot?.available, snapshot?.plugin, snapshot?.pluginIcon, snapshot?.cards]));
}

function save(feed: SavedFeed, old: MobileHomeCards, notify = false) {
  const changed = notify || visibleKey(old) !== visibleKey(snapshot(feed));
  if (changed) feed.state.revision = randomUUID();
  homeCardStore.save(feed.accountId, feed.settings, feed.state);
  return changed;
}

function settingsSnapshot(settings: HomeCardFeedSettings) { return { ...settings, revision: hash(settings) }; }

function announce(settings?: HomeCardFeedSettings) {
  emit(CHANNELS.backend.homeCardsChanged, settings ? { settingsRevision: hash(settings) } : {});
}

function storeUpdate(accountId: string, update: (feed: SavedFeed) => void) {
  const changed = homeCardStore.transaction(() => {
    const feed = currentFeed();
    if (!feed || feed.accountId !== accountId) return false;
    const old = snapshot(feed);
    update(feed);
    if (feed.state.refillPending && eligible(feed, completed(accountId)).length >= HOME_CARD_DISPLAY_LIMIT) {
      feed.state.refillPending = false;
      feed.state.refillPendingAt = undefined;
    }
    return save(feed, old);
  });
  if (changed) announce();
}

async function thumbnail(bytes: Buffer): Promise<HomeCardImage | undefined> {
  for (const side of [HOME_CARD_IMAGE_MAX_SIDE, 192, 128]) {
    const image = await getBackendRuntime().imagePreview?.resize(bytes, side, true);
    if (image && image.bytes.length > 0 && image.bytes.length <= HOME_CARD_IMAGE_MAX_BYTES &&
        image.width > 0 && image.height > 0 && image.width <= side && image.height <= side) {
      return { mime: image.mime, data: image.bytes.toString("base64"), width: image.width, height: image.height };
    }
  }
  return undefined;
}

function kickArtwork() {
  if (!lifecycle.running) return;
  if (artworkPlanning) { planAgain = true; return; }
  artworkPlanning = true;
  const current = lifecycle.capture();
  void (async () => {
    const feed = currentFeed();
    if (!feed?.settings.enabled || !feed.state.modelId) return;
    const digest = styleDigest ??= await homeCardArtworkStyleDigest();
    if (!current()) return;
    if (feed.state.styleDigest !== digest) {
      storeUpdate(feed.accountId, latest => { latest.state.styleDigest = digest; });
    }
    const provider = await providersRepo.findById(PROVIDER_IDS.codex);
    const latest = currentFeed();
    if (!provider?.isEnabled || !current() || latest?.accountId !== feed.accountId ||
        !latest.settings.enabled || !latest.state.modelId) return;
    const model = latest.state.modelId;
    const adapter = createWorkAdapter(provider);
    if (!adapter.generateHomeCardImage) return;
    const cards = display(latest);
    const keys = cards.map(entry => imageKey(latest, entry));
    const cached = homeCardStore.readArtwork(latest.accountId, keys.flatMap(key => key ? [key] : []));
    for (const [index, entry] of cards.entries()) {
      if (artworkJobs.size >= maxArtworkJobs) break;
      const key = keys[index];
      const subject = entry.card.presentation?.artworkSubject;
      if (!key || !subject || cached.has(key)) continue;
      const jobId = JSON.stringify([latest.accountId, key]);
      if (artworkJobs.has(jobId) || artworkFailures.has(jobId)) continue;
      const controller = new AbortController();
      const work = Promise.resolve().then(async () => {
        const original = await adapter.generateHomeCardImage!(subject, model, controller.signal);
        const image = original && await thumbnail(original);
        if (!current() || controller.signal.aborted) return;
        if (!image) { artworkFailures.add(jobId); return; }
        const changed = homeCardStore.transaction(() => {
          const now = currentFeed();
          if (!now || now.accountId !== latest.accountId || !now.settings.enabled) return false;
          const old = snapshot(now);
          homeCardStore.saveArtwork(now.accountId, key, image);
          return save(now, old);
        });
        if (changed) announce();
      }).catch(() => { if (!controller.signal.aborted) artworkFailures.add(jobId); }).finally(() => {
        artworkJobs.delete(jobId);
        kickArtwork();
      });
      artworkJobs.set(jobId, { controller, work });
    }
  })().catch(() => {}).finally(() => {
    artworkPlanning = false;
    if (planAgain) { planAgain = false; kickArtwork(); }
  });
}

function schedule() {
  if (!lifecycle.running) return;
  const feed = currentFeed();
  if (lastOwnerId && lastOwnerId !== feed?.accountId) lifecycle.cancel(lastOwnerId);
  lastOwnerId = feed?.accountId;
  if (!feed?.settings.enabled || !feed.settings.sources.length) {
    if (feed) lifecycle.cancel(feed.accountId);
    return;
  }
  if (lifecycle.hasPending(feed.accountId)) return;
  const now = Date.now();
  const window = homeCardWindow(feed.settings.timeZone, new Date(now));
  const previousHour = Number(feed.state.slot?.split("@")[1]);
  const normal = !feed.state.slot || !HOME_CARD_REFRESH_HOURS.some(hour => hour === previousHour) || feed.state.slot < window.slot;
  const refillAt = feed.state.refillPendingAt ?? 0;
  const mayRefill = feed.state.refillPending && feed.state.refillSlot !== window.slot && refillAt < window.nextAt
    && eligible(feed, completed(feed.accountId)).length < HOME_CARD_DISPLAY_LIMIT;
  const pendingSources = feed.state.pendingSources ?? [];
  if (!normal && !feed.state.rerank && !pendingSources.length && !(mayRefill && refillAt <= now)) {
    lifecycle.schedule(feed.accountId, mayRefill ? Math.min(refillAt, window.nextAt) : window.nextAt, schedule);
    return;
  }
  const refill = !normal && !feed.state.rerank && mayRefill && refillAt <= now;
  const scan = normal || refill;
  const readSources = scan ? feed.settings.sources : pendingSources;
  if (scan) {
    // Claim the budget before the call. A restart resumes the deck, not the old request.
    const state = feed.state;
    state.lastScanAt = now;
    state.refillPending = false;
    if (normal) state.slot = window.slot;
    else state.refillSlot = window.slot;
    state.refillPendingAt = undefined;
    artworkFailures.clear();
  }
  feed.state.rerank = false;
  feed.state.pendingSources = undefined;
  homeCardStore.save(feed.accountId, feed.settings, feed.state);
  const controller = new AbortController();
  scanController = controller;
  void lifecycle.run(feed.accountId, async (admitted) => {
    const current = () => admitted() && !controller.signal.aborted && currentFeed()?.accountId === feed.accountId;
    const provider = await providersRepo.findById(PROVIDER_IDS.codex);
    if (!provider?.isEnabled || !current()) return;
    const adapter = createWorkAdapter(provider);
    const updates = readSources.length ? await (refill
      ? adapter.readMobileHomeCards?.(current, readSources, "refill")
      : adapter.readMobileHomeCards?.(current, readSources)) : undefined;
    if (!current()) return;
    const raw = { ...feed.state.raw, ...updates };
    if (refill && updates) {
      for (const source of readSources) {
        const before = feed.state.raw[source];
        const fresh = updates[source];
        if (!before || !fresh?.available) continue;
        // A refill adds candidates without dropping unfinished items absent from the new page.
        const merged = new Map(before.cards.map(card => [card.id, card]));
        for (const card of fresh.cards) merged.set(card.id, card);
        raw[source] = { ...fresh, cards: [...merged.values()] };
      }
    }
    const items = homeCardInput(raw).filter(item => feed.settings.sources.includes(item.source));
    const done = completed(feed.accountId);
    const pending = items.filter(({ source, card }) => !done.has(completionKey({ source, id: card.id })));
    const fingerprint = hash(pending.map(({ source, card }) => JSON.stringify([source, card.id, card.url, version(card)])).sort());
    if (!items.length || !adapter.generateText) {
      storeUpdate(feed.accountId, latest => Object.assign(latest.state, { raw, ranked: undefined, fingerprint: undefined, modelId: undefined }));
      return;
    }
    if (feed.state.fingerprint === fingerprint && feed.state.ranked) {
      storeUpdate(feed.accountId, latest => { latest.state.raw = raw; });
      return;
    }
    const models = await adapter.listModels?.() ?? [];
    const model = models.find(item => item.id === feed.settings.model);
    if (!current()) return;
    try {
      if (!model) throw new Error("Home Cards model unavailable");
      const output = pending.length ? await adapter.generateText(
        JSON.stringify({ language: feed.settings.language, items: pending.map(({ input }, key) => ({ key, ...input })) }),
        { system: homeCardInstructions, model: model.id, isolated: true, signal: controller.signal },
      ) : '{"cards":[]}';
      if (!current()) return;
      const ranked = applyHomeCardPresentation(raw, pending, output);
      storeUpdate(feed.accountId, latest => {
        // Keep prepared cards out of model input once completed, while preserving Undo across a refresh.
        for (const key of completed(feed.accountId)) done.add(key);
        keepCompletedPresentations(ranked, latest.state.ranked, raw, done);
        Object.assign(latest.state, { raw, ranked, fingerprint, modelId: model.id });
      });
    } catch {
      if (!current()) return;
      // Preserve only matching cards on a transient model failure. A confirmed empty source clears its cards.
      const previous = feed.state.ranked;
      const ranked = previous && Object.fromEntries(feed.settings.sources.map(source => [source, {
        ...raw[source], updatedAt: raw[source]?.updatedAt ?? new Date(0).toISOString(),
        cards: (previous[source]?.cards ?? []).filter(card => raw[source]?.cards.some(item =>
          item.id === card.id && item.url === card.url && version(item) === version(card))),
      }]));
      storeUpdate(feed.accountId, latest => Object.assign(latest.state, { raw, ranked: homeCardInput(ranked ?? {}).length ? ranked : undefined,
        fingerprint: undefined }));
    }
  }, () => {
    if (scanController === controller) scanController = undefined;
    schedule();
    kickArtwork();
  }).catch(() => {});
}

function parseCompletion(value: unknown): HomeCardCompletion {
  if (!value || typeof value !== "object") throw new Error("Invalid Home Card");
  const change = value as HomeCardCompletion;
  if (!isHomeCardSource(change.source) || typeof change.id !== "string" || !change.id || change.id.length > 160 ||
      typeof change.contentVersion !== "string" || !/^[a-f0-9]{64}$/u.test(change.contentVersion) ||
      typeof change.done !== "boolean") throw new Error("Invalid Home Card");
  return change;
}

export const mobileHomeCards = {
  start() {
    if (!lifecycle.start()) return;
    const feed = currentFeed();
    if (feed?.settings.enabled) {
      const slot = homeCardWindow(feed.settings.timeZone, new Date()).slot;
      if (feed.state.slot === slot && feed.state.startupRetrySlot !== slot) {
        const missing = feed.settings.sources.filter(source => !feed.state.raw[source]);
        if (missing.length) {
          // An interrupted or failed first read has no snapshot, unlike a confirmed empty result.
          feed.state.startupRetrySlot = slot;
          feed.state.pendingSources = [...new Set([...(feed.state.pendingSources ?? []), ...missing])];
          homeCardStore.save(feed.accountId, feed.settings, feed.state);
        }
      }
    }
    schedule();
    kickArtwork();
  },
  resume() { schedule(); kickArtwork(); },
  revision() { return currentFeed()?.state.revision ?? "unconfigured"; },
  read(ifRevision?: string): HomeCardFeed {
    const feed = currentFeed();
    if (!feed) return { revision: "unconfigured", ...(ifRevision !== "unconfigured" && { snapshot: {} }) };
    if (ifRevision === feed.state.revision) return { revision: feed.state.revision };
    const { linear, gmail, ...pluginSources } = snapshot(feed);
    return { revision: feed.state.revision, enabled: feed.settings.enabled, snapshot: { linear, gmail }, pluginSources,
      sourceLimit: feed.settings.sources.length > 1 ? 2 : HOME_CARD_DISPLAY_LIMIT };
  },
  getSettings() { return currentFeed()?.settings; },
  getSettingsSnapshot() {
    const settings = this.getSettings();
    return settings && settingsSnapshot(settings);
  },
  async listSources() {
    const provider = await providersRepo.findById(PROVIDER_IDS.codex);
    return provider?.isEnabled ? await createWorkAdapter(provider).listHomeCardSources?.() ?? [] : [];
  },
  setSettings(value: unknown, requireRevision = false) {
    const settings = parseSettings(value);
    const feed = currentFeed();
    if (!feed) throw new Error("Home Cards account unavailable");
    const revision = (value as { revision?: unknown }).revision;
    if ((requireRevision || revision !== undefined) && revision !== hash(feed.settings)) {
      throw new Error("Home Cards settings changed. Reload them before saving.");
    }
    if (JSON.stringify(feed.settings) === JSON.stringify(settings)) return settingsSnapshot(settings);
    scanController?.abort();
    for (const job of artworkJobs.values()) job.controller.abort();
    artworkFailures.clear();
    const old = snapshot(feed);
    const state = feed.state;
    if (settings.enabled) {
      state.pendingSources = settings.sources.filter(source => !feed.settings.enabled || !feed.settings.sources.includes(source)
        || state.pendingSources?.includes(source) || !state.raw[source]);
    } else state.pendingSources = undefined;
    if (feed.settings.timeZone !== settings.timeZone) state.slot = undefined;
    if (feed.settings.model !== settings.model || feed.settings.language !== settings.language || JSON.stringify(feed.settings.sources) !== JSON.stringify(settings.sources)) {
      state.ranked = undefined;
      state.fingerprint = undefined;
      state.modelId = undefined;
      state.rerank = homeCardInput(state.raw).length > 0;
    }
    state.refillPending = false;
    state.refillPendingAt = undefined;
    feed.settings = settings;
    if (save(feed, old, true)) announce(settings);
    schedule();
    kickArtwork();
    return settingsSnapshot(settings);
  },
  doneStatus(value: unknown) {
    const change = parseCompletion(value);
    const feed = currentFeed();
    return { done: !!feed && completed(feed.accountId).has(completionKey(change)) };
  },
  setDone(value: unknown) {
    const change = parseCompletion(value);
    const feed = currentFeed();
    if (!feed) throw new Error("Home Cards account unavailable");
    const didChange = homeCardStore.transaction(() => {
      const done = completed(feed.accountId);
      const key = completionKey(change);
      if (done.has(key) === change.done) return false;
      const known = feed.state.raw[change.source]?.cards.some(card => card.id === change.id);
      if (!known && change.done) return false;
      const before = display(feed, done);
      const beforeCount = eligible(feed, done).length;
      const old = snapshot(feed, before);
      homeCardStore.setDone(feed.accountId, change);
      if (change.done) done.add(key);
      else done.delete(key);
      const afterCount = eligible(feed, done).length;
      feed.state.refillPending = afterCount < HOME_CARD_DISPLAY_LIMIT &&
        (change.done && afterCount < beforeCount || feed.state.refillPending === true);
      feed.state.refillPendingAt = feed.state.refillPending
        ? feed.state.refillPendingAt ?? Date.now() + HOME_CARD_REFILL_DELAY_MS : undefined;
      return save(feed, old, true);
    });
    if (didChange) { announce(); schedule(); kickArtwork(); }
    return this.doneStatus(change);
  },
  async stop() {
    const draining = lifecycle.stop();
    scanController?.abort();
    for (const job of artworkJobs.values()) job.controller.abort();
    await Promise.all([draining, ...[...artworkJobs.values()].map(job => job.work)]);
    artworkFailures.clear();
    lastOwnerId = undefined;
  },
};
