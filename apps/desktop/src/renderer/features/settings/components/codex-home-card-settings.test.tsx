// @vitest-environment jsdom
import { configureStore } from "@reduxjs/toolkit";
import { CHANNELS } from "@mains/contracts/channels";
import type { HomeCardFeedSettings } from "@mains/contracts/mobile-home-cards";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Provider } from "react-redux";
import { expect, it, vi } from "vitest";
import { baseApi } from "@/lib/redux/api/baseApi";
import { resetTransport, setTransport } from "@/lib/transport/registry";
import { CodexHomeCardSettings } from "./codex-home-card-settings";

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
    HTMLElement.prototype.scrollIntoView = vi.fn();
    render(<Provider store={store}><CodexHomeCardSettings providerEnabled /></Provider>);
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
    render(<Provider store={store}><CodexHomeCardSettings providerEnabled /></Provider>);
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
