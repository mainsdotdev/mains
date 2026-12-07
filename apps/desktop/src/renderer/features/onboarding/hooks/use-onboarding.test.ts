// @vitest-environment jsdom

import { createElement, type ReactNode } from "react";
import { configureStore } from "@reduxjs/toolkit";
import { Provider, type ProviderProps } from "react-redux";
import { MemoryRouter, useLocation } from "react-router-dom";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CHANNELS } from "../../../../shared/ipc-kit/channels";
import { fail, ok } from "../../../../shared/ipc-kit/service-response";
import { getTransport, setTransport, resetTransport } from "@/lib/transport";
import { baseApi } from "@/lib/redux/api/baseApi";
import {
  appSettingsApi,
  type AppSettings,
} from "@/lib/redux/api/appSettingsApi";
import type { DetectedClis } from "@/lib/redux/api/providersApi";
import type { GitHubCliStatus } from "@mains/contracts/github-cli";
import type { OnboardingSpaceSelection } from "@mains/contracts/spaces";
import appSettingsReducer, {
  setTheme,
  setThemeChoice,
} from "@/lib/redux/slices/appSettingsSlice";
import workspaceReducer from "@/lib/redux/slices/workspaceSlice";
import backendsReducer from "@/lib/redux/slices/backendsSlice";
import { OnboardingScreen } from "../components/onboarding-screen";
import { useOnboarding } from "./use-onboarding";
import { AgentsStep } from "../components/agents-step";
import { onboardingProviders } from "../lib/onboarding-state";
import { spaceApi, type Space } from "@/lib/redux/api/spaceApi";
import type { Provider as AgentProvider } from "@/lib/redux/api/providersApi";
import { ProviderAuthNotice } from "@/features/workspace/components/provider-auth-notice";
import { ProviderCliSection } from "@/features/settings/components/provider-settings-shared";
import { getProviderVariant, type ProviderVariant } from "@/lib/provider-variants";
import { ONBOARDING_AGENT_IDS, isOnboardingAgentId } from "../onboarding-agents";

vi.mock("@/features/workspace/components/terminal-section", () => ({
  TerminalSection: ({ pendingCommand }: { pendingCommand?: string }) =>
    createElement("div", { "data-testid": "auth-terminal" }, pendingCommand),
}));

