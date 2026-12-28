// @vitest-environment jsdom
import { useState, type ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { configureStore } from "@reduxjs/toolkit";
import { Provider } from "react-redux";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import atlasReducer, { updateAtlasPageChat } from "@/lib/redux/slices/atlasSlice";
import workspaceReducer, { addContextItem, setComposerContextKey } from "@/lib/redux/slices/workspaceSlice";
import { clearTransientUploads } from "@/features/workspace/hooks/use-transient-uploads";
import type { RunEvent } from "@/features/workspace/types";
import { AtlasPageChat } from "./atlas-page-chat";
import { CompanionContext } from "@/hooks/pane-context";
import { useActiveSpace } from "@/hooks/use-active-space";

const mocks = vi.hoisted(() => ({
  execute: vi.fn(), continue: vi.fn(), abort: vi.fn(), beforeSend: vi.fn(), jump: vi.fn(),
  handoff: vi.fn(),
  providers: ["claude_code", "codex", "cursor"].map((id) => ({ id, isEnabled: true })),
  spaces: [{ id: "work-space", accountId: "account", name: "Codex Work", mode: "work", providerId: "codex", model: "test-model" }],
  runId: null as string | null,
  runMode: "work",
  runProviderId: "codex",
  runSpaceId: "work-space",
  activeSpaceId: undefined as string | undefined,
  selection: undefined as unknown,
  getState: vi.fn(), invoke: vi.fn(),
  chatProvider: vi.fn(),
  chatMode: vi.fn(),
  pageRuns: [] as Array<{ id: string; accountId: string; providerId: string; spaceId: string; mode: string; status?: string; title: string; configSnapshot: Record<string, unknown> }>,
  events: [] as RunEvent[],
  historyLoading: false,
  historyError: undefined as unknown,
  listPageRuns: vi.fn(),
  settings: { model: "test-model", config: { modelReasoningEffort: "medium", serviceTier: "" } },
  provider: { defaultModel: "test-model", config: { modelReasoningEffort: "medium", serviceTier: "" } },
  models: [
    { id: "test-model", displayName: "Test Model", supportedEffortLevels: ["low", "medium", "high"], supportsFastMode: true, serviceTiers: [{ id: "fast", name: "Fast" }] },
    { id: "other-model", displayName: "Other Model", supportedEffortLevels: ["low", "medium", "high"], supportsFastMode: true, serviceTiers: [{ id: "fast", name: "Fast" }] },
  ],
  empty: [],
}));
vi.mock("@/lib/redux", () => ({ store: { getState: () => mocks.getState() } }));
vi.mock("@/features/workspace/hooks/use-workspace-runs", () => ({
  useWorkspaceRuns: (_workspace: unknown, _provider: unknown, _mode: unknown, _run: unknown, _prefetch: unknown, selection: unknown) => {
    mocks.chatProvider(useActiveSpace().activeSpace?.providerId);
    mocks.chatMode(_mode);
    mocks.selection = selection;
    const savedRun = mocks.pageRuns.find((run) => run.id === _run);
    const runId = savedRun?.id ?? (_run === mocks.runId ? mocks.runId : null);
    const initialRun = runId ? { id: runId, mode: mocks.runMode, providerId: mocks.runProviderId, spaceId: mocks.runSpaceId, status: "succeeded", goal: "Edit page",
      model: mocks.settings.model, configSnapshot: { atlasPageId: "one", conversationSettings: mocks.settings }, ...savedRun } : undefined;
    // The routed chat can update before the recent list refetches.
    const [updated, setUpdated] = useState<typeof initialRun>();
    const routedRun = updated?.id === runId ? updated : initialRun;
    const activeRun = !_provider || routedRun?.providerId === _provider ? routedRun : undefined;
    return { runsLoaded: true, runs: activeRun ? [activeRun] : [], activeRunId: runId, activeRun,
      setRuns: (change: (runs: typeof activeRun[]) => typeof activeRun[]) => setUpdated(change([activeRun])[0]),
      currentEvents: mocks.events, currentTurns: [], eventsEndRef: { current: null }, history: undefined,
      isLoading: false, error: null, executeRun: mocks.execute, continueRun: mocks.continue };
  },
}));
vi.mock("@/features/workspace/hooks/use-tool-approval", () => ({ useToolApproval: () => ({ pendingApprovals: [], respond: vi.fn() }) }));
vi.mock("@/features/workspace/hooks/use-jump-to-run", () => ({ useJumpToRun: () => mocks.jump }));
vi.mock("@/features/workspace/hooks/use-plugin-logos", () => ({ PluginLogoProvider: ({ children }: { children: ReactNode }) => children }));
vi.mock("@/features/workspace/components/workspace-events", () => ({ WorkspaceEvents: () => <div>Page conversation</div> }));
vi.mock("@/features/workspace/components/tools/tool-approval-dialog", () => ({ ToolApprovalDialog: () => null }));
vi.mock("@/lib/redux/api", () => ({
  useGetAccountQuery: () => ({ data: undefined }),
  useGetAppSettingsQuery: () => ({ data: { activeSpaceId: mocks.activeSpaceId ?? mocks.spaces[0]?.id }, isLoading: false }),
  useGetSpacesQuery: () => ({ data: mocks.spaces, isLoading: false }),
  useAbortRunMutation: () => [mocks.abort],
  useListRecentRunsQuery: (options: { accountId: string; atlasPageId: string }) => {
    mocks.listPageRuns(options);
    return { currentData: mocks.historyLoading || mocks.historyError ? undefined : mocks.pageRuns.filter((run) =>
      run.accountId === options.accountId
      && run.mode === "work" && run.configSnapshot.atlasPageId === options.atlasPageId),
      isLoading: mocks.historyLoading, isFetching: mocks.historyLoading, error: mocks.historyError };
  },
  useGetProviderAccountInfoQuery: () => ({ data: undefined }),
}));
vi.mock("@/lib/redux/api/assistantsApi", () => ({ useAssistantOverviewQuery: () => ({ currentData: undefined }) }));
vi.mock("@/lib/redux/api/accountApi", () => ({ useGetAccountQuery: () => ({}) }));
vi.mock("@/lib/redux/api/atlasApi", () => ({ useAtlasLibraryQuery: () => ({}) }));
vi.mock("@/lib/redux/api/providersApi", () => ({
  useGetProvidersByKindQuery: () => ({ data: mocks.providers }),
  useGetProviderRateLimitsQuery: () => ({}),
  useGetProviderByIdQuery: () => ({ data: mocks.provider, currentData: mocks.provider }),
  useGetProviderModelsQuery: () => ({ data: mocks.models, currentData: mocks.models }),
  useGetProviderCommandsQuery: () => ({ data: mocks.empty, currentData: mocks.empty }),
  useGetProviderSkillsQuery: () => ({ data: mocks.empty, currentData: mocks.empty }),
}));
vi.mock("@/lib/transport", () => ({ onTransportChange: () => () => {},
  getTransport: () => "test-transport",
  appApi: { runs: { handoffInPlace: mocks.handoff } },
  appEvents: { providers: { onModelsUpdated: () => () => {} } },
}));
vi.mock("@/providers/keyboard-shortcuts-provider", () => ({ useKeyboardShortcut: () => {}, useKeyboardShortcutBinding: () => null }));
vi.mock("@/features/workspace/hooks/use-realtime-voice", () => ({
  useRealtimeVoice: () => ({ state: { phase: "idle", runId: null, muted: false } }),
}));
vi.mock("@/features/workspace/hooks/use-context-usage", () => ({ useContextUsage: () => null }));
vi.mock("@/features/workspace/hooks/use-open-file-in-editor", () => ({ useOpenFileInEditor: () => vi.fn() }));
vi.mock("@/hooks/use-document-viewer", () => ({ useDocumentViewer: () => ({ open: vi.fn() }) }));
vi.mock("@/features/workspace/components/unified-context-dropdown", () => ({ UnifiedContextDropdown: () => null }));
vi.mock("@/features/workspace/lib/conversation-settings-writer", () => ({
  persistConversationSettings: (...args: unknown[]) => mocks.invoke(...args),
  waitForConversationSettings: async () => {},
  hasPendingConversationSettings: () => false,
}));

function typeInstruction(text: string) {
  const input = screen.getByRole("textbox", { name: "Page instruction" });
  input.textContent = text;
  fireEvent.input(input);
}
function SpaceMode() {
  return <output data-testid="saved-space-mode">{useActiveSpace().activeSpace?.mode}</output>;
}

function setup(starter = false, companion = false) {
  const store = configureStore({ reducer: { atlas: atlasReducer, workspace: workspaceReducer, backends: () => ({ activeBackendId: null }) } });
  if (companion) store.dispatch(setComposerContextKey("primary"));
  if (starter) store.dispatch(updateAtlasPageChat({ ownerKey: '["local","account"]', id: "one", patch: { draft: "Create a page about ", mode: "details" } }));
  mocks.getState.mockImplementation(() => store.getState());
  const tree = (id: string) => <Provider store={store}><MemoryRouter>
    <SpaceMode />
    <CompanionContext.Provider value={companion}>
      <AtlasPageChat accountId="account" id={id} title={`Page ${id}`} collectionId="project" disabled={false} beforeSend={mocks.beforeSend} />
    </CompanionContext.Provider>
  </MemoryRouter></Provider>;
  const result = render(tree("one"));
  return { store, switchPage: (id: string) => result.rerender(tree(id)) };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.handoff.mockReset();
  mocks.runId = null;
  mocks.runMode = "work";
  mocks.runProviderId = "codex";
  mocks.runSpaceId = "work-space";
  mocks.activeSpaceId = undefined;
  mocks.pageRuns = [];
  mocks.events = [];
  mocks.historyLoading = false;
  mocks.historyError = undefined;
  mocks.spaces = [{ id: "work-space", accountId: "account", name: "Codex Work", mode: "work", providerId: "codex", model: "test-model" }];
  mocks.settings = { model: "test-model", config: { modelReasoningEffort: "medium", serviceTier: "" } };
  mocks.invoke.mockResolvedValue(undefined);
  mocks.beforeSend.mockResolvedValue(true);
  mocks.execute.mockImplementation(async (...args: unknown[]) => {
    mocks.settings = args[8] as typeof mocks.settings;
    mocks.runId = "page-run";
    mocks.runMode = "work";
    mocks.runProviderId = args[2] as string;
    mocks.runSpaceId = mocks.spaces.find((space) => space.providerId === args[2])!.id;
    return mocks.runId;
  });
  mocks.continue.mockResolvedValue(true);
});
afterEach(() => {
  cleanup();
  for (const id of ["one", "two"]) for (const space of mocks.spaces) clearTransientUploads(JSON.stringify(["local", "atlas-page", "account", id, space.id]));
});

