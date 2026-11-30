// @vitest-environment jsdom

import { useState } from "react";
import { configureStore } from "@reduxjs/toolkit";
import { Provider } from "react-redux";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import workspaceReducer from "@/lib/redux/slices/workspaceSlice";
import { buildRunContextPayload } from "../lib/run-context-payload";
import { WorkspaceInput } from "./workspace-input";

const { space, plugin, page, openLink, atlasQuery } = vi.hoisted(() => ({
  space: { id: "work-space", mode: "work", providerId: "codex" },
  plugin: { name: "demo-plugin", displayName: "Demo Plugin", scope: "plugin" },
  page: { id: "roadmap-1", kind: "page", title: "Product Roadmap", metadata: { icon: "emoji:🗺️" } },
  openLink: vi.fn(),
  atlasQuery: vi.fn(),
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
vi.mock("@/features/atlas/hooks/use-open-atlas-page", () => ({ useOpenAtlasPage: () => openLink }));
vi.mock("@/providers/keyboard-shortcuts-provider", () => ({
  useKeyboardShortcut: () => {},
  useKeyboardShortcutBinding: () => null,
}));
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

function renderComposer(mode?: "work" | "developer" | "chat") {
  const store = configureStore({ reducer: { workspace: workspaceReducer } });

  function Composer() {
    const [goal, setGoal] = useState("");
    return <WorkspaceInput goal={goal} onGoalChange={setGoal} onSubmit={() => {}} mode={mode}
      activeRun={undefined} isLoading={false} />;
  }

  render(<Provider store={store}><Composer /></Provider>);
  return { store, user: userEvent.setup(), editor: screen.getByRole("textbox") };
}

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
  atlasQuery.mockReset().mockImplementation(({ query }, { skip }) => ({
    currentData: skip ? undefined : { items: !query || page.title.toLowerCase().includes(query.toLowerCase()) ? [{ saved: page }] : [] },
  }));
  openLink.mockClear();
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
