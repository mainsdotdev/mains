import runQueueReducer from "@/lib/redux/slices/runQueueSlice";
// @vitest-environment jsdom

import { configureStore } from "@reduxjs/toolkit";
import { act, render, renderHook, waitFor } from "@testing-library/react";
import { Provider, useDispatch, useSelector } from "react-redux";
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createContext, createElement, useContext, useLayoutEffect, type ComponentProps, type ReactNode } from "react";
import workspaceReducer, {
  activateWorkspaceView,
  setActiveTab,
  setPrimaryChatDraft,
  setSelectedCollectionId,
  setDraftText,
  setConversationSettings,
  setRunDirectoryDraft,
  rememberSentModel,
  setSelectedFile,
  openNewRunTab,
  openReviewTab,
  addContextItem,
  setContextItemsForKey,
  replaceMcpAppContext,
  setPendingReviewTarget,
  setPendingRunId,
  type WorkspaceState,
} from "@/lib/redux/slices/workspaceSlice";
import { composerOwnerKey, workspaceViewKey } from "../lib/ui-context";
import type { ContextBrowserItem, ContextFileItem, ContextMcpAppItem, ContextReviewItem } from "../lib/composer-context";
import type { UploadedFile } from "@/components/ui";
import previewReducer, { saveSplitLayout } from "@/lib/redux/slices/previewSlice";
import appSettingsReducer from "@/lib/redux/slices/appSettingsSlice";
import { DocumentViewerProvider, useDocumentViewer } from "@/hooks/use-document-viewer";
import { AppNavigationProvider, useAppNavigation } from "@/hooks/use-app-navigation";
import { useJumpToRun } from "./use-jump-to-run";

const mocks = vi.hoisted(() => ({
  getState: vi.fn(),
  writeSettings: vi.fn(),
  getById: vi.fn(),
  getHistory: vi.fn(),
  getArtifacts: vi.fn(),
  getToolCalls: vi.fn(),
  getTurns: vi.fn(),
  getByWorkspace: vi.fn(),
  archiveRun: vi.fn(),
  executeRun: vi.fn(),
  executeReview: vi.fn(),
  createVoiceConversation: vi.fn(),
  continueRun: vi.fn(),
  handoffInPlace: vi.fn(),
  steer: vi.fn(),
  checkCanResume: vi.fn(),
  appContext: vi.fn(),
  moveUploads: vi.fn(),
  attachAppRun: vi.fn(),
  archivedSpaceId: "",
  disabledProviderId: "",
  panel: false,
  mode: "work",
  workspaceId: undefined as string | undefined,
  voiceState: { phase: "idle", runId: null as string | null, connectionId: null, startedAt: null },
  files: [] as UploadedFile[],
  setFiles: vi.fn(),
  serializeAttachments: vi.fn(),
}));

vi.mock("@/lib/redux/hooks", () => ({
  useAppDispatch: useDispatch,
  useAppSelector: useSelector,
}));
vi.mock("@/lib/redux", () => ({ store: { getState: () => mocks.getState() } }));
vi.mock("@/hooks/use-mcp-app-panel", () => ({ useMcpAppPanel: () => mocks.panel
  ? { appContext: mocks.appContext, attachRun: mocks.attachAppRun } : null }));
const testPaneSpace = createContext<string | null>(null);
const transport = { invoke: mocks.writeSettings };
vi.mock("@/lib/transport", () => ({
  getTransport: () => transport,
  appEvents: { runs: { onUpdated: () => () => {} } },
  appApi: {
    account: { get: () => Promise.resolve({ success: true, data: { id: "account-1" } }) },
    runs: {
      getById: mocks.getById,
      handoffInPlace: mocks.handoffInPlace,
      getByWorkspace: mocks.getByWorkspace,
      getToolCalls: mocks.getToolCalls,
      getHistory: mocks.getHistory,
    },
    runArtifacts: { getByRun: mocks.getArtifacts },
    runTurns: { getByRun: mocks.getTurns },
  },
}));
vi.mock("@/lib/redux/api/providersApi", () => ({
  useGetProviderByIdQuery: () => ({ currentData: { config: {} } }),
}));
vi.mock("@/lib/redux/api", () => ({
  workspaceApi: { util: { invalidateTags: () => ({ type: "test/invalidateWorkspaces" }) } },
  runsApi: { util: { invalidateTags: () => ({ type: "test/invalidateRuns" }) } },
  useArchiveRunMutation: () => [mocks.archiveRun],
  useUpdateRunMutation: () => [vi.fn()],
}));
vi.mock("@/components/ui", () => ({ toast: { error: vi.fn() } }));
vi.mock("@/lib/redux/api/appSettingsApi", () => ({
  activateSpace: (spaceId: string) => ({ type: "test/activateSpace", payload: spaceId }),
}));
vi.mock("@/hooks/use-active-space", () => ({
  useActiveSpace: () => {
    const allSpaces = [
      { id: "claude-space", providerId: "claude_code" },
      { id: "codex-space", providerId: "codex", model: "codex-default" },
      { id: "cursor-space", providerId: "cursor" },
      { id: "opencode-space", providerId: "opencode" },
    ].map((space) => ({ ...space, isArchived: space.id === mocks.archivedSpaceId }));
    const spaces = allSpaces.filter((space) => !space.isArchived);
    const savedProfileId = useSelector((state: { activeSpaceId?: string }) => state.activeSpaceId);
    const profileId = useContext(testPaneSpace) ?? savedProfileId;
    const draftSpace = spaces.find(({ id }) => id === profileId);
    return { spaces, allSpaces, activeSpaceId: draftSpace?.id ?? "claude-space", draftSpace };
  },
}));
vi.mock("@/hooks/use-mode-config", () => ({
  useModeConfig: () => ({ mode: mocks.mode, showTabs: mocks.mode === "developer" }),
}));
vi.mock("./use-workspace-data", () => ({
  useWorkspaceData: (_provider?: string, _mode?: string, paneWorkspaceId?: string) => ({
    workspaceId: paneWorkspaceId ?? mocks.workspaceId,
    selectedWorkspace: paneWorkspaceId ?? mocks.workspaceId ?? "",
    currentWorkspace: mocks.workspaceId ? { id: mocks.workspaceId, projectId: "project", rootPath: "/repo", accountId: "account-1" } : null,
    workspaces: [],
    providers: ["claude_code", "codex", "cursor", "opencode"]
      .filter((id) => id !== mocks.disabledProviderId).map((id) => ({ id })),
  }),
}));
vi.mock("./use-composer-context", () => ({
  useComposerContext: (ownerKey?: string) => ({
    items: useSelector(({ workspace }: { workspace: WorkspaceState }) => ownerKey
      ? workspace.contextItemsByKey[ownerKey] ?? []
      : workspace.contextItems),
    clear: vi.fn(),
  }),
}));
vi.mock("./use-transient-uploads", () => ({
  useTransientUploads: () => [mocks.files, mocks.setFiles],
  getTransientUploadsForOwner: () => mocks.files,
  moveTransientUploadsToOwner: mocks.moveUploads,
  setTransientUploadsForOwner: vi.fn(),
  clearTransientUploads: vi.fn(),
}));
vi.mock("../lib/run-helpers", async (importOriginal) => ({
  ...await importOriginal<typeof import("../lib/run-helpers")>(), serializeAttachments: mocks.serializeAttachments,
}));
vi.mock("../lib/run-message-queue", () => ({ runMessageQueue: { send: mocks.steer, remove: vi.fn(), resume: vi.fn() } }));
vi.mock("./use-file-content-loader", () => ({ useFileContentLoader: () => {} }));
vi.mock("./use-run-operations", () => ({
  useRunOperations: ({ registerNewRun }: { registerNewRun: (id: string) => Promise<string | null> }) => ({
    isLoading: false,
    error: null,
    createVoiceConversation: async (...args: unknown[]) => {
      const id = await mocks.createVoiceConversation(...args);
      if (typeof args[0] === "object") return id;
      return id ? registerNewRun(id) : null;
    },
    executeRun: async (...args: unknown[]) => {
      const id = await mocks.executeRun(...args);
      if (typeof args[1] === "object") return id;
      return id ? registerNewRun(id) : null;
    },
    continueRun: mocks.continueRun,
    forkRun: vi.fn(),
    executeReview: mocks.executeReview,
    checkCanResume: mocks.checkCanResume,
  }),
}));
vi.mock("./use-run-sync", () => ({
  useRunSync: () => ({ finalizeRun: vi.fn(), beginRunRead: () => ({ current: () => true, release: () => {} }) }),
}));
vi.mock("./use-streaming-events", () => ({
  useStreamingEvents: () => ({ streamingEvents: [], clearTurnStreams: vi.fn() }),
}));
vi.mock("./use-realtime-voice", () => ({ useRealtimeVoice: () => ({ state: mocks.voiceState }) }));

import { useWorkspacePage } from "./use-workspace-page";

const workView = workspaceViewKey({ backendId: null, mode: "work" });
const run = {
  id: "show-weather",
  accountId: "account-1",
  workspaceId: null,
  collectionId: null,
  spaceId: "claude-space",
  providerId: "claude_code",
  mode: "work" as const,
  status: "succeeded" as const,
  goal: "show_weather Istanbul havası",
};

beforeEach(() => {
  for (const mock of Object.values(mocks)) if (vi.isMockFunction(mock)) mock.mockReset();
  mocks.mode = "work";
  mocks.workspaceId = undefined;
  mocks.voiceState = { phase: "idle", runId: null, connectionId: null, startedAt: null };
  mocks.archivedSpaceId = "";
  mocks.disabledProviderId = "";
  mocks.panel = false;
  mocks.files = [];
  mocks.setFiles.mockImplementation((files: UploadedFile[]) => { mocks.files = files; });
  mocks.serializeAttachments.mockResolvedValue([]);
  mocks.appContext.mockReturnValue([]);
  mocks.executeRun.mockResolvedValue(null);
  mocks.createVoiceConversation.mockResolvedValue(null);
  mocks.writeSettings.mockResolvedValue({ success: true });
  mocks.continueRun.mockResolvedValue(true);
  mocks.checkCanResume.mockResolvedValue(false);
  mocks.archiveRun.mockReturnValue({ unwrap: async () => undefined });
  mocks.getById.mockResolvedValue({ success: true, data: run });
  mocks.getArtifacts.mockResolvedValue({
    success: true,
    data: [{
      id: 1,
      runId: run.id,
      kind: "user-prompt",
      content: run.goal,
      createdAt: new Date("2026-09-27T19:00:00Z"),
    }],
  });
  mocks.getToolCalls.mockResolvedValue({ success: true, data: [] });
  mocks.getTurns.mockResolvedValue({ success: true, data: [] });
  mocks.getHistory.mockImplementation(async ({ runId }: { runId: string }) => ({
    success: true, data: {
      artifacts: (await mocks.getArtifacts(runId)).data, toolCalls: (await mocks.getToolCalls(runId)).data,
      turns: (await mocks.getTurns(runId)).data,
      start: { timestamp: 1, source: "artifact", id: 1 }, end: null, last: { timestamp: 2, source: "artifact", id: 2 },
      hasOlder: false, hasNewer: false,
    },
  }));
});

function workspaceHarness(
  providerId: string,
  runDirectoryDrafts: WorkspaceState["runDirectoryDrafts"] = {},
  routedRunId?: string,
) {
  const store = configureStore({
    reducer: {
      workspace: workspaceReducer,
      preview: previewReducer,
      runQueue: runQueueReducer,
      appSettings: appSettingsReducer,
      activeSpaceId: (state = providerId === "claude_code" ? "claude-space" : providerId + "-space", action: { type: string; payload?: string }) =>
        action.type === "test/activateSpace" ? action.payload ?? state : state,
      backends: () => ({ activeBackendId: null }),
    },
    preloadedState: {
      workspace: { ...workspaceReducer(undefined, { type: "init" }), runDirectoryDrafts },
      appSettings: { ...appSettingsReducer(undefined, { type: "init" }),
        onboardingCompleted: true },
    },
  });
  mocks.getState.mockImplementation(() => store.getState());
  const wrapper = ({ children }: { children: ReactNode }) => createElement(
    Provider,
    { store } as ComponentProps<typeof Provider>,
    createElement(MemoryRouter, { initialEntries: [routedRunId ? `/code/runs/${routedRunId}` : "/code/ws-1"] },
      createElement(AppNavigationProvider, null, routedRunId
        ? createElement(Routes, null, createElement(Route, { path: "/code/runs/:runId", element: children }))
        : children)),
  );
  return { store, wrapper };
}

function workspacePage(
  providerId = "claude_code",
  runDirectoryDrafts: WorkspaceState["runDirectoryDrafts"] = {},
  routedRunId?: string,
  mirroredSpaceIds?: string[],
) {
  const { store, wrapper } = workspaceHarness(providerId, runDirectoryDrafts, routedRunId);
  return { store, wrapper, ...renderHook(() => ({
    ...useWorkspacePage(providerId, !!mirroredSpaceIds, mirroredSpaceIds),
    navigation: useAppNavigation(),
    jump: useJumpToRun(),
    pathname: useLocation().pathname,
  }), { wrapper }) };
}

