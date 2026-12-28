// @vitest-environment jsdom

import { useCallback, useState, type ComponentProps } from "react";
import { configureStore } from "@reduxjs/toolkit";
import { Provider } from "react-redux";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import workspaceReducer, { addContextItem, rememberRunSettings, setComposerContextKey, setSelectedCollectionId } from "@/lib/redux/slices/workspaceSlice";
import appSettingsReducer, { setDictationHintSeen, setDictationLanguage } from "@/lib/redux/slices/appSettingsSlice";
import { toast } from "@/components/ui";
import { KeyboardShortcutsProvider } from "@/providers/keyboard-shortcuts-provider";
import { PaneFocusContext } from "@/hooks/pane-context";
import { resolveKeyboardShortcut } from "../../../../shared/keyboard-shortcuts";
import { buildRunContextPayload } from "../lib/run-context-payload";
import { getCurrentChatDraft } from "../hooks/use-current-chat-draft";
import { collectSentPrompts } from "../lib/sent-prompts";
import { WorkspaceInput } from "./workspace-input";
import type { Space } from "@/lib/redux/api/spaceApi";
import type { FollowUpAnchor } from "./follow-up-suggestion";
import type { DictationEvent } from "../../../../shared/dictation";

const { space, plugin, page, openLink, openChat, atlasQuery, chatsQuery, followUpQuery } = vi.hoisted(() => ({
  space: { id: "work-space", mode: "work", providerId: "codex" },
  plugin: { name: "demo-plugin", displayName: "Demo Plugin", scope: "plugin" },
  page: { id: "roadmap-1", kind: "page", title: "Product Roadmap", metadata: { icon: "emoji:🗺️" } },
  openLink: vi.fn(),
  atlasQuery: vi.fn(),
  openChat: vi.fn(),
  chatsQuery: vi.fn(),
  followUpQuery: vi.fn(),
}));

vi.mock("@/lib/redux/api", () => ({
  useGetAccountQuery: () => ({ currentData: { id: "account-1" } }),
  useGetAppSettingsQuery: () => ({ data: { activeSpaceId: space.id } }),
  useGetSpacesQuery: () => ({ data: [space] }),
  useGetProviderAccountInfoQuery: () => ({}),
}));
vi.mock("@/lib/redux/api/assistantsApi", () => ({ useAssistantOverviewQuery: () => ({}) }));
vi.mock("@/lib/redux/api/atlasApi", () => ({ useAtlasLibraryQuery: atlasQuery }));
vi.mock("@/lib/redux/api/shellApi", () => ({ useGetMentionableAppsQuery: () => ({}) }));
vi.mock("@/lib/transport", async (load) => ({
  ...await load<typeof import("@/lib/transport")>(),
  appEvents: { providers: { onModelsUpdated: () => () => {} } },
}));
vi.mock("@/lib/redux/api/providersApi", async (load) => ({
  ...await load<typeof import("@/lib/redux/api/providersApi")>(),
  useGetProviderByIdQuery: () => ({ currentData: { isEnabled: true, config: {} } }),
  useGetProviderRateLimitsQuery: () => ({}),
  useGetProviderCommandsQuery: () => ({ currentData: [] }),
  useGetProviderSkillsQuery: () => ({ currentData: [plugin] }),
  useGetProviderAccountInfoQuery: () => ({}),
  useGetCodexPermissionsQuery: () => ({ currentData: { profilesSupported: false, profiles: [],
    allowedSandboxModes: null, allowedApprovalPolicies: null, requiresNamedProfile: false }, refetch: vi.fn() }),
  useGetProviderModelsQuery: (id: string, { skip }: { skip: boolean }) => ({
    currentData: skip ? undefined : id === "claude_code"
      ? [{ id: "sonnet", displayName: "Sonnet", supportsFastMode: true, supportedEffortLevels: ["medium", "high"] }]
      : [{ id: "gpt-astra", displayName: "Astra", serviceTiers: [{ id: "fast", name: "Fast" }], supportedEffortLevels: ["medium", "high"] },
        { id: "standard", displayName: "Standard only" }],
  }),
}));
vi.mock("@/lib/redux/api/runsApi", async (load) => ({
  ...await load<typeof import("@/lib/redux/api/runsApi")>(),
  useGetRunFollowUpSuggestionQuery: followUpQuery,
  useListMentionableChatsQuery: chatsQuery,
}));
vi.mock("@/lib/platform", async (load) => {
  const platform = await load<typeof import("@/lib/platform")>();
  return { ...platform, isElectron: true, capabilities: { ...platform.capabilities, get dictation() { return !!window.api?.dictation; } } };
});
vi.mock("@/features/atlas/hooks/use-open-atlas-page", () => ({ useOpenAtlasPage: () => openLink }));
vi.mock("../hooks/use-open-chat-mention", () => ({ useOpenChatMention: () => openChat }));
vi.mock("../hooks/use-context-usage", () => ({ useContextUsage: () => null }));
vi.mock("../hooks/use-open-file-in-editor", () => ({ useOpenFileInEditor: () => vi.fn() }));
vi.mock("../hooks/use-open-composer-mention", () => ({ useOpenComposerMention: () => vi.fn() }));
vi.mock("../hooks/use-realtime-voice", () => ({
  useRealtimeVoice: () => ({ state: { phase: "idle", runId: null, muted: false } }),
}));

