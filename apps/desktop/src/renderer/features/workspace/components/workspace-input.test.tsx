// @vitest-environment jsdom

import { useCallback, useState, type ComponentProps } from "react";
import { configureStore } from "@reduxjs/toolkit";
import { Provider } from "react-redux";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import workspaceReducer, { rememberRunSettings, setComposerContextKey } from "@/lib/redux/slices/workspaceSlice";
import { KeyboardShortcutsProvider } from "@/providers/keyboard-shortcuts-provider";
import { PaneFocusContext } from "@/hooks/pane-context";
import { resolveKeyboardShortcut } from "../../../../shared/keyboard-shortcuts";
import { buildRunContextPayload } from "../lib/run-context-payload";
import { getCurrentChatDraft } from "../hooks/use-current-chat-draft";
import { WorkspaceInput } from "./workspace-input";
import type { Space } from "@/lib/redux/api/spaceApi";
import type { FollowUpAnchor } from "./follow-up-suggestion";

const { space, plugin, page, openLink, atlasQuery, followUpQuery } = vi.hoisted(() => ({
  space: { id: "work-space", mode: "work", providerId: "codex" },
  plugin: { name: "demo-plugin", displayName: "Demo Plugin", scope: "plugin" },
  page: { id: "roadmap-1", kind: "page", title: "Product Roadmap", metadata: { icon: "emoji:🗺️" } },
  openLink: vi.fn(),
  atlasQuery: vi.fn(),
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
}));
vi.mock("@/lib/platform", async (load) => ({ ...await load<typeof import("@/lib/platform")>(), isElectron: true }));
vi.mock("@/features/atlas/hooks/use-open-atlas-page", () => ({ useOpenAtlasPage: () => openLink }));
vi.mock("../hooks/use-context-usage", () => ({ useContextUsage: () => null }));
vi.mock("../hooks/use-open-file-in-editor", () => ({ useOpenFileInEditor: () => vi.fn() }));
vi.mock("../hooks/use-open-composer-mention", () => ({ useOpenComposerMention: () => vi.fn() }));
vi.mock("../hooks/use-realtime-voice", () => ({
  useRealtimeVoice: () => ({ state: { phase: "idle", runId: null, muted: false } }),
}));

function renderComposer(
  mode?: "work" | "developer" | "chat",
  props?: Partial<ComponentProps<typeof WorkspaceInput>>,
  suggestions?: FollowUpAnchor["suggestions"],
) {
  const store = configureStore({ reducer: { workspace: workspaceReducer } });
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

  render(<Provider store={store}><KeyboardShortcutsProvider><Composer /></KeyboardShortcutsProvider></Provider>);
  return { store, user: userEvent.setup(), editor: screen.getByRole("textbox") };
}

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
  atlasQuery.mockReset().mockImplementation(({ query }, { skip }) => ({
    currentData: skip ? undefined : { items: !query || page.title.toLowerCase().includes(query.toLowerCase()) ? [{ saved: page }] : [] },
  }));
  openLink.mockClear();
  followUpQuery.mockReset().mockReturnValue({});
});

const sendFollowUpShortcut = {
  key: "Enter", code: "Enter", shiftKey: true,
  metaKey: resolveKeyboardShortcut("composer.sendFollowUp", {})?.startsWith("Command+"),
  ctrlKey: resolveKeyboardShortcut("composer.sendFollowUp", {})?.startsWith("Control+"),
};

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
