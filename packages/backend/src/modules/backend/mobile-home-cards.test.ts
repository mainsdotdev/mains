import { createHash } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { HomeCardFeedSettings, HomeCardSource, MobileHomeCards } from "@mains/contracts/mobile-home-cards";
import { encodeWireValue } from "@mains/contracts/ws-protocol";
import { PROVIDER_IDS } from "@mains/contracts/provider-ids";
import type { HomeCardCompletionCheck } from "../../../shared/adapter.types";
import { createTestDb } from "../../../test/setup-db";
import type { DatabaseInstance } from "../../db/types";
import { homeCardWindow } from "./home-card-schedule";
import { createHomeCardStore } from "./home-card-store";
import { claudeHomeCards, mobileHomeCards } from "./mobile-home-cards";

const homeCardStore = createHomeCardStore(PROVIDER_IDS.codex);
const fableModel = "claude-fable-5-2[1m]";

let db: DatabaseInstance;
let closeDb: () => void;

const fixture = vi.hoisted(() => ({
  read: vi.fn<(_current: () => boolean, sources: HomeCardSource[], mode?: "refill", signal?: AbortSignal,
    isCompleted?: HomeCardCompletionCheck) => Promise<MobileHomeCards>>(),
  generate: vi.fn(),
  image: vi.fn<(subject: string, model: string, signal: AbortSignal) => Promise<Buffer>>(),
  emit: vi.fn(),
}));

vi.mock("../../db/client", () => ({ getDb: () => db }));
vi.mock("../providers/adapters", () => ({ createWorkAdapter: () => ({
  readMobileHomeCards: fixture.read, generateText: fixture.generate, generateHomeCardImage: fixture.image,
  listModels: async () => [{ id: "test-model", isDefault: true }, { id: fableModel }],
}) }));
vi.mock("../providers/adapters/codex/codex-home-card-image", () => ({ homeCardArtworkStyleDigest: async () => "fixture-style" }));
vi.mock("../providers/providers.repo", () => ({ providersRepo: { findById: async () => ({ isEnabled: true }) } }));
vi.mock("../../ipc-kit", () => ({ emit: fixture.emit }));
vi.mock("../../runtime/backend-runtime", () => ({ getBackendRuntime: () => ({
  imagePreview: { resize: async (bytes: Buffer) => ({ bytes, mime: "image/png", width: 120, height: 120 }) },
}) }));

const settings: HomeCardFeedSettings = { enabled: true, sources: ["linear", "gmail"], model: "test-model", language: "tr", timeZone: "Europe/Istanbul" };

function source(kind: HomeCardSource, ids: string[]) {
  return { updatedAt: new Date().toISOString(), available: true, cards: ids.map(id => ({
    id, title: `Card ${id}`, summary: "Prepare the next step",
    url: kind === "linear" ? `https://linear.app/team/issue/${id}` : `https://mail.google.com/mail/u/0/#inbox/${id}`,
  })) };
}

function list(kind: HomeCardSource) {
  const feed = mobileHomeCards.read();
  return feed.snapshot?.[kind]?.cards ?? feed.pluginSources?.[kind]?.cards ?? [];
}

beforeEach(() => {
  const test = createTestDb();
  db = test.db; closeDb = test.cleanup;
  test.sqlite.exec("INSERT INTO accounts(id) VALUES ('default'); INSERT INTO app_settings(id, account_id) VALUES ('default', 'default');");
  vi.stubEnv("TZ", "Europe/Istanbul");
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-11-29T05:00:00Z"));
  fixture.read.mockImplementation(async (_current, sources) =>
    Object.fromEntries(sources.map(kind => [kind, source(kind, ["first"])])));
  fixture.generate.mockRejectedValue(new Error("Model output unavailable"));
  fixture.image.mockResolvedValue(Buffer.from("image"));
});

afterEach(async () => {
  await Promise.all([mobileHomeCards.stop(), claudeHomeCards.stop()]);
  closeDb();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});

