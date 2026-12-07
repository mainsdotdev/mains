// @vitest-environment jsdom

import { useCallback, useState, type ComponentProps } from "react";
import { configureStore } from "@reduxjs/toolkit";
import { Provider } from "react-redux";
import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import workspaceReducer from "@/lib/redux/slices/workspaceSlice";
import { KeyboardShortcutsProvider } from "@/providers/keyboard-shortcuts-provider";
import { resolveKeyboardShortcut } from "../../../../shared/keyboard-shortcuts";
import { buildRunContextPayload } from "../lib/run-context-payload";
import { WorkspaceInput } from "./workspace-input";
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
  useListProjectIssuesQuery: () => ({}),
}));
vi.mock("@/lib/redux/api/assistantsApi", () => ({ useAssistantOverviewQuery: () => ({}) }));
vi.mock("@/lib/redux/api/atlasApi", () => ({ useAtlasLibraryQuery: atlasQuery }));
vi.mock("@/lib/redux/api/shellApi", () => ({ useGetMentionableAppsQuery: () => ({}) }));
vi.mock("@/lib/redux/api/providersApi", async (load) => ({
  ...await load<typeof import("@/lib/redux/api/providersApi")>(),
  useGetProviderByIdQuery: () => ({ currentData: { isEnabled: true, config: {} } }),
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
vi.mock("../hooks/use-provider-models", () => ({
  useProviderModels: () => ({
    selectedModelDisplayName: "Test Model",
    modelDisplayNames: ["Test Model"],
    modelEffortLevelsByDisplayName: {},
    providerCommands: [],
    providerSkills: [plugin],
  }),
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

describe("Atlas page mentions", () => {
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
