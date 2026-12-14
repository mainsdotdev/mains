import { configureStore } from "@reduxjs/toolkit";
import { afterEach, expect, it, vi } from "vitest";
import { CHANNELS } from "@mains/contracts/channels";
import type { AppDispatch } from "..";
import { activateSpace, appSettingsApi } from "./appSettingsApi";
import { baseApi } from "./baseApi";

const transport = vi.hoisted(() => ({ invoke: vi.fn() }));
const mocks = vi.hoisted(() => ({ error: vi.fn(), other: { invoke: vi.fn() }, switched: false }));
vi.mock("@/lib/transport", () => ({ getTransport: () => mocks.switched ? mocks.other : transport }));
vi.mock("@/components/ui", () => ({ toast: { error: mocks.error } }));

async function setup() {
  const store = configureStore({
    reducer: { [baseApi.reducerPath]: baseApi.reducer },
    middleware: (defaults) => defaults().concat(baseApi.middleware),
  });
  const settings = appSettingsApi.endpoints.getAppSettings;
  const dispatch = store.dispatch as AppDispatch;
  transport.invoke.mockResolvedValue({ success: true, data: { activeSpaceId: "claude" } });
  const subscription = store.dispatch(settings.initiate());
  await subscription.unwrap();
  transport.invoke.mockClear();
  return {
    select: (id: string) => dispatch(activateSpace(id)),
    current: () => settings.select()(store.getState()).data?.activeSpaceId,
    refetch: () => subscription.refetch().unwrap(),
    dispose: () => { subscription.unsubscribe(); store.dispatch(baseApi.util.resetApiState()); },
  };
}

afterEach(() => {
  mocks.switched = false;
  vi.resetAllMocks();
});

it("applies Space changes immediately, keeps the newest selection during refetch and saves in order", async () => {
  const view = await setup();
  await view.select("claude");
  expect(transport.invoke).not.toHaveBeenCalled();
  let finish!: () => void;
  transport.invoke.mockImplementationOnce(() => new Promise((resolve) => {
    finish = () => resolve({ success: true, data: { activeSpaceId: "codex" } });
  }));
  const first = view.select("codex");
  expect(view.current()).toBe("codex");
  void view.select("cursor");
  void view.select("claude");
  expect(view.current()).toBe("claude");
  transport.invoke.mockResolvedValueOnce({ success: true, data: { activeSpaceId: "codex" } });
  await view.refetch();
  expect(view.current()).toBe("claude");
  finish();
  await first;
  expect(transport.invoke.mock.calls.filter(([name]) => name === CHANNELS.appSettings.update)).toEqual([
    [CHANNELS.appSettings.update, [{ activeSpaceId: "codex" }]],
    [CHANNELS.appSettings.update, [{ activeSpaceId: "claude" }]],
  ]);
  expect(view.current()).toBe("claude");
  view.dispose();
});

it("restores the saved profile after the latest write fails", async () => {
  const view = await setup();
  transport.invoke.mockResolvedValueOnce({ success: false, error: "space unavailable" });
  await view.select("codex");
  await vi.waitFor(() => expect(view.current()).toBe("claude"));
  expect(mocks.error).toHaveBeenCalledOnce();
  view.dispose();
});

it("does not send an old backend's queued Space selection to the new connection", async () => {
  const view = await setup();
  const first = view.select("codex");
  void view.select("cursor");
  mocks.switched = true;
  await first;
  expect(mocks.other.invoke).not.toHaveBeenCalled();
  expect(transport.invoke).toHaveBeenCalledOnce();
  view.dispose();
});