describe("Code worktree drafts", () => {
  const source = { kind: "chat-worktree" as const, projectId: "project", workspaceId: "ws-1",
    operationId: "ws-next", expectedBranch: "feature", includeChanges: false };

  it("keeps a failed first send across agent selection, then jumps to the worktree without inserting into the source", async () => {
    mocks.mode = "developer";
    mocks.workspaceId = "ws-1";
    mocks.getByWorkspace.mockResolvedValue({ success: true, data: [] });
    const page = workspacePage("codex");
    await waitFor(() => expect(page.result.current.showNewRunTab).toBe(true));
    expect(page.result.current.chatWorktree).toBeUndefined();
    act(() => {
      page.result.current.changeChatWorktree!(source);
      page.result.current.setGoal("Work here");
    });
    expect(mocks.executeRun).not.toHaveBeenCalled();
    act(() => page.result.current.handleDraftSpaceChange("claude-space"));
    await waitFor(() => expect(page.result.current.contextParts.providerId).toBe("claude_code"));
    expect(page.result.current.chatWorktree).toEqual(source);
    await act(async () => { expect(await page.result.current.handleExecute()).toBeNull(); });
    expect(page.result.current.goal).toBe("Work here");
    expect(page.result.current.pathname).toBe("/code/ws-1");
    expect(page.result.current.chatWorktree).toEqual(source);
    mocks.executeRun.mockResolvedValueOnce("created");
    await act(async () => { expect(await page.result.current.handleExecute()).toBe("created"); });
    expect(mocks.executeRun).toHaveBeenCalledTimes(2);
    for (const args of mocks.executeRun.mock.calls) {
      expect(args.slice(0, 3)).toEqual(["Work here", { source, accountId: "account-1", rootPath: "/repo" }, "claude_code"]);
    }
    expect(page.result.current.pathname).toBe("/code/ws-next");
    expect(page.store.getState().workspace.pendingRunId).toBe("created");
    expect(page.result.current.runs).toHaveLength(0);
    expect(page.result.current.chatWorktree).toBeUndefined();
    expect(page.result.current.goal).toBe("");
    expect(page.result.current.currentEvents).toEqual([expect.objectContaining({ content: "Work here" })]);
    expect(page.result.current.showNewRunTab).toBe(false);

    mocks.workspaceId = source.operationId;
    const created = { ...run, id: "created", workspaceId: source.operationId, mode: "developer" };
    mocks.checkCanResume.mockResolvedValue(true);
    mocks.getByWorkspace.mockResolvedValue({ success: true, data: [created] });
    mocks.getById.mockResolvedValue({ success: true, data: created });
    page.rerender();
    await waitFor(() => expect(page.result.current.composerRun?.id).toBe(created.id));
    await waitFor(() => expect(page.result.current.canResume).toBe(true));
    expect(page.store.getState().workspace.pendingRunId).toBeNull();
    act(() => page.result.current.setGoal("Follow up"));
    await act(async () => { await page.result.current.handleExecute(); });
    expect(mocks.continueRun.mock.calls[0].slice(0, 2)).toEqual([created.id, "Follow up"]);
    expect(mocks.executeRun).toHaveBeenCalledTimes(2);
  });

  it.each([false, true])("keeps the first prompt in every frame of a slow worktree switch (promoted draft=%s)", async (promoted) => {
    mocks.mode = "developer";
    mocks.workspaceId = source.workspaceId;
    mocks.getByWorkspace.mockResolvedValue({ success: true, data: [] });
    const { store, wrapper } = workspaceHarness("codex");
    const frames: string[][] = [];
    const page = renderHook(() => {
      const ws = useWorkspacePage("codex");
      useLayoutEffect(() => {
        frames.push(ws.showEmptyState || ws.showNewRunTab || ws.isEmptyStatePending
          ? [] : ws.currentEvents.map((event) => event.content));
      });
      return ws;
    }, { wrapper });
    await waitFor(() => expect(page.result.current.showNewRunTab).toBe(true));
    if (promoted) {
      const viewKey = workspaceViewKey(page.result.current.contextParts);
      act(() => store.dispatch(setPrimaryChatDraft({ viewKey, id: "side", spaceId: "codex-space" })));
    }
    const created = { ...run, id: "worktree-run", providerId: "codex", workspaceId: source.operationId,
      mode: "developer", status: "running", goal: "Fix the layout" };
    let start!: (id: string) => void;
    mocks.executeRun.mockImplementation(() => new Promise((resolve) => { start = resolve; }));
    act(() => {
      page.result.current.changeChatWorktree!(source);
      page.result.current.setGoal(created.goal);
    });
    let sending!: Promise<string | null>;
    act(() => { sending = page.result.current.handleExecute(); });
    await waitFor(() => expect(mocks.executeRun).toHaveBeenCalledOnce());
    const preview = page.result.current.currentEvents[0];
    expect(preview.worktree).toEqual({ workspaceId: source.operationId, baseBranch: source.expectedBranch, includeChanges: false });
    const clientPromptId = preview.metadata!.clientPromptId;
    frames.length = 0;
    await act(async () => { start(created.id); await sending; });
    expect(page.result.current.currentEvents).toEqual([preview]);

    let loadRuns!: () => void;
    mocks.getByWorkspace.mockImplementation(() => new Promise((resolve) => {
      loadRuns = () => resolve({ success: true, data: [created] });
    }));
    mocks.getById.mockResolvedValue({ success: true, data: created });
    mocks.getArtifacts.mockResolvedValue({ success: true, data: [] });
    mocks.workspaceId = source.operationId;
    page.rerender();
    expect(page.result.current.runsLoaded).toBe(false);
    expect(page.result.current.isSubmitting).toBe(true);
    expect(page.result.current.currentEvents).toEqual([preview]);
    await act(async () => { loadRuns(); });
    await waitFor(() => expect(page.result.current.activeRunId).toBe(created.id));
    expect(page.result.current.currentEvents).toEqual([preview]);
    mocks.getArtifacts.mockResolvedValue({ success: true, data: [
      { id: 41, runId: created.id, kind: "user-prompt", content: created.goal, metadata: { clientPromptId }, createdAt: new Date() },
    ] });
    await act(async () => { await page.result.current.history.loadLatest(); });
    expect(page.result.current.currentEvents).toEqual([expect.objectContaining({ content: created.goal })]);
    expect(page.result.current.currentEvents[0].id).not.toBe(preview.id);
    for (const frame of frames) expect(frame).toEqual([created.goal]);
    mocks.workspaceId = source.workspaceId;
    mocks.getByWorkspace.mockResolvedValue({ success: true, data: [] });
    page.rerender();
    await waitFor(() => expect(page.result.current.showNewRunTab).toBe(true));
    expect(page.result.current.currentEvents).toHaveLength(0);
  });

  it("does not duplicate a pending send or take over a chat selected during setup", async () => {
    mocks.mode = "developer";
    mocks.workspaceId = "ws-1";
    const existing = { ...run, providerId: "codex", workspaceId: "ws-1", mode: "developer" };
    mocks.getByWorkspace.mockResolvedValue({ success: true, data: [existing] });
    mocks.getById.mockResolvedValue({ success: true, data: existing });
    let finish!: (id: string) => void;
    mocks.executeRun.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    const page = workspacePage("codex");
    await waitFor(() => expect(page.result.current.composerRun?.id).toBe(existing.id));
    act(() => page.store.dispatch(openNewRunTab()));
    act(() => { page.result.current.changeChatWorktree!(source); page.result.current.setGoal("Start"); });
    let pending!: Promise<string | null>;
    act(() => { pending = page.result.current.handleExecute(); });
    await waitFor(() => expect(mocks.executeRun).toHaveBeenCalledOnce());
    await act(async () => { expect(await page.result.current.handleExecute()).toBeNull(); });
    act(() => page.result.current.handleSelectRunTab(existing.id));
    await act(async () => { finish("new-run-id"); await pending; });
    expect(page.result.current.activeTab).toBe(existing.id);
    expect(page.result.current.pathname).toBe("/code/ws-1");
    expect(page.store.getState().workspace.pendingRunId).toBeNull();
    expect(mocks.executeRun).toHaveBeenCalledOnce();
  });
});

it.each(["codex", "claude_code"])("keeps both companion chats in the active layout when %s sends", async (providerId) => {
  mocks.mode = "developer";
  mocks.workspaceId = "ws-1";
  mocks.getByWorkspace.mockResolvedValue({ success: true, data: [] });
  const page = workspacePage(providerId);
  await waitFor(() => expect(page.result.current.showNewRunTab).toBe(true));
  const { contextParts, ownerKey } = page.result.current;
  const created = { ...run, id: "first-chat", mode: "developer", workspaceId: "ws-1", providerId, spaceId: contextParts.spaceId };
  const runOwner = composerOwnerKey(contextParts, created.id);
  const layout = {
    panes: [
      { kind: "main" as const, key: "main" },
      { kind: "chat" as const, key: "chat:left", id: "left", workspaceId: "ws-1", spaceId: "codex-space", title: "Left" },
      { kind: "chat" as const, key: "chat:right", id: "right", workspaceId: "ws-1", spaceId: "claude-space", title: "Right" },
    ],
    recent: ["chat:left", "chat:right", "main"],
  };
  act(() => page.store.dispatch(saveSplitLayout({ ownerKey, split: { id: "split", owner: "account-1", layout } })));
  let finishBrowserMove!: () => void;
  const browserMove = new Promise<{ success: true }>((resolve) => {
    finishBrowserMove = () => resolve({ success: true });
  });
  const reassignTabs = vi.fn(() => browserMove);
  vi.stubGlobal("api", { browser: { reassignTabs } });
  mocks.executeRun.mockResolvedValue(created.id);
  mocks.getById.mockResolvedValue({ success: true, data: created });
  mocks.checkCanResume.mockResolvedValue(true);
  const readSplit = () => {
    const state = page.store.getState();
    return state.preview.byOwner[state.workspace.composerContextKey]?.split;
  };
  const gaps: string[] = [];
  const unsubscribe = page.store.subscribe(() => {
    if (readSplit()?.id !== "split") gaps.push(page.store.getState().workspace.composerContextKey);
  });
  try {
    act(() => page.result.current.setGoal("First message"));
    let submission!: ReturnType<typeof page.result.current.handleExecute>;
    await act(async () => { submission = page.result.current.handleExecute(); });
    expect(reassignTabs).toHaveBeenCalledExactlyOnceWith(ownerKey, runOwner);
    const pendingSplit = readSplit();
    await act(async () => {
      finishBrowserMove();
      expect(await submission).toBe(created.id);
    });
    await waitFor(() => expect(page.result.current.canResume).toBe(true));
    act(() => page.result.current.setGoal("Follow-up"));
    await act(async () => { expect(await page.result.current.handleExecute()).toBe(created.id); });
    expect(mocks.continueRun).toHaveBeenCalledOnce();
    expect(pendingSplit?.layout).toEqual(layout);
    expect(readSplit()?.layout).toEqual(layout);
    expect(page.store.getState().workspace.composerContextKey).toBe(runOwner);
    expect(gaps).toEqual([]);
  } finally {
    finishBrowserMove();
    unsubscribe();
    vi.unstubAllGlobals();
  }
});

it.each(["ws-1", "ws-2"])("keeps companion drafts separate and sends the first message to %s", async (workspace) => {
  mocks.mode = "developer";
  mocks.workspaceId = "ws-1";
  mocks.getByWorkspace.mockResolvedValue({ success: true, data: [] });
  const main = workspacePage();
  const pane = { kind: "chat" as const, title: "New chat", spaceId: "claude-space" };
  const createPane = (id: string, workspaceId: string) => {
    const selectRun = vi.fn();
    const selectSpace = vi.fn();
    const hook = renderHook<ReturnType<typeof useWorkspacePage>, { spaceId: string; runId?: string }>(({ spaceId, runId }) =>
      useWorkspacePage("claude_code", false, undefined, {
        pane: { ...pane, id, workspaceId, spaceId, runId }, selectRun, selectSpace, isCurrent: () => true,
      }), {
      initialProps: { spaceId: pane.spaceId },
      wrapper: ({ children }) => createElement(main.wrapper, null,
        createElement(testPaneSpace.Provider, { value: selectSpace.mock.lastCall?.[0] ?? pane.spaceId }, children)),
    });
    return { ...hook, selectRun, selectSpace };
  };
  const left = createPane("left", "ws-1");
  const right = createPane("right", workspace);
  const file: ContextFileItem = { kind: "file", fullPath: "/workspace/right.ts", name: "right.ts", type: "file" };
  await act(async () => {
    main.result.current.setGoal("Main draft");
    left.result.current.setGoal("Left draft");
    right.result.current.setGoal("Right draft");
    main.store.dispatch(setContextItemsForKey({ key: right.result.current.ownerKey, items: [file] }));
  });
  expect(new Set([main.result.current.ownerKey, left.result.current.ownerKey, right.result.current.ownerKey]).size).toBe(3);
  expect(left.result.current.contextItems).toEqual([]);
  await act(async () => right.result.current.handleDraftSpaceChange("codex-space"));
  expect(right.selectSpace).toHaveBeenCalledWith("codex-space");
  right.rerender({ spaceId: "codex-space" });
  expect(right.result.current.goal).toBe("Right draft");
  expect(right.result.current.contextItems).toEqual([file]);
  expect(left.result.current.contextParts.providerId).toBe("claude_code");
  expect(main.store.getState().activeSpaceId).toBe("claude-space");

  const created = { ...run, id: "right-run", mode: "developer", workspaceId: workspace, spaceId: "codex-space", providerId: "codex" };
  mocks.getById.mockResolvedValue({ success: true, data: created });
  mocks.executeRun.mockResolvedValue(created.id);
  await act(async () => { await right.result.current.handleExecute(); });
  expect(mocks.executeRun.mock.calls[0].slice(0, 6)).toEqual([
    "Right draft", workspace, "codex", "codex-default", undefined, [file],
  ]);
  expect(right.selectRun).toHaveBeenCalledWith(created.id);
  expect(left.selectRun).not.toHaveBeenCalled();
  expect(main.result.current.goal).toBe("Main draft");
  expect(left.result.current.goal).toBe("Left draft");
  expect(main.store.getState().workspace.activeTab).toBe("new-run");
  expect(main.store.getState().workspace.activeWorkspaceId).toBe("ws-1");
  right.rerender({ spaceId: "codex-space", runId: created.id });
  await waitFor(() => expect(right.result.current.activeRun?.id).toBe(created.id));
  expect(right.result.current.goal).toBe("");
});

it("keeps the promoted split draft's text, model and directories in the primary composer", async () => {
  mocks.mode = "developer";
  mocks.workspaceId = "ws-1";
  mocks.getByWorkspace.mockResolvedValue({ success: true, data: [] });
  const view = workspacePage("codex");
  const viewKey = workspaceViewKey({ backendId: null, mode: "developer", workspaceId: "ws-1" });
  const key = composerOwnerKey({
    backendId: null, mode: "developer", workspaceId: "ws-1",
    providerId: "codex", spaceId: "codex-space", draftId: "side",
  }, null);
  await act(async () => {
    view.store.dispatch(rememberSentModel({ backendId: null, providerId: "codex", spaceId: "codex-space",
      settings: { model: "last-used", config: { modelReasoningEffort: "low" } }, order: 1 }));
    view.store.dispatch(setDraftText({ key, text: "Continue from this draft" }));
    view.store.dispatch(setConversationSettings({ key, settings: { model: "draft-choice", config: { modelReasoningEffort: "high" } } }));
    view.store.dispatch(setRunDirectoryDraft({ key, directories: ["/extra"] }));
    view.store.dispatch(setSelectedCollectionId("last-work-project"));
    view.store.dispatch(setPrimaryChatDraft({ viewKey, id: "side", spaceId: "codex-space" }));
    view.store.dispatch(setActiveTab("new-run"));
  });
  expect(view.result.current).toMatchObject({
    ownerKey: key, goal: "Continue from this draft", selectedModel: "draft-choice", additionalDirectories: ["/extra"],
  });
});