const chats = ["Fix login", "Login page design", "Login errors", "Login tests"].map((title, index) => (
  { runId: `run-${index + 1}`, title, providerId: "codex", context: index ? null : "Web app", updatedAt: index }));

function Location() {
  const { pathname, search } = useLocation();
  return <output data-testid="location">{pathname + search}</output>;
}

function renderComposer(
  mode?: "work" | "developer" | "chat",
  props?: Partial<ComponentProps<typeof WorkspaceInput>>,
  suggestions?: FollowUpAnchor["suggestions"],
) {
  const store = configureStore({ reducer: { workspace: workspaceReducer, appSettings: appSettingsReducer } });
  const runId = props?.followUpTurn?.runId ?? (suggestions ? props?.activeRun?.id : undefined);

  function Composer() {
    const [goal, setGoal] = useState("");
    const [followUpAnchor, setFollowUpAnchor] = useState<FollowUpAnchor | null>(null);
    const attachFollowUp = useCallback((element: HTMLDivElement | null) => {
      setFollowUpAnchor(element && runId ? { element, runId, suggestions } : null);
    }, []);
    return <>
      {runId && (
        <div data-testid="transcript">
          <p>The tests are configured.</p>
          <div ref={attachFollowUp} />
        </div>
      )}
      <div data-testid="composer">
        <WorkspaceInput goal={goal} onGoalChange={setGoal} onSubmit={() => {}} mode={mode}
          activeRun={undefined} isLoading={false} followUpAnchor={followUpAnchor} {...props} />
      </div>
    </>;
  }

  render(<Provider store={store}><MemoryRouter><KeyboardShortcutsProvider><Composer /></KeyboardShortcutsProvider><Location /></MemoryRouter></Provider>);
  return { store, user: userEvent.setup(), editor: screen.getByRole("textbox") };
}

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
  atlasQuery.mockReset().mockImplementation(({ query }, { skip }) => ({
    currentData: skip ? undefined : { items: !query || page.title.toLowerCase().includes(query.toLowerCase()) ? [{ saved: page }] : [] },
  }));
  chatsQuery.mockReset().mockImplementation(({ query, limit }, { skip }) => ({
    currentData: skip ? undefined : chats.filter((chat) => !query || chat.title.toLowerCase().includes(query.toLowerCase())).slice(0, limit),
  }));
  openLink.mockClear();
  openChat.mockClear();
  followUpQuery.mockReset().mockReturnValue({});
});

const sendFollowUpShortcut = {
  key: "Enter", code: "Enter", shiftKey: true,
  metaKey: resolveKeyboardShortcut("composer.sendFollowUp", {})?.startsWith("Command+"),
  ctrlKey: resolveKeyboardShortcut("composer.sendFollowUp", {})?.startsWith("Control+"),
};

it("attaches a selected word above the composer without changing the draft or its formatting", async () => {
  const { store, editor, user } = renderComposer("developer");
  await user.click(editor);
  await user.keyboard("What does this mean?");
  editor.blur();
  const item = { kind: "chat-selection", id: "one", text: "The" } as const;
  act(() => {
    store.dispatch(addContextItem(item));
    store.dispatch(addContextItem({ ...item, id: "duplicate" }));
  });
  expect(screen.getByRole("button", { name: "The" })).toBeTruthy();
  expect(editor.textContent).toBe("What does this mean?");
  expect(editor.querySelector("blockquote")).toBeNull();
  expect(document.activeElement).toBe(editor);
  await user.click(screen.getByRole("button", { name: "Remove selected text" }));
  expect(screen.queryByRole("button", { name: "The" })).toBeNull();
  expect(editor.textContent).toBe("What does this mean?");
});

describe("New chat focus", () => {
  it("focuses the draft on each visit without replacing the editor or losing text", async () => {
    const store = configureStore({ reducer: { workspace: workspaceReducer } });
    const draft = (visit: string, focused = true) => (
      <Provider store={store}>
        <KeyboardShortcutsProvider>
          <button>New chat</button>
          <PaneFocusContext.Provider value={focused}>
            <WorkspaceInput mode="developer" layout="centered" goal="Keep this draft"
              onGoalChange={vi.fn()} onSubmit={vi.fn()} activeRun={undefined} isLoading={false}
              isNewRunTabActive newChatFocusKey={visit} />
          </PaneFocusContext.Provider>
        </KeyboardShortcutsProvider>
      </Provider>
    );
    const view = render(draft("first"));
    const editor = screen.getByRole("textbox");
    await waitFor(() => expect(document.activeElement).toBe(editor));
    const button = screen.getByRole("button", { name: "New chat" });
    button.focus();
    view.rerender(draft("first"));
    await new Promise(requestAnimationFrame);
    expect(document.activeElement).toBe(button);
    view.rerender(draft("second"));
    await waitFor(() => expect(document.activeElement).toBe(editor));
    expect(editor.textContent).toBe("Keep this draft");
    expect(window.getSelection()?.isCollapsed).toBe(true);
    expect(window.getSelection()?.focusOffset).toBe(editor.childNodes.length);

    button.focus();
    view.rerender(draft("third", false));
    await new Promise(requestAnimationFrame);
    expect(document.activeElement).toBe(button);
  });
});

