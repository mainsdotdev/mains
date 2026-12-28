import { configureStore } from "@reduxjs/toolkit";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CHANNELS } from "@mains/contracts/channels";
import { baseApi } from "./baseApi";
import { providersApi, type AccountInfo, type Provider } from "./providersApi";

const mocks = vi.hoisted(() => ({ invoke: vi.fn() }));
const skillEvents = vi.hoisted(() => ({ listeners: new Set<(event: { providerId: string }) => void>() }));
vi.mock("@/lib/transport/events", () => ({ appEvents: { providers: {
  onSkillsUpdated: (callback: (event: { providerId: string }) => void) => {
    skillEvents.listeners.add(callback);
    return () => { skillEvents.listeners.delete(callback); };
  },
} } }));
vi.mock("@/lib/transport", () => ({ getTransport: () => ({ invoke: mocks.invoke }) }));

function createStore() {
  return configureStore({
    reducer: { [baseApi.reducerPath]: baseApi.reducer },
    middleware: (getDefault) => getDefault().concat(baseApi.middleware),
  });
}

let store: ReturnType<typeof createStore>;
let provider: Provider;
let account: AccountInfo;
let revision: number;
let cliUpdateSuccess: boolean;
const subscriptions: Array<{ unsubscribe(): void }> = [];
const calls = (channel: string, id = "claude_code") => mocks.invoke.mock.calls.filter(
  ([handler, args]) => handler === channel && args?.[0] === id,
).length;
const commands = (workspacePath: string, id = "claude_code") => ({ id, workspacePath });
const detail = { providerId: "claude_code", pluginName: "demo", marketplacePath: "/market" };

beforeEach(() => {
  store = createStore();
  revision = 1;
  cliUpdateSuccess = true;
  provider = { id: "claude_code", kind: "agent_runtime", displayName: "Claude", isEnabled: true,
    config: { binary: "/claude" }, capabilities: null, defaultModel: null, createdAt: 0, updatedAt: 0 };
  account = { account: null, requiresOpenaiAuth: false };
  mocks.invoke.mockImplementation(async (handler, args) => {
    if (handler === CHANNELS.providers.getById) return { success: true, data: provider };
    if (handler === CHANNELS.providers.getAccountInfo) return { success: true, data: account };
    if (handler === CHANNELS.providers.update) {
      provider = { ...provider, ...args[1] };
      return { success: true, data: provider };
    }
    if (handler === CHANNELS.providers.readPlugin) return { success: true, data: { description: `v${revision}` } };
    if (handler === CHANNELS.providers.updateCli) return { success: true, data: { success: cliUpdateSuccess, output: "" } };
    return { success: true, data: [{ name: `v${revision}` }] };
  });
});

afterEach(() => {
  for (const subscription of subscriptions.splice(0)) subscription.unsubscribe();
  store.dispatch(baseApi.util.resetApiState());
  vi.resetAllMocks();
});

async function watchCommands(path = "/workspace", id = "claude_code") {
  const subscription = store.dispatch(providersApi.endpoints.getProviderCommands.initiate(commands(path, id)));
  subscriptions.push(subscription);
  await subscription.unwrap();
}

describe("Codex usage reads", () => {
  it("polls the count every minute without polling credit details or changing other providers", async () => {
    vi.useFakeTimers();
    const details = { availableCount: 1, credits: [{ id: "earned", status: "available" }] };
    try {
      mocks.invoke.mockImplementation(async (_handler, args) => ({
        success: true, data: { accountId: "A", rateLimitResetCredits: args[1] === "summary"
          ? { availableCount: 1, detailsSkipped: true } : details },
      }));
      const summary = store.dispatch(providersApi.endpoints.getProviderRateLimits.initiate("codex", {
        subscriptionOptions: { pollingInterval: 60_000 },
      }));
      subscriptions.push(summary);
      await summary.unwrap();
      const detailRead = store.dispatch(providersApi.endpoints.getCodexResetCreditDetails.initiate({
        accountId: "A", availableCount: 1,
      }));
      subscriptions.push(detailRead);
      expect(await detailRead.unwrap()).toEqual(details);
      await vi.advanceTimersByTimeAsync(120_050);
      const other = store.dispatch(providersApi.endpoints.getProviderRateLimits.initiate("claude_code"));
      subscriptions.push(other);
      await other.unwrap();
      const requests = mocks.invoke.mock.calls.filter(([method]) => method === CHANNELS.providers.getRateLimits);
      expect(requests.map(([, args]) => args)).toEqual([
        ["codex", "summary"], ["codex"], ["codex", "summary"], ["codex", "summary"], ["claude_code"],
      ]);
      expect(providersApi.endpoints.getCodexResetCreditDetails.select({
        accountId: "A", availableCount: 1,
      })(store.getState()).data).toEqual(details);
    } finally {
      store.dispatch(baseApi.util.resetApiState());
      vi.useRealTimers();
    }
  });

  it.each([{ accountId: "other", availableCount: 1 }, { accountId: "A", availableCount: 2 }])(
    "rejects details that no longer match the account and count %j", async (expected) => {
      mocks.invoke.mockResolvedValueOnce({ success: true, data: {
        accountId: "A", rateLimitResetCredits: { availableCount: 1, credits: [{ id: "stale" }] },
      } });
      const request = store.dispatch(providersApi.endpoints.getCodexResetCreditDetails.initiate(expected));
      subscriptions.push(request);
      expect(await request.unwrap()).toBeNull();
    },
  );
});