it("keeps Claude settings, cards and Done state separate and prepares no Claude artwork", async () => {
  mobileHomeCards.start();
  claudeHomeCards.start();
  const initial = claudeHomeCards.getSettingsSnapshot()!;
  const codex = mobileHomeCards.getSettingsSnapshot()!;
  expect(initial).toMatchObject({ enabled: false, sources: [] });
  expect(() => claudeHomeCards.setSettings({ ...settings, revision: codex.revision }, true)).toThrow("Reload");
  fixture.generate.mockResolvedValue(JSON.stringify({ cards: [
    { key: 0, title: "Review the release", summary: "Check the next step.", action: "Review", artworkSubject: "a folder" },
  ] }));
  claudeHomeCards.setSettings({ ...settings, sources: ["linear"], revision: initial.revision }, true);
  await vi.waitFor(() => expect(claudeHomeCards.read().snapshot?.linear?.cards).toHaveLength(1));
  expect(fixture.image).not.toHaveBeenCalled();
  expect(fixture.generate.mock.calls[0][1].system).not.toContain("artworkSubject");
  expect(mobileHomeCards.getSettings()?.enabled).toBe(false);
  expect(fixture.emit.mock.calls.every(([channel]) => channel === "backend:claudeHomeCardsChanged")).toBe(true);

  mobileHomeCards.setSettings(settings);
  await vi.waitFor(() => expect(list("linear")).toHaveLength(1));
  const card = claudeHomeCards.read().snapshot!.linear!.cards[0];
  const change = { source: "linear" as const, id: card.id, contentVersion: card.contentVersion!, done: true };
  expect(claudeHomeCards.setDone(change).done).toBe(true);
  expect(claudeHomeCards.read().snapshot?.linear?.cards).toHaveLength(0);
  expect(mobileHomeCards.doneStatus(change).done).toBe(false);
  expect(list("linear")).toHaveLength(1);

  await vi.advanceTimersByTimeAsync(5_000);
  expect(fixture.read).toHaveBeenLastCalledWith(expect.any(Function), ["linear"], "refill", expect.any(AbortSignal), expect.any(Function));
  const isCompleted = fixture.read.mock.lastCall?.[4];
  expect(isCompleted?.("linear", card.id)).toBe(true);
  expect(isCompleted?.("gmail", card.id)).toBe(false);
});

it("detects the host time zone and checks the current window after it changes", async () => {
  expect(mobileHomeCards.getSettings()?.timeZone).toBe("Europe/Istanbul");
  expect(mobileHomeCards.setSettings({ ...settings, timeZone: "UTC" }).timeZone).toBe("Europe/Istanbul");
  mobileHomeCards.start();
  await vi.waitFor(() => expect(list("linear")).toHaveLength(1));
  expect(fixture.read).toHaveBeenCalledTimes(1);

  vi.stubEnv("TZ", "Europe/Paris");
  expect(mobileHomeCards.getSettings()?.timeZone).toBe("Europe/Paris");
  mobileHomeCards.resume();
  await vi.waitFor(() => expect(fixture.read).toHaveBeenCalledTimes(2));
  await mobileHomeCards.stop();
  mobileHomeCards.start();
  await vi.advanceTimersByTimeAsync(1_000);
  expect(fixture.read).toHaveBeenCalledTimes(2);
});

it("checks only the current window, keeps the deck through restart, and reads by revision without starting a scan", async () => {
  mobileHomeCards.start();
  expect(encodeWireValue(mobileHomeCards.read())).not.toContain('"$undefined"');
  expect(fixture.read).not.toHaveBeenCalled();
  expect(fixture.generate).not.toHaveBeenCalled();
  mobileHomeCards.setSettings(settings);
  await vi.waitFor(() => expect(list("linear")).toHaveLength(1));
  const cached = mobileHomeCards.read();
  expect(mobileHomeCards.read(cached.revision)).toEqual({ revision: cached.revision });
  expect(fixture.read).toHaveBeenCalledTimes(1);

  await mobileHomeCards.stop();
  mobileHomeCards.start();
  await vi.advanceTimersByTimeAsync(1000);
  expect(mobileHomeCards.read().snapshot).toMatchObject(cached.snapshot!);
  expect(fixture.read).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(5 * 60 * 60_000);
  expect(fixture.read).toHaveBeenCalledTimes(2);
  // A stopped computer misses morning and afternoon the next day.
  await mobileHomeCards.stop();
  vi.setSystemTime(new Date("2026-11-30T18:00:00Z"));
  mobileHomeCards.start();
  await vi.waitFor(() => expect(fixture.read).toHaveBeenCalledTimes(3));
  mobileHomeCards.resume();
  expect(fixture.read).toHaveBeenCalledTimes(3);
  await vi.waitFor(() => expect(fixture.generate).toHaveBeenCalledTimes(3));
});