vi.hoisted(() => {
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    value: vi.fn((media: string) => ({
      matches: false,
      media,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  });
  vi.stubGlobal("__APP_VERSION__", "test");
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

function createTestStore() {
  return configureStore({
    reducer: {
      appSettings: appSettingsReducer,
      workspace: workspaceReducer,
      backends: backendsReducer,
      [baseApi.reducerPath]: baseApi.reducer,
    },
    middleware: (defaults) => defaults().concat(baseApi.middleware),
  });
}

const stores: ReturnType<typeof createTestStore>[] = [];
function createHarness(
  options: {
    missing?: boolean;
    failDetection?: boolean;
    failSettings?: boolean;
    failSave?: boolean;
    saveGate?: Promise<void>;
    signedOut?: boolean;
    copilot?: boolean;
    copilotSignedOut?: boolean;
    antigravity?: boolean;
    antigravitySignedOut?: boolean;
    gitHubCli?: GitHubCliStatus;
    activeSpaceId?: string;
  } = {},
) {
  let settings = {
    id: "settings",
    activeSpaceId: options.activeSpaceId ?? "claude",
    enableWorktrees: true,
    notifyOnRunComplete: true,
  } as AppSettings;
  let detected: DetectedClis = {
    claude: !options.missing,
    codex: !options.missing,
    copilot: options.copilot ?? false,
    copilotSource: options.copilot ? "bundled" : undefined,
    cursor: false,
    opencode: false,
    antigravity: options.antigravity ?? false,
  };
  let signedOut = options.signedOut ?? false;
  let copilotSignedOut = options.copilotSignedOut ?? false;
  let antigravitySignedOut = options.antigravitySignedOut ?? false;
  let gitHubCli = options.gitHubCli ?? { status: "ready", login: "mains-user" };
  let spaces = [
    {
      id: "claude",
      providerId: "claude_code",
      mode: "developer",
      sortOrder: 0,
      isArchived: false,
    },
    {
      id: "codex",
      providerId: "codex",
      mode: "developer",
      sortOrder: 1,
      isArchived: false,
    },
    ...(options.copilot ? [{
      id: "copilot", providerId: "copilot_cli", mode: "developer",
      sortOrder: 2, isArchived: true,
    }] : []),
    ...(options.antigravity ? [{
      id: "antigravity", providerId: "antigravity", mode: "developer",
      sortOrder: 5, isArchived: true,
    }] : []),
  ];
  const invoke = vi.fn(async (channel: string, args: unknown[] = []) => {
    if (channel === CHANNELS.appSettings.get)
      return options.failSettings ? fail("Settings unavailable") : ok(settings);
    if (channel === CHANNELS.space.getAll) return ok(spaces);
    if (channel === CHANNELS.providers.getEnabled)
      return ok(
        spaces.map((space) => ({
          id: space.providerId,
          kind: "agent_runtime",
          isEnabled: true,
        })),
      );
    if (channel === CHANNELS.providers.detectInstalled)
      return options.failDetection ? fail("Detection failed") : ok(detected);
    if (channel === CHANNELS.gitFlow.getGitHubCliStatus) return ok(gitHubCli);
    if (channel === CHANNELS.providers.getAccountInfo && args[0] === "copilot_cli")
      return ok({
        account: copilotSignedOut ? null : { type: "copilot", login: "mains-user" },
        requiresOpenaiAuth: false,
        cli: {
          version: "1.0.79", channel: null, outdated: false,
          source: "bundled", updateMethod: "app",
          authLoginCommand: "'/Applications/Mains.app/bundled/copilot' --no-auto-update login",
        },
      });
    if (channel === CHANNELS.providers.getAccountInfo && args[0] === "antigravity")
      return ok({
        account: antigravitySignedOut ? null : { type: "antigravity" },
        requiresOpenaiAuth: false,
        cli: {
          version: "1.5.23", channel: null, outdated: false, source: "configured",
          authLoginCommand: "'/test/bin/agy' acp --login",
        },
      });
    if (channel === CHANNELS.providers.getAccountInfo)
      return ok({
        account: signedOut ? null : { type: "claude", email: "account@example.test", planType: "Pro" },
        requiresOpenaiAuth: false,
        cli: {
          version: "2.1.283", channel: null, outdated: false,
          source: "bundled", updateMethod: "app",
          authLoginCommand: "'/Applications/Mains.app/bundled/claude' auth login",
        },
      });
    if (channel === CHANNELS.appSettings.completeOnboarding) {
      await options.saveGate;
      if (options.failSave) return fail("Save failed");
      const { providerSpaces, ...preferences } = args[0] as OnboardingSpaceSelection;
      const activeSpaceId = ONBOARDING_AGENT_IDS.map((variant) => providerSpaces[variant]).find(Boolean) ?? null;
      settings = { ...settings, ...preferences, activeSpaceId };
      spaces = spaces.map((space) => isOnboardingAgentId(space.id)
        ? { ...space, isArchived: !providerSpaces[space.id] }
        : space);
      return ok({ settings, spaceVisibility: spaces.map(({ id, isArchived }) => ({ id, isArchived })) });
    }
    throw new Error(`Unexpected channel: ${channel}`);
  });
  setTransport({
    kind: "test",
    invoke,
    subscribe: () => () => {},
    status: () => "connected",
    onStatusChange: () => () => {},
  });
  const store = createTestStore();
  stores.push(store);
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(
      Provider,
      { store } as ProviderProps,
      createElement(MemoryRouter, null, children),
    );
  return {
    store,
    invoke,
    wrapper,
    setDetected: (next: DetectedClis) => {
      detected = next;
    },
    setSignedOut: (next: boolean) => {
      signedOut = next;
    },
    setCopilotSignedOut: (next: boolean) => {
      copilotSignedOut = next;
    },
    setAntigravitySignedOut: (next: boolean) => {
      antigravitySignedOut = next;
    },
    setGitHubCli: (next: GitHubCliStatus) => {
      gitHubCli = next;
    },
  };
}

async function selectAvailableProvider(
  result: { current: ReturnType<typeof useOnboarding> },
  variant: ProviderVariant = "claude",
) {
  await waitFor(() =>
    expect(result.current.options.find((option) => option.variant === variant)?.available).toBe(true),
  );
  act(() => result.current.setProviderSelected(variant, true));
}

async function availableProviderCheckbox(view: ReturnType<typeof render>, name: string) {
  const checkbox = await view.findByRole("checkbox", { name }) as HTMLInputElement;
  await waitFor(() => expect(checkbox.disabled).toBe(false));
  return checkbox;
}

function moveToLastStep(result: { current: ReturnType<typeof useOnboarding> }) {
  for (let index = 0; index < 6 && !result.current.isLastStep; index++)
    act(() => result.current.goNext());
  expect(result.current.step).toBe("notifications");
  expect(result.current.isLastStep).toBe(true);
}

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(document, "startViewTransition");
  vi.restoreAllMocks();
  stores
    .splice(0)
    .forEach((store) => store.dispatch(baseApi.util.resetApiState()));
  resetTransport();
});

describe("onboarding flow", () => {
  it("retires a pending save across a transport swap away and back", async () => {
    let release!: () => void;
    const saveGate = new Promise<void>((resolve) => { release = resolve; });
    const harness = createHarness({ saveGate });
    const beforeComplete = vi.fn().mockResolvedValue(undefined);
    const view = renderHook(() => useOnboarding(beforeComplete), { wrapper: harness.wrapper });
    await selectAvailableProvider(view.result);
    moveToLastStep(view.result);
    act(() => view.result.current.goNext());
    await waitFor(() => expect(harness.invoke.mock.calls.filter(([channel]) => channel === CHANNELS.appSettings.completeOnboarding)).toHaveLength(1));
    const original = getTransport();
    act(() => { setTransport({ ...original }); setTransport(original); });
    await act(async () => { release(); });
    expect(beforeComplete).not.toHaveBeenCalled();
    expect(harness.store.getState().appSettings.onboardingCompleted).toBe(false);
  });

  it.each(["unmount", "transport"])("retires a pending native handoff after %s", async (retirement) => {
    let release!: () => void;
    const beforeComplete = vi.fn(() => new Promise<void>((resolve) => { release = resolve; }));
    const harness = createHarness();
    const view = renderHook(() => useOnboarding(beforeComplete), { wrapper: harness.wrapper });
    await selectAvailableProvider(view.result);
    moveToLastStep(view.result);
    act(() => view.result.current.goNext());
    await waitFor(() => expect(beforeComplete).toHaveBeenCalledOnce());
    if (retirement === "unmount") view.unmount();
    else {
      const original = getTransport();
      act(() => { setTransport({ ...original }); setTransport(original); });
    }
    await act(async () => { release(); });
    expect(harness.store.getState().appSettings.onboardingCompleted).toBe(false);
  });

  it("keeps save admission closed until a deferred view transition commits", async () => {
    let commit!: () => void, painted!: () => void;
    const finished = new Promise<void>((resolve) => { painted = resolve; });
    Object.defineProperty(document, "startViewTransition", { configurable: true, value: (update: () => void) => {
      commit = update; return { finished };
    } });
    const harness = createHarness();
    const view = renderHook(() => useOnboarding(), { wrapper: harness.wrapper });
    await selectAvailableProvider(view.result);
    moveToLastStep(view.result);
    const finish = view.result.current.goNext;
    act(finish);
    await waitFor(() => expect(commit).toBeTypeOf("function"));
    act(() => { finish(); finish(); });
    expect(harness.invoke.mock.calls.filter(([channel]) => channel === CHANNELS.appSettings.completeOnboarding)).toHaveLength(1);
    expect(harness.store.getState().appSettings.onboardingCompleted).toBe(false);
    act(() => { commit(); commit(); });
    expect(harness.store.getState().appSettings.onboardingCompleted).toBe(true);
    await act(async () => { painted(); });
  });
  it("does not complete setup from a save response received after its screen unmounted", async () => {
    let release!: () => void;
    const saveGate = new Promise<void>((resolve) => { release = resolve; });
    const harness = createHarness({ saveGate });
    const beforeComplete = vi.fn().mockResolvedValue(undefined);
    const view = renderHook(() => useOnboarding(beforeComplete), { wrapper: harness.wrapper });
    await selectAvailableProvider(view.result);
    moveToLastStep(view.result);
    act(() => view.result.current.goNext());
    await waitFor(() => expect(harness.invoke.mock.calls.filter(([channel]) => channel === CHANNELS.appSettings.completeOnboarding)).toHaveLength(1));
    view.unmount();
    await act(async () => { release(); });
    expect(beforeComplete).not.toHaveBeenCalled();
    expect(harness.store.getState().appSettings.onboardingCompleted).toBe(false);
  });
  function bundledOptions(variant: "claude" | "copilot" = "claude") {
    const { providerId } = getProviderVariant(variant);
    return onboardingProviders(
      [{ id: providerId, kind: "agent_runtime", isEnabled: true }] as AgentProvider[],
      [{ id: `${variant}-space`, providerId, mode: "developer", sortOrder: 0, isArchived: false }] as Space[],
      { claude: false, codex: false, copilot: false, cursor: false, opencode: false, [variant]: true, [`${variant}Source`]: "bundled" },
      `${variant}-space`,
    );
  }

  it("offers bundled Claude without requiring a separate installation", async () => {
    const harness = createHarness();
    const view = render(createElement(AgentsStep, {
      options: bundledOptions(), selectedProviders: new Set<ProviderVariant>(["claude"]), onChange: vi.fn(),
      isDetecting: false, hasError: false, onRecheck: vi.fn(),
    }), { wrapper: harness.wrapper });
    expect((view.getByRole("checkbox", { name: "Claude" }) as HTMLInputElement).disabled).toBe(false);
    await waitFor(() => expect(view.getByText("Included with Mains")).toBeTruthy());
    expect(view.queryByRole("button", { name: "Set up Claude" })).toBeNull();
    expect(view.queryByText("npm install -g @anthropic-ai/claude-code")).toBeNull();
  });

  it("opens a login terminal for the bundled executable when Claude is signed out", async () => {
    const harness = createHarness({ signedOut: true });
    const view = render(createElement(AgentsStep, {
      options: bundledOptions(), selectedProviders: new Set<ProviderVariant>(["claude"]), onChange: vi.fn(),
      isDetecting: false, hasError: false, onRecheck: vi.fn(),
    }), { wrapper: harness.wrapper });
    await waitFor(() => expect(view.getByRole("button", { name: "Sign in to Claude" })).toBeTruthy());
    fireEvent.click(view.getByRole("button", { name: "Sign in to Claude" }));
    fireEvent.click(view.getByRole("button", { name: "Sign in" }));
    expect(harness.store.getState().workspace.providerAuthTerminal).toMatchObject({
      providerId: "claude_code",
      pendingCommand: "'/Applications/Mains.app/bundled/claude' auth login",
    });
    expect(view.getByTestId("auth-terminal").textContent).toContain("bundled/claude");
    view.unmount();
    expect(harness.store.getState().workspace.providerAuthTerminal).toBeNull();
  });

  it("detects Antigravity, signs in with the reported executable and selects its Code space", async () => {
    const harness = createHarness({ antigravity: true, antigravitySignedOut: true });
    const flow = renderHook(() => useOnboarding(), { wrapper: harness.wrapper });
    await waitFor(() => expect(flow.result.current.options.find((option) => option.variant === "antigravity")?.available).toBe(true));
    const view = render(createElement(AgentsStep, {
      options: flow.result.current.options,
      selectedProviders: flow.result.current.selectedProviders,
      onChange: flow.result.current.setProviderSelected,
      isDetecting: false, hasError: false, onRecheck: vi.fn(),
    }), { wrapper: harness.wrapper });
    fireEvent.click(await view.findByRole("button", { name: "Sign in to Antigravity" }));
    expect(view.queryByRole("button", { name: "Copy install command" })).toBeNull();
    expect(view.getByText("'/test/bin/agy' acp --login")).toBeTruthy();
    fireEvent.click(view.getByRole("button", { name: "Sign in" }));
    expect(harness.store.getState().workspace.providerAuthTerminal).toMatchObject({
      providerId: "antigravity",
      pendingCommand: "'/test/bin/agy' acp --login",
    });
    harness.setAntigravitySignedOut(false);
    fireEvent.click(view.getByRole("button", { name: "Recheck" }));
    fireEvent.click(await view.findByRole("button", { name: "Use Antigravity" }));
    expect(flow.result.current.selectedProviders).toEqual(new Set(["antigravity"]));
    expect(harness.store.getState().workspace.providerAuthTerminal).toBeNull();
    moveToLastStep(flow.result);
    act(() => flow.result.current.goNext());
    await waitFor(() => expect(harness.invoke).toHaveBeenCalledWith(CHANNELS.appSettings.completeOnboarding, [
      expect.objectContaining({ providerSpaces: { antigravity: "antigravity" } }),
    ]));
  });

  it("confirms a completed login in the open setup panel after recheck", async () => {
    const harness = createHarness({ signedOut: true });
    const onChange = vi.fn();
    const onRecheck = vi.fn();
    const view = render(createElement(AgentsStep, {
      options: bundledOptions(), selectedProviders: new Set<ProviderVariant>(["claude"]), onChange,
      isDetecting: false, hasError: false, onRecheck,
    }), { wrapper: harness.wrapper });
    await waitFor(() => expect(view.getByRole("button", { name: "Sign in to Claude" })).toBeTruthy());
    fireEvent.click(view.getByRole("button", { name: "Sign in to Claude" }));
    fireEvent.click(view.getByRole("button", { name: "Sign in" }));
    expect(view.getByTestId("auth-terminal")).toBeTruthy();

    harness.setSignedOut(false);
    fireEvent.click(view.getByRole("button", { name: "Recheck" }));
    await waitFor(() => expect(view.getByRole("heading", { name: "Signed in to Claude" })).toBeTruthy());
    expect(view.getByRole("region", { name: "Claude setup" })).toBeTruthy();
    expect(view.getByText(/Signed in as account@example\.test/)).toBeTruthy();
    expect(view.queryByRole("button", { name: "Sign in" })).toBeNull();
    expect(view.queryByTestId("auth-terminal")).toBeNull();
    expect(harness.store.getState().workspace.providerAuthTerminal).toBeNull();
    expect(onRecheck).toHaveBeenCalledOnce();

    fireEvent.click(view.getByRole("button", { name: "Use Claude" }));
    expect(onChange).toHaveBeenCalledWith("claude", true);
    expect(view.getByRole("checkbox", { name: "Claude" })).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(view.getByRole("checkbox", { name: "Claude" })));
  });

  it("keeps the login terminal open when recheck still reports signed out", async () => {
    const harness = createHarness({ signedOut: true });
    const view = render(createElement(AgentsStep, {
      options: bundledOptions(), selectedProviders: new Set<ProviderVariant>(["claude"]), onChange: vi.fn(),
      isDetecting: false, hasError: false, onRecheck: vi.fn(),
    }), { wrapper: harness.wrapper });
    await waitFor(() => expect(view.getByRole("button", { name: "Sign in to Claude" })).toBeTruthy());
    fireEvent.click(view.getByRole("button", { name: "Sign in to Claude" }));
    fireEvent.click(view.getByRole("button", { name: "Sign in" }));
    const checksBefore = harness.invoke.mock.calls.filter(([channel]) => channel === CHANNELS.providers.getAccountInfo).length;
    fireEvent.click(view.getByRole("button", { name: "Recheck" }));
    await waitFor(() => expect(harness.invoke.mock.calls.filter(([channel]) => channel === CHANNELS.providers.getAccountInfo)).toHaveLength(checksBefore + 1));
    await waitFor(() => expect((view.getByRole("button", { name: "Recheck" }) as HTMLButtonElement).disabled).toBe(false));
    expect(view.getByRole("heading", { name: "Sign in to Claude" })).toBeTruthy();
    expect(view.getByTestId("auth-terminal")).toBeTruthy();
    expect(view.queryByRole("button", { name: "Use Claude" })).toBeNull();
  });

  it("uses the runtime login command from a chat authentication notice", async () => {
    const harness = createHarness({ signedOut: true });
    const view = render(createElement(ProviderAuthNotice, {
      variant: "claude", title: "Sign in required",
    }), { wrapper: harness.wrapper });
    const signIn = view.getByRole("button", { name: "Sign in" }) as HTMLButtonElement;
    await waitFor(() => expect(signIn.disabled).toBe(false));
    fireEvent.click(signIn);
    expect(harness.store.getState().workspace.providerAuthTerminal).toMatchObject({
      pendingCommand: "'/Applications/Mains.app/bundled/claude' auth login",
    });
  });

  it("offers app-managed updates for bundled Claude instead of a CLI self-update", () => {
    const harness = createHarness();
    const view = render(createElement(ProviderCliSection, {
      providerId: "claude_code", cliName: "Claude Code CLI", shortName: "Claude",
      cli: { version: "2.1.283", channel: null, outdated: false, source: "bundled", updateMethod: "app" },
    }), { wrapper: harness.wrapper });
    expect(view.getByText("Updates with Mains")).toBeTruthy();
    expect(view.queryByRole("button", { name: "Update CLI" })).toBeNull();
  });

  it("offers bundled Copilot without requiring a separate installation", async () => {
    const harness = createHarness({ copilot: true });
    const view = render(createElement(AgentsStep, {
      options: bundledOptions("copilot"), selectedProviders: new Set<ProviderVariant>(["copilot"]), onChange: vi.fn(),
      isDetecting: false, hasError: false, onRecheck: vi.fn(),
    }), { wrapper: harness.wrapper });
    expect((view.getByRole("checkbox", { name: "Copilot" }) as HTMLInputElement).disabled).toBe(false);
    await waitFor(() => expect(view.getByText("Included with Mains")).toBeTruthy());
    expect(view.queryByRole("button", { name: "Set up Copilot" })).toBeNull();
    expect(view.queryByRole("button", { name: "Sign in to Copilot" })).toBeNull();
    expect(harness.invoke).toHaveBeenCalledWith(CHANNELS.providers.getAccountInfo, ["copilot_cli"]);
  });

  it("signs into the bundled Copilot and confirms login in the same setup panel", async () => {
    const harness = createHarness({ copilot: true, copilotSignedOut: true });
    const onChange = vi.fn();
    const onRecheck = vi.fn();
    const view = render(createElement(AgentsStep, {
      options: bundledOptions("copilot"), selectedProviders: new Set<ProviderVariant>(["copilot"]), onChange,
      isDetecting: false, hasError: false, onRecheck,
    }), { wrapper: harness.wrapper });
    await waitFor(() => expect(view.getByRole("button", { name: "Sign in to Copilot" })).toBeTruthy());
    fireEvent.click(view.getByRole("button", { name: "Sign in to Copilot" }));
    expect(view.getByText(/No separate installation is needed/)).toBeTruthy();
    expect(view.queryByText("npm install -g @github/copilot")).toBeNull();
    fireEvent.click(view.getByRole("button", { name: "Sign in" }));
    expect(harness.store.getState().workspace.providerAuthTerminal).toMatchObject({
      providerId: "copilot_cli",
      pendingCommand: "'/Applications/Mains.app/bundled/copilot' --no-auto-update login",
    });

    harness.setCopilotSignedOut(false);
    fireEvent.click(view.getByRole("button", { name: "Recheck" }));
    await waitFor(() => expect(view.getByRole("heading", { name: "Signed in to Copilot" })).toBeTruthy());
    expect(view.getByText("Signed in as mains-user.")).toBeTruthy();
    expect(view.queryByTestId("auth-terminal")).toBeNull();
    expect(view.queryByRole("button", { name: "Sign in" })).toBeNull();
    expect(harness.store.getState().workspace.providerAuthTerminal).toBeNull();
    expect(onRecheck).toHaveBeenCalledOnce();
    fireEvent.click(view.getByRole("button", { name: "Use Copilot" }));
    expect(onChange).toHaveBeenCalledWith("copilot", true);
    await waitFor(() => expect(document.activeElement).toBe(view.getByRole("checkbox", { name: "Copilot" })));
  });

  it("keeps Copilot signed out when only the Claude account is connected", async () => {
    const harness = createHarness({ copilot: true, copilotSignedOut: true });
    const options = bundledOptions().map((option) => option.variant === "copilot"
      ? bundledOptions("copilot").find((candidate) => candidate.variant === "copilot")!
      : option);
    const view = render(createElement(AgentsStep, {
      options, selectedProviders: new Set<ProviderVariant>(["copilot"]), onChange: vi.fn(),
      isDetecting: false, hasError: false, onRecheck: vi.fn(),
    }), { wrapper: harness.wrapper });
    await waitFor(() => expect(view.getByRole("button", { name: "Sign in to Copilot" })).toBeTruthy());
    fireEvent.click(view.getByRole("button", { name: "Sign in to Copilot" }));
    fireEvent.click(view.getByRole("button", { name: "Sign in" }));
    fireEvent.click(view.getByRole("button", { name: "Recheck" }));
    await waitFor(() => expect((view.getByRole("button", { name: "Recheck" }) as HTMLButtonElement).disabled).toBe(false));
    expect(view.getByRole("heading", { name: "Sign in to Copilot" })).toBeTruthy();
    expect(view.getByTestId("auth-terminal")).toBeTruthy();
    expect(view.queryByRole("button", { name: "Use Copilot" })).toBeNull();
  });

  it("uses the bundled Copilot login command from the chat authentication notice", async () => {
    const harness = createHarness({ copilot: true, copilotSignedOut: true });
    const view = render(createElement(ProviderAuthNotice, {
      variant: "copilot", title: "Sign in required",
    }), { wrapper: harness.wrapper });
    const signIn = view.getByRole("button", { name: "Sign in" }) as HTMLButtonElement;
    await waitFor(() => expect(signIn.disabled).toBe(false));
    fireEvent.click(signIn);
    expect(harness.store.getState().workspace.providerAuthTerminal).toMatchObject({
      providerId: "copilot_cli",
      pendingCommand: "'/Applications/Mains.app/bundled/copilot' --no-auto-update login",
    });
  });

  it("defaults worktrees off after settings load and lets a failed read be retried", async () => {
    const options = { failSettings: true };
    const harness = createHarness(options);
    const { result } = renderHook(useOnboarding, { wrapper: harness.wrapper });
    await waitFor(() => expect(result.current.settingsError).toBe(true));
    await selectAvailableProvider(result);
    act(() => result.current.goNext());
    act(() => result.current.goNext());
    act(() => result.current.goNext());
    act(() => result.current.goNext());
    expect(result.current.step).toBe("worktrees");
    expect(result.current.canContinue).toBe(false);
    options.failSettings = false;
    act(() => result.current.retrySettings());
    await waitFor(() => expect(result.current.canContinue).toBe(true));
    expect(result.current.enableWorktrees).toBe(false);
    expect(result.current.notifyOnRunComplete).toBe(true);
  });

  it("retains draft choices through Back, saves once, and completes only after success", async () => {
    let releaseSave!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseSave = resolve;
    });
    const harness = createHarness({ saveGate: gate });
    harness.store.dispatch(
      setThemeChoice({
        providerId: "codex",
        appearance: "dark",
        choice: { theme: "dracula", accent: "theme" },
      }),
    );
    const { result } = renderHook(
      () => ({ flow: useOnboarding(), location: useLocation() }),
      { wrapper: harness.wrapper },
    );
    await waitFor(() => expect(result.current.flow.settingsReady).toBe(true));
    expect(result.current.flow.enableWorktrees).toBe(false);
    expect(result.current.flow.notifyOnRunComplete).toBe(true);
    act(() => result.current.flow.goNext());
    await selectAvailableProvider({ get current() { return result.current.flow; } }, "codex");
    act(() => {
      result.current.flow.changeTheme("dark");
      result.current.flow.choosePreset("codex");
      result.current.flow.changeWorktrees(true);
      result.current.flow.changeNotifications(false);
    });
    act(() => result.current.flow.goNext());
    act(() => result.current.flow.goBack());
    expect(result.current.flow.startingProvider).toBe("codex");
    expect(result.current.flow.enableWorktrees).toBe(true);
    expect(
      harness.store.getState().appSettings.appTheme.default.dark.theme,
    ).toBe("mains");
    moveToLastStep({
      get current() {
        return result.current.flow;
      },
    });
    act(() => {
      result.current.flow.goNext();
      result.current.flow.goNext();
    });
    expect(harness.store.getState().appSettings.onboardingCompleted).toBe(
      false,
    );
    expect(
      harness.invoke.mock.calls.filter(
        ([channel]) => channel === CHANNELS.appSettings.completeOnboarding,
      ),
    ).toHaveLength(1);
    await act(async () => releaseSave());
    await waitFor(() =>
      expect(harness.store.getState().appSettings.onboardingCompleted).toBe(
        true,
      ),
    );
    expect(
      harness.invoke.mock.calls.find(
        ([channel]) => channel === CHANNELS.appSettings.completeOnboarding,
      )?.[1],
    ).toEqual([
      {
        providerSpaces: { codex: "codex" },
        enableWorktrees: true,
        notifyOnRunComplete: false,
      },
    ]);
    expect(
      appSettingsApi.endpoints.getAppSettings.select()(harness.store.getState())
        .data?.activeSpaceId,
    ).toBe("codex");
    expect(harness.store.getState().appSettings.theme).toBe("dark");
    expect(
      harness.store.getState().appSettings.appTheme.default.dark.theme,
    ).toBe("codex");
    expect(
      harness.store.getState().appSettings.appTheme.providers.codex?.dark
        ?.theme,
    ).toBe("dracula");
    expect(result.current.location.pathname).toBe("/code");
    expect(
      harness.invoke.mock.calls.some(
        ([channel]) =>
          channel === CHANNELS.space.archive ||
          channel === CHANNELS.space.unarchive,
      ),
    ).toBe(false);
  });

  it("waits for workspace presentation after saving before completing onboarding", async () => {
    let reveal!: () => void;
    const presentation = new Promise<void>((resolve) => { reveal = resolve; });
    const beforeComplete = vi.fn(() => presentation);
    const harness = createHarness();
    const { result } = renderHook(() => useOnboarding(beforeComplete), { wrapper: harness.wrapper });
    await selectAvailableProvider(result);
    moveToLastStep(result);
    act(() => result.current.goNext());
    await waitFor(() => expect(beforeComplete).toHaveBeenCalledOnce());
    expect(result.current.isCompleting).toBe(true);
    expect(result.current.canContinue).toBe(false);
    expect(harness.store.getState().appSettings.onboardingCompleted).toBe(false);
    act(() => { result.current.goBack(); result.current.goNext(); });
    expect(result.current.step).toBe("notifications");
    expect(beforeComplete).toHaveBeenCalledOnce();
    await act(async () => reveal());
    await waitFor(() => expect(harness.store.getState().appSettings.onboardingCompleted).toBe(true));
  });

  it("keeps the setup open when workspace presentation fails and lets it be retried", async () => {
    const beforeComplete = vi.fn().mockRejectedValueOnce(new Error("Window unavailable")).mockResolvedValue(undefined);
    const harness = createHarness();
    const { result } = renderHook(() => useOnboarding(beforeComplete), { wrapper: harness.wrapper });
    await selectAvailableProvider(result);
    act(() => result.current.changeWorktrees(true));
    moveToLastStep(result);
    act(() => result.current.goNext());
    await waitFor(() => expect(result.current.saveError).toBeTruthy());
    expect(result.current.isCompleting).toBe(false);
    expect(result.current.enableWorktrees).toBe(true);
    expect(harness.store.getState().appSettings.onboardingCompleted).toBe(false);
    act(() => result.current.goNext());
    await waitFor(() => expect(harness.store.getState().appSettings.onboardingCompleted).toBe(true));
    expect(beforeComplete).toHaveBeenCalledTimes(2);
  });

  it("requires an explicit choice after a provider becomes available", async () => {
    const harness = createHarness({ missing: true });
    const { result } = renderHook(useOnboarding, { wrapper: harness.wrapper });
    await waitFor(() => expect(result.current.settingsReady).toBe(true));
    await waitFor(() => expect(result.current.isDetecting).toBe(false));
    act(() => result.current.goNext());
    expect(result.current.canContinue).toBe(false);
    act(() => result.current.goNext());
    expect(result.current.step).toBe("providers");
    harness.setDetected({
      claude: true,
      codex: false,
      copilot: false,
      cursor: false,
      opencode: false,
    });
    act(() => result.current.recheckProviders());
    await waitFor(() => expect(result.current.options.find((option) => option.variant === "claude")?.available).toBe(true));
    expect(result.current.canContinue).toBe(false);
    act(() => result.current.setProviderSelected("claude", true));
    expect(result.current.canContinue).toBe(true);
    act(() => result.current.goNext());
    expect(result.current.step).toBe("github-cli");
  });

  it("recovers from detection failure without pretending the CLI is ready", async () => {
    const options = { failDetection: true };
    const harness = createHarness(options);
    const { result } = renderHook(useOnboarding, { wrapper: harness.wrapper });
    await waitFor(() => expect(result.current.providerError).toBe(true));
    act(() => result.current.goNext());
    expect(result.current.canContinue).toBe(false);
    expect(result.current.options.some((option) => option.available)).toBe(false);
    options.failDetection = false;
    act(() => result.current.recheckProviders());
    await selectAvailableProvider(result);
    expect(result.current.canContinue).toBe(true);
  });

  it("keeps the flow and drafts intact after a failed save and lets the user retry", async () => {
    const options = { failSave: true };
    const harness = createHarness(options);
    const { result } = renderHook(useOnboarding, { wrapper: harness.wrapper });
    await selectAvailableProvider(result);
    act(() => result.current.changeWorktrees(true));
    moveToLastStep(result);
    act(() => result.current.goNext());
    await waitFor(() =>
      expect(result.current.saveError).toContain("Couldn’t save"),
    );
    expect(harness.store.getState().appSettings.onboardingCompleted).toBe(
      false,
    );
    expect(result.current.step).toBe("notifications");
    expect(result.current.enableWorktrees).toBe(true);
    options.failSave = false;
    act(() => result.current.goNext());
    await waitFor(() =>
      expect(harness.store.getState().appSettings.onboardingCompleted).toBe(
        true,
      ),
    );
  });

  it("requires another choice if the chosen CLI disappears after leaving the provider step", async () => {
    const harness = createHarness();
    const { result } = renderHook(useOnboarding, { wrapper: harness.wrapper });
    await selectAvailableProvider(result);
    moveToLastStep(result);
    harness.setDetected({
      claude: false,
      codex: true,
      copilot: false,
      cursor: false,
      opencode: false,
    });
    act(() => result.current.recheckProviders());
    await waitFor(() =>
      expect(result.current.providerNeedsAttention).toBe(true),
    );
    expect(result.current.startingProvider).toBe("claude");
    expect(result.current.canContinue).toBe(false);
    act(() => result.current.goNext());
    expect(
      harness.invoke.mock.calls.filter(
        ([channel]) => channel === CHANNELS.appSettings.completeOnboarding,
      ),
    ).toHaveLength(0);
  });

  it("keeps multiple checked providers and opens the first one in list order", async () => {
    const harness = createHarness({ copilot: true, activeSpaceId: "codex" });
    const view = render(createElement(OnboardingScreen), {
      wrapper: harness.wrapper,
    });
    fireEvent.click(view.getByRole("button", { name: "Let’s begin" }));
    const copilot = await availableProviderCheckbox(view, "Copilot");
    const getProvider = (name: string) =>
      view.getByRole("checkbox", { name }) as HTMLInputElement;
    const next = view.getByRole("button", { name: "Continue" }) as HTMLButtonElement;
    expect(view.queryAllByRole("checkbox", { checked: true })).toHaveLength(0);
    expect(view.queryByRole("button", { name: "Set up later" })).toBeNull();
    expect(next.disabled).toBe(true);
    fireEvent.click(copilot);
    expect(next.disabled).toBe(false);
    fireEvent.click(copilot);
    expect(next.disabled).toBe(true);
    fireEvent.click(copilot);
    fireEvent.click(getProvider("Claude"));
    expect(copilot.checked).toBe(true);
    expect(getProvider("Claude").checked).toBe(true);
    expect(getProvider("Codex").checked).toBe(false);
    expect(harness.invoke.mock.calls.some(([channel]) => channel === CHANNELS.appSettings.completeOnboarding)).toBe(false);
    fireEvent.click(view.getByRole("button", { name: "Continue" }));
    await view.findByText("Signed in as @mains-user.");
    fireEvent.click(view.getByRole("button", { name: "Continue" }));
    await view.findByRole("radio", { name: "Light" });
    fireEvent.click(view.getByRole("button", { name: "Continue" }));
    await view.findByRole("radio", { name: /^Yes, use my current checkout\./ });
    fireEvent.click(view.getByRole("button", { name: "Continue" }));
    const finish = await view.findByRole("button", { name: "Get started" });
    const progress = view.getByRole("progressbar");
    expect(progress.getAttribute("aria-valuetext")).toBe("Step 6 of 6");
    expect(view.queryByLabelText("Reserved card")).toBeNull();
    fireEvent.click(finish);
    await waitFor(() =>
      expect(harness.store.getState().appSettings.onboardingCompleted).toBe(
        true,
      ),
    );
    expect(harness.invoke).toHaveBeenCalledWith(CHANNELS.appSettings.completeOnboarding, [
      expect.objectContaining({ providerSpaces: { copilot: "copilot", claude: "claude" } }),
    ]);
    const state = harness.store.getState();
    expect(appSettingsApi.endpoints.getAppSettings.select()(state).data?.activeSpaceId).toBe("claude");
    const visibleSpaces = spaceApi.endpoints.getSpaces.select()(state).data?.filter((space) => !space.isArchived);
    expect(visibleSpaces?.map((space) => space.id)).toEqual(["claude", "copilot"]);
  });

  it("checks GitHub CLI in step three and picks up installation and sign-in on recheck", async () => {
    const harness = createHarness({ gitHubCli: { status: "missing" } });
    const view = render(createElement(OnboardingScreen), { wrapper: harness.wrapper });
    fireEvent.click(view.getByRole("button", { name: "Let’s begin" }));
    expect(harness.invoke.mock.calls.some(([channel]) => channel === CHANNELS.gitFlow.getGitHubCliStatus)).toBe(false);
    fireEvent.click(await availableProviderCheckbox(view, "Claude"));
    fireEvent.click(view.getByRole("button", { name: "Continue" }));

    await view.findByRole("button", { name: "Install GitHub CLI" });
    expect(view.getByRole("progressbar").getAttribute("aria-valuetext")).toBe("Step 3 of 6");
    expect(view.getByRole("button", { name: "Copy sign-in command" })).toBeTruthy();

    harness.setGitHubCli({ status: "signed-out" });
    fireEvent.click(view.getByRole("button", { name: "Recheck" }));
    await view.findByRole("heading", { name: "Sign in to GitHub CLI" });
    expect(view.queryByRole("button", { name: "Install GitHub CLI" })).toBeNull();
    expect(view.getByText("gh auth login")).toBeTruthy();

    harness.setGitHubCli({ status: "ready", login: "octocat" });
    fireEvent.click(view.getByRole("button", { name: "Recheck" }));
    await view.findByText("Signed in as @octocat.");
    fireEvent.click(view.getByRole("button", { name: "Continue" }));
    await view.findByRole("radio", { name: "Light" });
  });

  it("uses the same provider guard for keyboard navigation and leaves radio arrows alone", async () => {
    const harness = createHarness({ gitHubCli: { status: "unavailable" } });
    const view = render(createElement(OnboardingScreen), {
      wrapper: harness.wrapper,
    });
    fireEvent.click(view.getByRole("button", { name: "Let’s begin" }));
    const claude = await availableProviderCheckbox(view, "Claude");
    await waitFor(() =>
      expect(
        view.getByRole("button", { name: "Continue" }).hasAttribute("disabled"),
      ).toBe(true),
    );
    fireEvent.keyDown(window, { key: "ArrowRight" });
    fireEvent.keyDown(window, { key: "Enter" });
    expect(view.getByRole("progressbar").getAttribute("aria-valuenow")).toBe(
      "2",
    );
    fireEvent.click(claude);
    fireEvent.click(view.getByRole("button", { name: "Continue" }));
    await view.findByRole("heading", { name: "Couldn’t verify GitHub CLI" });
    fireEvent.click(view.getByRole("button", { name: "Set up later" }));
    await waitFor(() =>
      expect(view.getByRole("radio", { name: /^Light$/ })).toBeTruthy(),
    );
    fireEvent.keyDown(view.getByRole("radio", { name: /^Light$/ }), {
      key: "ArrowRight",
    });
    expect(view.getByRole("progressbar").getAttribute("aria-valuenow")).toBe(
      "4",
    );
  });

  it("respects the reduced-motion preference on the gradient and transition surface", () => {
    vi.spyOn(window, "matchMedia").mockImplementation(
      (media) =>
        ({
          matches: media === "(prefers-reduced-motion: reduce)",
          media,
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
        }) as unknown as MediaQueryList,
    );
    const harness = createHarness();
    const view = render(createElement(OnboardingScreen), {
      wrapper: harness.wrapper,
    });
    expect(view.getByRole("main").getAttribute("data-reduced-motion")).toBe(
      "true",
    );
  });

  it("keeps the appearance picker local and navigable without advancing setup", async () => {
    const harness = createHarness();
    harness.store.dispatch(setTheme("dark"));
    const view = render(createElement(OnboardingScreen), {
      wrapper: harness.wrapper,
    });
    fireEvent.click(view.getByRole("button", { name: "Let’s begin" }));
    fireEvent.click(await availableProviderCheckbox(view, "Claude"));
    fireEvent.click(view.getByRole("button", { name: "Continue" }));
    await view.findByText("Signed in as @mains-user.");
    fireEvent.click(view.getByRole("button", { name: "Continue" }));
    const dark = await view.findByRole("radio", { name: "Dark" });
    expect(dark.getAttribute("aria-checked")).toBe("true");
    fireEvent.keyDown(dark, { key: "Home" });
    const light = view.getByRole("radio", { name: "Light" });
    expect(light.getAttribute("aria-checked")).toBe("true");
    expect(document.activeElement).toBe(light);
    expect(view.getByRole("main").getAttribute("data-appearance")).toBe(
      "light",
    );
    fireEvent.keyDown(light, { key: "ArrowRight" });
    const auto = view.getByRole("radio", { name: "Auto" });
    expect(auto.getAttribute("aria-checked")).toBe("true");
    fireEvent.keyDown(auto, { key: "End" });
    expect(dark.getAttribute("aria-checked")).toBe("true");
    expect(view.getByRole("main").getAttribute("data-appearance")).toBe("dark");
    expect(view.getByRole("progressbar").getAttribute("aria-valuenow")).toBe(
      "4",
    );
    expect(harness.store.getState().appSettings.theme).toBe("dark");
    expect(
      harness.invoke.mock.calls.some(
        ([channel]) => channel === CHANNELS.appSettings.completeOnboarding,
      ),
    ).toBe(false);
  });

  it("offers named copy controls and returns focus when closing install help", async () => {
    const harness = createHarness({ missing: true });
    const view = render(createElement(OnboardingScreen), {
      wrapper: harness.wrapper,
    });
    fireEvent.click(view.getByRole("button", { name: "Let’s begin" }));
    const trigger = await view.findByRole("button", { name: "Set up Cursor" });
    fireEvent.click(trigger);
    expect(
      view.getByRole("button", { name: "Copy install command" }),
    ).toBeTruthy();
    expect(
      view.getByRole("button", { name: "Copy sign-in command" }),
    ).toBeTruthy();
    fireEvent.keyDown(view.getByRole("heading", { name: "Set up Cursor" }), {
      key: "Escape",
    });
    await waitFor(() =>
      expect(document.activeElement).toBe(
        view.getByRole("button", { name: "Set up Cursor" }),
      ),
    );
  });
});