describe("project chat sidebar", () => {
  function conversations() {
    mocks.mode = "developer";
    mocks.workspaceId = "ws-1";
    const chats = [
      { ...run, id: "recent-chat", mode: "developer" as const, workspaceId: "ws-1" },
      { ...run, id: "older-chat", mode: "developer" as const, workspaceId: "ws-1" },
    ];
    mocks.getByWorkspace.mockResolvedValue({ success: true, data: chats });
    mocks.getById.mockImplementation(async (id: string) => ({ success: true, data: chats.find((chat) => chat.id === id) }));
    return chats;
  }

  it("starts New Run with the last sent model and effort even after visiting and editing another provider's chat", async () => {
    const [first, second] = conversations();
    const chats = [
      { ...first, providerId: "codex", spaceId: "codex-space",
        configSnapshot: { conversationSettings: { model: "astra", config: { modelReasoningEffort: "high" } } } },
      { ...second, configSnapshot: { conversationSettings: { model: "haiku", config: {} } } },
    ];
    mocks.getByWorkspace.mockResolvedValue({ success: true, data: chats });
    mocks.getById.mockImplementation(async (id: string) => ({ success: true, data: chats.find((chat) => chat.id === id) }));
    mocks.checkCanResume.mockResolvedValue(true);
    const view = workspacePage();
    await waitFor(() => expect(view.result.current.canResume).toBe(true));
    await act(async () => { await view.result.current.handleExecute("Use Astra"); });
    expect(mocks.continueRun.mock.calls[0].slice(0, 3)).toEqual([first.id, "Use Astra", "astra"]);
    await act(async () => { await view.result.current.handleModelChange("sol"); });
    act(() => view.result.current.handleSelectRunTab(second.id));
    expect(view.result.current.selectedModel).toBe("haiku");
    expect(view.store.getState().activeSpaceId).toBe("claude-space");
    await act(async () => { await view.result.current.handleModelChange("opus"); });
    act(() => view.result.current.handleNewRun());
    expect(view.store.getState().activeSpaceId).toBe("codex-space");
    expect(view.result.current.contextParts).toMatchObject({ providerId: "codex", spaceId: "codex-space" });
    expect(view.result.current.conversationSettings).toMatchObject({ model: "astra", config: { modelReasoningEffort: "high" } });
    act(() => view.result.current.handleDraftSpaceChange("claude-space"));
    await act(async () => { await view.result.current.handleModelChange("sonnet"); });
    expect(view.result.current.selectedModel).toBe("sonnet");
    await act(async () => { expect(await view.result.current.handleExecute("Rejected")).toBeNull(); });
    expect(view.store.getState().workspace.recentSentModelsByBackend.local[0].model).toBe("astra");
    view.unmount();
  });

  it.each(["work", "chat"])("uses the last send in %s unless the provider is Code-only", async (mode) => {
    mocks.mode = mode;
    mocks.getById.mockResolvedValue({ success: true, data: { ...run, mode } });
    const view = workspacePage();
    const send = { backendId: null, providerId: "codex", spaceId: "codex-space", settings: { model: "astra", config: {} }, order: 1 };
    act(() => view.store.dispatch(rememberSentModel(send)));
    act(() => view.store.dispatch(setActiveTab(run.id)));
    await waitFor(() => expect(view.result.current.composerRun?.id).toBe(run.id));
    act(() => view.store.dispatch(openNewRunTab()));
    expect(view.result.current.contextParts.providerId).toBe("codex");
    expect(view.result.current.selectedModel).toBe("astra");
    act(() => view.store.dispatch(setActiveTab(run.id)));
    await waitFor(() => expect(view.result.current.composerRun?.id).toBe(run.id));
    act(() => view.store.dispatch(rememberSentModel({ ...send, order: 2, providerId: "cursor", spaceId: "cursor-space",
      settings: { model: "composer", config: {} } })));
    act(() => view.store.dispatch(openNewRunTab()));
    expect(view.result.current.contextParts.providerId).toBe("claude_code");
    expect(view.result.current.selectedModel).not.toBe("composer");
    view.unmount();
  });

  it("uses the most recent enabled model for a new run when the last provider is off", async () => {
    conversations();
    mocks.archivedSpaceId = "cursor-space";
    const view = workspacePage();
    await waitFor(() => expect(view.result.current.activeTab).toBe("recent-chat"));
    act(() => {
      view.store.dispatch(rememberSentModel({ backendId: null, providerId: "codex", spaceId: "codex-space",
        settings: { model: "astra", config: { modelReasoningEffort: "high" } }, order: 1 }));
      view.store.dispatch(rememberSentModel({ backendId: null, providerId: "cursor", spaceId: "cursor-space",
        settings: { model: "composer", config: {} }, order: 2 }));
      view.result.current.handleNewRun();
    });
    expect(view.result.current.contextParts.providerId).toBe("codex");
    expect(view.result.current.conversationSettings).toMatchObject({ model: "astra", config: { modelReasoningEffort: "high" } });
    expect(view.result.current.providerInactive).toBe(false);
    expect(view.store.getState().workspace.recentSentModelsByBackend.local[0].providerId).toBe("cursor");
    view.unmount();
  });

  it("restores each provider's Space, model and unsent follow-up in the same chat heading", async () => {
    const [first, second] = conversations();
    const chats = [
      { ...first, configSnapshot: { conversationSettings: { model: "sonnet", config: {} } } },
      { ...second, providerId: "codex", spaceId: "codex-space", configSnapshot: { conversationSettings: { model: "gpt", config: {} } } },
    ];
    mocks.getByWorkspace.mockResolvedValue({ success: true, data: chats });
    mocks.getById.mockImplementation(async (id: string) => ({ success: true, data: chats.find((chat) => chat.id === id) }));
    const view = workspacePage();
    await waitFor(() => expect(view.result.current.selectedModel).toBe("sonnet"));
    expect(mocks.getByWorkspace.mock.calls[0][1].providerId).toBeUndefined();
    act(() => view.result.current.handleSelectRunTab(second.id));
    expect(view.result.current.selectedModel).toBe("gpt");
    expect(view.result.current.contextParts).toMatchObject({ spaceId: "codex-space", providerId: "codex" });
    act(() => view.result.current.setGoal("Unsent follow-up"));
    act(() => view.result.current.handleNewRun());
    expect(view.result.current.goal).toBe("");
    expect(view.result.current.contextParts.providerId).toBe("codex");
    expect(view.result.current.contextParts.spaceId).toBe("codex-space");
    act(() => view.result.current.handleSelectRunTab(first.id));
    expect(view.result.current.selectedModel).toBe("sonnet");
    expect(view.store.getState().activeSpaceId).toBe("claude-space");
    act(() => view.result.current.handleSelectRunTab(second.id));
    expect(view.result.current.goal).toBe("Unsent follow-up");
    expect(view.result.current.runs.map((chat) => chat.id)).toEqual([first.id, second.id]);
    expect(view.result.current.tabRuns.map((chat) => chat.id)).toEqual([second.id]);
    expect(mocks.getByWorkspace).toHaveBeenCalledTimes(1);
    view.unmount();
  });

  it.each(["work", "chat"] as const)("hands a %s conversation to Codex without leaving its run or submitting the draft", async (mode) => {
    mocks.mode = mode;
    const source = { ...run, mode, configSnapshot: { conversationSettings: { model: "sonnet", config: {} } } };
    mocks.getById.mockResolvedValue({ success: true, data: source });
    const page = workspacePage("claude_code", {}, run.id);
    await waitFor(() => expect(page.result.current.composerRun?.id).toBe(run.id));
    expect(page.result.current.providerSpaces.map((space) => space.providerId)).toEqual(["claude_code", "codex"]);
    const key = page.result.current.ownerKey;
    act(() => {
      page.result.current.setGoal("Continue here");
      page.result.current.setAdditionalDirectories(["/extra"]);
    });
    const updated = { ...source, spaceId: "codex-space", providerId: "codex",
      configSnapshot: { handoffPending: true, conversationSettings: { model: "gpt", config: {} } } };
    mocks.handoffInPlace.mockResolvedValue({ success: true, data: updated });
    await act(async () => page.result.current.handleHandoff("codex-space"));
    expect(mocks.handoffInPlace).toHaveBeenCalledExactlyOnceWith({
      runId: run.id, sourceProviderId: "claude_code", targetSpaceId: "codex-space",
    });
    expect(page.result.current.ownerKey).toBe(key);
    expect(page.result.current.pathname).toBe("/code/runs/" + run.id);
    expect(page.result.current.contextParts).toMatchObject({ providerId: "codex", spaceId: "codex-space", mode });
    expect(page.result.current.selectedModel).toBe("gpt");
    expect(page.store.getState().activeSpaceId).toBe("codex-space");
    expect(page.result.current.goal).toBe("Continue here");
    expect(page.result.current.additionalDirectories).toEqual(["/extra"]);
    expect(mocks.continueRun).not.toHaveBeenCalled();
    await act(async () => { await page.result.current.handleExecute(); });
    expect(mocks.continueRun.mock.calls[0].slice(0, 3)).toEqual([run.id, "Continue here", "gpt"]);
    expect(mocks.executeRun).not.toHaveBeenCalled();
    page.unmount();
  });

  it("clears a draft folder after handing off to a provider without folder support", async () => {
    mocks.mode = "developer";
    mocks.workspaceId = "ws-1";
    const source = { ...run, mode: "developer", workspaceId: "ws-1" };
    mocks.getByWorkspace.mockResolvedValue({ success: true, data: [source] });
    mocks.getById.mockResolvedValue({ success: true, data: source });
    const page = workspacePage();
    await waitFor(() => expect(page.result.current.composerRun?.id).toBe(run.id));
    const key = page.result.current.ownerKey;
    act(() => {
      page.result.current.setGoal("Keep this message");
      page.result.current.setAdditionalDirectories(["/extra"]);
    });

    mocks.handoffInPlace.mockResolvedValueOnce({ success: false, error: "Provider unavailable" });
    await act(async () => page.result.current.handleHandoff("cursor-space"));
    expect(page.result.current.additionalDirectories).toEqual(["/extra"]);

    const updated = { ...source, providerId: "cursor", spaceId: "cursor-space",
      configSnapshot: { handoffPending: true, conversationSettings: { model: "composer", config: {} } } };
    mocks.getById.mockResolvedValue({ success: true, data: updated });
    mocks.handoffInPlace.mockResolvedValueOnce({ success: true, data: updated });
    await act(async () => page.result.current.handleHandoff("cursor-space"));

    expect(page.result.current.contextParts.providerId).toBe("cursor");
    expect(page.result.current.additionalDirectories).toEqual([]);
    expect(page.store.getState().workspace.runDirectoryDrafts[key]).toBeUndefined();
    expect(page.result.current.goal).toBe("Keep this message");
    page.unmount();
  });

  it.each(["work", "chat", "developer"] as const)("hands off an inactive %s chat in place only when a message is submitted with a model", async (mode) => {
    mocks.mode = mode;
    if (mode === "developer") mocks.workspaceId = "ws-1";
    mocks.archivedSpaceId = "codex-space";
    const source = { ...run, mode, workspaceId: mocks.workspaceId ?? null, providerId: "codex", spaceId: "codex-space",
      configSnapshot: { conversationSettings: { model: "astra", config: { modelReasoningEffort: "high" } } } };
    mocks.getById.mockResolvedValue({ success: true, data: source });
    mocks.checkCanResume.mockResolvedValue(true);
    mocks.getByWorkspace.mockResolvedValue({ success: true, data: [source] });
    const view = workspacePage("claude_code", {}, mode === "developer" ? undefined : source.id);
    await waitFor(() => expect(view.result.current.providerInactive).toBe(true));
    expect(view.result.current.selectedModel).toBe("astra");
    expect(view.result.current.providerSpaces.map((s) => s.id)).toEqual(mode === "developer"
      ? ["claude-space", "cursor-space", "opencode-space"] : ["claude-space"]);
    expect(view.store.getState().activeSpaceId).not.toBe("codex-space");
    const key = view.result.current.ownerKey;
    act(() => view.result.current.setGoal("Continue here"));
    await act(async () => {
      expect(await view.result.current.handleExecute()).toBeNull();
      expect(await view.result.current.handleCreateVoiceConversation()).toBeNull();
      expect(view.result.current.handleQueueSnapshot({ text: "Queue", files: [], contextItems: [] })).toBe(false);
      await view.result.current.handleModelChange("other");
    });
    expect(view.result.current.selectedModel).toBe("astra");
    expect(mocks.createVoiceConversation).not.toHaveBeenCalled();
    expect(mocks.handoffInPlace).not.toHaveBeenCalled();
    const settings = { model: "sonnet", config: { effortLevel: "high", thinkingMode: true } };
    const handoff = { targetSpaceId: "claude-space", selection: { model: "sonnet", effort: "high", thinkingMode: true } };
    await act(async () => view.result.current.handleHandoff("claude-space"));
    expect(mocks.handoffInPlace).not.toHaveBeenCalled();
    expect(view.result.current.goal).toBe("Continue here");
    expect(mocks.continueRun).not.toHaveBeenCalled();
    const updated = { ...run, mode, workspaceId: source.workspaceId,
      configSnapshot: { handoffPending: true, conversationSettings: settings } };
    mocks.handoffInPlace.mockImplementationOnce(async () => {
      mocks.getById.mockResolvedValue({ success: true, data: updated });
      return { success: true, data: updated };
    });
    await act(async () => { await view.result.current.handleExecute(undefined, { handoff }); });
    expect(mocks.handoffInPlace).toHaveBeenCalledExactlyOnceWith({
      runId: run.id, sourceProviderId: "codex", ...handoff,
    });
    expect(view.result.current.providerInactive).toBe(false);
    expect(view.result.current.ownerKey).toBe(key);
    expect(view.result.current.goal).toBe("");
    expect(mocks.continueRun).toHaveBeenCalledOnce();
    expect(mocks.continueRun.mock.calls[0].slice(0, 3)).toEqual([run.id, "Continue here", "sonnet"]);
    expect(mocks.continueRun.mock.calls[0][6]).toMatchObject(settings);
    expect(view.store.getState().workspace.recentSentModelsByBackend.local[0]).toMatchObject({
      providerId: "claude_code", spaceId: "claude-space", model: "sonnet", effort: settings.config,
    });
    expect(mocks.executeRun).not.toHaveBeenCalled();
    view.unmount();
  });

  it("retains the draft if the target is disabled or the selected model disappears before sending", async () => {
    mocks.disabledProviderId = "claude_code";
    const view = workspacePage("codex", {}, run.id);
    await waitFor(() => expect(view.result.current.providerInactive).toBe(true));
    const handoff = { targetSpaceId: "codex-space", selection: { model: "astra", effort: "high", thinkingMode: true } };
    await act(async () => { await view.result.current.handleExecute(undefined, { handoff }); });
    act(() => view.result.current.setGoal("Keep my message"));
    await act(async () => {
      await view.result.current.handleExecute(undefined, { handoff: { ...handoff, targetSpaceId: "removed" } });
    });
    expect(mocks.handoffInPlace).not.toHaveBeenCalled();
    mocks.handoffInPlace.mockResolvedValueOnce({ success: false, error: "Model unavailable" });
    await act(async () => { await view.result.current.handleExecute(undefined, { handoff }); });
    expect(mocks.handoffInPlace).toHaveBeenCalledOnce();
    expect(view.result.current.goal).toBe("Keep my message");
    expect(view.result.current.contextParts.providerId).toBe("claude_code");
    expect(mocks.executeRun).not.toHaveBeenCalled();
    expect(mocks.continueRun).not.toHaveBeenCalled();
    expect(view.store.getState().workspace.recentSentModelsByBackend.local).toBeUndefined();
    view.unmount();
  });

  it("uses the main composer's enabled profiles when the floating renderer has stale Space data", async () => {
    mocks.archivedSpaceId = "codex-space";
    const view = workspacePage("claude_code", {}, run.id, ["codex-space"]);
    await waitFor(() => expect(view.result.current.composerRun?.id).toBe(run.id));
    expect(view.result.current.providerInactive).toBe(true);
    expect(view.result.current.providerSpaces.map((space) => space.id)).toEqual(["codex-space"]);
    view.unmount();
  });

  it("unlocks the same chat when the runtime is enabled again", async () => {
    mocks.disabledProviderId = "claude_code";
    mocks.archivedSpaceId = "codex-space";
    mocks.checkCanResume.mockResolvedValue(true);
    const view = workspacePage("claude_code", {}, run.id);
    await waitFor(() => expect(view.result.current.composerRun?.id).toBe(run.id));
    expect(view.result.current.providerInactive).toBe(true);
    expect(view.result.current.providerSpaces).toEqual([]);
    await act(async () => view.result.current.handleHandoff("codex-space"));
    expect(mocks.handoffInPlace).not.toHaveBeenCalled();
    mocks.disabledProviderId = "";
    view.rerender();
    await waitFor(() => expect(view.result.current.canResume).toBe(true));
    expect(view.result.current.providerInactive).toBe(false);
    expect(view.result.current.composerRun?.id).toBe(run.id);
    view.unmount();
  });

  it("moves an unsent prompt and its attachments when choosing a provider, keeping separate model choices", async () => {
    conversations();
    const view = workspacePage();
    await waitFor(() => expect(view.result.current.activeTab).toBe("recent-chat"));
    act(() => view.result.current.handleNewRun());
    const file = { kind: "file", type: "file", name: "demo.ts", fullPath: "/repo/demo.ts" } as const;
    const original = view.result.current.ownerKey;
    act(() => {
      view.store.dispatch(addContextItem(file));
      view.result.current.setGoal("Review this change");
      void view.result.current.handleModelChange("sonnet");
    });
    act(() => view.result.current.handleDraftSpaceChange("codex-space"));
    expect(view.result.current.contextParts).toMatchObject({ providerId: "codex", spaceId: "codex-space" });
    expect(mocks.moveUploads).toHaveBeenCalledWith(original, view.result.current.ownerKey, { merge: true });
    expect(view.result.current.goal).toBe("Review this change");
    expect(view.result.current.contextItems).toEqual([file]);
    expect(view.result.current.selectedModel).toBe("codex-default");
    act(() => { void view.result.current.handleModelChange("gpt"); });
    act(() => view.result.current.handleDraftSpaceChange("claude-space"));
    expect(view.result.current.selectedModel).toBe("sonnet");
    act(() => view.result.current.handleDraftSpaceChange("codex-space"));
    expect(view.result.current.selectedModel).toBe("gpt");
    expect(view.result.current.contextItems).toEqual([file]);
    await act(async () => { await view.result.current.handleExecute(); });
    expect(mocks.executeRun.mock.calls[0].slice(0, 4)).toEqual(["Review this change", "ws-1", "codex", "gpt"]);
    view.unmount();
  });

  it("opens only the current chat even when other chats are pinned", async () => {
    const [recent, older] = conversations();
    mocks.getByWorkspace.mockResolvedValue({ success: true, data: [recent, { ...older, pinnedAt: new Date() }] });
    const view = workspacePage();
    await waitFor(() => expect(view.result.current.activeTab).toBe(recent.id));
    expect(mocks.getByWorkspace).toHaveBeenCalledWith("ws-1", expect.objectContaining({ includePinned: true }));
    expect(view.result.current.tabRuns.map((chat) => chat.id)).toEqual([recent.id]);
    expect(view.result.current.runs).toHaveLength(2);
    act(() => view.result.current.handleSelectRunTab(older.id));
    expect(view.result.current.tabRuns.map((chat) => chat.id)).toEqual([older.id]);
    view.unmount();
  });

  it("replaces the open chat and preserves history and drafts when switching or closing it", async () => {
    conversations();
    const view = workspacePage();
    await waitFor(() => expect(view.result.current.activeTab).toBe("recent-chat"));
    expect(view.result.current.tabRuns.map((chat) => chat.id)).toEqual(["recent-chat"]);
    act(() => view.result.current.handleSelectRunTab("older-chat"));
    act(() => view.result.current.handleSelectRunTab("older-chat"));
    expect(view.result.current.tabRuns.map((chat) => chat.id)).toEqual(["older-chat"]);
    expect(view.store.getState().workspace.openRunIds).toEqual(["older-chat"]);
    act(() => view.result.current.setGoal("Unsent follow-up"));
    act(() => view.result.current.handleSelectRunTab("recent-chat"));
    expect(view.result.current.tabRuns.map((chat) => chat.id)).toEqual(["recent-chat"]);
    act(() => view.result.current.handleSelectRunTab("older-chat"));
    expect(view.result.current.goal).toBe("Unsent follow-up");
    act(() => view.result.current.handleCloseTab("older-chat"));
    expect(view.result.current.activeTab).toBe("new-run");
    expect(view.result.current.tabRuns).toEqual([]);
    expect(view.store.getState().workspace.openRunIds).toEqual([]);
    expect(view.result.current.runs.map((chat) => chat.id)).toEqual(["recent-chat", "older-chat"]);
    expect(mocks.archiveRun).not.toHaveBeenCalled();
    act(() => view.result.current.handleSelectRunTab("older-chat"));
    expect(view.result.current.goal).toBe("Unsent follow-up");
    view.unmount();
  });

  it.each(["editor", "review"])("keeps the current chat beside %s after visiting several chats", async (tab) => {
    conversations();
    const view = workspacePage();
    await waitFor(() => expect(view.result.current.activeTab).toBe("recent-chat"));
    act(() => view.result.current.handleSelectRunTab("older-chat"));
    act(() => view.result.current.handleSelectRunTab("recent-chat"));
    act(() => {
      view.store.dispatch(setSelectedFile({ name: "readme.md", fullPath: "/repo/readme.md", type: "file" }));
      view.result.current.handleSelectEditorTab();
    });
    if (tab === "review") {
      act(() => view.result.current.handleSelectRunTab("older-chat"));
      act(() => view.result.current.handleSelectReviewTab());
    }
    const selectedChatId = tab === "review" ? "older-chat" : "recent-chat";
    expect(view.result.current.runs).toHaveLength(2);
    expect(view.result.current.activeTab).toBe(tab);
    expect(view.result.current.tabRuns.map((chat) => chat.id)).toEqual([selectedChatId]);
    expect(view.result.current.selectedFile?.name).toBe("readme.md");
    expect(view.store.getState().workspace.openRunIds).toEqual([selectedChatId]);
    act(() => {
      const event = { stopPropagation() {} } as React.MouseEvent;
      if (tab === "review") view.result.current.handleCloseReviewTab(event);
      else view.result.current.handleCloseEditorTab(event);
    });
    expect(view.result.current.activeTab).toBe(selectedChatId);
    view.unmount();
  });

  it("replaces the existing chat with a new conversation", async () => {
    conversations();
    const view = workspacePage();
    await waitFor(() => expect(view.result.current.activeTab).toBe("recent-chat"));
    act(() => view.result.current.handleNewRun());
    expect(view.result.current.activeTab).toBe("new-run");
    expect(view.result.current.showNewRunTab).toBe(true);
    expect(view.result.current.tabRuns).toEqual([]);
    expect(view.store.getState().workspace.openRunIds).toEqual([]);
    expect(view.result.current.runs).toHaveLength(2);
    expect(mocks.archiveRun).not.toHaveBeenCalled();
    act(() => view.result.current.handleSelectRunTab("older-chat"));
    expect(view.result.current.showNewRunTab).toBe(false);
    expect(view.result.current.tabRuns.map((chat) => chat.id)).toEqual(["older-chat"]);
    view.unmount();
  });

  it("restores the centered new-chat state when an old draft tab is closed", async () => {
    conversations();
    const view = workspacePage();
    await waitFor(() => expect(view.result.current.activeTab).toBe("recent-chat"));
    act(() => view.result.current.handleNewRun());
    act(() => view.result.current.setGoal("Unsent new conversation"));
    act(() => view.result.current.handleCloseNewRunTab({ stopPropagation() {} } as React.MouseEvent));
    expect(view.result.current.activeTab).toBe("new-run");
    expect(view.result.current.showNewRunTab).toBe(true);
    expect(view.result.current.showInput).toBe(true);
    expect(view.result.current.goal).toBe("Unsent new conversation");
    expect(view.result.current.tabRuns).toEqual([]);
    expect(mocks.archiveRun).not.toHaveBeenCalled();
    view.unmount();
  });

  it("restores one selected chat when moving between a project's workspaces", async () => {
    const chats = conversations();
    const worktreeChat = { ...chats[0], id: "worktree-chat", workspaceId: "ws-2" };
    mocks.getByWorkspace.mockImplementation(async (id: string) => ({ success: true, data: id === "ws-1" ? chats : [worktreeChat] }));
    mocks.getById.mockImplementation(async (id: string) => ({ success: true,
      data: [worktreeChat, ...chats].find((chat) => chat.id === id) }));
    const view = workspacePage();
    await waitFor(() => expect(view.result.current.activeTab).toBe("recent-chat"));
    act(() => view.result.current.handleSelectRunTab("older-chat"));
    mocks.workspaceId = "ws-2";
    view.rerender();
    await waitFor(() => expect(view.result.current.activeTab).toBe("worktree-chat"));
    expect(view.result.current.tabRuns.map((chat) => chat.id)).toEqual(["worktree-chat"]);
    mocks.workspaceId = "ws-1";
    view.rerender();
    await waitFor(() => expect(view.result.current.tabRuns.map((chat) => chat.id)).toEqual(["older-chat"]));
    expect(view.store.getState().workspace.openRunIds).toEqual(["older-chat"]);
    view.unmount();
  });

  it("navigates between conversations, skips reselecting a chat and returns to a draft", async () => {
    conversations();
    const view = workspacePage();
    await waitFor(() => expect(view.result.current.activeTab).toBe("recent-chat"));
    act(() => view.result.current.handleSelectRunTab("older-chat"));
    act(() => view.result.current.handleSelectRunTab("older-chat"));
    expect(view.result.current.pathname).toBe("/code/ws-1");
    act(() => view.result.current.navigation.back!());
    expect(view.result.current.activeTab).toBe("recent-chat");
    expect(view.result.current.navigation.back).toBeUndefined();
    act(() => view.result.current.navigation.forward!());
    expect(view.result.current.activeTab).toBe("older-chat");
    act(() => view.result.current.handleNewRun());
    act(() => view.result.current.setGoal("Keep this draft"));
    act(() => view.result.current.navigation.back!());
    expect(view.result.current.activeTab).toBe("older-chat");
    act(() => view.result.current.navigation.forward!());
    expect(view.result.current.activeTab).toBe("new-run");
    expect(view.result.current.goal).toBe("Keep this draft");
    view.unmount();
  });

  it("restores sidebar chats sharing one workspace path without archiving either", async () => {
    const chats = conversations();
    const view = workspacePage();
    await waitFor(() => expect(view.result.current.activeTab).toBe("recent-chat"));
    await act(async () => view.result.current.jump(chats[1]));
    expect(view.result.current.activeTab).toBe("older-chat");
    act(() => view.result.current.navigation.back!());
    expect(view.result.current.activeTab).toBe("recent-chat");
    act(() => view.result.current.navigation.forward!());
    expect(view.result.current.activeTab).toBe("older-chat");
    expect(view.store.getState().workspace.openRunIds).toEqual(["older-chat"]);
    expect(mocks.archiveRun).not.toHaveBeenCalled();
    view.unmount();
  });

  it("returns to the conversation created from a draft after sending", async () => {
    const chats = conversations();
    const created = { ...chats[0], id: "created" };
    mocks.getById.mockImplementation(async (id) => ({ success: true, data: [created, ...chats].find((chat) => chat.id === id) }));
    mocks.executeRun.mockResolvedValue(created.id);
    const view = workspacePage();
    await waitFor(() => expect(view.result.current.activeTab).toBe("recent-chat"));
    act(() => view.result.current.handleNewRun());
    await act(async () => { expect(await view.result.current.handleExecute("Hello")).toBe(created.id); });
    act(() => view.result.current.navigation.back!());
    expect(view.result.current.activeTab).toBe("recent-chat");
    act(() => view.result.current.navigation.forward!());
    expect(view.result.current.activeTab).toBe(created.id);
    view.unmount();
  });

  it("opens an older sidebar chat outside the workspace's recent page", async () => {
    const chats = conversations();
    const older = { ...chats[0], id: "outside-recent-page" };
    mocks.getById.mockImplementation(async (id: string) => ({ success: true,
      data: id === older.id ? older : chats.find((chat) => chat.id === id) }));
    const view = workspacePage();
    await waitFor(() => expect(view.result.current.activeTab).toBe("recent-chat"));
    act(() => view.store.dispatch(setPendingRunId(older.id)));
    await waitFor(() => expect(view.result.current.activeTab).toBe(older.id));
    expect(view.store.getState().workspace.pendingRunId).toBeNull();
    expect(view.result.current.tabRuns.map((chat) => chat.id)).toEqual([older.id]);
    view.unmount();
  });

  it("shows a new-chat composer after the final open tab is closed", async () => {
    conversations();
    const view = workspacePage();
    await waitFor(() => expect(view.result.current.activeTab).toBe("recent-chat"));
    act(() => view.result.current.handleCloseTab("recent-chat"));
    expect(view.result.current.tabRuns).toEqual([]);
    expect(view.result.current.activeTab).toBe("new-run");
    expect(view.result.current.showNewRunTab).toBe(true);
    expect(view.result.current.runs).toHaveLength(2);
    expect(mocks.archiveRun).not.toHaveBeenCalled();
    view.unmount();
  });

  it("archives only through the separate archive action", async () => {
    conversations();
    const view = workspacePage();
    await waitFor(() => expect(view.result.current.activeTab).toBe("recent-chat"));
    await act(async () => { await view.result.current.handleArchiveRun("recent-chat"); });
    expect(mocks.archiveRun).toHaveBeenCalledExactlyOnceWith("recent-chat");
    expect(view.result.current.runs.map((chat) => chat.id)).toEqual(["older-chat"]);
    expect(view.result.current.activeTab).toBe("new-run");
    view.unmount();
  });

  it("keeps an open chat selected when archiving fails", async () => {
    conversations();
    mocks.archiveRun.mockReturnValue({ unwrap: async () => { throw new Error("Offline"); } });
    const view = workspacePage();
    await waitFor(() => expect(view.result.current.activeTab).toBe("recent-chat"));
    await act(async () => { await view.result.current.handleArchiveRun("recent-chat"); });
    expect(view.result.current.activeTab).toBe("recent-chat");
    expect(view.result.current.tabRuns.map((chat) => chat.id)).toEqual(["recent-chat"]);
    view.unmount();
  });
});