it.each(["slack", "gmail"] as const)("excludes expired %s cards when a scan falls back to saved source data", async (plugin) => {
  const id = "plugin-0123456789abcdef0123456789abcdef";
  const now = Math.floor(Date.now() / 1000);
  const expired = now - (plugin === "slack" ? 86_401 : 172_801);
  const cards = [expired, now - 3600].map((sentAt, index) => {
    const id = index === 0 ? "expired" : "recent";
    return { id, title: "Message", summary: "Check the handoff", ...(plugin === "slack"
      ? { url: `https://team.slack.com/archives/D1/p${sentAt}000000` }
      : { url: `https://mail.google.com/mail/u/0/#inbox/${id}`, receivedAt: sentAt * 1000 }) };
  });
  homeCardStore.save("default", { ...settings, sources: [id] }, { revision: "saved", slot: "2026-11-28@19",
    raw: { [id]: { plugin, available: true, updatedAt: new Date().toISOString(), cards } } });
  fixture.read.mockResolvedValue({});
  mobileHomeCards.start();
  await vi.waitFor(() => expect(list(id).map(card => card.id)).toEqual(["recent"]));
  expect(fixture.read).toHaveBeenCalledTimes(1);
});

it("shares the enabled setting and rejects writes based on older settings", () => {
  const initial = mobileHomeCards.getSettingsSnapshot()!;
  expect(() => mobileHomeCards.setSettings(settings, true)).toThrow("Reload them before saving");
  const enabled = mobileHomeCards.setSettings({ ...settings, revision: initial.revision }, true);
  expect(mobileHomeCards.read()).toMatchObject({ enabled: true });
  expect(fixture.emit).toHaveBeenLastCalledWith(expect.any(String), { settingsRevision: enabled.revision });
  expect(() => mobileHomeCards.setSettings({ ...initial, language: "en" }, true)).toThrow("Reload them before saving");
  const disabled = mobileHomeCards.setSettings({ ...enabled, enabled: false }, true);
  expect(mobileHomeCards.getSettingsSnapshot()).toEqual(disabled);
  expect(mobileHomeCards.read()).toMatchObject({ enabled: false });
});

it("saves and uses the Claude model ID with its long-context suffix", async () => {
  claudeHomeCards.start();
  const revision = claudeHomeCards.getSettingsSnapshot()!.revision;
  const preferences = { ...settings, sources: ["linear"], revision, model: fableModel };
  expect(() => claudeHomeCards.setSettings({ ...preferences, model: "claude-fable-5-2[extra]" }, true)).toThrow("Invalid Home Cards settings");
  expect(claudeHomeCards.setSettings(preferences, true)).toMatchObject({ enabled: true, model: fableModel });
  expect(claudeHomeCards.getSettingsSnapshot()).toMatchObject({ enabled: true, model: fableModel });
  await vi.waitFor(() => expect(fixture.generate).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ model: fableModel })));
});

it.each([undefined, "previews", "automatic"])("requires a model and clears the cached feed for a legacy selection of %s", async (model) => {
  const legacy: HomeCardFeedSettings = { ...settings, sources: ["linear"], model };
  expect(() => mobileHomeCards.setSettings(legacy)).toThrow("Choose a generation model to enable Home Cards");
  homeCardStore.save("default", legacy, { revision: "legacy", slot: "2026-11-29@06",
    raw: { linear: source("linear", ["existing"]) } });
  expect(mobileHomeCards.getSettings()).toMatchObject({ enabled: false });
  expect(mobileHomeCards.getSettings()).not.toHaveProperty("model");
  mobileHomeCards.start();
  const cleared = mobileHomeCards.read("legacy");
  expect(cleared.revision).not.toBe("legacy");
  expect(cleared.snapshot?.linear?.cards).toEqual([]);
  expect(mobileHomeCards.read(cleared.revision)).toEqual({ revision: cleared.revision });
  await vi.advanceTimersByTimeAsync(1_000);
  expect(fixture.read).not.toHaveBeenCalled();
  expect(fixture.generate).not.toHaveBeenCalled();

  mobileHomeCards.setSettings({ ...legacy, enabled: false, model: settings.model });
  await vi.advanceTimersByTimeAsync(1_000);
  expect(fixture.read).not.toHaveBeenCalled();
  expect(mobileHomeCards.setSettings({ ...legacy, model: settings.model }).enabled).toBe(true);
  await vi.waitFor(() => expect(fixture.generate).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ model: "test-model" })));
});