function existingPageChat(status = "succeeded") {
  mocks.spaces.push(
    { ...mocks.spaces[0], id: "claude-chat", mode: "chat", name: "Claude Chat", providerId: "claude_code" },
    { ...mocks.spaces[0], id: "claude-work", name: "Claude Work", providerId: "claude_code" },
  );
  const run = { id: "saved-run", accountId: "account", providerId: "codex", spaceId: "work-space",
    mode: "work", status, title: "Outline", configSnapshot: { atlasPageId: "one", conversationSettings: mocks.settings } };
  mocks.pageRuns = [run];
  const updated = { ...run, providerId: "claude_code", spaceId: "claude-work", model: "other-model",
    configSnapshot: { atlasPageId: "one", handoffPending: true, conversationSettings: { model: "other-model", config: {} } } };
  mocks.handoff.mockResolvedValue({ success: true, data: updated });
  return { ...setup(true), updated };
}

describe("Atlas floating page chat", () => {
  it("browses active models on an archived Page chat and only hands off on send", async () => {
    const view = existingPageChat();
    mocks.spaces = mocks.spaces.map((space) => ({ ...space, isArchived: space.providerId === "codex" }));
    view.switchPage("one");
    typeInstruction("Continue the outline");
    const send = () => screen.getByRole<HTMLButtonElement>("button", { name: "Send page instruction" });
    expect(send().disabled).toBe(true);
    expect(screen.queryByText(/disabled/i)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Model and effort" }));
    expect(screen.queryByRole("button", { name: "Codex" })).toBeNull();
    expect(screen.getByRole("menuitemradio", { name: "Other Model" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Claude" }));
    expect(send().disabled).toBe(true);
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Other Model" }));
    expect(send().disabled).toBe(false);
    expect(screen.queryByRole("button", { name: "Permission mode" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Fast" }));
    expect(mocks.handoff).not.toHaveBeenCalled();
    expect(mocks.beforeSend).not.toHaveBeenCalled();
    expect(mocks.invoke).not.toHaveBeenCalled();
    mocks.beforeSend.mockResolvedValueOnce(false);
    await act(async () => fireEvent.click(send()));
    expect(mocks.handoff).not.toHaveBeenCalled();
    fireEvent.click(send());
    await waitFor(() => expect(mocks.continue).toHaveBeenCalledOnce());
    expect(mocks.handoff).toHaveBeenCalledExactlyOnceWith({
      runId: "saved-run", sourceProviderId: "codex", targetSpaceId: "claude-work",
      selection: { model: "other-model", effort: "medium", thinkingMode: true, config: { fastMode: true } },
    });
    expect(mocks.continue.mock.calls[0].slice(0, 3)).toEqual(["saved-run", "Continue the outline", "other-model"]);
    expect(mocks.execute).not.toHaveBeenCalled();
  });

  it("offers a provider settings shortcut when no Page chat target is enabled", () => {
    const view = existingPageChat();
    mocks.spaces = mocks.spaces.map((space) => ({ ...space, isArchived: true }));
    view.switchPage("one");
    fireEvent.click(screen.getByRole("button", { name: "Model and effort" }));
    expect(screen.getByRole("link", { name: "Enable a provider" }).getAttribute("href")).toBe("/settings?section=codex");
    expect(mocks.handoff).not.toHaveBeenCalled();
  });

  it("hands off an existing Page chat in place and sends the draft only on the next message", async () => {
    const view = existingPageChat();
    typeInstruction("Shorten the outline");
    fireEvent.click(screen.getByRole("button", { name: "Upload file" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Documents" }));
    const file = new File(["intro"], "notes.txt", { type: "text/plain" });
    fireEvent.change(screen.getByLabelText("Upload files"), { target: { files: [file] } });
    fireEvent.click(screen.getByRole("button", { name: "Model and effort" }));
    fireEvent.click(screen.getByRole("button", { name: "Handoff to Claude" }));
    await waitFor(() => expect(mocks.handoff).toHaveBeenCalledWith({
      runId: "saved-run", sourceProviderId: "codex", targetSpaceId: "claude-work",
    }));
    expect((await screen.findByRole("button", { name: "Claude" })).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: "Handoff to Codex" })).toBeTruthy();
    expect(view.store.getState().atlas.byOwner['["local","account"]'].chats.one).toMatchObject({
      draft: "Shorten the outline", runId: "saved-run", spaceId: "claude-work",
    });
    expect(screen.getByText("notes.txt")).toBeTruthy();
    expect(mocks.beforeSend).not.toHaveBeenCalled();
    expect(mocks.continue).not.toHaveBeenCalled();
    expect(mocks.execute).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Send page instruction" }));
    await waitFor(() => expect(mocks.continue).toHaveBeenCalledOnce());
    const args = mocks.continue.mock.calls[0];
    expect(args.slice(0, 3)).toEqual(["saved-run", "Shorten the outline", "other-model"]);
    expect(args[3][0].name).toBe("notes.txt");
    expect(args[8]).toBe("one");
    expect(mocks.execute).not.toHaveBeenCalled();
  });

  it("moves only the originating Page's attachments when handoff finishes on another Page", async () => {
    const view = existingPageChat();
    let finish!: () => void;
    mocks.handoff.mockImplementation(() => new Promise((resolve) => {
      finish = () => resolve({ success: true, data: view.updated });
    }));
    const file = { kind: "file" as const, type: "file" as const, name: "first.txt", fullPath: "/first.txt" };
    const app = { kind: "mcp-app" as const, id: "context", sessionId: "app", appName: "App", updateId: "update", label: "App context", hidden: false };
    act(() => {
      view.store.dispatch(addContextItem(file));
      view.store.dispatch(addContextItem(app));
    });
    fireEvent.click(screen.getByRole("button", { name: "Model and effort" }));
    fireEvent.click(screen.getByRole("button", { name: "Handoff to Claude" }));
    await waitFor(() => expect(mocks.handoff).toHaveBeenCalledOnce());
    view.switchPage("two");
    const otherFile = { ...file, name: "second.txt", fullPath: "/second.txt" };
    act(() => view.store.dispatch(addContextItem(otherFile)));
    await act(async () => finish());
    const { workspace } = view.store.getState();
    expect(workspace.contextItems).toEqual([otherFile]);
    expect(workspace.contextItemsByKey['["local","atlas-page","account","one","work-space"]']).toEqual([app]);
    mocks.pageRuns = [view.updated];
    view.switchPage("one");
    expect(view.store.getState().workspace.contextItems).toEqual([file]);
    expect(mocks.chatProvider).toHaveBeenLastCalledWith("claude_code");
    expect(mocks.execute).not.toHaveBeenCalled();
    expect(mocks.continue).not.toHaveBeenCalled();
  });

  it("follows a handoff made elsewhere without opening a new Page chat", async () => {
    const view = existingPageChat();
    typeInstruction("Resume on Claude");
    mocks.pageRuns = [view.updated];
    view.switchPage("one");
    expect(mocks.chatProvider).toHaveBeenLastCalledWith("claude_code");
    fireEvent.click(screen.getByRole("button", { name: "Send page instruction" }));
    await waitFor(() => expect(mocks.continue.mock.calls[0]?.slice(0, 3)).toEqual(["saved-run", "Resume on Claude", "other-model"]));
    expect(mocks.handoff).not.toHaveBeenCalled();
    expect(mocks.execute).not.toHaveBeenCalled();
  });

  it("blocks sending during handoff and keeps the previous provider and draft on failure", async () => {
    const view = existingPageChat();
    let rejectHandoff!: () => void;
    mocks.handoff.mockImplementation(() => new Promise((resolve) => {
      rejectHandoff = () => resolve({ success: false, error: "Provider unavailable" });
    }));
    typeInstruction("Keep this draft");
    fireEvent.click(screen.getByRole("button", { name: "Model and effort" }));
    fireEvent.click(screen.getByRole("button", { name: "Handoff to Claude" }));
    await waitFor(() => expect(mocks.handoff).toHaveBeenCalledOnce());
    const send = screen.getByRole<HTMLButtonElement>("button", { name: "Send page instruction" });
    expect(send.disabled).toBe(true);
    fireEvent.click(send);
    expect(mocks.beforeSend).not.toHaveBeenCalled();
    await act(async () => rejectHandoff());
    expect(view.store.getState().atlas.byOwner['["local","account"]'].chats.one).toMatchObject({
      draft: "Keep this draft", runId: "saved-run", spaceId: "work-space",
    });
    fireEvent.click(screen.getByRole("button", { name: "Send page instruction" }));
    await waitFor(() => expect(mocks.continue.mock.calls[0]?.slice(0, 3)).toEqual(["saved-run", "Keep this draft", "test-model"]));
    expect(mocks.execute).not.toHaveBeenCalled();
  });

  it.each(["running", "queued"])("disables provider handoff while the Page chat is %s", (status) => {
    existingPageChat(status);
    fireEvent.click(screen.getByRole("button", { name: "Model and effort" }));
    const target = screen.getByRole<HTMLButtonElement>("button", { name: "Handoff to Claude" });
    expect(target.disabled).toBe(true);
    fireEvent.click(target);
    expect(mocks.handoff).not.toHaveBeenCalled();
  });

  it("recalls the Page chat's last instruction with the up arrow", () => {
    mocks.events = [{ id: "prompt-1", type: "artifact", content: "Shorten the intro", timestamp: new Date(0),
      metadata: { kind: "user-prompt", source: "user" } }];
    existingPageChat();
    typeInstruction("");
    const input = screen.getByRole("textbox", { name: "Page instruction" });
    act(() => input.focus());
    window.getSelection()!.collapse(input, 0);
    fireEvent.keyDown(input, { key: "ArrowUp" });
    expect(input.textContent).toBe("Shorten the intro");
  });

  it("restores a saved Page conversation after opening with fresh renderer state", async () => {
    mocks.pageRuns = [{ id: "saved-run", accountId: "account", providerId: "codex", spaceId: "work-space", mode: "work",
      title: "Saved page chat", configSnapshot: { atlasPageId: "one", conversationSettings: mocks.settings } }];
    setup();
    fireEvent.click(screen.getByRole("textbox", { name: "Page instruction" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Saved page chat" })).toBeTruthy());
    typeInstruction("Continue after reload");
    fireEvent.click(screen.getByRole("button", { name: "Send page instruction" }));
    await waitFor(() => expect(mocks.continue).toHaveBeenCalledWith("saved-run", "Continue after reload", "test-model", undefined, [], undefined, mocks.settings, undefined, "one"));
    expect(mocks.execute).not.toHaveBeenCalled();
  });

  it("selects an older Page chat from the floating title and keeps an explicit new-chat choice", async () => {
    mocks.pageRuns = ["Latest chat", "Older chat"].map((title, index) => ({ id: `saved-${index}`, accountId: "account",
      providerId: "codex", spaceId: "work-space", mode: "work", title,
      configSnapshot: { atlasPageId: "one", conversationSettings: mocks.settings } }));
    const view = setup(true);
    fireEvent.click(await screen.findByRole("button", { name: "Latest chat" }));
    fireEvent.click(await screen.findByRole("menuitemradio", { name: "Older chat" }));
    typeInstruction("Expand the old discussion");
    fireEvent.click(screen.getByRole("button", { name: "Send page instruction" }));
    await waitFor(() => expect(mocks.continue.mock.calls[0]?.[0]).toBe("saved-1"));
    fireEvent.click(screen.getByRole("button", { name: "Older chat" }));
    fireEvent.click(await screen.findByRole("menuitemradio", { name: "New page chat" }));
    view.switchPage("two");
    view.switchPage("one");
    typeInstruction("Start another discussion");
    fireEvent.click(screen.getByRole("button", { name: "Send page instruction" }));
    await waitFor(() => expect(mocks.execute).toHaveBeenCalledOnce());
    expect(mocks.continue).toHaveBeenCalledOnce();
  });

  it("waits for Page chat discovery before allowing a send and retains the draft on discovery failure", async () => {
    mocks.historyLoading = true;
    const view = setup(true);
    typeInstruction("Keep this request");
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Send page instruction" }).disabled).toBe(true);
    expect(mocks.execute).not.toHaveBeenCalled();
    mocks.historyLoading = false;
    mocks.historyError = { message: "Could not load chats" };
    view.switchPage("one");
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Send page instruction" }).disabled).toBe(true);
    expect(mocks.execute).not.toHaveBeenCalled();
    expect(screen.getByRole("textbox", { name: "Page instruction" }).textContent).toBe("Keep this request");
  });

  it("opens a seeded prompt for the user to complete without starting a run", async () => {
    const view = setup(true);
    const input = screen.getByRole("textbox", { name: "Page instruction" });
    expect(input.textContent).toBe("Create a page about ");
    await waitFor(() => expect(document.activeElement).toBe(input));
    const selection = window.getSelection()!;
    const beforeCaret = document.createRange();
    beforeCaret.selectNodeContents(input);
    beforeCaret.setEnd(selection.anchorNode!, selection.anchorOffset);
    expect(selection.isCollapsed).toBe(true);
    expect(beforeCaret.toString()).toBe("Create a page about ");
    expect(screen.getByTestId("floating-chat-surface").getAttribute("data-state")).toBe("details");
    expect(mocks.beforeSend).not.toHaveBeenCalled();
    expect(mocks.execute).not.toHaveBeenCalled();
    typeInstruction("Create a page about our launch plan");
    expect(view.store.getState().atlas.byOwner['["local","account"]'].chats.one.draft).toBe("Create a page about our launch plan");
    view.switchPage("two");
    view.switchPage("one");
    expect(screen.getByRole("textbox", { name: "Page instruction" }).textContent).toBe("Create a page about our launch plan");
  });

  it("uses a Work space belonging to the active provider instead of the first unrelated Work space", () => {
    mocks.spaces = [
      { ...mocks.spaces[0], id: "claude-chat", name: "Claude Chat", mode: "chat", providerId: "claude_code" },
      mocks.spaces[0],
      { ...mocks.spaces[0], id: "claude-work", name: "Claude Work", providerId: "claude_code" },
    ];
    setup(true);
    expect(mocks.chatProvider).toHaveBeenLastCalledWith("claude_code");
    expect(screen.getByRole("textbox", { name: "Page instruction" }).textContent).toBe("Create a page about ");
  });

  it("opens the starter using the active agent even when it has no saved Work space", () => {
    mocks.spaces = [
      { ...mocks.spaces[0], id: "claude-chat", name: "Claude Chat", mode: "chat", providerId: "claude_code" },
      mocks.spaces[0],
    ];
    setup(true);
    expect(mocks.chatProvider).toHaveBeenLastCalledWith("claude_code");
    expect(mocks.chatMode).toHaveBeenLastCalledWith("work");
    expect(screen.getByRole("textbox", { name: "Page instruction" }).textContent).toBe("Create a page about ");
    expect(screen.getByTestId("saved-space-mode").textContent).toBe("chat");
  });

  it.each(["chat", "developer"])("works from a %s space without changing its saved mode", async (mode) => {
    mocks.spaces = [{ ...mocks.spaces[0], mode }];
    setup();
    expect(screen.queryByPlaceholderText("Set a space to Work mode to work with this page")).toBeNull();
    expect(screen.queryByRole("button", { name: "Permission mode" })).toBeNull();
    typeInstruction("Edit this page");
    fireEvent.click(screen.getByRole("button", { name: "Send page instruction" }));
    await waitFor(() => expect(mocks.execute).toHaveBeenCalledOnce());
    expect(mocks.chatMode).toHaveBeenLastCalledWith("work");
    expect(mocks.spaces[0].mode).toBe(mode);
    expect(screen.getByTestId("saved-space-mode").textContent).toBe(mode);
  });

  it("starts a Work conversation instead of continuing a remembered Chat run", async () => {
    const { store } = setup();
    mocks.runId = "chat-run";
    mocks.runMode = "chat";
    act(() => store.dispatch(updateAtlasPageChat({ ownerKey: '["local","account"]', id: "one",
      patch: { runId: "chat-run", spaceId: "work-space", draft: "Edit this page" } })));
    fireEvent.click(screen.getByRole("button", { name: "Send page instruction" }));
    await waitFor(() => expect(mocks.execute).toHaveBeenCalledOnce());
    expect(mocks.continue).not.toHaveBeenCalled();
  });

  it("uses the shared overlay, expands on focus, minimizes, and retains each page's unsent draft", () => {
    const view = setup();
    expect(screen.getByTestId("floating-chat-surface").getAttribute("data-state")).toBe("input");
    const input = screen.getByRole("textbox", { name: "Page instruction" });
    expect(screen.queryByRole("button", { name: "Show page chat" })).toBeNull();
    fireEvent.click(input);
    typeInstruction("Keep this page's draft");
    expect(screen.getByTestId("floating-chat-surface").getAttribute("data-state")).toBe("details");
    fireEvent.click(screen.getByRole("button", { name: "Minimize chat" }));
    expect(screen.getByTestId("floating-chat-surface").getAttribute("data-state")).toBe("icon");
    fireEvent.click(screen.getByRole("button", { name: "Show chat" }));
    view.switchPage("two");
    expect(screen.getByRole("textbox", { name: "Page instruction" }).textContent).toBe("");
    view.switchPage("one");
    expect(screen.getByRole("textbox", { name: "Page instruction" }).textContent).toBe("Keep this page's draft");
  });

  it("starts and continues the same conversation inside the page without changing workspace selection", async () => {
    setup();
    typeInstruction("Edit this page");
    fireEvent.click(screen.getByRole("button", { name: "Send page instruction" }));
    await screen.findByText("Page conversation");
    expect(mocks.beforeSend).toHaveBeenCalledOnce();
    expect(mocks.execute).toHaveBeenCalledWith("Edit this page", undefined, "codex", "test-model", undefined, [], "project", undefined, mocks.settings, undefined, "one");
    expect(mocks.selection).toEqual({ selection: "local" });
    expect(mocks.jump).not.toHaveBeenCalled();
    typeInstruction("Expand the summary");
    fireEvent.click(screen.getByRole("button", { name: "Send page instruction" }));
    await waitFor(() => expect(mocks.continue).toHaveBeenCalledWith("page-run", "Expand the summary", "test-model", undefined, [], undefined, mocks.settings, undefined, "one"));
    expect(mocks.execute).toHaveBeenCalledOnce();
  });

  it("starts a fresh page conversation from the chat title without reopening or deleting the old chat", async () => {
    const { store } = setup(true);
    typeInstruction("Edit this page");
    fireEvent.click(screen.getByRole("button", { name: "Send page instruction" }));
    await screen.findByText("Page conversation");
    fireEvent.click(screen.getByRole("button", { name: "Edit page" }));
    fireEvent.click(await screen.findByRole("menuitemradio", { name: "New page chat" }));
    expect(store.getState().atlas.byOwner['["local","account"]'].chats.one).toMatchObject({
      runId: null, spaceId: "work-space", mode: "details",
    });
    expect(screen.queryByText("Page conversation")).toBeNull();
    expect(screen.queryByRole("menu")).toBeNull();
    expect(mocks.abort).not.toHaveBeenCalled();
    expect(mocks.jump).not.toHaveBeenCalled();
    typeInstruction("A fresh request");
    fireEvent.click(screen.getByRole("button", { name: "Send page instruction" }));
    await waitFor(() => expect(mocks.execute).toHaveBeenCalledTimes(2));
    expect(mocks.continue).not.toHaveBeenCalled();
  });

  it("restores and switches between both agents' Page chats from a Code-only Space", async () => {
    mocks.spaces.push(
      { ...mocks.spaces[0], id: "claude-work", name: "Claude", providerId: "claude_code" },
      { ...mocks.spaces[0], id: "cursor", name: "Cursor", providerId: "cursor", mode: "developer" },
    );
    mocks.activeSpaceId = "cursor";
    mocks.pageRuns = [
      { id: "one-claude", accountId: "account", providerId: "claude_code", spaceId: "claude-work", mode: "work",
        title: "Page outline", configSnapshot: { atlasPageId: "one", conversationSettings: mocks.settings } },
      { id: "one-codex", accountId: "account", providerId: "codex", spaceId: "work-space", mode: "work",
        title: "Page research", configSnapshot: { atlasPageId: "one", conversationSettings: mocks.settings } },
    ];
    const view = setup(true);
    expect(mocks.listPageRuns).toHaveBeenCalledWith({ accountId: "account", mode: "work", atlasPageId: "one", limit: 100 });
    expect(mocks.chatProvider).toHaveBeenLastCalledWith("claude_code");
    fireEvent.click(await screen.findByRole("button", { name: "Page outline" }));
    fireEvent.click(await screen.findByRole("menuitemradio", { name: "Page research" }));
    expect(mocks.chatProvider).toHaveBeenLastCalledWith("codex");
    mocks.activeSpaceId = "claude-work";
    view.switchPage("one");
    typeInstruction("Keep working");
    fireEvent.click(screen.getByRole("button", { name: "Send page instruction" }));
    await waitFor(() => expect(mocks.continue.mock.calls[0]?.[0]).toBe("one-codex"));
    expect(mocks.execute).not.toHaveBeenCalled();
    expect(mocks.chatProvider).toHaveBeenLastCalledWith("codex");
  });

  it("leaves the Page available with chat disabled when only a Code-only agent exists", () => {
    mocks.spaces = [{ ...mocks.spaces[0], id: "cursor", providerId: "cursor", mode: "developer" }];
    setup(true);
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Send page instruction" }).disabled).toBe(true);
    expect(screen.getByText("Enable Claude or Codex to chat about this page.")).toBeTruthy();
    expect(mocks.execute).not.toHaveBeenCalled();
  });

  it("selects a provider inside the new Page model menu and carries the draft and uploads with it", async () => {
    mocks.spaces.push(
      { ...mocks.spaces[0], id: "claude-chat", name: "Claude", providerId: "claude_code", mode: "chat" },
      { ...mocks.spaces[0], id: "cursor", name: "Cursor", providerId: "cursor", mode: "developer" },
    );
    mocks.activeSpaceId = "cursor";
    const view = setup();
    typeInstruction("Draft the introduction");
    fireEvent.click(screen.getByRole("button", { name: "Upload file" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Documents" }));
    const file = new File(["intro"], "notes.txt", { type: "text/plain" });
    fireEvent.change(screen.getByLabelText("Upload files"), { target: { files: [file] } });
    fireEvent.click(screen.getByRole("button", { name: "Model and effort" }));
    expect(screen.queryByRole("button", { name: "Cursor" })).toBeNull();
    expect(screen.getByRole("button", { name: "Codex" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Claude" }));
    expect(screen.getByRole("button", { name: "Claude" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByText("notes.txt")).toBeTruthy();
    expect(screen.getByTestId("saved-space-mode").textContent).toBe("developer");
    expect(mocks.chatMode).toHaveBeenLastCalledWith("work");
    expect(view.store.getState().atlas.byOwner['["local","account"]'].chats.one).toMatchObject({
      draft: "Draft the introduction", spaceId: "claude-chat", runId: null,
    });
    expect(mocks.execute).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("menuitemradio", { name: /Other Model/ }));
    fireEvent.click(screen.getByRole("button", { name: "Send page instruction" }));
    await waitFor(() => expect(mocks.execute).toHaveBeenCalledOnce());
    expect(mocks.execute.mock.calls[0].slice(0, 4)).toEqual(["Draft the introduction", undefined, "claude_code", "other-model"]);
    expect(mocks.execute.mock.calls[0][4][0].name).toBe("notes.txt");
    expect(mocks.continue).not.toHaveBeenCalled();
  });

  it("preserves an explicitly opened Page conversation and its draft across global Space changes", async () => {
    mocks.spaces.push({ ...mocks.spaces[0], id: "claude-work", name: "Claude Work", providerId: "claude_code" });
    mocks.runId = "old-claude-run";
    mocks.runProviderId = "claude_code";
    mocks.runSpaceId = "claude-work";
    const view = setup(true);
    act(() => view.store.dispatch(updateAtlasPageChat({ ownerKey: '["local","account"]', id: "one",
      patch: { spaceId: "claude-work", runId: "old-claude-run" } })));
    typeInstruction("Keep this instruction");
    mocks.activeSpaceId = "work-space";
    view.switchPage("one");
    expect(mocks.chatProvider).toHaveBeenLastCalledWith("claude_code");
    expect(screen.getByRole("textbox", { name: "Page instruction" }).textContent).toBe("Keep this instruction");
    fireEvent.click(screen.getByRole("button", { name: "Send page instruction" }));
    await waitFor(() => expect(mocks.continue.mock.calls[0]?.[0]).toBe("old-claude-run"));
    expect(mocks.execute).not.toHaveBeenCalled();
  });

  it("keeps the draft and does not start a run when the page cannot be saved", async () => {
    mocks.beforeSend.mockResolvedValue(false);
    const { store } = setup();
    typeInstruction("Do not lose this");
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Send page instruction" })); });
    expect(mocks.execute).not.toHaveBeenCalled();
    expect(store.getState().atlas.byOwner['["local","account"]'].chats.one.draft).toBe("Do not lose this");
  });

  it("opens the attachment menu, retains files per Page, and sends their bytes without requiring typed text", async () => {
    const view = setup();
    fireEvent.click(screen.getByRole("button", { name: "Upload file" }));
    expect(screen.getByRole("menuitem", { name: "Images" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Documents" })).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: "Codex Work" })).toBeNull();
    fireEvent.click(screen.getByRole("menuitem", { name: "Documents" }));
    const file = new File(["page context"], "notes.txt", { type: "text/plain" });
    fireEvent.change(screen.getByLabelText("Upload files"), { target: { files: [file] } });
    expect(screen.getByText("notes.txt")).toBeTruthy();
    view.switchPage("two");
    expect(screen.queryByText("notes.txt")).toBeNull();
    view.switchPage("one");
    expect(screen.getByText("notes.txt")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Send page instruction" }));
    await waitFor(() => expect(mocks.execute).toHaveBeenCalledOnce());
    expect(mocks.beforeSend).toHaveBeenCalledOnce();
    expect(mocks.execute.mock.calls[0][4]).toEqual([{ name: "notes.txt", type: "document", mimeType: "text/plain", data: btoa("page context") }]);
    await waitFor(() => expect(screen.queryByText("notes.txt")).toBeNull());
  });

  it("uses the shared model and Fast controls, omits Work permissions, and submits the chosen settings", async () => {
    setup();
    expect(screen.queryByRole("button", { name: "Permission mode" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Model and effort" }));
    fireEvent.click(screen.getByRole("menuitemradio", { name: /Other Model/ }));
    // Codex advertises Fast as a service tier, chosen from the Speed menu.
    fireEvent.click(screen.getByRole("button", { name: /^Speed:/ }));
    fireEvent.click(screen.getByRole("menuitemradio", { name: /Fast/ }));
    fireEvent.click(screen.getByRole("textbox", { name: "Page instruction" }));
    expect(screen.queryByRole("button", { name: "Permission mode" })).toBeNull();
    typeInstruction("Write a summary");
    fireEvent.click(screen.getByRole("button", { name: "Send page instruction" }));
    await waitFor(() => expect(mocks.execute).toHaveBeenCalledOnce());
    expect(mocks.execute.mock.calls[0][3]).toBe("other-model");
    expect(mocks.execute.mock.calls[0][8]).toMatchObject({ model: "other-model", config: { serviceTier: "fast" } });
  });

  it("isolates explicit context from other Pages and restores the previous workspace context after leaving", async () => {
    const view = setup();
    const pageContext = { kind: "mcp-app" as const, id: "context", sessionId: "app", appName: "App", updateId: "update", label: "Page context", hidden: false };
    act(() => view.store.dispatch(addContextItem(pageContext)));
    view.switchPage("two");
    expect(view.store.getState().workspace.contextItems).toEqual([]);
    view.switchPage("one");
    expect(view.store.getState().workspace.contextItems).toEqual([pageContext]);
    fireEvent.click(screen.getByRole("button", { name: "Send page instruction" }));
    await waitFor(() => expect(mocks.execute).toHaveBeenCalledOnce());
    expect(mocks.execute.mock.calls[0][5]).toEqual([pageContext]);
    await waitFor(() => expect(view.store.getState().workspace.contextItems).toEqual([]));
    act(() => view.store.dispatch(setComposerContextKey("another-workspace")));
    cleanup();
    expect(view.store.getState().workspace.composerContextKey).toBe("another-workspace");
  });
});

it("keeps the workspace composer active while a companion page changes", () => {
  const view = setup(false, true);
  expect(view.store.getState().workspace.composerContextKey).toBe("primary");
  view.switchPage("two");
  expect(view.store.getState().workspace.composerContextKey).toBe("primary");
});