describe("document previews across routes", () => {
  it("parks the chat's PDF on leaving and restores it without replacing Atlas's own preview", () => {
    const store = configureStore({
      reducer: {
        workspace: workspaceReducer,
      preview: previewReducer,
        runQueue: runQueueReducer,
        appSettings: appSettingsReducer,
        backends: () => ({ activeBackendId: null }),
      },
    });
    mocks.getState.mockImplementation(() => store.getState());
    let panel!: ReturnType<typeof useDocumentViewer>;
    let page!: ReturnType<typeof useWorkspacePage>;
    let navigate!: ReturnType<typeof useNavigate>;
    function Workspace() {
      page = useWorkspacePage("claude_code");
      return null;
    }
    function Navigation() {
      panel = useDocumentViewer();
      navigate = useNavigate();
      return createElement(Routes, null,
        createElement(Route, { path: "/code", element: createElement(Workspace) }),
        createElement(Route, { path: "/atlas", element: null }),
      );
    }
    render(createElement(Provider, { store } as ComponentProps<typeof Provider>,
      createElement(MemoryRouter, { initialEntries: ["/code"] },
        createElement(DocumentViewerProvider, null, createElement(Navigation)),
      ),
    ));
    const chatDoc = { path: "/tmp/chat.pdf", fileName: "chat.pdf", docType: "pdf" as const };
    const atlasDoc = { path: "/tmp/atlas.pdf", fileName: "atlas.pdf", docType: "pdf" as const };
    const chatOwner = page.ownerKey;
    act(() => panel.open(chatDoc));
    expect(panel.isOpen).toBe(true);

    act(() => navigate("/atlas"));
    expect(panel.isOpen).toBe(false);
    expect(panel.currentDoc).toBeNull();
    expect(store.getState().preview.byOwner[chatOwner].tabs).toEqual([expect.objectContaining({ kind: "document", doc: chatDoc })]);

    act(() => panel.open(atlasDoc));
    expect(panel.currentDoc).toEqual(atlasDoc);
    act(() => navigate("/code"));
    expect(panel.isOpen).toBe(true);
    expect(panel.currentDoc).toEqual(chatDoc);
    act(() => navigate("/atlas"));
    expect(panel.isOpen).toBe(true);
    expect(panel.currentDoc).toEqual(atlasDoc);

    act(() => navigate("/code"));
    act(() => panel.close());
    act(() => navigate("/atlas"));
    expect(panel.currentDoc).toEqual(atlasDoc);
    act(() => panel.close());
    act(() => navigate("/code"));
    act(() => navigate("/atlas"));
    expect(panel.isOpen).toBe(false);
    act(() => panel.open(atlasDoc));
    act(() => navigate("/code"));
    expect(panel.isOpen).toBe(false);
    expect(panel.currentDoc).toEqual(chatDoc);
  });
});