it("records why Codex used previews without saving provider output and keeps the failure after recovery", async () => {
  const privateOutput = "Private source preview from provider stderr";
  fixture.generate.mockRejectedValueOnce(Object.assign(new Error(privateOutput), { cause: 1 }));
  mobileHomeCards.start();
  mobileHomeCards.setSettings({ ...settings, sources: ["linear"] });
  const stored = () => homeCardStore.load("default")!.state;

  await vi.waitFor(() => expect(stored().lastPreparation).toMatchObject({ stage: "text_generation", visibleWithoutArtworkSubject: 1 }));
  const failure = stored().lastPreparationFailure;
  expect(failure).toMatchObject({ stage: "text_generation", reason: "process_exit", exitCode: 1,
    startedAt: expect.any(Number), elapsedMs: expect.any(Number), model: "test-model", candidateCount: 1 });
  expect(JSON.stringify(stored())).not.toContain(privateOutput);
  expect(fixture.image).not.toHaveBeenCalled();

  fixture.generate.mockResolvedValue(JSON.stringify({ cards: [
    { key: 0, title: "Review the release", summary: "Check the next step.", action: "Review", artworkSubject: "a folder" },
  ] }));
  mobileHomeCards.setSettings({ ...settings, sources: ["linear"], enabled: false });
  mobileHomeCards.setSettings({ ...settings, sources: ["linear"] });

  await vi.waitFor(() => expect(stored().lastPreparation).toMatchObject({ stage: "complete", visibleWithoutArtworkSubject: 0 }));
  expect(stored().lastPreparationFailure).toEqual(failure);
  await vi.waitFor(() => expect(fixture.image).toHaveBeenCalledTimes(1));
});

it("shows the three highest ranked cards from one plugin and publishes each image as it completes", async () => {
  const pluginIcon = { mime: "image/png" as const, data: Buffer.from("logo").toString("base64"), width: 32, height: 32 };
  fixture.read.mockResolvedValue({ linear: source("linear", ["L1", "L2", "L3"]),
    gmail: { ...source("gmail", ["G1", "G2", "G3"]), pluginIcon } });
  fixture.generate.mockResolvedValue(JSON.stringify({ cards: [3, 4, 5, 0, 1, 2].map(key => ({
    key, title: `Ranked ${key}`, summary: "Review the next step.", action: "Review", artworkSubject: `Artwork ${key}`,
  })) }));
  const finish = new Map<string, () => void>();
  fixture.image.mockImplementation((subject, _model, signal) => new Promise((resolve, reject) => {
    finish.set(subject, () => resolve(Buffer.from(subject)));
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  }));
  mobileHomeCards.start();
  mobileHomeCards.setSettings(settings);
  await vi.waitFor(() => expect(finish.size).toBe(3));
  expect([...finish.keys()]).toEqual(["Artwork 3", "Artwork 4", "Artwork 5"]);
  expect(list("gmail").map(card => card.id)).toEqual(["G1", "G2", "G3"]);
  expect(list("linear")).toEqual([]);
  const textFeed = mobileHomeCards.read();
  expect(textFeed.sourceLimit).toBe(3);
  expect(textFeed.snapshot?.gmail?.pluginIcon).toEqual(pluginIcon);
  expect(encodeWireValue(textFeed)).not.toContain('"$undefined"');
  expect(list("gmail")[0].presentation).toMatchObject({ title: "Ranked 3", artworkSubject: "Artwork 3" });
  expect(list("gmail")[0].presentation).not.toHaveProperty("image");

  finish.get("Artwork 3")!();
  await vi.waitFor(() => expect(list("gmail")[0].presentation?.image).toBeDefined());
  const partialFeed = mobileHomeCards.read(textFeed.revision);
  expect(partialFeed.revision).not.toBe(textFeed.revision);
  expect(encodeWireValue(partialFeed)).not.toContain('"$undefined"');
  expect(partialFeed.snapshot?.gmail?.cards[0].presentation?.image).toBeDefined();
  expect(partialFeed.snapshot?.gmail?.pluginIcon).toEqual(pluginIcon);
  expect(partialFeed.snapshot?.gmail?.cards[1].presentation).not.toHaveProperty("image");
  finish.get("Artwork 4")!();
  await vi.waitFor(() => expect(list("gmail")[1].presentation?.image).toBeDefined());
  expect(mobileHomeCards.read().revision).not.toBe(partialFeed.revision);
  expect(list("gmail")[2].presentation).not.toHaveProperty("image");
  finish.get("Artwork 5")!();
  await vi.waitFor(() => expect(list("gmail").every(card => card.presentation?.image)).toBe(true));
  expect(mobileHomeCards.read().snapshot?.gmail).not.toHaveProperty("pluginIcon");

  await mobileHomeCards.stop();
  mobileHomeCards.start();
  await vi.advanceTimersByTimeAsync(5 * 60 * 60_000);
  expect(fixture.read).toHaveBeenCalledTimes(2);
  expect(fixture.generate).toHaveBeenCalledTimes(1);
  expect(fixture.image).toHaveBeenCalledTimes(3);
  expect(list("gmail")[0].presentation?.image).toBeDefined();
});