it("removes additional folder chips when the composer switches to an unsupported provider", () => {
  const store = configureStore({ reducer: { workspace: workspaceReducer } });
  const composer = (providerId: string) => (
    <Provider store={store}>
      <KeyboardShortcutsProvider>
        <WorkspaceInput mode="developer" providerId={providerId} goal="Keep this draft"
          onGoalChange={vi.fn()} onSubmit={vi.fn()} activeRun={undefined} isLoading={false}
          additionalDirectories={["/projects/extra"]} />
      </KeyboardShortcutsProvider>
    </Provider>
  );
  const view = render(composer("claude_code"));
  const folder = { name: "Remove access to /projects/extra" };
  expect(screen.getByRole("button", folder)).toBeTruthy();
  view.rerender(composer("codex"));
  expect(screen.getByRole("button", folder)).toBeTruthy();
  view.rerender(composer("antigravity"));
  expect(screen.queryByRole("button", folder)).toBeNull();
  expect(screen.getByRole("textbox").textContent).toBe("Keep this draft");
});

describe("dictation", () => {
  const listeners = new Set<(event: DictationEvent) => void>();
  const bridge = { start: vi.fn(), stop: vi.fn(), cancel: vi.fn(),
    onEvent: (listener: (event: DictationEvent) => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; } };
  const emit = (event: Record<string, unknown>) => act(() => {
    for (const listener of [...listeners]) listener({ id: bridge.start.mock.lastCall![0].id, ...event } as DictationEvent);
  });
  beforeEach(() => {
    for (const call of [bridge.start, bridge.stop, bridge.cancel]) call.mockReset().mockResolvedValue({ success: true });
    vi.stubGlobal("api", { dictation: bridge });
  });
  const renderDictation = (props?: Partial<ComponentProps<typeof WorkspaceInput>>) => {
    const view = renderComposer("work", props);
    view.store.dispatch(setDictationHintSeen(true));
    return view;
  };
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

  it("has no control where the system cannot dictate or in the floating composer", () => {
    renderComposer("work", { layout: "floating" });
    expect(screen.queryByRole("button", { name: "Dictate" })).toBeNull();
    cleanup();
    vi.stubGlobal("api", {});
    renderComposer("work");
    expect(screen.queryByRole("button", { name: "Dictate" })).toBeNull();
  });

  it("dictates in the middle of the draft and Enter sends the final words", async () => {
    const onSubmit = vi.fn();
    const { user, editor } = renderDictation({ onSubmit });
    await user.type(editor, "Fix now");
    window.getSelection()!.collapse(editor.firstChild, "Fix".length);
    await user.click(screen.getByRole("button", { name: "Dictate" }));
    emit({ type: "listening" });
    emit({ type: "transcript", text: "the tests" });
    expect(editor.textContent).toBe("Fix the tests now");
    fireEvent.keyDown(editor, { key: "Enter" });
    expect(onSubmit).not.toHaveBeenCalled();
    expect(bridge.stop).toHaveBeenCalledOnce();
    emit({ type: "done", text: "the test" });
    expect(editor.textContent).toBe("Fix the test now");
    expect(onSubmit).toHaveBeenCalledOnce();
  });

  it("explains the system language once before the first dictation and keeps the caret", async () => {
    const { user, editor, store } = renderComposer("work");
    await user.type(editor, "Fix now");
    window.getSelection()!.collapse(editor.firstChild, "Fix".length);
    await user.click(screen.getByRole("button", { name: "Dictate" }));
    expect(screen.getByRole("alertdialog", { name: "Dictation uses your system language" })).toBeTruthy();
    expect(bridge.start).not.toHaveBeenCalled();
    window.getSelection()!.removeAllRanges();
    await user.click(screen.getByRole("button", { name: "Continue" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(bridge.start).toHaveBeenCalledExactlyOnceWith({ id: expect.any(String), language: null });
    expect(store.getState().appSettings.dictationHintSeen).toBe(true);
    emit({ type: "listening" }); emit({ type: "done", text: "the tests" });
    expect(editor.textContent).toBe("Fix the tests now");
    await user.click(screen.getByRole("button", { name: "Dictate" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(bridge.start).toHaveBeenCalledTimes(2);
  });

  it("opens the language setting from the hint without listening", async () => {
    const { user } = renderComposer("work");
    await user.click(screen.getByRole("button", { name: "Dictate" }));
    await user.click(screen.getByRole("button", { name: "Open Settings" }));
    expect(screen.getByTestId("location").textContent).toBe("/settings?section=general&setting=dictation-language");
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(bridge.start).not.toHaveBeenCalled();
  });

  it("closes the hint on Escape without listening", async () => {
    const { user, store } = renderComposer("work");
    await user.click(screen.getByRole("button", { name: "Dictate" }));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Continue" })));
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(bridge.start).not.toHaveBeenCalled();
    expect(store.getState().appSettings.dictationHintSeen).toBe(true);
  });

  it("skips the hint when a language is already chosen", async () => {
    const { user, store } = renderComposer("work");
    store.dispatch(setDictationLanguage("tr-TR"));
    await user.click(screen.getByRole("button", { name: "Dictate" }));
    expect(bridge.start).toHaveBeenCalledExactlyOnceWith({ id: expect.any(String), language: "tr-TR" });
  });

  it("stops listening as soon as the user types", async () => {
    const { user, editor } = renderDictation();
    await user.click(screen.getByRole("button", { name: "Dictate" }));
    emit({ type: "listening" }); emit({ type: "transcript", text: "hello" });
    expect(screen.getByRole("button", { name: "Stop dictation" })).toBeTruthy();
    await user.type(editor, "!");
    expect(bridge.cancel).toHaveBeenCalledOnce();
    expect(editor.textContent).toBe("hello!");
    expect(screen.getByRole("button", { name: "Dictate" })).toBeTruthy();
  });

  it("keeps mentions intact around dictated words", async () => {
    const { user, editor } = renderDictation();
    await user.type(editor, "@road");
    await user.click(await screen.findByText("Product Roadmap"));
    await user.click(screen.getByRole("button", { name: "Dictate" }));
    emit({ type: "listening" }); emit({ type: "transcript", text: "needs a summary" });
    expect(editor.querySelector("[data-skill-chip]")?.textContent).toContain("Product Roadmap");
    expect(editor.textContent).toContain("needs a summary");
  });
});

describe("Codex follow-up suggestion", () => {
  const suggestion = "Run the focused tests.";
  const completedRun = {
    canResume: true,
    activeRun: { id: "codex-run", providerId: "codex", status: "succeeded", goal: "Check the tests" },
    followUpTurn: { id: 3, runId: "codex-run", status: "completed", endedAt: 1, metadata: { providerTurnId: "native-turn" } },
  } as const;
  beforeEach(() => {
    followUpQuery.mockImplementation((_turn, { skip }) => ({ currentData: skip ? undefined : suggestion }));
  });

  it("browses enabled providers without changing the inactive chat and stages a model until Enter", async () => {
    const onSubmit = vi.fn();
    const spaces = [{ id: "claude-space", providerId: "claude_code" }, { id: "codex-space", providerId: "codex" }] as Space[];
    const changeOriginal = vi.fn();
    const { user, editor, store } = renderComposer("developer", { ...completedRun, providerInactive: true,
      providerId: "cursor", activeRun: { ...completedRun.activeRun, providerId: "cursor" }, selectedModel: "Test Model",
      settingsConfig: { mode: "agent", fastMode: true }, onSettingsConfigChange: changeOriginal, onModelChange: changeOriginal,
      handoffTargets: { spaces, disabled: false }, onSubmit });
    store.dispatch(rememberRunSettings({ backendId: null, providerId: "codex", settings: {
      model: "old", config: { sandboxMode: "read-only", serviceTier: "fast" },
    } }));
    expect(screen.queryByRole("button", { name: "Permission mode" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Run the focused tests/ })).toBeNull();
    await user.type(editor, "Keep this draft");
    fireEvent.keyDown(editor, { key: "Enter", code: "Enter" });
    expect(editor.textContent).toBe("Keep this draft");
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Send prompt" }).disabled).toBe(true);
    await user.click(screen.getByText("Test Model"));
    const menu = screen.getByRole("menu", { name: "Model selection" });
    expect(menu.style.height).toBe("240px");
    expect(within(menu).getByRole("menuitemradio", { name: "Sonnet" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Cursor" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Codex" }));
    expect(within(menu).getByRole("menuitemradio", { name: "Astra" })).toBeTruthy();
    expect(screen.getByText("Test Model").closest("button")?.className).toContain("opacity-60");
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Send prompt" }).disabled).toBe(true);
    fireEvent.keyDown(menu, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    await user.click(screen.getByText("Test Model"));
    await user.click(screen.getByRole("button", { name: "Codex" }));
    fireEvent.mouseEnter(screen.getByRole("menuitemradio", { name: "Astra" }));
    fireEvent.click(screen.getByRole("menuitemradio", { name: /high/i }));
    expect(screen.getByRole("button", { name: /Astra\s*High/i }).className).not.toContain("opacity-60");
    const permission = screen.getByRole("button", { name: "Permission mode" });
    expect(permission.textContent).toContain("Read Only");
    await user.click(permission);
    await user.click(screen.getByRole("menuitemradio", { name: /Workspace Write/ }));
    await user.click(screen.getByRole("button", { name: "Speed: Fast" }));
    await user.click(screen.getByRole("menuitemradio", { name: "Standard" }));
    await user.click(screen.getByRole("button", { name: "Goal" }));
    expect(screen.getByRole("button", { name: "Speed: Standard" })).toBeTruthy();
    expect(onSubmit).not.toHaveBeenCalled();
    expect(changeOriginal).not.toHaveBeenCalled();
    expect(Object.values(store.getState().workspace.lastRunSettingsByProvider)[0]?.config).toMatchObject({
      sandboxMode: "read-only", serviceTier: "fast",
    });
    expect(editor.textContent).toBe("Keep this draft");
    fireEvent.keyDown(editor, { key: "Enter", code: "Enter" });
    expect(onSubmit).toHaveBeenCalledExactlyOnceWith(undefined, {
      handoff: { targetSpaceId: "codex-space", selection: { model: "gpt-astra", effort: "high", thinkingMode: true,
        config: { sandboxMode: "workspace-write", permissionProfile: "", serviceTier: "default", goalMode: true, planMode: false },
      } },
    });
  });

  it("uses only the chosen model's speed and permissions after changing handoff targets", async () => {
    const onSubmit = vi.fn();
    const spaces = [{ id: "claude-space", providerId: "claude_code" }, { id: "codex-space", providerId: "codex" }] as Space[];
    const { user, editor } = renderComposer("developer", { ...completedRun, providerInactive: true,
      activeRun: { ...completedRun.activeRun, providerId: "cursor" }, providerId: "cursor", selectedModel: "Auto",
      handoffTargets: { spaces, disabled: false }, onSubmit });
    await user.type(editor, "Continue here");
    await user.click(screen.getByText("Auto"));
    await user.click(screen.getByRole("menuitemradio", { name: "Sonnet" }));
    await user.click(screen.getByRole("button", { name: "Fast" }));
    await user.click(screen.getByRole("button", { name: "Permission mode" }));
    await user.click(screen.getByRole("menuitemradio", { name: /Ask permissions/ }));
    await user.click(screen.getByRole("button", { name: /Sonnet/ }));
    await user.click(screen.getByRole("button", { name: "Codex" }));
    expect(screen.getByRole("button", { name: "Permission mode" }).textContent).toContain("Ask");
    await user.click(screen.getByRole("menuitemradio", { name: "Astra" }));
    await user.click(screen.getByRole("button", { name: "Speed: Standard" }));
    await user.click(screen.getByRole("menuitemradio", { name: "Fast" }));
    await user.click(screen.getByRole("button", { name: "Permission mode" }));
    await user.click(screen.getByRole("menuitemradio", { name: /Read Only/ }));
    await user.click(screen.getByRole("button", { name: /Astra/ }));
    await user.click(screen.getByRole("menuitemradio", { name: "Standard only" }));
    expect(screen.queryByRole("button", { name: /Speed:/ })).toBeNull();
    expect(onSubmit).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Send prompt" }));
    expect(onSubmit).toHaveBeenCalledExactlyOnceWith(undefined, {
      handoff: { targetSpaceId: "codex-space", selection: { model: "standard", effort: "", thinkingMode: false,
        config: { sandboxMode: "read-only", permissionProfile: "", serviceTier: "default" },
      } },
    });
  });

  it("offers Edit next to the transcript bubble and opens an editable draft", async () => {
    const onSubmit = vi.fn();
    const { user, editor } = renderComposer("developer", { ...completedRun, onSubmit });

    const transcript = within(screen.getByTestId("transcript"));
    const edit = transcript.getByRole("button", { name: "Edit follow-up suggestion" });
    const bubble = transcript.getByRole("button", { name: /Run the focused tests/ });
    expect(bubble.classList.contains("[--user-bubble-tint:var(--color-codex)]")).toBe(true);
    expect(within(screen.getByTestId("composer")).queryByRole("button", { name: /Run the focused tests/ })).toBeNull();
    expect(transcript.getByText("The tests are configured.").compareDocumentPosition(bubble) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(edit.compareDocumentPosition(bubble) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await user.click(edit);
    expect(followUpQuery).toHaveBeenCalledWith({ runId: "codex-run", turnId: 3 }, expect.objectContaining({ skip: false }));
    expect(editor.textContent).toBe(suggestion);
    expect(screen.queryByRole("button", { name: "Edit follow-up suggestion" })).toBeNull();
    expect(onSubmit).not.toHaveBeenCalled();

    await user.clear(editor);
    await user.type(editor, "Run just the unit tests.");
    expect(editor.textContent).toBe("Run just the unit tests.");
    fireEvent.keyDown(editor, { key: "Enter", code: "Enter" });
    expect(onSubmit).toHaveBeenCalledExactlyOnceWith();
  });

  it("sends the bubble text by shortcut and leaves a typed draft alone", async () => {
    const onSubmit = vi.fn();
    const { user, editor } = renderComposer("developer", { ...completedRun, onSubmit });

    fireEvent.keyDown(editor, { ...sendFollowUpShortcut, isComposing: true });
    expect(onSubmit).not.toHaveBeenCalled();
    fireEvent.keyDown(editor, sendFollowUpShortcut);
    expect(onSubmit).toHaveBeenCalledExactlyOnceWith(suggestion);
    expect(editor.textContent).toBe("");

    await user.type(editor, "My own draft");
    fireEvent.keyDown(editor, sendFollowUpShortcut);
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(editor.textContent).toBe("My own draft");
  });

  it("sends the same prompt when the bubble is clicked", async () => {
    const onSubmit = vi.fn();
    const { user } = renderComposer("developer", { ...completedRun, onSubmit });
    await user.click(screen.getByRole("button", { name: /Run the focused tests/ }));
    expect(onSubmit).toHaveBeenCalledExactlyOnceWith(suggestion);
  });
});

describe("Claude follow-up suggestion", () => {
  const suggestion = { prompt: "Run the focused tests and report any failures.", label: "Run the focused tests" };
  const completedRun = {
    canResume: true, providerId: "claude_code",
    activeRun: { id: "claude-run", providerId: "claude_code", status: "succeeded", goal: "Check the tests" },
  } as const;

  beforeEach(() => { vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} }); });
  afterEach(() => { vi.unstubAllGlobals(); });

  it("shows the shared shortcut in the transcript and sends the full prompt", () => {
    const onSubmit = vi.fn();
    const { editor } = renderComposer("developer", { ...completedRun, onSubmit }, [suggestion]);
    const transcript = within(screen.getByTestId("transcript"));
    const bubble = transcript.getByRole("button", { name: suggestion.label });
    expect(bubble.classList.contains("[--user-bubble-tint:var(--color-claude)]")).toBe(true);
    expect(transcript.getByText("follow-up").nextElementSibling?.localName).toBe("kbd");

    fireEvent.keyDown(editor, sendFollowUpShortcut);
    expect(onSubmit).toHaveBeenCalledExactlyOnceWith(suggestion.prompt);
    expect(followUpQuery).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ skip: false }));
  });

  it("opens the full prompt for editing and protects an existing draft from the shortcut", async () => {
    const onSubmit = vi.fn();
    const { user, editor } = renderComposer("developer", { ...completedRun, onSubmit }, [suggestion]);
    const edit = within(screen.getByTestId("transcript")).getByRole("button", { name: "Edit follow-up suggestion" });

    await user.type(editor, "My draft.");
    fireEvent.keyDown(editor, sendFollowUpShortcut);
    await user.click(edit);

    expect(editor.textContent).toContain("My draft.");
    expect(editor.textContent).toContain(suggestion.prompt);
    expect(onSubmit).not.toHaveBeenCalled();

    fireEvent.keyDown(editor, { key: "Enter", code: "Enter" });
    expect(onSubmit).toHaveBeenCalledExactlyOnceWith();
  });

  it("still opens a draft when a Claude Mate's suggestion bubble is clicked", async () => {
    const onSubmit = vi.fn();
    const { user, editor } = renderComposer("work", { ...completedRun, assistantComposer: true, onSubmit }, [suggestion]);
    const bubble = screen.getByRole("button", { name: suggestion.label });

    expect(bubble.classList.contains("bg-mate-user-bubble")).toBe(true);
    await user.click(bubble);

    expect(editor.textContent).toBe(suggestion.prompt);
    expect(onSubmit).not.toHaveBeenCalled();
  });
});

describe("Work composer plugin suggestions", () => {
  it.each(["@", "/"])("selects an installed plugin from the %s menu", async (trigger) => {
    const { store, user, editor } = renderComposer();

    expect(screen.queryByRole("button", { name: "Plugins" })).toBeNull();
    expect(screen.queryByRole("menu", { name: "Context suggestions" })).toBeNull();

    await user.type(editor, `${trigger}demo`);
    await user.click(screen.getByRole("menuitem", { name: /Demo Plugin/ }));

    expect(store.getState().workspace.contextItems).toEqual([
      expect.objectContaining({ kind: "skill", name: plugin.name, scope: "plugin" }),
    ]);
    expect(screen.queryByRole("menu", { name: "Context suggestions" })).toBeNull();
  });

  it.each(["$", "#"])("leaves suggestions closed when typing %s", async (trigger) => {
    const { user, editor } = renderComposer();

    await user.type(editor, `${trigger}demo`);

    expect(screen.queryByRole("menu", { name: "Context suggestions" })).toBeNull();
  });
});

it("keeps issue numbers as plain text in the Code composer", async () => {
  const { store, user, editor } = renderComposer("developer");

  await user.type(editor, "Look at #42");

  expect(editor.textContent).toBe("Look at #42");
  expect(screen.queryByRole("menu", { name: "Context suggestions" })).toBeNull();
  expect(store.getState().workspace.contextItems).toEqual([]);
});

describe("Atlas page mentions", () => {
  it("adds a Search result to the existing draft and retires the handle when the chat changes", async () => {
    const { store, user, editor } = renderComposer("work");
    act(() => { store.dispatch(setComposerContextKey("chat-1")); });
    await user.type(editor, "Review the roadmap");
    const draft = getCurrentChatDraft()!;
    expect(draft.liveAtlasPages).toBe(true);
    const addition = { kind: "page", page: { pageId: page.id, title: page.title, icon: page.metadata.icon } } as const;
    act(() => { draft.add(addition); draft.add(addition); });

    expect(screen.getAllByRole("link", { name: page.title })).toHaveLength(1);
    expect(editor.textContent).toContain("Review the roadmap");
    expect(store.getState().workspace.contextItems).toEqual([{ kind: "atlas-page", ...addition.page }]);

    act(() => { store.dispatch(setComposerContextKey("chat-2")); });
    expect(getCurrentChatDraft()).not.toBe(draft);
    act(() => { draft.add(addition); });
    expect(store.getState().workspace.contextItems).toEqual([]);
  });

  it("searches saved pages, inserts an icon chip and passes the page ID as context", async () => {
    const { store, user, editor } = renderComposer();

    await user.type(editor, "Read @road");
    const option = await screen.findByRole("menuitem", { name: page.title });
    expect(option.textContent).toContain("🗺️");
    expect(atlasQuery).toHaveBeenLastCalledWith({ accountId: "account-1", type: "page", scope: "saved", query: "road" }, { skip: false });
    await user.click(option);

    const link = screen.getByRole("link", { name: page.title });
    expect(link.parentElement?.textContent).toContain("🗺️");
    expect(editor.textContent).toContain("Read");
    const context = store.getState().workspace.contextItems;
    expect(context).toEqual([{ kind: "atlas-page", pageId: page.id, title: page.title, icon: "emoji:🗺️" }]);
    expect(buildRunContextPayload(context).initialContext).toEqual([expect.objectContaining({
      kind: "note",
      ref: "/atlas/roadmap-1",
      content: expect.stringContaining('Use AtlasReadPage with pageId "roadmap-1"'),
    })]);

    await user.click(link);
    expect(openLink).toHaveBeenCalledExactlyOnceWith("roadmap-1");
    await user.click(screen.getByRole("button", { name: "Remove Product Roadmap" }));
    expect(store.getState().workspace.contextItems).toEqual([]);
  });

  it.each([["developer", "@"], ["chat", "@"], ["work", "/"]] as const)(
    "does not search Atlas in %s with the %s trigger",
    async (mode, trigger) => {
      const { user, editor } = renderComposer(mode);
      await user.type(editor, `${trigger}road`);
      expect(atlasQuery.mock.calls.every(([, options]) => options.skip)).toBe(true);
      expect(screen.queryByRole("menuitem", { name: page.title })).toBeNull();
    },
  );
});

describe("chat mentions", () => {
  beforeEach(() => {
    const none = vi.fn().mockResolvedValue({ success: true, data: [] });
    vi.stubGlobal("api", { fileExplorer: { listDir: none, searchFiles: none } });
  });
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

  it("searches chats, inserts a chip, opens it and passes only a pointer as context", async () => {
    const { store, user, editor } = renderComposer("developer", { workspacePath: "/repo" });
    await user.type(editor, "Continue @fix");
    await user.click(await screen.findByRole("menuitem", { name: /Fix login.*Web app/ }));
    expect(chatsQuery).toHaveBeenLastCalledWith({ accountId: "account-1", query: undefined, workspacePath: "/repo", collectionId: undefined, limit: 3 }, { skip: true });
    expect(chatsQuery).toHaveBeenCalledWith({ accountId: "account-1", query: "fix", workspacePath: "/repo", collectionId: undefined, limit: 5 }, { skip: false });

    const chip = screen.getByRole("link", { name: "Fix login" });
    const context = store.getState().workspace.contextItems;
    expect(context).toEqual([{ kind: "chat", runId: "run-1", title: "Fix login", providerId: "codex" }]);
    expect(buildRunContextPayload(context).initialContext).toEqual([
      { kind: "note", ref: "Fix login", metadata: { source: "chat_mention", runId: "run-1", title: "Fix login", providerId: "codex" } }]);

    await user.click(chip);
    expect(openChat).toHaveBeenCalledExactlyOnceWith("run-1");
    await user.click(screen.getByRole("button", { name: "Remove Fix login" }));
    expect(store.getState().workspace.contextItems).toEqual([]);
  });

  it("places an open chat by its own project and a new Work chat by the selected collection", async () => {
    const run = { id: "open-chat", mode: "work", status: "succeeded" } as ComponentProps<typeof WorkspaceInput>["activeRun"];
    const { user, editor } = renderComposer("work", { activeRun: run, workspacePath: "/repo" });
    await user.type(editor, "@");
    expect(chatsQuery).toHaveBeenLastCalledWith({ accountId: "account-1", query: undefined, runId: "open-chat", limit: 3 }, { skip: false });
    cleanup();

    const next = renderComposer("work");
    act(() => { next.store.dispatch(setSelectedCollectionId("thesis")); });
    await next.user.type(next.editor, "@");
    expect(chatsQuery.mock.lastCall?.[0]).toMatchObject({ collectionId: "thesis" });
  });

  it("stops at three chats and says why", async () => {
    const toastError = vi.spyOn(toast, "error").mockReturnValue("toast");
    const { store, user, editor } = renderComposer("chat");
    for (const title of ["Fix login", "Login page design", "Login errors", "Login tests"]) {
      await user.type(editor, `@${title.split(" ").at(-1)}`);
      await user.click(await screen.findByRole("menuitem", { name: new RegExp(title) }));
    }
    expect(store.getState().workspace.contextItems).toHaveLength(3);
    expect(toastError).toHaveBeenCalledExactlyOnceWith("Mention up to 3 chats in one message.");
    toastError.mockRestore();
  });

  it.each([
    ["the / menu", "/", {}],
    ["a Mate chat", "@", { assistantComposer: true }],
    ["the image creator", "@", { attachmentMode: "images" }],
    ["a chat synced from another computer", "@", { activeRun: { id: "synced", mode: "work", status: "succeeded", isReplica: true } }],
  ] as Array<[string, string, Partial<ComponentProps<typeof WorkspaceInput>>]>)("does not offer chats in %s", async (_label, trigger, props) => {
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
    const { user, editor } = renderComposer("work", props);
    await user.type(editor, `${trigger}login`);
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(chatsQuery.mock.calls.every(([, options]) => options.skip)).toBe(true);
    expect(screen.queryByText("Chats")).toBeNull();
  });
});

describe("sent prompt recall", () => {
  const sent = (...prompts: Array<string | [string, Record<string, unknown>]>) => collectSentPrompts(prompts.map((entry, index) => {
    const [content, metadata] = typeof entry === "string" ? [entry, {}] : entry;
    return { id: `prompt-${index}`, type: "artifact" as const, content, timestamp: new Date(index),
      metadata: { kind: "user-prompt", source: "user", ...metadata } };
  }));
  const press = (editor: HTMLElement, key: "ArrowUp" | "ArrowDown") => fireEvent.keyDown(editor, { key });

  it("steps back through the chat's prompts and forward to an empty composer", async () => {
    const { user, editor } = renderComposer("work", { sentPrompts: sent("first", "second", "third") });
    await user.click(editor);
    const seen = (["ArrowUp", "ArrowUp", "ArrowUp", "ArrowUp", "ArrowDown", "ArrowDown", "ArrowDown", "ArrowDown"] as const)
      .map((key) => { press(editor, key); return editor.textContent; });
    expect(seen).toEqual(["third", "second", "first", "first", "second", "third", "", ""]);
  });

  it("holds the oldest prompt and its caret instead of passing the arrow on", async () => {
    const { user, editor } = renderComposer("work", { sentPrompts: sent("only") });
    await user.click(editor);
    // fireEvent returns false once the default action is prevented.
    expect([press(editor, "ArrowUp"), press(editor, "ArrowUp"), press(editor, "ArrowDown"), press(editor, "ArrowDown")])
      .toEqual([false, false, false, true]);
  });

  it("never replaces typed text, and an edited prompt becomes a draft", async () => {
    const { user, editor } = renderComposer("work", { sentPrompts: sent("first", "second") });
    await user.type(editor, "draft");
    press(editor, "ArrowUp");
    expect(editor.textContent).toBe("draft");
    await user.clear(editor);
    press(editor, "ArrowUp");
    expect(editor.textContent).toBe("second");
    await user.type(editor, "!");
    press(editor, "ArrowUp");
    press(editor, "ArrowDown");
    expect(editor.textContent).toBe("second!");
  });

  it("brings a prompt's mentions back as chips and drops them on the next step", async () => {
    const a = { path: "/repo/a.ts", type: "file" }, b = { path: "/repo/b.ts", type: "file" };
    const { store, user, editor } = renderComposer("developer", { sentPrompts: sent(
      "plain", ["Compare @/repo/a.ts", { files: [a] }], ["Use $demo on @/repo/a.ts and @/repo/b.ts", { files: [a, b], skills: [{ name: "demo" }] }]) });
    const context = () => store.getState().workspace.contextItems.map((item) => item.kind === "file" ? item.fullPath : item.kind === "skill" ? item.name : item.kind);
    const chips = () => [...editor.querySelectorAll("[data-file-chip]")].map((chip) => chip.getAttribute("data-file-path"));
    await user.click(editor);

    press(editor, "ArrowUp");
    expect(context().sort()).toEqual(["/repo/a.ts", "/repo/b.ts", "demo"]);
    expect(chips()).toEqual(["/repo/a.ts", "/repo/b.ts"]);
    expect(editor.querySelectorAll("[data-skill-chip]")).toHaveLength(1);

    press(editor, "ArrowUp");
    expect(chips()).toEqual(["/repo/a.ts"]);
    expect(context()).toEqual(["/repo/a.ts"]);
    // The prompt ends in a mention; its menu must not take the next arrow.
    expect(screen.queryByRole("menu", { name: "Context suggestions" })).toBeNull();

    press(editor, "ArrowUp");
    expect(editor.textContent).toBe("plain");
    expect(context()).toEqual([]);

    press(editor, "ArrowDown");
    expect(chips()).toEqual(["/repo/a.ts"]);
    expect(context()).toEqual(["/repo/a.ts"]);
  });

  it("does not continue a recall in another chat that holds the same text", async () => {
    const { store, user, editor } = renderComposer("work", { sentPrompts: sent("first", "second") });
    act(() => { store.dispatch(setComposerContextKey("chat-1")); });
    await user.click(editor);
    press(editor, "ArrowUp");
    expect(editor.textContent).toBe("second");
    act(() => { store.dispatch(setComposerContextKey("chat-2")); });
    press(editor, "ArrowUp");
    expect(editor.textContent).toBe("second");
  });

  it.each([
    ["a queued message is being edited", { runQueue: { editing: true, queue: undefined, onCancelEdit: () => {} } as never }],
    ["an approval covers the composer", { suspended: true }],
    ["the composer is disabled", { disabled: true }],
  ])("stays off while %s", async (_name, props) => {
    const { editor } = renderComposer("work", { sentPrompts: sent("first"), ...props });
    editor.focus();
    window.getSelection()!.collapse(editor, 0);
    press(editor, "ArrowUp");
    expect(editor.textContent).toBe("");
  });
});