describe("messages submitted during a run", () => {
  it.each([
    ["codex", "running"], ["codex", "queued"], ["claude", "running"], ["claude", "queued"],
  ] as const)("queues a %s follow-up with its attachments while the run is %s", async (variant, status) => {
    const providerId = variant === "claude" ? "claude_code" : "codex";
    const active = { ...run, providerId, spaceId: `${variant}-space`, status };
    mocks.getById.mockResolvedValue({ success: true, data: active });
    mocks.checkCanResume.mockResolvedValue(true);
    const page = workspacePage(providerId);
    act(() => page.store.dispatch(setActiveTab(active.id)));
    await waitFor(() => expect(page.result.current.composerRun?.status).toBe(status));
    await waitFor(() => expect(page.result.current.conversationSettingsReady).toBe(true));
    mocks.files = [{ file: new File(["reference"], "reference.png", { type: "image/png" }), type: "image" }];
    act(() => page.result.current.setGoal("Use the reference in the next response"));
    const ownerKey = page.result.current.ownerKey;
    await act(async () => { expect(await page.result.current.handleExecute()).toBe(active.id); });
    const queue = page.store.getState().runQueue.byOwner[ownerKey];
    expect(queue.mode).toBe("queue");
    expect(queue.messages).toHaveLength(1);
    expect(queue.messages[0]).toMatchObject({
      text: "Use the reference in the next response", status: "queued", attachmentNames: ["reference.png"],
    });
    expect(mocks.moveUploads).toHaveBeenCalledWith(ownerKey, queue.messages[0].uploadOwnerKey);
    expect(page.result.current.goal).toBe("");
    expect(page.result.current.composerRun?.status).toBe(status);
    expect(mocks.executeRun).not.toHaveBeenCalled();
    expect(mocks.continueRun).not.toHaveBeenCalled();
    expect(mocks.steer).not.toHaveBeenCalled();
  });
});

describe("submitted prompt feedback", () => {
  it("shows feedback while an unresumable conversation starts a fresh run", async () => {
    const created = { ...run, id: "replacement-run", status: "running" as const };
    mocks.getById.mockImplementation(async (id: string) => ({ success: true, data: id === created.id ? created : run }));
    let finish!: (id: string) => void;
    mocks.executeRun.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    const page = workspacePage();
    act(() => page.store.dispatch(setActiveTab(run.id)));
    await waitFor(() => expect(page.result.current.composerRun?.id).toBe(run.id));
    await waitFor(() => expect(page.result.current.conversationSettingsReady).toBe(true));
    act(() => page.result.current.setGoal("Start a fresh session"));
    let sending!: Promise<string | null>;
    act(() => { sending = page.result.current.handleExecute(); });
    expect(page.result.current.currentEvents.some((event) => event.content === "Start a fresh session")).toBe(true);
    await waitFor(() => expect(mocks.executeRun).toHaveBeenCalled());
    await act(async () => { finish(created.id); await sending; });
    expect(page.result.current.activeTab).toBe(created.id);
    expect(page.result.current.currentEvents.filter((event) => event.content === "Start a fresh session")).toHaveLength(1);
  });

  it("keeps unsent files when an automatic text-only start finishes", async () => {
    const existing = { file: new File(["old"], "old.txt"), type: "document" as const };
    const later = { file: new File(["new"], "new.txt"), type: "document" as const };
    mocks.files = [existing];
    let finish!: (id: string) => void;
    mocks.executeRun.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    const page = workspacePage();
    await waitFor(() => expect(page.result.current.showNewRunTab).toBe(true));
    act(() => { page.result.current.setGoal("Automatic instruction"); page.result.current.setAutoExecute(true); });
    await waitFor(() => expect(mocks.executeRun).toHaveBeenCalledOnce());
    mocks.files = [existing, later]; page.rerender();
    await act(async () => { finish(run.id); });
    await waitFor(() => expect(page.result.current.goal).toBe(""));
    page.rerender();
    expect(page.result.current.uploadedFiles).toEqual([existing, later]);
  });

  it("consumes accepted attachments while preserving files added during the send", async () => {
    const submitted = { file: new File(["old"], "old.txt"), type: "document" as const };
    const later = { file: new File(["new"], "new.txt"), type: "document" as const };
    mocks.files = [submitted];
    let finish!: (id: string) => void;
    mocks.executeRun.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    const page = workspacePage();
    await waitFor(() => expect(page.result.current.showNewRunTab).toBe(true));
    act(() => page.result.current.setGoal("Read my attachment"));
    let sending!: Promise<string | null>;
    act(() => { sending = page.result.current.handleExecute(); });
    await waitFor(() => expect(mocks.executeRun).toHaveBeenCalledOnce());
    mocks.files = [submitted, later]; page.rerender();
    await act(async () => { finish(run.id); await sending; });
    page.rerender();
    expect(page.result.current.uploadedFiles).toEqual([later]);
  });

  it("shows file attachments before serialization completes and preserves them when serialization fails", async () => {
    const file = { file: new File(["hi"], "note.txt", { type: "text/plain" }), type: "document" as const };
    mocks.files = [file];
    let fail!: (error: Error) => void;
    mocks.serializeAttachments.mockImplementation(() => new Promise((_resolve, reject) => { fail = reject; }));
    const page = workspacePage();
    await waitFor(() => expect(page.result.current.showNewRunTab).toBe(true));
    act(() => page.result.current.setGoal("Read my attachment"));
    let sending!: Promise<string | null>;
    act(() => { sending = page.result.current.handleExecute(); });
    expect(page.result.current.currentEvents[0].metadata?.attachments).toEqual([expect.objectContaining({ name: "note.txt" })]);
    expect(mocks.executeRun).not.toHaveBeenCalled();
    await act(async () => { fail(new Error("Could not read attachment")); await expect(sending).rejects.toThrow("Could not read attachment"); });
    expect(page.result.current.goal).toBe("Read my attachment");
    expect(page.result.current.uploadedFiles).toEqual([file]);
    expect(page.result.current.isSubmitting).toBe(false);
    // The send guard is released after preparation errors, so retry is possible.
    mocks.serializeAttachments.mockResolvedValue([]);
    await act(async () => { await page.result.current.handleExecute(); });
    expect(mocks.executeRun).toHaveBeenCalledOnce();
  });

  it("keeps the submitted text with a failure when the session cannot prepare a persisted prompt", async () => {
    const created = { ...run, id: "failed-session", status: "failed" as const, lastError: "Session unavailable" };
    mocks.getById.mockResolvedValue({ success: true, data: created });
    mocks.getArtifacts.mockResolvedValue({ success: true, data: [] });
    mocks.executeRun.mockResolvedValue(created.id);
    const page = workspacePage();
    await waitFor(() => expect(page.result.current.showNewRunTab).toBe(true));
    act(() => page.result.current.setGoal("Do not lose my input"));
    await act(async () => { await page.result.current.handleExecute(); });
    expect(page.result.current.currentEvents).toEqual([expect.objectContaining({ content: "Do not lose my input", metadata: expect.objectContaining({ sendError: "Session unavailable" }) })]);
    expect(page.result.current.isSubmitting).toBe(false);
  });

  it("shows a new prompt while execution is pending, then replaces it with its persisted identity", async () => {
    const created = { ...run, id: "created-prompt", status: "running" as const, goal: "Hello immediately" };
    mocks.getArtifacts.mockResolvedValue({ success: true, data: [] });
    mocks.getById.mockResolvedValue({ success: true, data: created });
    let finish!: (id: string) => void;
    mocks.executeRun.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    const page = workspacePage();
    await waitFor(() => expect(page.result.current.showNewRunTab).toBe(true));
    act(() => page.result.current.setGoal(created.goal));
    let sending!: Promise<string | null>;
    act(() => { sending = page.result.current.handleExecute(); });
    expect(page.result.current.currentEvents).toEqual([expect.objectContaining({ content: created.goal, metadata: expect.objectContaining({ kind: "user-prompt", clientPromptId: expect.any(String) }) })]);
    expect(page.result.current.showEmptyState).toBe(false);
    expect(page.result.current.isSubmitting).toBe(true);
    await waitFor(() => expect(mocks.executeRun).toHaveBeenCalled());
    const clientPromptId = page.result.current.currentEvents[0].metadata!.clientPromptId;
    await act(async () => { finish(created.id); await sending; });
    expect(mocks.getHistory).toHaveBeenCalledWith(expect.objectContaining({ runId: created.id }));
    expect(page.result.current.currentEvents.filter((event) => event.content === created.goal)).toHaveLength(1);
    mocks.getArtifacts.mockResolvedValue({ success: true, data: [{ id: 41, runId: created.id, kind: "user-prompt", content: created.goal, metadata: { clientPromptId }, createdAt: new Date() }] });
    await act(async () => { await page.result.current.history.loadLatest(); });
    expect(page.result.current.currentEvents.filter((event) => event.content === created.goal)).toHaveLength(1);
    expect(page.result.current.currentEvents[0].id).not.toMatch(/^pending-prompt:/);
  });

  it.each([false, true])("shows a continuation before the API resolves without matching an older identical prompt (paused=%s)", async (paused) => {
    mocks.getById.mockResolvedValue({ success: true, data: run });
    mocks.checkCanResume.mockResolvedValue(true);
    let finish!: (success: boolean) => void;
    mocks.continueRun.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    const page = workspacePage();
    act(() => page.store.dispatch(setActiveTab(run.id)));
    await waitFor(() => expect(page.result.current.canResume).toBe(true));
    await waitFor(() => expect(page.result.current.currentEvents).toHaveLength(1));
    if (paused) act(() => page.result.current.history.setFollowing(false));
    act(() => page.result.current.setGoal(run.goal));
    let sending!: Promise<string | null>;
    act(() => { sending = page.result.current.handleExecute(); });
    expect(page.result.current.currentEvents.filter((event) => event.content === run.goal)).toHaveLength(2);
    await waitFor(() => expect(mocks.continueRun).toHaveBeenCalled());
    if (paused) expect(mocks.getHistory.mock.calls.at(-1)?.[0].direction).toBe("latest");
    await act(async () => { finish(true); await sending; });
    expect(page.result.current.currentEvents.filter((event) => event.content === run.goal)).toHaveLength(2);
  });

  it("preserves the draft after a rejected send and removes the unaccepted projection", async () => {
    let finish!: (id: null) => void;
    mocks.executeRun.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    const page = workspacePage();
    await waitFor(() => expect(page.result.current.showNewRunTab).toBe(true));
    act(() => page.result.current.setGoal("Keep this draft"));
    let sending!: Promise<string | null>;
    act(() => { sending = page.result.current.handleExecute(); });
    expect(page.result.current.currentEvents).toHaveLength(1);
    await waitFor(() => expect(mocks.executeRun).toHaveBeenCalled());
    await act(async () => { finish(null); await sending; });
    expect(page.result.current.goal).toBe("Keep this draft");
    expect(page.result.current.currentEvents).toHaveLength(0);
    expect(page.result.current.showNewRunTab).toBe(true);
  });

  it("keeps an unpersisted continuation out of older history and restores it when returning to latest", async () => {
    mocks.getById.mockResolvedValue({ success: true, data: run });
    mocks.checkCanResume.mockResolvedValue(true);
    const page = workspacePage();
    act(() => page.store.dispatch(setActiveTab(run.id)));
    await waitFor(() => expect(page.result.current.canResume).toBe(true));
    act(() => page.result.current.setGoal("Latest pending input"));
    await act(async () => { await page.result.current.handleExecute(); });
    expect(page.result.current.currentEvents.some((event) => event.content === "Latest pending input")).toBe(true);
    mocks.getHistory.mockResolvedValueOnce({ success: true, data: {
      artifacts: [{ id: 1, runId: run.id, kind: "user-prompt", content: "Older input", createdAt: new Date(1000) }],
      toolCalls: [], turns: [], start: { timestamp: 1000, source: "artifact", id: 1 },
      end: { timestamp: 2000, source: "artifact", id: 2 }, last: { timestamp: 3000, source: "artifact", id: 3 },
      hasOlder: false, hasNewer: true,
    } });
    await act(async () => { await page.result.current.history.loadOlder(); });
    expect(page.result.current.history.historical).toBe(true);
    expect(page.result.current.currentEvents.map((event) => event.content)).toEqual(["Older input"]);
    expect(page.result.current.sentPrompts.at(-1)?.text).toBe("Latest pending input");
    await act(async () => { await page.result.current.history.loadLatest(); });
    expect(page.result.current.currentEvents.some((event) => event.content === "Latest pending input")).toBe(true);
  });

  it("offers a chat's sent prompts to its composer and none to a new chat", async () => {
    mocks.getById.mockResolvedValue({ success: true, data: run });
    const page = workspacePage();
    act(() => page.store.dispatch(setActiveTab(run.id)));
    await waitFor(() => expect(page.result.current.sentPrompts.map(({ text }) => text)).toEqual([run.goal]));
    act(() => page.store.dispatch(openNewRunTab()));
    expect(page.result.current.sentPrompts).toEqual([]);
  });
});