it.each([[1, 6], [2, 6], [3, 4], [4, 3], [5, 3]])(
  "%i selected plugins allow up to %i prepared cards per plugin",
  async (sourceCount, limit) => {
    const plugins = ["a", "b", "c"].map((id): HomeCardSource => `plugin-${id.repeat(32)}`);
    const sources = [...settings.sources, ...plugins].slice(0, sourceCount);
    const raw = Object.fromEntries(sources.map(kind => [kind,
      source(kind, Array.from({ length: 7 }, (_, index) => `${kind}-${index}`)),
    ]));
    fixture.read.mockResolvedValue(raw);
    fixture.generate.mockImplementation(async (prompt: string) => {
      const { items } = JSON.parse(prompt) as { items: { key: number }[] };
      return JSON.stringify({ cards: items.map(({ key }) => ({
        key, title: `Ranked ${key}`, summary: "Review the next step.", action: "Review",
      })) });
    });

    mobileHomeCards.start();
    mobileHomeCards.setSettings({ ...settings, sources });
    await vi.waitFor(() => expect(homeCardStore.load("default")?.state.ranked).toBeDefined());
    const ranked = homeCardStore.load("default")!.state.ranked!;
    expect(sources.map(kind => ranked[kind]?.cards.length)).toEqual(sources.map(() => limit));
    expect(fixture.generate).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
      system: expect.stringContaining(`Select exactly ${limit} distinct items from each source that has that many candidates.`),
    }));
    if (limit > 3) {
      const first = list("linear")[0];
      mobileHomeCards.setDone({ source: "linear", id: first.id, contentVersion: first.contentVersion!, done: true });
      expect(list("linear").map(card => card.id)).toEqual(["linear-1", "linear-2", "linear-3"]);
    }
  },
);

it("fills an omitted plugin's quota from its previews without displacing the three highest ranked cards", async () => {
  const calendar: HomeCardSource = `plugin-${"a".repeat(32)}`;
  const github: HomeCardSource = `plugin-${"b".repeat(32)}`;
  const linear = source("linear", ["L1", "L2", "L3", "L4"]);
  for (const card of linear.cards) card.summary = "Todo";
  fixture.read.mockResolvedValue({ linear, gmail: source("gmail", ["G1", "G2", "G3"]),
    [calendar]: source(calendar, []), [github]: source(github, []) });
  fixture.generate.mockResolvedValue(JSON.stringify({ cards: [4, 5, 6].map(key => ({
    key, title: `Ranked ${key}`, summary: "Review the failure.", action: "Review",
  })) }));

  mobileHomeCards.start();
  mobileHomeCards.setSettings({ ...settings, sources: [...settings.sources, calendar, github] });
  await vi.waitFor(() => expect(list("gmail").map(card => card.id)).toEqual(["G1", "G2", "G3"]));
  expect(list("linear")).toEqual([]);
  const reserved = homeCardStore.load("default")?.state.ranked?.linear?.cards;
  expect(reserved?.map(card => card.id)).toEqual(["L1", "L2", "L3"]);
  expect(reserved?.[0].presentation).toEqual({ title: "Card L1", summary: "Todo", action: "İncele", priority: 3 });

  const first = list("gmail")[0];
  mobileHomeCards.setDone({ source: "gmail", id: first.id, contentVersion: first.contentVersion!, done: true });
  expect(list("gmail").map(card => card.id)).toEqual(["G2", "G3"]);
  expect(list("linear").map(card => card.id)).toEqual(["L1"]);
  await vi.advanceTimersByTimeAsync(6_000);
  expect(fixture.read).toHaveBeenCalledTimes(1);
});

