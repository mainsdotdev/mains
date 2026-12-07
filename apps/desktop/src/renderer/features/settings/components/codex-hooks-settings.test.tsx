// @vitest-environment jsdom

import { configureStore } from "@reduxjs/toolkit";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Provider } from "react-redux";
import { afterEach, expect, it, vi } from "vitest";
import { CHANNELS } from "@mains/contracts/channels";
import type { CodexHook, SetCodexHookEnabledInput } from "@mains/contracts/codex-hooks";
import { ok } from "@mains/contracts/service-response";
import { baseApi } from "@/lib/redux/api";
import { resetTransport, setTransport } from "@/lib/transport/registry";
import { CodexHooksSettings } from "./codex-hooks-settings";

afterEach(resetTransport);

it("shows source details and toggles the selected hook on the Codex backend", async () => {
  let hook: CodexHook = {
    key: "/fixture/.codex/hooks.json:pre_tool_use:0:0",
    revision: "sha256:fixture",
    eventName: "preToolUse",
    statusMessage: "Reporting status to Orca",
    source: "user",
    sourcePath: "/fixture/.codex/hooks.json",
    pluginId: null,
    matcher: "Bash",
    timeoutSeconds: 10,
    enabled: true,
    managed: false,
    trustStatus: "trusted",
    handler: { type: "command", command: "/usr/bin/true", background: false },
  };
  const invoke = vi.fn(async (channel: string, args?: unknown[]) => {
    if (channel === CHANNELS.workspace.list) return ok([{ id: "fixture-workspace", name: "Fixture workspace" }]);
    if (channel === CHANNELS.providers.listCodexHooks) return ok({ supported: true, hooks: [hook], notices: [] });
    if (channel === CHANNELS.providers.setCodexHookEnabled) {
      hook = { ...hook, enabled: (args?.[0] as SetCodexHookEnabledInput).enabled };
      return ok(undefined);
    }
    throw new Error(`Unexpected channel ${channel}`);
  });
  setTransport({
    kind: "test",
    invoke,
    status: () => "connected",
    subscribe: () => () => {},
    onStatusChange: () => () => {},
  });
  const store = configureStore({
    reducer: { [baseApi.reducerPath]: baseApi.reducer },
    middleware: (getDefault) => getDefault().concat(baseApi.middleware),
  });
  const view = render(<Provider store={store}><CodexHooksSettings providerEnabled /></Provider>);
  try {
    expect((await screen.findByRole("button", { name: "Hook scope" })).textContent).toBe("Global");
    const source = await screen.findByRole("button", { name: "User config 1 hook" });
    expect(source.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(source);
    expect(source.getAttribute("aria-expanded")).toBe("true");

    const details = screen.getByRole("button", { name: "Reporting status to Orca PreToolUse" });
    expect(details.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(details);
    expect(details.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByRole("textbox", { name: "Source" })).toMatchObject({
      tagName: "INPUT", value: hook.sourcePath, readOnly: true, disabled: false,
    });
    expect(screen.getByRole("textbox", { name: "Command" })).toMatchObject({
      tagName: "TEXTAREA", value: "/usr/bin/true", readOnly: true, disabled: false,
    });
    expect(screen.getByRole("textbox", { name: "Matcher" })).toMatchObject({ value: "Bash", readOnly: true });
    expect(screen.getByRole("textbox", { name: "Timeout" })).toMatchObject({ value: "10s", readOnly: true });

    const toggle = () => screen.getByRole("switch", { name: "PreToolUse: Reporting status to Orca" });
    expect(toggle().getAttribute("aria-checked")).toBe("true");
    fireEvent.click(toggle());
    await waitFor(() => expect(toggle().getAttribute("aria-checked")).toBe("false"));
    expect(invoke).toHaveBeenCalledWith(CHANNELS.providers.setCodexHookEnabled, [
      { workspaceId: undefined, key: hook.key, revision: hook.revision, enabled: false },
    ]);

    fireEvent.click(toggle());
    await waitFor(() => expect(toggle().getAttribute("aria-checked")).toBe("true"));
    expect(details.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(source);
    expect(screen.queryByRole("switch", { name: "PreToolUse: Reporting status to Orca" })).toBeNull();
  } finally {
    view.unmount();
    store.dispatch(baseApi.util.resetApiState());
  }
});
