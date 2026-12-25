// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NativeCommandMenuEvent, NativeCommandMenuRequest, NativeCommandMenuSnapshot } from "../../../shared/native-command-menu";
import { setCommandMenuOpen } from "./command-menu-bridge";
import { useNativeCommandMenu } from "./use-native-command-menu";

const snapshot: NativeCommandMenuSnapshot = {
  revision: 0,
  rows: [{ id: "settings:appearance", title: "Appearance", symbol: "sun.max" }],
  busy: false,
  searchError: false,
};

function setup(shown = true) {
  let listener: (event: NativeCommandMenuEvent) => void = () => {};
  const present = vi.fn(async (_request: NativeCommandMenuRequest) => ({ success: true, data: shown }));
  const unbind = vi.fn();
  vi.stubGlobal("api", { app: { commandMenu: {
    present,
    onEvent(callback: typeof listener) { listener = callback; return unbind; },
  } } });
  const action = vi.fn();
  const pin = vi.fn();
  const options = {
    enabled: true,
    open: true,
    snapshot,
    actions: new Map([["settings:appearance", action]]),
    itemActions: new Map([["settings:appearance", new Map([["pin", pin]])]]),
    onQuery: vi.fn(),
    close: vi.fn(() => setCommandMenuOpen(false)),
    getLogo: async () => undefined,
  };
  const hook = renderHook(useNativeCommandMenu, { initialProps: options });
  const opened = async () => {
    await waitFor(() => expect(present).toHaveBeenCalled());
    return present.mock.calls[0][0].session;
  };
  return { ...hook, action, pin, options, present, opened, unbind, emit: (event: NativeCommandMenuEvent) => listener(event) };
}

beforeEach(() => setCommandMenuOpen(true));
afterEach(() => {
  setCommandMenuOpen(false);
  vi.unstubAllGlobals();
});

describe("native Search Mains", () => {
  it("publishes current results and executes the selected renderer action", async () => {
    const menu = setup();
    const session = await menu.opened();
    expect(menu.result.current).toBe(false);

    act(() => menu.emit({ session, kind: "query", text: "appearance", revision: 1 }));
    expect(menu.options.onQuery).toHaveBeenCalledWith({ text: "appearance", revision: 1 });
    const current = { ...snapshot, revision: 1 };
    menu.rerender({ ...menu.options, snapshot: current });
    expect(menu.present).toHaveBeenCalledWith({ session, kind: "update", snapshot: current });

    act(() => menu.emit({ session, kind: "select", id: "settings:appearance", revision: 1 }));
    expect(menu.action).toHaveBeenCalledOnce();
    menu.rerender({ ...menu.options, open: false });
    expect(menu.present).toHaveBeenLastCalledWith({ session, kind: "close" });
    expect(menu.unbind).toHaveBeenCalledOnce();
  });

  it("ignores other sessions and does not run a selection from a previous query", async () => {
    const menu = setup();
    const session = await menu.opened();
    act(() => menu.emit({ session: session + 1, kind: "select", id: "settings:appearance", revision: 0 }));
    expect(menu.options.close).not.toHaveBeenCalled();
    act(() => menu.emit({ session, kind: "query", text: "another query", revision: 1 }));
    act(() => menu.emit({ session, kind: "select", id: "settings:appearance", revision: 0 }));
    expect(menu.options.close).toHaveBeenCalledOnce();
    expect(menu.action).not.toHaveBeenCalled();
  });

  it("opens the renderer dialog when the native panel cannot be shown", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const menu = setup(false);
      const session = await menu.opened();
      await waitFor(() => expect(menu.result.current).toBe(true));
      expect(menu.present).toHaveBeenLastCalledWith({ session, kind: "close" });
    } finally {
      warn.mockRestore();
    }
  });

  it("keeps the panel open for a pin and refuses an action from an older query", async () => {
    const menu = setup();
    const session = await menu.opened();
    const event = { session, kind: "action", id: "settings:appearance", actionId: "pin", revision: 0 } as const;
    act(() => menu.emit(event));
    expect(menu.pin).toHaveBeenCalledOnce();
    expect(menu.options.close).not.toHaveBeenCalled();
    act(() => menu.emit({ session, kind: "query", text: "new query", revision: 1 }));
    act(() => menu.emit(event));
    expect(menu.pin).toHaveBeenCalledOnce();
    expect(menu.options.close).not.toHaveBeenCalled();
  });
});