it("publishes the new order for a saved deck and ranks unchanged candidates again on the next scan", async () => {
  const raw = { linear: source("linear", ["L1", "L2", "L3", "L4"]), gmail: source("gmail", ["G1"]) };
  const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
  const inputVersions = Object.entries(raw).flatMap(([kind, snapshot]) => snapshot.cards.map(card =>
    JSON.stringify([kind, card.id, card.url, hash([card.title, card.summary])]))).sort();
  const decorate = (card: (typeof raw.linear.cards)[number], priority: number) => ({
    ...card, presentation: { title: `Ranked ${priority}`, summary: "Review the next step.", action: "Review", priority },
  });
  homeCardStore.save("default", settings, {
    revision: "old-policy", slot: "2026-11-29@06", raw, fingerprint: hash(inputVersions),
    ranked: { linear: { ...raw.linear, cards: raw.linear.cards.slice(0, 3).map(decorate) },
      gmail: { ...raw.gmail, cards: [decorate(raw.gmail.cards[0], 3)] } },
  });
  fixture.read.mockResolvedValue(raw);
  fixture.generate.mockResolvedValue(JSON.stringify({ cards: [0, 1, 2, 3, 4].map(key => ({
    key, title: `Updated ${key}`, summary: "Review the next step.", action: "Review",
  })) }));

  mobileHomeCards.start();
  const updated = mobileHomeCards.read("old-policy");
  expect(updated.revision).not.toBe("old-policy");
  expect(updated.revision).toBe(mobileHomeCards.revision());
  expect(updated).toMatchObject({ sourceLimit: 3, snapshot: { gmail: { cards: [] } } });
  expect(updated.snapshot?.linear?.cards.map(card => card.id)).toEqual(["L1", "L2", "L3"]);
  expect(mobileHomeCards.read(updated.revision)).toEqual({ revision: updated.revision });
  expect(fixture.read).not.toHaveBeenCalled();

  await vi.advanceTimersByTimeAsync(4 * 60 * 60_000);
  await vi.waitFor(() => expect(homeCardStore.load("default")?.state.ranked?.linear?.cards).toHaveLength(4));
  expect(fixture.generate).toHaveBeenCalledTimes(1);
});

it("reads only newly selected plugins during the existing window and admits at most five sources", async () => {
  const calendar: HomeCardSource = `plugin-${"a".repeat(32)}`;
  const plugins = ["a", "b", "c", "d"].map((id): HomeCardSource => `plugin-${id.repeat(32)}`);
  fixture.read.mockResolvedValueOnce({ linear: source("linear", ["L1", "L2"]), gmail: source("gmail", []) });
  fixture.read.mockResolvedValueOnce({ [calendar]: source(calendar, ["E1"]) });
  mobileHomeCards.start();
  mobileHomeCards.setSettings(settings);
  await vi.waitFor(() => expect(list("linear")).toHaveLength(2));
  expect(() => mobileHomeCards.setSettings({ ...settings, sources: [...settings.sources, ...plugins] })).toThrow("Invalid Home Cards settings");
  mobileHomeCards.setSettings({ ...settings, sources: [...settings.sources, calendar] });
  await vi.waitFor(() => expect(list(calendar)).toHaveLength(1));
  expect(fixture.read).toHaveBeenLastCalledWith(expect.any(Function), [calendar], undefined, expect.any(AbortSignal), expect.any(Function));
  expect([list("linear").length, list("gmail").length, list(calendar).length]).toEqual([2, 0, 1]);
  const card = list(calendar)[0];
  expect(mobileHomeCards.setDone({ source: calendar, id: card.id, contentVersion: card.contentVersion!, done: true })).toEqual({ done: true });
  expect(list(calendar)).toEqual([]);
  expect(fixture.read).toHaveBeenCalledTimes(2);
});

