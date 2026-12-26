// @vitest-environment jsdom

import { configureStore } from "@reduxjs/toolkit";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { Provider } from "react-redux";
import { afterEach, expect, it, vi } from "vitest";
import { CHANNELS } from "@mains/contracts/channels";
import { baseApi } from "@/lib/redux/api/baseApi";
import { useProviderSettings } from "./provider-settings-shared";

const mocks = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@/lib/transport", async (original) => ({
  ...await original<object>(), getTransport: () => ({ kind: "ipc", invoke: mocks.invoke }),
}));
afterEach(cleanup);

it("holds every section of a provider page while one of them saves, so none writes an older config over it", async () => {
  let provider = { id: "codex", displayName: "Codex", isEnabled: true, config: {} as Record<string, unknown> };
  let finish!: () => void;
  mocks.invoke.mockImplementation(async (channel: string, args: [string, { config: Record<string, unknown> }]) => {
    if (channel === CHANNELS.providers.update) {
      await new Promise<void>((resolve) => { finish = resolve; });
      provider = { ...provider, ...args[1] };
    }
    return { success: true, data: provider };
  });
  const store = configureStore({
    reducer: { [baseApi.reducerPath]: baseApi.reducer },
    middleware: (getDefault) => getDefault().concat(baseApi.middleware),
  });
  const wrapper = ({ children }: { children: ReactNode }) => <Provider store={store}>{children}</Provider>;
  const { result } = renderHook(() => ({ page: useProviderSettings("codex"), section: useProviderSettings("codex") }), { wrapper });
  await waitFor(() => expect(result.current.page.provider).toBeDefined());

  let saved!: Promise<boolean>;
  act(() => { saved = result.current.section.updateConfig({ textGeneration: { model: "small" } }); });
  await waitFor(() => expect(result.current.page.updating).toBe(true));
  await expect(result.current.page.updateConfig({ binary: "/codex" })).resolves.toBe(false);
  await act(async () => { finish(); await saved; });

  await waitFor(() => expect(result.current.page.updating).toBe(false));
  act(() => { saved = result.current.page.updateConfig({ binary: "/codex" }); });
  await waitFor(() => expect(result.current.section.updating).toBe(true));
  await act(async () => { finish(); await saved; });
  expect(provider.config).toEqual({ textGeneration: { model: "small" }, binary: "/codex" });
});