describe("new conversation context", () => {
  it.each(["manual", "auto", "voice", "review"])("remembers controls after a successful %s start and resets new-run Plan/Goal", async (startVia) => {
    mocks.mode = "developer";
    mocks.workspaceId = "ws-1";
    const settings = { model: "chosen-model", config: {
      modelReasoningEffort: "ultra", thinkingMode: true, sandboxMode: "danger-full-access",
      serviceTier: "fast", goalMode: true, planMode: false,
    } };
    const created = { ...run, id: "remembered-run", providerId: "codex", workspaceId: "ws-1", mode: "developer", configSnapshot: { conversationSettings: settings } };
    mocks.getByWorkspace.mockResolvedValue({ success: true, data: [] });
    mocks.getById.mockResolvedValue({ success: true, data: created });
    mocks.executeRun.mockResolvedValue(created.id);
    mocks.createVoiceConversation.mockResolvedValue(created.id);
    mocks.executeReview.mockResolvedValue(created.id);
    const page = workspacePage("codex");
    await waitFor(() => expect(page.result.current.showNewRunTab).toBe(true));
    await act(async () => { await page.result.current.setConversationSettings(settings); });
    expect(page.store.getState().workspace.lastRunSettingsByProvider).toEqual({});
    if (startVia === "voice") {
      await act(async () => { await page.result.current.handleCreateVoiceConversation(); });
    } else if (startVia === "review") {
      act(() => page.store.dispatch(setPendingReviewTarget({ type: "uncommittedChanges" })));
      await waitFor(() => expect(page.result.current.activeTab).toBe(created.id));
    } else {
      act(() => { page.result.current.setGoal("Use these settings"); if (startVia === "auto") page.result.current.setAutoExecute(true); });
      if (startVia === "manual") await act(async () => { await page.result.current.handleExecute(); });
      await waitFor(() => expect(page.result.current.activeTab).toBe(created.id));
    }
    expect(page.store.getState().workspace.lastRunSettingsByProvider['["local","codex"]']).toMatchObject({
      ...settings, config: { ...settings.config, goalMode: false, planMode: false },
    });
    act(() => page.store.dispatch(openNewRunTab()));
    expect(page.result.current.conversationSettings).toMatchObject({
      ...settings, config: { ...settings.config, goalMode: false, planMode: false },
    });
    page.unmount();
  });

  it("does not remember selections when a new run fails to start", async () => {
    mocks.mode = "developer";
    mocks.workspaceId = "ws-1";
    mocks.getByWorkspace.mockResolvedValue({ success: true, data: [] });
    const page = workspacePage("codex");
    await waitFor(() => expect(page.result.current.showNewRunTab).toBe(true));
    await act(async () => {
      await page.result.current.handleModelChange("unsent-model");
      await page.result.current.handleSettingsConfigChange({ serviceTier: "fast", planMode: true });
    });
    act(() => page.result.current.setGoal("Fail this start"));
    await act(async () => { expect(await page.result.current.handleExecute()).toBeNull(); });
    expect(page.store.getState().workspace.lastRunSettingsByProvider).toEqual({});
    page.unmount();
  });

  it.each(["empty", "new-run"])("prepares fresh voice from %s and preserves the unsent draft in the new conversation", async (startAt) => {
    mocks.mode = "developer";
    mocks.workspaceId = "ws-1";
    const created = { ...run, id: "voice-created", providerId: "codex", workspaceId: "ws-1", mode: "developer", goal: null };
    const prior = { ...created, id: "prior", status: "succeeded" };
    mocks.getByWorkspace.mockResolvedValue({ success: true, data: startAt === "empty" ? [] : [prior] });
    mocks.getById.mockImplementation(async (id: string) => ({ success: true, data: id === prior.id ? prior : created }));
    mocks.createVoiceConversation.mockResolvedValue(created.id);
    const page = workspacePage("codex");
    if (startAt === "new-run") {
      await waitFor(() => expect(page.result.current.activeTab).toBe(prior.id));
      act(() => page.result.current.handleNewRun());
    }
    await waitFor(() => expect(page.result.current.showNewRunTab).toBe(true));
    act(() => {
      page.result.current.setGoal("Unsent written draft");
      page.result.current.handleSettingsConfigChange({ modelReasoningEffort: "ultra" });
    });
    const previousOwner = page.result.current.ownerKey;
    await act(async () => {
      expect(await page.result.current.handleCreateVoiceConversation()).toBe(created.id);
    });
    expect(mocks.createVoiceConversation).toHaveBeenCalledWith("ws-1", null, [], expect.objectContaining({ config: expect.objectContaining({ modelReasoningEffort: "ultra" }) }));
    expect(mocks.executeRun).not.toHaveBeenCalled();
    expect(mocks.continueRun).not.toHaveBeenCalled();
    expect(page.result.current.activeTab).toBe(created.id);
    expect(page.result.current.composerRun?.id).toBe(created.id);
    expect(page.result.current.goal).toBe("Unsent written draft");
    expect(mocks.moveUploads).toHaveBeenCalledWith(previousOwner, page.result.current.ownerKey);
    expect(page.store.getState().workspace.draftTextByKey[previousOwner] ?? "").toBe("");
  });

  it("continues the thread created by voice even when its idle run status never changes", async () => {
    mocks.mode = "developer";
    mocks.workspaceId = "ws-1";
    const blank = { ...run, id: "blank-voice", providerId: "codex", workspaceId: "ws-1", mode: "developer", goal: null, sessionId: null };
    mocks.getByWorkspace.mockResolvedValue({ success: true, data: [blank] });
    mocks.getById.mockResolvedValue({ success: true, data: blank });
    const page = workspacePage("codex");
    await waitFor(() => expect(page.result.current.composerRun?.id).toBe(blank.id));
    await waitFor(() => expect(mocks.checkCanResume).toHaveBeenCalledWith(blank.id));
    expect(page.result.current.canResume).toBe(false);
    // Native voice preparation has now persisted a thread, without a work turn.
    mocks.checkCanResume.mockResolvedValue(true);
    mocks.voiceState = { phase: "connected", runId: blank.id, connectionId: null, startedAt: null };
    page.rerender();
    await waitFor(() => expect(page.result.current.canResume).toBe(true));
    mocks.voiceState = { phase: "idle", runId: null, connectionId: null, startedAt: null };
    page.rerender();
    act(() => page.result.current.setGoal("First written follow-up"));
    await act(async () => { await page.result.current.handleExecute(); });
    expect(mocks.continueRun).toHaveBeenCalledWith(blank.id, "First written follow-up", expect.any(String), undefined, [], [], expect.any(Object), expect.any(String));
    expect(mocks.executeRun).not.toHaveBeenCalled();
  });

  it("sends the first app edit prompt to the prepared conversation while resume detection is pending", async () => {
    const edit = { ...run, id: "app-edit", goal: null, sessionId: null, configSnapshot: { htmlAppEditRunId: "app-edit" } };
    mocks.getById.mockResolvedValue({ success: true, data: edit });
    mocks.getArtifacts.mockResolvedValue({ success: true, data: [] });
    let resumeDetected!: (result: boolean) => void;
    mocks.checkCanResume.mockReturnValue(new Promise<boolean>((resolve) => { resumeDetected = resolve; }));
    const page = workspacePage(edit.providerId, {}, edit.id);
    await waitFor(() => expect(page.result.current.composerRun?.id).toBe(edit.id));
    expect(page.result.current.canResume).toBe(false);

    act(() => page.result.current.setGoal("Set the short break to 7 minutes"));
    await act(async () => { expect(await page.result.current.handleExecute()).toBe(edit.id); });
    expect(mocks.continueRun).toHaveBeenCalledExactlyOnceWith(edit.id, "Set the short break to 7 minutes", expect.any(String), undefined, [], [], expect.any(Object), expect.any(String));
    expect(mocks.executeRun).not.toHaveBeenCalled();
    await act(async () => { resumeDetected(true); });
  });

  it("does not start voice or retarget the composer after selecting another chat during preparation", async () => {
    mocks.mode = "developer";
    mocks.workspaceId = "ws-1";
    const existing = { ...run, providerId: "codex", workspaceId: "ws-1", mode: "developer" };
    const created = { ...existing, id: "voice-prepared", goal: null };
    mocks.getByWorkspace.mockResolvedValue({ success: true, data: [existing] });
    mocks.getById.mockImplementation(async (id) => ({ success: true, data: id === created.id ? created : existing }));
    let finish!: (id: string) => void;
    mocks.createVoiceConversation.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    const page = workspacePage("codex");
    await waitFor(() => expect(page.result.current.composerRun?.id).toBe(existing.id));
    act(() => page.store.dispatch(openNewRunTab()));
    let creating!: Promise<string | null>;
    act(() => { creating = page.result.current.handleCreateVoiceConversation(); });
    await waitFor(() => expect(mocks.createVoiceConversation).toHaveBeenCalledOnce());
    await act(async () => { expect(await page.result.current.handleCreateVoiceConversation()).toBeNull(); });
    act(() => page.result.current.handleSelectRunTab(existing.id));
    await act(async () => { finish(created.id); expect(await creating).toBeNull(); });
    expect(page.result.current.activeTab).toBe(existing.id);
    expect(page.result.current.composerRun?.id).toBe(existing.id);
    expect(mocks.createVoiceConversation).toHaveBeenCalledOnce();
  });

  it.each(["work", "chat"])("retargets a %s draft to a project without losing its text or context", async (mode) => {
    mocks.mode = mode;
    const page = workspacePage();
    await waitFor(() => expect(page.result.current.showNewRunTab).toBe(true));
    const previousOwner = page.result.current.ownerKey;
    const context = { kind: "skill" as const, name: "trip-planning" };
    act(() => {
      page.result.current.setGoal("Plan a trip");
      page.store.dispatch(setContextItemsForKey({ key: previousOwner, items: [context] }));
    });
    act(() => page.result.current.handleNewConversationContextChange({ collectionId: "trips" }));
    expect(page.result.current.goal).toBe("Plan a trip");
    expect(page.result.current.contextItems).toEqual([context]);
    expect(page.store.getState().workspace.selectedCollectionId).toBe("trips");
    expect(page.result.current.pathname).toBe("/code");
    expect(page.result.current.showNewRunTab).toBe(true);
    expect(mocks.moveUploads).toHaveBeenCalledWith(previousOwner, page.result.current.ownerKey);
    await act(async () => { await page.result.current.handleExecute(); });
    expect(mocks.executeRun.mock.calls[0][6]).toBe("trips");
    act(() => page.result.current.handleNewConversationContextChange({ collectionId: null }));
    expect(page.store.getState().workspace.selectedCollectionId).toBeNull();
    expect(page.result.current.goal).toBe("Plan a trip");
  });

  it("opens a destination workspace's new-run draft instead of its saved run", async () => {
    mocks.mode = "developer";
    mocks.workspaceId = "ws-1";
    mocks.getByWorkspace.mockResolvedValue({ success: true, data: [] });
    const page = workspacePage("codex");
    await waitFor(() => expect(page.result.current.showNewRunTab).toBe(true));
    const previousOwner = page.result.current.ownerKey;
    const destination = { ...page.result.current.contextParts, workspaceId: "ws-2" };
    act(() => {
      page.store.dispatch(rememberSentModel({ backendId: null, providerId: "claude_code", spaceId: "claude-space",
        settings: { model: "haiku", config: {} }, order: 1 }));
      void page.result.current.handleModelChange("astra");
      page.result.current.setGoal("Fix the settings panel");
      page.store.dispatch(activateWorkspaceView({ key: workspaceViewKey(destination), workspaceId: "ws-2", providerId: "codex" }));
      page.store.dispatch(setActiveTab("saved-run"));
      page.store.dispatch(activateWorkspaceView({ key: workspaceViewKey(page.result.current.contextParts), workspaceId: "ws-1", providerId: "codex" }));
    });
    mocks.workspaceId = "ws-2";
    act(() => page.result.current.handleNewConversationContextChange({ workspaceId: "ws-2" }));
    expect(page.result.current.pathname).toBe("/code/ws-2");
    expect(page.result.current.showNewRunTab).toBe(true);
    expect(page.result.current.goal).toBe("Fix the settings panel");
    expect(page.result.current.selectedModel).toBe("astra");
    expect(page.result.current.ownerKey).toBe(composerOwnerKey(destination, null));
    expect(mocks.moveUploads).toHaveBeenCalledWith(previousOwner, page.result.current.ownerKey);
    await act(async () => { await page.result.current.handleExecute(); });
    expect(mocks.executeRun.mock.calls[0].slice(1, 4)).toEqual(["ws-2", "codex", "astra"]);
  });
});