it("retries a missing source once after restart while preserving confirmed empty results", async () => {
  const missing: HomeCardSource = `plugin-${"a".repeat(32)}`;
  fixture.read.mockResolvedValueOnce({ linear: source("linear", ["L1"]), gmail: source("gmail", []) }).mockResolvedValueOnce({});
  mobileHomeCards.start();
  mobileHomeCards.setSettings({ ...settings, sources: [...settings.sources, missing] });
  await vi.waitFor(() => expect(list("linear")).toHaveLength(1));
  await mobileHomeCards.stop();
  mobileHomeCards.start();
  await vi.waitFor(() => expect(fixture.read).toHaveBeenCalledTimes(2));
  expect(fixture.read).toHaveBeenLastCalledWith(expect.any(Function), [missing], undefined, expect.any(AbortSignal), expect.any(Function));
  await mobileHomeCards.stop();
  mobileHomeCards.start();
  await vi.advanceTimersByTimeAsync(1000);
  expect(fixture.read).toHaveBeenCalledTimes(2);
});

it("uses saved candidates first and refills at two cards once per window, excluding completed items across versions", async () => {
  fixture.read.mockResolvedValueOnce({ linear: source("linear", ["L1", "L2", "L3", "L4"]) });
  const updated = source("linear", ["L1", "L2", "L5"]);
  updated.cards[0].title = "A newer version of the same issue";
  fixture.read.mockResolvedValueOnce({ linear: updated });
  fixture.read.mockResolvedValue({ linear: source("linear", ["L1", "L2", "L6", "L7", "L8"]) });
  mobileHomeCards.start();
  mobileHomeCards.setSettings({ ...settings, sources: ["linear"] });
  await vi.waitFor(() => expect(list("linear")).toHaveLength(3));
  const complete = (card: { id: string; contentVersion?: string }, done: boolean) =>
    mobileHomeCards.setDone({ source: "linear", id: card.id, contentVersion: card.contentVersion, done });
  const first = list("linear")[0];
  expect(complete(first, true)).toEqual({ done: true });
  expect(list("linear").map(card => card.id)).toEqual(["L2", "L3", "L4"]);
  await vi.advanceTimersByTimeAsync(6000);
  expect(fixture.read).toHaveBeenCalledTimes(1);

  const second = list("linear")[0];
  complete(second, true);
  expect(list("linear").map(card => card.id)).toEqual(["L3", "L4"]);
  expect(complete(second, false)).toEqual({ done: false });
  expect(list("linear").map(card => card.id)).toEqual(["L2", "L3", "L4"]);
  await vi.advanceTimersByTimeAsync(6000);
  expect(fixture.read).toHaveBeenCalledTimes(1);

  complete(second, true);
  await vi.advanceTimersByTimeAsync(6000);
  expect(fixture.read).toHaveBeenCalledTimes(2);
  expect(fixture.read).toHaveBeenLastCalledWith(expect.any(Function), ["linear"], "refill", expect.any(AbortSignal), expect.any(Function));
  expect(list("linear").map(card => card.id)).toEqual(["L3", "L4", "L5"]);

  complete(list("linear")[0], true);
  await vi.advanceTimersByTimeAsync(6000);
  expect(fixture.read).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(4 * 60 * 60_000);
  expect(fixture.read).toHaveBeenCalledTimes(3);
  expect(list("linear").map(card => card.id)).toEqual(["L6", "L7", "L8"]);
  complete(list("linear")[0], true);
  await vi.advanceTimersByTimeAsync(6000);
  expect(fixture.read).toHaveBeenCalledTimes(4);
  expect(fixture.read).toHaveBeenLastCalledWith(expect.any(Function), ["linear"], "refill", expect.any(AbortSignal), expect.any(Function));
  expect(list("linear").map(card => card.id)).toEqual(["L7", "L8"]);
});