describe("provider discovery cache", () => {
  it("refreshes watched skills in every workspace only for the changed provider", async () => {
    for (const args of [commands("/first", "codex"), commands("/second", "codex"), commands("/other")]) {
      const query = store.dispatch(providersApi.endpoints.getProviderSkills.initiate(args));
      subscriptions.push(query);
      await query.unwrap();
    }
    revision = 2;
    for (const callback of skillEvents.listeners) callback({ providerId: "codex" });
    await vi.waitFor(() => {
      for (const path of ["/first", "/second"]) {
        expect(providersApi.endpoints.getProviderSkills.select(commands(path, "codex"))(store.getState()).data?.[0].name).toBe("v2");
      }
    });
    expect(calls(CHANNELS.providers.getSkills, "claude_code")).toBe(1);
    expect(calls(CHANNELS.providers.getSkills, "codex")).toBe(4);
    store.dispatch(baseApi.util.resetApiState());
    await vi.waitFor(() => expect(skillEvents.listeners.size).toBe(0));
  });

  it.each(["install", "uninstall", "enable", "update"])(
    "refreshes authoritative inventory after failed plugin %s without invalidating another provider",
    async (operation) => {
      await watchCommands("/first");
      await watchCommands("/other", "codex");
      const plugin = store.dispatch(providersApi.endpoints.readProviderPlugin.initiate(detail));
      subscriptions.push(plugin);
      await plugin.unwrap();
      revision = 2;
      mocks.invoke.mockResolvedValueOnce({ success: false, error: "Native step failed" });
      const input = { providerId: "claude_code", pluginId: "demo@market" };
      const mutation = operation === "install" ? providersApi.endpoints.installProviderPlugin.initiate(input)
        : operation === "uninstall" ? providersApi.endpoints.uninstallProviderPlugin.initiate(input)
          : operation === "enable" ? providersApi.endpoints.setProviderPluginEnabled.initiate({ ...input, enabled: false })
            : providersApi.endpoints.updateProviderPlugin.initiate(input);
      await expect(store.dispatch(mutation).unwrap()).rejects.toBe("Native step failed");
      await vi.waitFor(() => {
        expect(providersApi.endpoints.getProviderCommands.select(commands("/first"))(store.getState()).data?.[0].name).toBe("v2");
        expect(providersApi.endpoints.readProviderPlugin.select(detail)(store.getState()).data?.description).toBe("v2");
      });
      expect(calls(CHANNELS.providers.getCommands, "codex")).toBe(1);
    },
  );

  it.each(["install", "uninstall", "enable", "update"])(
    "refreshes commands in every workspace and plugin details after plugin %s, scoped to its provider",
    async (operation) => {
      await watchCommands("/first");
      await watchCommands("/second");
      await watchCommands("/other", "codex");
      const skills = store.dispatch(providersApi.endpoints.getProviderSkills.initiate(commands("/other", "codex")));
      const plugin = store.dispatch(providersApi.endpoints.readProviderPlugin.initiate(detail));
      subscriptions.push(skills, plugin);
      await Promise.all([skills.unwrap(), plugin.unwrap()]);
      revision = 2;
      const input = { providerId: "claude_code", pluginId: "demo@market" };
      const mutation = operation === "install" ? providersApi.endpoints.installProviderPlugin.initiate(input)
        : operation === "uninstall" ? providersApi.endpoints.uninstallProviderPlugin.initiate(input)
          : operation === "enable" ? providersApi.endpoints.setProviderPluginEnabled.initiate({ ...input, enabled: false })
            : providersApi.endpoints.updateProviderPlugin.initiate(input);
      await store.dispatch(mutation).unwrap();

      await vi.waitFor(() => {
        expect(providersApi.endpoints.getProviderCommands.select(commands("/first"))(store.getState()).data?.[0].name).toBe("v2");
        expect(providersApi.endpoints.getProviderCommands.select(commands("/second"))(store.getState()).data?.[0].name).toBe("v2");
        expect(providersApi.endpoints.readProviderPlugin.select(detail)(store.getState()).data?.description).toBe("v2");
      });
      expect(calls(CHANNELS.providers.getCommands, "codex")).toBe(1);
      expect(calls(CHANNELS.providers.getSkills, "codex")).toBe(1);
    },
  );

  it.each([
    { binary: "/other-claude" }, { settingSources: ["project"] }, { plugins: [{ path: "/plugin" }] },
  ])("refreshes discovery after catalog settings change to %o, but preserves it for execution preferences", async (config) => {
    const providerQuery = store.dispatch(providersApi.endpoints.getProviderById.initiate(provider.id));
    subscriptions.push(providerQuery);
    await providerQuery.unwrap();
    await watchCommands();
    await store.dispatch(providersApi.endpoints.updateProvider.initiate({
      id: provider.id, payload: { config: { ...provider.config, effortLevel: "high" } },
    })).unwrap();
    expect(calls(CHANNELS.providers.getCommands)).toBe(1);

    revision = 2;
    await store.dispatch(providersApi.endpoints.updateProvider.initiate({
      id: provider.id, payload: { config: { ...provider.config, ...config } },
    })).unwrap();
    await vi.waitFor(() => expect(
      providersApi.endpoints.getProviderCommands.select(commands("/workspace"))(store.getState()).data?.[0].name,
    ).toBe("v2"));
  });

  it("refreshes discovery only after a successful CLI update", async () => {
    await watchCommands();
    cliUpdateSuccess = false;
    await store.dispatch(providersApi.endpoints.updateProviderCli.initiate(provider.id)).unwrap();
    expect(calls(CHANNELS.providers.getCommands)).toBe(1);
    cliUpdateSuccess = true;
    revision = 2;
    await store.dispatch(providersApi.endpoints.updateProviderCli.initiate(provider.id)).unwrap();
    await vi.waitFor(() => expect(
      providersApi.endpoints.getProviderCommands.select(commands("/workspace"))(store.getState()).data?.[0].name,
    ).toBe("v2"));
  });

  it("builds the next settings edit on the saved config before the refetch answers", async () => {
    const read = store.dispatch(providersApi.endpoints.getProviderById.initiate(provider.id));
    subscriptions.push(read);
    await read.unwrap();
    const saved = { binary: "/claude", textGeneration: { model: "haiku" } };
    mocks.invoke.mockImplementation(async (handler, args) => handler === CHANNELS.providers.update
      ? { success: true, data: { ...provider, ...args[1] } } : new Promise(() => undefined));
    await store.dispatch(providersApi.endpoints.updateProvider.initiate({ id: provider.id, payload: { config: saved } })).unwrap();
    expect(providersApi.endpoints.getProviderById.select(provider.id)(store.getState() as never).data?.config).toEqual(saved);
  });

  it("keeps discovery after an unsuccessful account check or settings write", async () => {
    const probe = store.dispatch(providersApi.endpoints.getProviderAccountInfo.initiate(provider.id));
    subscriptions.push(probe);
    await probe.unwrap();
    await watchCommands();
    mocks.invoke.mockResolvedValueOnce({ success: false, error: "offline" });
    await expect(probe.refetch().unwrap()).rejects.toBe("offline");
    mocks.invoke.mockResolvedValueOnce({ success: false, error: "write failed" });
    await expect(store.dispatch(providersApi.endpoints.updateProvider.initiate({
      id: provider.id, payload: { config: { binary: "/other" } },
    })).unwrap()).rejects.toBe("write failed");
    expect(calls(CHANNELS.providers.getCommands)).toBe(1);
  });

  it("refreshes cached discovery when an account or plan changes, without refreshing it on unchanged checks", async () => {
    const probe = store.dispatch(providersApi.endpoints.getProviderAccountInfo.initiate(provider.id));
    subscriptions.push(probe);
    await probe.unwrap();
    await watchCommands();
    await probe.refetch().unwrap();
    expect(calls(CHANNELS.providers.getCommands)).toBe(1);

    for (const nextAccount of [
      { type: "claude" as const, email: "user@example.test", planType: "Pro" },
      { type: "claude" as const, email: "user@example.test", planType: "Max" },
      null,
    ]) {
      revision++;
      account = { ...account, account: nextAccount };
      await probe.refetch().unwrap();
      await vi.waitFor(() => expect(
        providersApi.endpoints.getProviderCommands.select(commands("/workspace"))(store.getState()).data?.[0].name,
      ).toBe(`v${revision}`));
    }
  });
});
