// @vitest-environment jsdom
import { configureStore } from "@reduxjs/toolkit";
import { CHANNELS } from "@mains/contracts/channels";
import { MANAGED_CLAUDE_HOME_CARDS_CAPABILITY, type HomeCardFeedSettings, type HomeCardProviderId } from "@mains/contracts/mobile-home-cards";
import { PROVIDER_IDS } from "@mains/contracts/provider-ids";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Provider } from "react-redux";
import { beforeEach, expect, it, vi } from "vitest";
import { baseApi } from "@/lib/redux/api/baseApi";
import { resetTransport, setTransport } from "@/lib/transport/registry";
import { HomeCardSettings } from "./home-card-settings";

beforeEach(() => {
  HTMLElement.prototype.scrollIntoView = vi.fn();
});

it("requires a model before enabling and saves the selected plugins, model and language", async () => {
  let settings: HomeCardFeedSettings = { enabled: true, sources: ["linear", "gmail"], language: "en", timeZone: "Europe/Istanbul", model: "automatic" };
  const invoke = vi.fn(async (channel: string, args: unknown[] = []) => {
    if (channel === CHANNELS.providers.getModels) return { success: true as const, data: [
      { id: "gpt-6.2-sol", displayName: "GPT-6.2-Sol", isDefault: true },
    ] };
    if (channel === CHANNELS.backend.listHomeCardSources) return { success: true as const, data: [
      { id: "linear", name: "Linear" }, { id: "gmail", name: "Gmail" },
    ] };
    if (channel === CHANNELS.backend.setHomeCardSettings) settings = args[0] as HomeCardFeedSettings;
    return { success: true as const, data: settings };
  });
  setTransport({ kind: "fixture", invoke, subscribe: () => () => {}, status: () => "connected", onStatusChange: () => () => {} });
  const store = configureStore({ reducer: { api: baseApi.reducer },
    middleware: getDefault => getDefault().concat(baseApi.middleware) });
  try {
    render(<Provider store={store}><HomeCardSettings providerId={PROVIDER_IDS.codex} providerEnabled /></Provider>);
    const prepare = await screen.findByRole<HTMLButtonElement>("switch", { name: "Prepare Home Cards" });
    expect(prepare.disabled).toBe(true);
    expect(prepare.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(await screen.findByRole("button", { name: "Remove Gmail" }));
    const generationModel = screen.getByRole("button", { name: "Home Cards generation model" });
    expect(generationModel.textContent).toContain("Select a model");
    fireEvent.click(generationModel);
    const modelOption = await screen.findByRole("option", { name: "GPT-6.2-Sol" });
    expect(screen.queryByRole("option", { name: "Source previews" })).toBeNull();
    expect(screen.queryByRole("option", { name: /Automatic/u })).toBeNull();
    fireEvent.click(modelOption);
    expect(prepare.disabled).toBe(false);
    expect(prepare.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(prepare);
    expect(screen.getByText("Europe/Istanbul")).toBeTruthy();
    expect(screen.queryByRole("textbox", { name: "Home Cards time zone" })).toBeNull();
    expect(screen.queryByText(/06:00/u)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Home Cards language" }));
    fireEvent.click(await screen.findByRole("option", { name: "Turkish" }));
    expect(invoke.mock.calls.some(([channel]) => channel === CHANNELS.backend.setHomeCardSettings)).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith(CHANNELS.backend.setHomeCardSettings, [
      { enabled: true, sources: ["linear"], timeZone: "Europe/Istanbul", language: "tr", model: "gpt-6.2-sol" },
    ]));
  } finally {
    cleanup();
    store.dispatch(baseApi.util.resetApiState());
    resetTransport();
  }
});

it("lists connected plugins and enforces five saved sources", async () => {
  const sources = ["Linear", "Gmail", "Calendar", "Asana", "GitHub", "Outlook"].map((name, index) => ({
    id: index < 2 ? name.toLowerCase() : `plugin-${String(index).repeat(32)}`, name,
  }));
  const settings: HomeCardFeedSettings = { enabled: true, sources: ["linear", "gmail"], language: "en", timeZone: "UTC", model: "gpt-6.2-sol" };
  const invoke = vi.fn(async (channel: string, args: unknown[] = []) => ({ success: true as const, data:
    channel === CHANNELS.backend.listHomeCardSources ? sources : channel === CHANNELS.providers.getModels ? [] : args[0] ?? settings }));
  setTransport({ kind: "fixture", invoke, subscribe: () => () => {}, status: () => "connected", onStatusChange: () => () => {} });
  const store = configureStore({ reducer: { api: baseApi.reducer }, middleware: getDefault => getDefault().concat(baseApi.middleware) });
  try {
    render(<Provider store={store}><HomeCardSettings providerId={PROVIDER_IDS.codex} providerEnabled /></Provider>);
    const select = await screen.findByRole("button", { name: "Home Cards plugins" });
    fireEvent.click(select);
    expect((await screen.findByRole("listbox")).getAttribute("aria-multiselectable")).toBe("true");
    for (const name of ["Calendar", "Asana", "GitHub"]) fireEvent.click(await screen.findByRole("option", { name }));
    expect((screen.getByRole("option", { name: "Outlook" }) as HTMLButtonElement).disabled).toBe(true);
    expect(select.textContent).toContain("5 of 5 selected");
    expect(screen.getByRole("button", { name: "Remove Gmail" })).toBeTruthy();
    fireEvent.click(screen.getByRole("option", { name: "Gmail" }));
    fireEvent.click(screen.getByRole("option", { name: "Outlook" }));
    expect(screen.getByRole("button", { name: "Remove Outlook" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith(CHANNELS.backend.setHomeCardSettings,
      [{ ...settings, sources: sources.filter(({ id }) => id !== "gmail").map(({ id }) => id) }]));
  } finally {
    cleanup();
    store.dispatch(baseApi.util.resetApiState());
    resetTransport();
  }
});

it("loads and saves Claude Home Cards independently of Codex", async () => {
  const { claude, codex } = PROVIDER_IDS;
  const slack = `plugin-${"a".repeat(32)}` as const;
  const fableModel = "claude-fable-5-2[1m]";
  const settings: Record<HomeCardProviderId, HomeCardFeedSettings> = {
    [claude]: { enabled: false, sources: [], language: "en", timeZone: "UTC", revision: "claude-v1", model: fableModel },
    [codex]: { enabled: true, sources: ["gmail"], language: "en", timeZone: "UTC", model: "gpt-6.2-sol", revision: "codex-v1" },
  };
  const invoke = vi.fn(async (channel: string, args: unknown[] = []) => {
    const provider = args[0] === claude ? claude : codex;
    switch (channel) {
      case CHANNELS.backend.describe:
        return { success: true as const, data: { capabilities: [MANAGED_CLAUDE_HOME_CARDS_CAPABILITY] } };
      case CHANNELS.providers.getModels:
        return { success: true as const, data: provider === claude
          ? [{ id: fableModel, displayName: "Fable", description: "Fable 5.2 · Best for ambitious work" },
            { id: "sonnet", displayName: "Sonnet", description: "Sonnet 5.5 · Best for everyday work" },
            { id: "haiku", displayName: "Haiku" }]
          : [{ id: "gpt-6.2-sol", displayName: "GPT-6.2-Sol" },
            { id: "gpt-5.6-luna", displayName: "GPT-5.6-Luna" },
            { id: "gpt-5.6-terra", displayName: "GPT-5.6-Terra" }] };
      case CHANNELS.backend.listHomeCardSources:
        return { success: true as const, data: provider === claude
          ? [{ id: slack, name: "Slack" }] : [{ id: "gmail", name: "Gmail" }] };
      case CHANNELS.backend.getHomeCardSettings:
        return { success: true as const, data: settings[provider] };
      case CHANNELS.backend.setHomeCardSettings: {
        const target = args[1] === claude ? claude : codex;
        settings[target] = args[0] as HomeCardFeedSettings;
        return { success: true as const, data: settings[target] };
      }
      default:
        throw new Error(`Unexpected channel ${channel}`);
    }
  });
  const listeners = new Map<string, (payload: unknown) => void>();
  setTransport({ kind: "fixture", invoke, status: () => "connected", onStatusChange: () => () => {},
    subscribe: (channel, listener) => {
      listeners.set(channel, listener);
      return () => { listeners.delete(channel); };
    },
  });
  const store = configureStore({ reducer: { api: baseApi.reducer },
    middleware: getDefault => getDefault().concat(baseApi.middleware) });
  try {
    render(<Provider store={store}>
      <section aria-label="Claude"><HomeCardSettings providerId={claude} providerEnabled /></section>
      <section aria-label="Codex"><HomeCardSettings providerId={codex} providerEnabled /></section>
    </Provider>);
    const claudeUI = within(screen.getByRole("region", { name: "Claude" }));
    const codexUI = within(screen.getByRole("region", { name: "Codex" }));
    expect(await codexUI.findByRole("button", { name: "Remove Gmail" })).toBeTruthy();
    fireEvent.click(await claudeUI.findByRole("button", { name: "Home Cards plugins" }));
    fireEvent.click(await screen.findByRole("option", { name: "Slack" }));
    fireEvent.keyDown(screen.getByRole("listbox"), { key: "Escape" });
    const modelSelect = claudeUI.getByRole("button", { name: "Home Cards generation model" });
    await waitFor(() => expect(modelSelect.textContent).toContain("Fable 5.2"));
    fireEvent.click(modelSelect);
    expect(await screen.findByRole("option", { name: "Haiku" })).toBeTruthy();
    expect(screen.queryByRole("option", { name: "Fable 5.2" })).toBeNull();
    fireEvent.click(screen.getByRole("option", { name: "Sonnet 5.5" }));
    expect(modelSelect.textContent).toContain("Sonnet 5.5");
    fireEvent.click(claudeUI.getByRole("switch", { name: "Prepare Home Cards" }));
    fireEvent.click(claudeUI.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith(CHANNELS.backend.setHomeCardSettings, [
      { enabled: true, sources: [slack], language: "en", timeZone: "UTC", revision: "claude-v1", model: "sonnet" }, claude,
    ]));
    expect(invoke).toHaveBeenCalledWith(CHANNELS.backend.listHomeCardSources, [claude]);
    expect(invoke).toHaveBeenCalledWith(CHANNELS.providers.getModels, [claude]);

    settings[claude] = { ...settings[claude], language: "tr", revision: "claude-v2" };
    act(() => listeners.get(CHANNELS.backend.claudeHomeCardsChanged)?.({ settingsRevision: "claude-v2" }));
    await waitFor(() => expect(claudeUI.getByRole("button", { name: "Home Cards language" }).textContent).toContain("Turkish"));
    expect(invoke.mock.calls.filter(([channel, args]) => channel === CHANNELS.backend.getHomeCardSettings && !args?.length)).toHaveLength(1);
    expect(codexUI.getByRole("button", { name: "Remove Gmail" })).toBeTruthy();
    const codexModelSelect = codexUI.getByRole("button", { name: "Home Cards generation model" });
    await waitFor(() => expect(codexModelSelect.textContent).toContain("GPT-6.2-Sol"));
    fireEvent.click(codexModelSelect);
    expect(await screen.findByRole("option", { name: "GPT-5.6-Luna" })).toBeTruthy();
    expect(screen.getByRole("option", { name: "GPT-5.6-Terra" })).toBeTruthy();
    expect(screen.queryByRole("option", { name: "GPT-6.2-Sol" })).toBeNull();
  } finally {
    cleanup();
    store.dispatch(baseApi.util.resetApiState());
    resetTransport();
  }
});

it("keeps Claude controls unavailable on a backend with only legacy Codex settings", async () => {
  const invoke = vi.fn(async () => ({ success: true as const, data: { capabilities: ["backend"] } }));
  setTransport({ kind: "fixture", invoke, subscribe: () => () => {}, status: () => "connected", onStatusChange: () => () => {} });
  const store = configureStore({ reducer: { api: baseApi.reducer },
    middleware: getDefault => getDefault().concat(baseApi.middleware) });
  try {
    render(<Provider store={store}><HomeCardSettings providerId={PROVIDER_IDS.claude} providerEnabled /></Provider>);
    expect(await screen.findByText("Home Cards settings are unavailable on this backend.")).toBeTruthy();
    expect(screen.queryByRole("form", { name: "Home Cards settings" })).toBeNull();
    expect(invoke.mock.calls).toEqual([[CHANNELS.backend.describe, []]]);
  } finally {
    cleanup();
    store.dispatch(baseApi.util.resetApiState());
    resetTransport();
  }
});