it.each([false, true])("keeps surviving artwork during a Done refill (previous artwork failure: %s)", async (failed) => {
  fixture.read.mockResolvedValueOnce({ linear: source("linear", ["L1"]), gmail: source("gmail", ["G1", "G2"]) });
  const refreshed = source("gmail", ["G1", "G2", "G3"]);
  refreshed.cards[0].summary = "The same thread has an update.";
  fixture.read.mockResolvedValueOnce({ linear: source("linear", ["L1"]), gmail: refreshed });
  fixture.generate.mockResolvedValueOnce(JSON.stringify({ cards: [0, 1, 2].map(key => ({
    key, title: `Initial ${key}`, summary: "Review the next step.", action: "Review", artworkSubject: `Original ${key}`,
  })) }));
  fixture.generate.mockResolvedValueOnce(JSON.stringify({ cards: [2, 1, 0].map(key => ({
    key, title: `Updated ${key}`, summary: "Review what's changed.", action: "Review", artworkSubject: `New ${key}`,
  })) }));
  let finishNewImage: (() => void) | undefined;
  fixture.image.mockImplementation(async (subject, _model, signal) => {
    if (failed && subject === "Original 2") throw new Error("Image unavailable");
    if (subject !== "New 2") return Buffer.from(subject);
    return new Promise((resolve, reject) => {
      finishNewImage = () => resolve(Buffer.from(subject));
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
  });

  mobileHomeCards.start();
  mobileHomeCards.setSettings(settings);
  await vi.waitFor(() => {
    expect(fixture.image).toHaveBeenCalledTimes(3);
    expect(list("gmail")[0].presentation?.image).toBeDefined();
    expect(Boolean(list("gmail")[1].presentation?.image)).toBe(!failed);
  });
  const previousImages = new Map(list("gmail").map(card => [card.id, card.presentation?.image]));
  const completedCard = list("linear")[0];
  mobileHomeCards.setDone({ source: "linear", id: completedCard.id, contentVersion: completedCard.contentVersion!, done: true });
  await vi.advanceTimersByTimeAsync(6_000);
  await vi.waitFor(() => expect(finishNewImage).toBeDefined());

  const [newCard, second, first] = list("gmail");
  expect([newCard.id, second.id, first.id]).toEqual(["G3", "G2", "G1"]);
  expect([second.presentation?.title, first.presentation?.title]).toEqual(["Updated 1", "Updated 0"]);
  expect(first.summary).toBe("The same thread has an update.");
  expect(first.presentation?.image).toEqual(previousImages.get("G1"));
  expect(second.presentation?.image).toEqual(previousImages.get("G2"));
  expect(newCard.presentation?.image).toBeUndefined();
  expect(fixture.image.mock.calls.map(([subject]) => subject)).toEqual(["Original 0", "Original 1", "Original 2", "New 2"]);

  finishNewImage!();
  await vi.waitFor(() => expect(list("gmail")[0].presentation?.image).toBeDefined());
  expect(fixture.image).toHaveBeenCalledTimes(4);
});

it("uses one overnight window through a repeated daylight-saving hour", () => {
  const first = homeCardWindow("America/New_York", new Date("2026-11-01T05:30:00Z"));
  const repeated = homeCardWindow("America/New_York", new Date("2026-11-01T06:30:00Z"));
  expect(first).toEqual(repeated);
  expect(first.slot).toBe("2026-10-31@22");
  expect(new Date(first.nextAt).toISOString()).toBe("2026-11-01T11:00:00.000Z");
});

it("uses the four greeting boundaries in the configured time zone", () => {
  const windows = ["03:00", "09:00", "15:00", "19:00"].map(time =>
    homeCardWindow("Europe/Istanbul", new Date(`2026-11-29T${time}:00Z`)));
  expect(windows.map(window => window.slot)).toEqual(["2026-11-29@06", "2026-11-29@12", "2026-11-29@18", "2026-11-29@22"]);
  expect(windows.map(window => new Date(window.nextAt).toISOString())).toEqual([
    "2026-11-29T09:00:00.000Z", "2026-11-29T15:00:00.000Z", "2026-11-29T19:00:00.000Z", "2026-11-30T03:00:00.000Z",
  ]);
});