describe("browser annotation submission", () => {
  const element = {
    selector: "h1", tagName: "h1", text: "Introduction", styles: {},
    rect: { x: 0, y: 0, width: 100, height: 30 }, pageRect: { x: 0, y: 0, width: 100, height: 30 },
    scroll: { x: 0, y: 0 }, viewport: { width: 1000, height: 800 }, devicePixelRatio: 1,
  };
  const annotation: ContextBrowserItem = {
    ...element, kind: "browser", id: "annotation-1", url: "https://example.com", title: "Docs",
    elements: [element], comment: "Explain this heading", timestamp: "2026-10-02T11:00:00Z", screenshotMimeType: "image/png",
  };

  it("sends an annotation's comment when the main prompt is empty", async () => {
    const page = workspacePage();
    await waitFor(() => expect(page.result.current.showNewRunTab).toBe(true));
    act(() => page.store.dispatch(setContextItemsForKey({ key: page.result.current.ownerKey, items: [annotation] })));
    await act(async () => { await page.result.current.handleExecute(); });
    expect(mocks.executeRun.mock.calls[0][0]).toBe("Explain this heading");
    expect(mocks.executeRun.mock.calls[0][5]).toEqual([annotation]);
  });

  it("keeps an annotation edited while the previous comment is being sent", async () => {
    mocks.mode = "developer"; mocks.workspaceId = "ws-1";
    const existing = { ...run, workspaceId: "ws-1", mode: "developer" };
    mocks.getByWorkspace.mockResolvedValue({ success: true, data: [existing] });
    mocks.getById.mockResolvedValue({ success: true, data: existing });
    mocks.checkCanResume.mockResolvedValue(true);
    const page = workspacePage();
    await waitFor(() => expect(page.result.current.canResume).toBe(true));
    const key = page.result.current.ownerKey;
    act(() => page.store.dispatch(setContextItemsForKey({ key, items: [annotation] })));
    let finish!: (success: boolean) => void;
    mocks.continueRun.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    let sending!: Promise<string | null | undefined>;
    act(() => { sending = page.result.current.handleExecute(); });
    await waitFor(() => expect(mocks.continueRun).toHaveBeenCalled());
    const edited = { ...annotation, comment: "Make this heading smaller" };
    act(() => page.store.dispatch(setContextItemsForKey({ key, items: [edited] })));
    await act(async () => { finish(true); await sending; });
    expect(page.result.current.contextItems).toEqual([edited]);
  });
});

describe("workspace additional directory payload", () => {
  it.each([
    ["opencode", false],
    ["cursor", false],
    ["opencode", true],
    ["cursor", true],
  ] as const)("omits directory grants for a new %s prompt (auto=%s)", async (providerId, auto) => {
    mocks.mode = "developer";
    mocks.workspaceId = "ws-1";
    mocks.getByWorkspace.mockResolvedValue({ success: true, data: [] });
    const page = workspacePage(providerId);
    await waitFor(() => expect(page.result.current.showNewRunTab).toBe(true));

    act(() => {
      page.result.current.setGoal("hi");
      if (auto) page.result.current.setAutoExecute(true);
    });
    if (!auto) await act(async () => { await page.result.current.handleExecute(); });
    await waitFor(() => expect(mocks.executeRun).toHaveBeenCalled());
    expect(mocks.executeRun.mock.calls[0][7]).toBeUndefined();
  });

  it.each([
    ["opencode", false],
    ["cursor", false],
    ["opencode", true],
    ["cursor", true],
  ] as const)("omits directory grants for a %s follow-up (auto=%s)", async (providerId, auto) => {
    mocks.mode = "developer";
    mocks.workspaceId = "ws-1";
    const existing = { ...run, providerId, workspaceId: "ws-1", mode: "developer" };
    mocks.getByWorkspace.mockResolvedValue({ success: true, data: [existing] });
    mocks.getById.mockResolvedValue({ success: true, data: existing });
    mocks.checkCanResume.mockResolvedValue(true);
    const page = workspacePage(providerId);
    await waitFor(() => expect(page.result.current.canResume).toBe(true));

    act(() => {
      page.result.current.setGoal("continue");
      if (auto) page.result.current.setAutoExecute(true);
    });
    if (!auto) await act(async () => { await page.result.current.handleExecute(); });
    await waitFor(() => expect(mocks.continueRun).toHaveBeenCalled());
    expect(mocks.continueRun.mock.calls[0][5]).toBeUndefined();
    expect(mocks.executeRun).not.toHaveBeenCalled();
  });

  it.each(["claude_code", "codex"])("restores an explicit directory removal before another turn for %s", async (providerId) => {
    mocks.mode = "developer";
    mocks.workspaceId = "ws-1";
    const existing = {
      ...run,
      providerId,
      workspaceId: "ws-1",
      mode: "developer",
      configSnapshot: { additionalDirectories: ["/tmp/extra-project"] },
    };
    mocks.getByWorkspace.mockResolvedValue({ success: true, data: [existing] });
    mocks.getById.mockResolvedValue({ success: true, data: existing });
    mocks.checkCanResume.mockResolvedValue(true);
    const page = workspacePage(providerId);
    await waitFor(() => expect(page.result.current.canResume).toBe(true));

    act(() => page.result.current.setGoal("read the extra folder"));
    await act(async () => { await page.result.current.handleExecute(); });
    expect(mocks.continueRun.mock.calls[0][5]).toEqual(["/tmp/extra-project"]);

    act(() => page.result.current.setAdditionalDirectories([]));
    expect(page.result.current.additionalDirectories).toEqual([]);
    const { runDirectoryDrafts } = page.store.getState().workspace;
    page.unmount();

    const reopened = workspacePage(providerId, runDirectoryDrafts);
    await waitFor(() => expect(reopened.result.current.canResume).toBe(true));
    expect(reopened.result.current.additionalDirectories).toEqual([]);
    act(() => reopened.result.current.setGoal("stop using the extra folder"));
    await act(async () => { await reopened.result.current.handleExecute(); });
    expect(mocks.continueRun.mock.calls[1][5]).toEqual([]);
    reopened.unmount();
  });
});

describe("workspace conversations across renderers", () => {
  it.each(["goalMode", "planMode"] as const)("starts an app-requested new chat with %s off and preserves the previous chat's settings", async (toggle) => {
    mocks.mode = "developer"; mocks.workspaceId = "ws-1";
    const settings = { model: "chosen-model", config: {
      sandboxMode: "workspace-write", modelReasoningEffort: "", thinkingMode: false, serviceTier: "fast",
      goalMode: toggle === "goalMode", planMode: toggle === "planMode",
    } };
    const existing = { ...run, providerId: "codex", workspaceId: "ws-1", mode: "developer", configSnapshot: { conversationSettings: settings } };
    const expected = { ...settings, config: { ...settings.config, goalMode: false, planMode: false } };
    // A fresh backend run contains the submitted new-chat settings.
    const created = { ...existing, id: "new-app-run", configSnapshot: { conversationSettings: expected } };
    mocks.getByWorkspace.mockResolvedValue({ success: true, data: [existing] });
    mocks.getById.mockImplementation(async (id) => ({ success: true, data: id === created.id ? created : existing }));
    mocks.executeRun.mockResolvedValue(created.id);
    const page = workspacePage("codex");
    await waitFor(() => expect(page.result.current.composerRun?.id).toBe(existing.id));
    await waitFor(() => expect(page.result.current.conversationSettingsReady).toBe(true));
    const previousOwner = page.result.current.ownerKey;
    await act(async () => { expect(await page.result.current.handleExecute("New app chat", { target: "new" })).toBe(created.id); });
    expect(mocks.executeRun.mock.calls[0][8]).toEqual(expected);
    expect(page.result.current.conversationSettings).toEqual(expected);
    expect(page.store.getState().workspace.conversationSettingsByKey[previousOwner]).toEqual(settings);
    page.unmount();
  });

  it("keeps newer permissions while using the model actually sent for New Run", async () => {
    mocks.mode = "developer"; mocks.workspaceId = "ws-1";
    const settingsA = { model: "model-a", config: { sandboxMode: "danger-full-access", modelReasoningEffort: "high" } };
    const settingsB = { model: "model-b", config: { sandboxMode: "read-only", modelReasoningEffort: "low" } };
    const a = { ...run, id: "pending-a", providerId: "codex", workspaceId: "ws-1", mode: "developer", configSnapshot: { conversationSettings: settingsA } };
    const b = { ...a, id: "newer-b", configSnapshot: { conversationSettings: settingsB } };
    mocks.getByWorkspace.mockResolvedValue({ success: true, data: [a, b] });
    mocks.getById.mockImplementation(async (id) => ({ success: true, data: id === b.id ? b : a }));
    mocks.checkCanResume.mockResolvedValue(true);
    let finish!: (success: boolean) => void;
    mocks.continueRun.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    const page = workspacePage("codex");
    await waitFor(() => expect(page.result.current.composerRun?.id).toBe(a.id));
    await waitFor(() => expect(page.result.current.canResume).toBe(true));
    let sending!: Promise<string | null>;
    act(() => { sending = page.result.current.handleExecute("Continue A"); });
    await waitFor(() => expect(mocks.continueRun).toHaveBeenCalled());
    act(() => page.store.dispatch(setActiveTab(b.id)));
    await waitFor(() => expect(page.result.current.composerRun?.id).toBe(b.id));
    await act(async () => { await page.result.current.handleSettingsConfigChange({ serviceTier: "fast" }); });
    await act(async () => { finish(true); await sending; });
    expect(page.store.getState().workspace.lastRunSettingsByProvider['["local","codex"]'])
      .toMatchObject({ model: "model-b", config: { sandboxMode: "read-only", serviceTier: "fast" } });
    act(() => page.store.dispatch(openNewRunTab()));
    expect(page.result.current.conversationSettings)
      .toMatchObject({ model: "model-a", config: { modelReasoningEffort: "high", sandboxMode: "read-only", serviceTier: "fast" } });
    page.unmount();
  });

  it("sends reviewed app text through the normal run and preserves newer selections and draft edits", async () => {
    mocks.mode = "developer"; mocks.workspaceId = "ws-1"; mocks.panel = true;
    const existing = { ...run, providerId: "codex", workspaceId: "ws-1", mode: "developer" };
    mocks.getByWorkspace.mockResolvedValue({ success: true, data: [existing] });
    mocks.getById.mockResolvedValue({ success: true, data: existing });
    mocks.checkCanResume.mockResolvedValue(true);
    const page = workspacePage("codex");
    await waitFor(() => expect(page.result.current.canResume).toBe(true));
    const ownerKey = page.result.current.ownerKey;
    const selected: ContextMcpAppItem = { kind: "mcp-app", id: "selection", sessionId: "document-1", appName: "MagicPath",
      updateId: "before", label: "Canvas selection", hidden: false, block: { type: "text", text: "Canvas A" } };
    const activeApp: ContextMcpAppItem = { ...selected, id: "app", updateId: "app", hidden: true, label: "MagicPath" };
    mocks.appContext.mockReturnValue([activeApp]);
    act(() => { page.store.dispatch(setContextItemsForKey({ key: ownerKey, items: [selected] })); page.result.current.setGoal("My unfinished draft"); });
    let finish!: (value: boolean) => void;
    mocks.continueRun.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    let sending!: Promise<string | null | undefined>;
    act(() => { sending = page.result.current.handleExecute("Edited app prompt"); });
    await waitFor(() => expect(mocks.continueRun).toHaveBeenCalled());
    expect(mocks.continueRun).toHaveBeenCalledWith(existing.id, "Edited app prompt", "", undefined, [selected, activeApp], [], page.result.current.conversationSettings, expect.any(String));
    const newer = { ...selected, updateId: "after" };
    act(() => { page.store.dispatch(replaceMcpAppContext({ key: ownerKey, sessionId: "document-1", items: [newer] }));
      page.result.current.setGoal("Newer draft edit"); });
    await act(async () => { finish(true); expect(await sending).toBe(existing.id); });
    expect(page.result.current.goal).toBe("Newer draft edit");
    expect(page.result.current.contextItems).toEqual([newer]);
    expect(mocks.attachAppRun).toHaveBeenCalledWith(ownerKey, existing.id, page.result.current.contextParts);
    expect(mocks.executeRun).not.toHaveBeenCalled();
  });

  it("starts an app-requested new chat without moving the previous conversation's draft", async () => {
    mocks.mode = "developer"; mocks.workspaceId = "ws-1";
    const existing = { ...run, workspaceId: "ws-1", mode: "developer" };
    const created = { ...existing, id: "new-app-run" };
    mocks.getByWorkspace.mockResolvedValue({ success: true, data: [existing] });
    mocks.getById.mockImplementation(async (id) => ({ success: true, data: id === created.id ? created : existing }));
    mocks.executeRun.mockResolvedValue(created.id);
    const page = workspacePage();
    await waitFor(() => expect(page.result.current.composerRun?.id).toBe(existing.id));
    const previousOwner = page.result.current.ownerKey;
    act(() => page.result.current.setGoal("Unfinished previous message"));
    await act(async () => { expect(await page.result.current.handleExecute("New app chat", { target: "new" })).toBe(created.id); });
    expect(mocks.continueRun).not.toHaveBeenCalled();
    expect(page.store.getState().workspace.draftTextByKey[previousOwner]).toBe("Unfinished previous message");
    expect(page.result.current.goal).toBe("");
    expect(page.result.current.activeRun?.id).toBe(created.id);
  });

  it("does not switch back to an app conversation after the user selects another chat during send", async () => {
    mocks.mode = "developer"; mocks.workspaceId = "ws-1";
    const first = { ...run, id: "first", workspaceId: "ws-1", mode: "developer" };
    const second = { ...first, id: "second" };
    mocks.getByWorkspace.mockResolvedValue({ success: true, data: [first, second] });
    mocks.getById.mockImplementation(async (id) => ({ success: true, data: id === second.id ? second : first }));
    mocks.checkCanResume.mockResolvedValue(true);
    const page = workspacePage();
    await waitFor(() => expect(page.result.current.canResume).toBe(true));
    let finish!: (value: boolean) => void;
    mocks.continueRun.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    let sending!: Promise<string | null | undefined>;
    act(() => { sending = page.result.current.handleExecute("Reviewed app message"); });
    await waitFor(() => expect(mocks.continueRun).toHaveBeenCalled());
    expect(page.result.current.currentEvents.some((event) => event.content === "Reviewed app message")).toBe(true);
    act(() => page.result.current.handleSelectRunTab(second.id));
    await waitFor(() => expect(page.result.current.composerRun?.id).toBe(second.id));
    expect(page.result.current.currentEvents.some((event) => event.content === "Reviewed app message")).toBe(false);
    await act(async () => { finish(true); expect(await sending).toBe(first.id); });
    expect(page.result.current.activeTab).toBe(second.id);
    expect(page.result.current.composerRun?.id).toBe(second.id);
  });

  it("loads the parent's newly selected run in an already mounted floating chat", async () => {
    mocks.mode = "developer";
    mocks.workspaceId = "ws-1";
    const first = { ...run, id: "first", workspaceId: "ws-1", mode: "developer" };
    const second = { ...first, id: "second", goal: "second conversation" };
    mocks.getByWorkspace.mockResolvedValue({ success: true, data: [first] });
    mocks.getById.mockImplementation(async (id: string) => ({ success: true, data: id === second.id ? second : first }));
    mocks.getArtifacts.mockImplementation(async (id: string) => ({
      success: true,
      data: [{ id: 1, runId: id, kind: "user-prompt", content: id === second.id ? second.goal : first.goal, createdAt: new Date() }],
    }));
    const child = workspacePage();
    await waitFor(() => expect(child.result.current.activeRun?.id).toBe(first.id));

    // The child window stays mounted while the parent is collapsed and starts
    // another run. Reopening it syncs the tab, but its list still has only first.
    act(() => child.store.dispatch(setActiveTab(second.id)));
    await waitFor(() => {
      expect(child.result.current.activeRun?.id).toBe(second.id);
      expect(child.result.current.composerRun?.id).toBe(second.id);
      expect(child.result.current.currentEvents[0]?.content).toBe(second.goal);
    });
  });

  it.each(["empty", "new-run"])("starts a floating conversation from %s and exposes its tab immediately", async (startAt) => {
    mocks.mode = "developer";
    mocks.workspaceId = "ws-1";
    const created = { ...run, id: "created", workspaceId: "ws-1", mode: "developer", status: "running" };
    const prior = { ...created, id: "prior", status: "succeeded" };
    mocks.getByWorkspace.mockResolvedValue({ success: true, data: startAt === "empty" ? [] : [prior] });
    mocks.getById.mockImplementation(async (id: string) => ({ success: true, data: id === prior.id ? prior : created }));
    mocks.executeRun.mockResolvedValue(created.id);
    const page = workspacePage();
    if (startAt === "new-run") {
      await waitFor(() => expect(page.result.current.activeTab).toBe(prior.id));
      act(() => page.result.current.handleNewRun());
    }
    await waitFor(() => expect(page.result.current.showNewRunTab).toBe(true));
    act(() => {
      page.result.current.setGoal("Start a conversation");
    });
    let submittedId: string | null | undefined;
    await act(async () => { submittedId = await page.result.current.handleExecute(); });
    expect(submittedId).toBe(created.id);
    expect(page.result.current.activeTab).toBe(created.id);
    expect(page.result.current.tabRuns.map((item) => item.id)).toEqual([created.id]);
    expect(page.result.current.runs).toHaveLength(startAt === "empty" ? 1 : 2);
    expect(page.result.current.composerRun?.id).toBe(created.id);
  });

  it("waits for a synced conversation before sending and then continues that conversation", async () => {
    mocks.mode = "developer";
    mocks.workspaceId = "ws-1";
    const first = { ...run, id: "first", workspaceId: "ws-1", mode: "developer" };
    const synced = { ...first, id: "synced" };
    let resolveRun!: (value: { success: true; data: typeof synced }) => void;
    mocks.getByWorkspace.mockResolvedValue({ success: true, data: [first] });
    mocks.getById.mockImplementation((id: string) => id === synced.id
      ? new Promise((resolve) => { resolveRun = resolve; })
      : Promise.resolve({ success: true, data: first }));
    mocks.checkCanResume.mockResolvedValue(true);
    const page = workspacePage();
    await waitFor(() => expect(page.result.current.activeRun?.id).toBe(first.id));
    act(() => page.store.dispatch(setActiveTab(synced.id)));
    act(() => page.result.current.setGoal("Continue this conversation"));
    await act(async () => { await page.result.current.handleExecute(); });
    expect(mocks.executeRun).not.toHaveBeenCalled();
    expect(mocks.continueRun).not.toHaveBeenCalled();
    await act(async () => resolveRun({ success: true, data: synced }));
    await waitFor(() => expect(page.result.current.canResume).toBe(true));
    await act(async () => { expect(await page.result.current.handleExecute()).toBe(synced.id); });
    expect(mocks.continueRun).toHaveBeenCalledWith(synced.id, "Continue this conversation", "", undefined, [], [], page.result.current.conversationSettings, expect.any(String));
    expect(mocks.executeRun).not.toHaveBeenCalled();
  });

  it("adds a run started in floating chat to the parent's tabs without a reload", async () => {
    mocks.mode = "developer";
    mocks.workspaceId = "ws-1";
    const first = { ...run, id: "first", workspaceId: "ws-1", mode: "developer" };
    const third = { ...first, id: "floating-run", goal: "floating conversation" };
    mocks.getByWorkspace.mockResolvedValue({ success: true, data: [first] });
    mocks.getById.mockImplementation(async (id: string) => ({ success: true, data: id === third.id ? third : first }));
    const parent = workspacePage();
    await waitFor(() => expect(parent.result.current.activeRun?.id).toBe(first.id));

    // The selectRun IPC action reaches the real tab handler in the parent.
    act(() => parent.result.current.handleSelectRunTab(third.id));
    await waitFor(() => {
      expect(parent.result.current.runs.map((item) => item.id)).toEqual([third.id, first.id]);
      expect(parent.result.current.activeRun?.id).toBe(third.id);
    });
  });

  it("shows a new composer on New Run even after selecting a running conversation", async () => {
    mocks.mode = "developer";
    mocks.workspaceId = "ws-1";
    const first = { ...run, id: "first", workspaceId: "ws-1", mode: "developer", status: "running" };
    mocks.getByWorkspace.mockResolvedValue({ success: true, data: [first] });
    mocks.getById.mockResolvedValue({ success: true, data: first });
    const page = workspacePage();
    await waitFor(() => expect(page.result.current.composerRun?.id).toBe(first.id));

    act(() => page.store.dispatch(openNewRunTab()));
    expect(page.result.current.activeRunId).toBeNull();
    expect(page.result.current.activeRun).toBeUndefined();
    expect(page.result.current.composerRun).toBeUndefined();
  });
});

describe("useWorkspacePage after a space switch", () => {
  it("loads the selected Work run when returning to its space on /code", async () => {
    const store = configureStore({
      reducer: {
        workspace: workspaceReducer,
      preview: previewReducer,
      runQueue: runQueueReducer,
        appSettings: () => ({ onboardingCompleted: true }),
        backends: () => ({ activeBackendId: null }),
      },
    });
    store.dispatch(activateWorkspaceView({
      key: workView,
      workspaceId: null,
      providerId: "claude_code",
    }));
    store.dispatch(setActiveTab(run.id));
    store.dispatch(activateWorkspaceView({
      key: workView,
      workspaceId: null,
      providerId: "codex",
    }));
    store.dispatch(activateWorkspaceView({
      key: workView,
      workspaceId: null,
      providerId: "claude_code",
    }));

    mocks.getState.mockImplementation(() => store.getState());
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(
        Provider,
        { store } as ComponentProps<typeof Provider>,
        createElement(MemoryRouter, { initialEntries: ["/code"] }, children),
      );
    const page = renderHook(() => useWorkspacePage("claude_code"), { wrapper });

    expect(page.result.current.activeTab).toBe(run.id);
    await waitFor(() => {
      expect(page.result.current.showEmptyState).toBe(false);
      expect(page.result.current.activeRun?.id).toBe(run.id);
      expect(page.result.current.currentEvents[0]?.content).toBe(run.goal);
    });
    expect(mocks.getById).toHaveBeenCalledWith(run.id);
  });
});


describe("Codex running composer", () => {
  it("keeps a directory change in a queued edit separate from the saved chat draft", async () => {
    const live = { ...run, providerId: "codex", status: "running", configSnapshot: { additionalDirectories: ["/queued-folder"] } };
    mocks.getById.mockResolvedValue({ success: true, data: live });
    const page = workspacePage("codex");
    act(() => page.store.dispatch(setActiveTab(live.id)));
    await waitFor(() => expect(page.result.current.conversationSettingsReady).toBe(true));
    act(() => page.result.current.setGoal("queued message"));
    await act(async () => { await page.result.current.handleExecute(); });

    act(() => page.result.current.setAdditionalDirectories([]));
    const queue = page.result.current.runQueue!;
    act(() => queue.onEdit(queue.queue!.messages[0].id));
    expect(page.result.current.additionalDirectories).toEqual(["/queued-folder"]);
    act(() => page.result.current.setAdditionalDirectories(["/edited-folder"]));
    expect(page.result.current.additionalDirectories).toEqual(["/edited-folder"]);
    await act(async () => { await page.result.current.handleExecute(); });

    expect(page.result.current.runQueue?.queue?.messages[0].additionalDirectories).toEqual(["/edited-folder"]);
    expect(page.result.current.additionalDirectories).toEqual([]);
    expect(page.store.getState().workspace.runDirectoryDrafts[page.result.current.ownerKey]).toEqual([]);
  });

  it("queues several sends locally and clears the submitted draft", async () => {
    mocks.mode = "developer";
    mocks.workspaceId = "ws-1";
    const live = { ...run, id: "live-codex", providerId: "codex", workspaceId: "ws-1", mode: "developer", status: "running" };
    mocks.getByWorkspace.mockResolvedValue({ success: true, data: [live] });
    mocks.getById.mockResolvedValue({ success: true, data: live });
    const page = workspacePage("codex");
    await waitFor(() => expect(page.result.current.composerRun?.id).toBe(live.id));
    act(() => page.result.current.setGoal("first"));
    await act(async () => { await page.result.current.handleExecute(); });
    expect(page.result.current.goal).toBe("");
    act(() => page.result.current.setGoal("second"));
    await act(async () => { await page.result.current.handleExecute(); });
    expect(page.result.current.runQueue?.queue?.mode).toBe("queue");
    expect(page.result.current.runQueue?.queue?.messages.map((message) => message.text)).toEqual(["first", "second"]);
    expect(mocks.continueRun).not.toHaveBeenCalled();
    expect(mocks.executeRun).not.toHaveBeenCalled();
    page.unmount();
  });
});


describe("review conversation", () => {
  const reviewComment: ContextReviewItem = {
    kind: "review", id: "comment-1", workspaceId: "ws-1", filePath: "a.ts", absolutePath: "/repo/a.ts",
    side: "additions", lineNumber: 3, lineText: "newValue", patchId: "patch", comment: "Handle empty input.",
  };
  it("opens review without runs, sends comment-only input, and keeps review selected for the reply", async () => {
    mocks.mode = "developer"; mocks.workspaceId = "ws-1";
    const created = { ...run, id: "review-chat", workspaceId: "ws-1", mode: "developer", status: "running" };
    mocks.getByWorkspace.mockResolvedValue({ success: true, data: [] });
    mocks.getById.mockResolvedValue({ success: true, data: created });
    mocks.executeRun.mockResolvedValue(created.id);
    const page = workspacePage();
    await waitFor(() => expect(page.result.current.showNewRunTab).toBe(true));
    act(() => { page.store.dispatch(openReviewTab()); page.store.dispatch(addContextItem(reviewComment)); });
    expect(page.result.current.showEmptyState).toBe(false);
    expect(page.result.current.activeTab).toBe("review");
    await act(async () => { expect(await page.result.current.handleExecute()).toBe(created.id); });
    expect(mocks.executeRun.mock.calls[0][0]).toBe("Address the attached review comments.");
    expect(mocks.executeRun.mock.calls[0][5]).toEqual([reviewComment]);
    expect(page.result.current.activeTab).toBe("review");
    expect(page.result.current.composerRun?.id).toBe(created.id);
    expect(page.result.current.activeRunId).toBe(created.id);
    expect(page.result.current.contextItems).toEqual([]);
  });

  it("continues the selected conversation and preserves a comment edited while sending", async () => {
    mocks.mode = "developer"; mocks.workspaceId = "ws-1";
    const existing = { ...run, workspaceId: "ws-1", mode: "developer" };
    mocks.getByWorkspace.mockResolvedValue({ success: true, data: [existing] });
    mocks.getById.mockResolvedValue({ success: true, data: existing });
    mocks.checkCanResume.mockResolvedValue(true);
    const page = workspacePage();
    await waitFor(() => expect(page.result.current.canResume).toBe(true));
    act(() => { page.store.dispatch(openReviewTab()); page.store.dispatch(addContextItem(reviewComment)); });
    expect(page.result.current.composerRun?.id).toBe(existing.id);
    let finish!: (value: boolean) => void;
    mocks.continueRun.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    let sending!: Promise<string | null | undefined>;
    act(() => { sending = page.result.current.handleExecute(); });
    await waitFor(() => expect(mocks.continueRun).toHaveBeenCalled());
    const edited = { ...reviewComment, comment: "Updated while sending" };
    act(() => page.store.dispatch(setContextItemsForKey({ key: page.result.current.ownerKey, items: [edited] })));
    await act(async () => { finish(true); await sending; });
    expect(page.result.current.activeTab).toBe("review");
    expect(page.result.current.contextItems).toEqual([edited]);
    act(() => page.result.current.handleSendTargetChange(null));
    expect(page.result.current.composerRun).toBeUndefined();
    expect(page.result.current.sendTarget?.label).toBe("New chat");
  });
});
