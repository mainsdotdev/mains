import { configureStore } from "@reduxjs/toolkit";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fail, ok } from "../../../../shared/ipc-kit/service-response";
import { CHANNELS } from "../../../../shared/ipc-kit/channels";
import { runOwnerKey } from "../../../../shared/ui-state-keys";
import {
  resetTransport,
  setTransport,
  type Transport,
} from "../../transport";
import { baseApi } from "./baseApi";
import { runsApi } from "./runsApi";
import { assistantsApi } from "./assistantsApi";
import { workspaceApi } from "./workspaceApi";
import workspaceReducer, { activateWorkspaceView, setActiveTab, setDraftText } from "../slices/workspaceSlice";
import { selectSessionRunId } from "@/features/workspace/components/session-panel/select-session-run";
import appSettingsReducer, { setBrowserPanelOpen, setRightPaneContextKey } from "../slices/appSettingsSlice";
import backendsReducer from "../slices/backendsSlice";
import { onRunUiStateForgotten } from "../ui-state-cleanup";

function createStore() {
  return configureStore({
    reducer: {
      [baseApi.reducerPath]: baseApi.reducer,
      workspace: workspaceReducer,
      appSettings: appSettingsReducer,
      backends: backendsReducer,
    },
    middleware: (getDefaultMiddleware) =>
      getDefaultMiddleware().concat(baseApi.middleware),
  });
}

describe("conversation lookup timeout", () => {
  afterEach(() => {
    resetTransport();
    vi.useRealTimers();
  });

  it.each([
    {
      channel: CHANNELS.runs.getById, response: null,
      start: (store: ReturnType<typeof createStore>) => store.dispatch(runsApi.endpoints.getRunById.initiate("run")),
    },
    {
      channel: CHANNELS.assistants.conversations, response: [],
      start: (store: ReturnType<typeof createStore>) => store.dispatch(assistantsApi.endpoints.assistantConversations.initiate({ accountId: "account", id: "mate" })),
    },
  ])("settles and allows a new read after $channel stalls", async ({ channel, start, response }) => {
    vi.useFakeTimers();
    const invoke = vi.fn<Transport["invoke"]>()
      .mockImplementationOnce(() => new Promise(() => {}))
      .mockResolvedValueOnce(ok(response));
    setTransport({
      kind: "test", invoke, subscribe: () => () => undefined,
      status: () => "connected", onStatusChange: () => () => undefined,
    });
    const store = createStore();
    const subscription = start(store);
    const timedOut = expect(subscription.unwrap()).rejects.toMatchObject({ error: "The request timed out." });
    await vi.advanceTimersByTimeAsync(10_000);
    await timedOut;
    await expect(subscription.refetch().unwrap()).resolves.toEqual(response);
    expect(invoke.mock.calls.map(([handler]) => handler)).toEqual([channel, channel]);
    subscription.unsubscribe();
  });
});

describe("archived runs cache", () => {
  afterEach(() => {
    resetTransport();
  });

  it("refreshes the Mate's chat list after rename, archive, restore, and delete", async () => {
    const chat = { id: "mate-chat", assistantId: "mate", title: "Original", isArchived: false };
    let deleted = false;
    setTransport({
      kind: "test",
      invoke: async (channel) => {
        if (channel === CHANNELS.assistants.conversations) return ok(deleted || chat.isArchived ? [] : [{ ...chat }]);
        if (channel === CHANNELS.runs.update) chat.title = "Renamed";
        else if (channel === CHANNELS.runs.archive) chat.isArchived = true;
        else if (channel === CHANNELS.runs.unarchive) chat.isArchived = false;
        else if (channel === CHANNELS.runs.delete) { deleted = true; return ok(undefined); }
        else throw new Error(`Unexpected channel: ${channel}`);
        return ok({ ...chat });
      },
      subscribe: () => () => undefined,
      status: () => "connected",
      onStatusChange: () => () => undefined,
    });
    const store = createStore();
    const params = { accountId: "account", id: chat.assistantId };
    const subscription = store.dispatch(assistantsApi.endpoints.assistantConversations.initiate(params));
    const read = () => assistantsApi.endpoints.assistantConversations.select(params)(store.getState()).data;
    try {
      await subscription.unwrap();
      expect(read()?.[0].title).toBe("Original");
      await store.dispatch(runsApi.endpoints.updateRun.initiate({ id: chat.id, payload: { title: "Renamed" } })).unwrap();
      await vi.waitFor(() => expect(read()?.[0].title).toBe("Renamed"));
      await store.dispatch(runsApi.endpoints.archiveRun.initiate(chat.id)).unwrap();
      await vi.waitFor(() => expect(read()).toEqual([]));
      await store.dispatch(runsApi.endpoints.unarchiveRun.initiate(chat.id)).unwrap();
      await vi.waitFor(() => expect(read()?.[0].id).toBe(chat.id));
      await store.dispatch(runsApi.endpoints.deleteRun.initiate(chat.id)).unwrap();
      await vi.waitFor(() => expect(read()).toEqual([]));
    } finally {
      subscription.unsubscribe();
      store.dispatch(baseApi.util.resetApiState());
    }
  });

  it("refreshes after run and workspace archive state changes", async () => {
    let workspaceArchived = true;
    const invoke = vi.fn(async (channel: string) => {
      if (channel === CHANNELS.runs.listArchived) {
        return ok([
          {
            id: "r1",
            workspace: {
              id: "w1",
              name: "Workspace",
              isArchived: workspaceArchived,
            },
          },
        ]);
      }
      if (channel === CHANNELS.runs.archive) return ok({ id: "r2" });
      if (channel === CHANNELS.workspace.unarchive) {
        workspaceArchived = false;
        return ok({ id: "w1", isArchived: false });
      }
      throw new Error(`Unexpected channel: ${channel}`);
    });
    const transport: Transport = {
      kind: "test",
      invoke,
      subscribe: () => () => undefined,
      status: () => "connected",
      onStatusChange: () => () => undefined,
    };
    setTransport(transport);
    const store = createStore();
    const subscription = store.dispatch(
      runsApi.endpoints.listArchivedRuns.initiate(),
    );

    await subscription.unwrap();
    expect(
      invoke.mock.calls.filter(
        ([channel]) => channel === CHANNELS.runs.listArchived,
      ),
    ).toHaveLength(1);

    await store.dispatch(runsApi.endpoints.archiveRun.initiate("r2")).unwrap();
    await vi.waitFor(() =>
      expect(
        invoke.mock.calls.filter(
          ([channel]) => channel === CHANNELS.runs.listArchived,
        ),
      ).toHaveLength(2),
    );

    await store
      .dispatch(workspaceApi.endpoints.unarchiveWorkspace.initiate("w1"))
      .unwrap();
    await vi.waitFor(() => {
      expect(
        invoke.mock.calls.filter(
          ([channel]) => channel === CHANNELS.runs.listArchived,
        ),
      ).toHaveLength(3);
      expect(
        runsApi.endpoints.listArchivedRuns.select()(store.getState()).data?.[0]
          .workspace?.isArchived,
      ).toBe(false);
    });

    subscription.unsubscribe();
    store.dispatch(baseApi.util.resetApiState());
  });

  it("removes the archived run behind the empty view only after success", async () => {
    let shouldFail = true;
    setTransport({
      kind: "test",
      invoke: async (channel) => {
        if (channel === CHANNELS.runs.archive) {
          return shouldFail ? fail("cannot archive") : ok({ id: "run-a" });
        }
        throw new Error(`Unexpected channel: ${channel}`);
      },
      subscribe: () => () => undefined,
      status: () => "connected",
      onStatusChange: () => () => undefined,
    });
    const store = createStore();
    const view = JSON.stringify(["local", "space", "codex", "developer", "ws-a"]);
    const draft = runOwnerKey("local", "run-a");
    store.dispatch(activateWorkspaceView({ key: view, workspaceId: "ws-a", providerId: "codex" }));
    store.dispatch(setActiveTab("run-a"));
    store.dispatch(setActiveTab("editor"));
    store.dispatch(setDraftText({ key: draft, text: "unfinished" }));

    await expect(store.dispatch(runsApi.endpoints.archiveRun.initiate("run-a")).unwrap()).rejects.toBeTruthy();
    expect(selectSessionRunId(store.getState().workspace)).toBe("run-a");

    shouldFail = false;
    await store.dispatch(runsApi.endpoints.archiveRun.initiate("run-a")).unwrap();
    expect(selectSessionRunId(store.getState().workspace)).toBeNull();
    expect(store.getState().workspace.draftTextByKey[draft]).toBe("unfinished");
  });

  it("removes an archived run from a saved workspace view", async () => {
    setTransport({
      kind: "test",
      invoke: async (channel) => {
        if (channel === CHANNELS.runs.archive) return ok({ id: "run-a" });
        throw new Error(`Unexpected channel: ${channel}`);
      },
      subscribe: () => () => undefined,
      status: () => "connected",
      onStatusChange: () => () => undefined,
    });
    const store = createStore();
    const viewA = JSON.stringify(["local", "space", "codex", "developer", "ws-a"]);
    const viewB = JSON.stringify(["local", "space", "codex", "developer", "ws-b"]);
    store.dispatch(activateWorkspaceView({ key: viewA, workspaceId: "ws-a", providerId: "codex" }));
    store.dispatch(setActiveTab("run-a"));
    store.dispatch(activateWorkspaceView({ key: viewB, workspaceId: "ws-b", providerId: "codex" }));
    store.dispatch(setActiveTab("run-b"));

    await store.dispatch(runsApi.endpoints.archiveRun.initiate("run-a")).unwrap();
    expect(store.getState().workspace.activeTab).toBe("run-b");
    store.dispatch(activateWorkspaceView({ key: viewA, workspaceId: "ws-a", providerId: "codex" }));
    expect(selectSessionRunId(store.getState().workspace)).toBeNull();
  });
});

describe("permanent deletion UI cleanup", () => {
  afterEach(() => {
    resetTransport();
    vi.unstubAllGlobals();
  });

  it("clears a chat's persisted UI state only after the backend deletes it", async () => {
    let shouldFail = true;
    const invoke = vi.fn(async (channel: string) => {
      if (channel === CHANNELS.runs.delete) return shouldFail ? fail("cannot delete") : ok(undefined);
      throw new Error(`Unexpected channel: ${channel}`);
    });
    setTransport({
      kind: "test", invoke, subscribe: () => () => undefined,
      status: () => "connected", onStatusChange: () => () => undefined,
    });
    const store = createStore();
    const owner = runOwnerKey("local", "run-a");
    store.dispatch(setDraftText({ key: owner, text: "unfinished" }));
    store.dispatch(setRightPaneContextKey({ ownerKey: owner, browserExpansionKey: owner }));
    store.dispatch(setBrowserPanelOpen(true));

    const onForgotten = vi.fn();
    const unsubscribe = onRunUiStateForgotten(onForgotten);
    try {
      await expect(store.dispatch(runsApi.endpoints.deleteRun.initiate("run-a")).unwrap()).rejects.toBeTruthy();
      expect(store.getState().workspace.draftTextByKey[owner]).toBe("unfinished");
      expect(store.getState().appSettings.browserPanelOpen).toBe(true);
      expect(onForgotten).not.toHaveBeenCalled();

      shouldFail = false;
      await store.dispatch(runsApi.endpoints.deleteRun.initiate("run-a")).unwrap();
      expect(store.getState().workspace.draftTextByKey[owner]).toBeUndefined();
      expect(store.getState().appSettings.activeRightPaneContextKey).toBe("default");
      expect(store.getState().appSettings.browserPanelOpen).toBe(false);
      expect(onForgotten).toHaveBeenCalledExactlyOnceWith("local", "run-a");
    } finally {
      unsubscribe();
    }
  });

  it("clears a deleted workspace's view and unsent draft", async () => {
    let finishListRefresh!: (value: ReturnType<typeof ok<unknown>>) => void;
    const listRefresh = new Promise<ReturnType<typeof ok<unknown>>>((resolve) => {
      finishListRefresh = resolve;
    });
    let listReads = 0;
    const invoke = vi.fn(async (channel: string) => {
      if (channel === CHANNELS.workspace.list) {
        listReads += 1;
        return listReads === 1 ? ok([{ id: "ws-a" }, { id: "ws-b" }]) : listRefresh;
      }
      if (channel === CHANNELS.workspace.delete) return ok(undefined);
      throw new Error(`Unexpected channel: ${channel}`);
    });
    setTransport({
      kind: "test", invoke, subscribe: () => () => undefined,
      status: () => "connected", onStatusChange: () => () => undefined,
    });
    const store = createStore();
    const listSubscription = store.dispatch(workspaceApi.endpoints.listWorkspaces.initiate());
    await listSubscription.unwrap();
    const view = JSON.stringify(["local", "space", "codex", "developer", "ws-a"]);
    const draft = JSON.stringify(["local", "draft", "space", "codex", "developer", "ws-a", null]);
    store.dispatch(activateWorkspaceView({ key: view, workspaceId: "ws-a", providerId: "codex" }));
    store.dispatch(setDraftText({ key: draft, text: "unsent" }));

    await store.dispatch(workspaceApi.endpoints.deleteWorkspace.initiate({ id: "ws-a" })).unwrap();

    expect(store.getState().workspace.workspaceViewKey).toBeNull();
    expect(store.getState().workspace.draftTextByKey[draft]).toBeUndefined();
    expect(workspaceApi.endpoints.listWorkspaces.select()(store.getState()).data?.map((workspace) => workspace.id))
      .toEqual(["ws-b"]);
    expect(invoke).toHaveBeenCalledWith(CHANNELS.workspace.delete, ["ws-a", { removeWorktree: undefined }]);
    finishListRefresh(ok([{ id: "ws-b" }]));
    listSubscription.unsubscribe();
  });

  it("does not hold a successful delete open while browser cleanup is pending", async () => {
    let finishBrowser!: (value: { success: true; data: unknown }) => void;
    const browserCleanup = new Promise<{ success: true; data: unknown }>((resolve) => {
      finishBrowser = resolve;
    });
    const forgetContext = vi.fn(() => browserCleanup);
    vi.stubGlobal("window", { api: { browser: { forgetContext } } });
    setTransport({
      kind: "test", invoke: async () => ok(undefined), subscribe: () => () => undefined,
      status: () => "connected", onStatusChange: () => () => undefined,
    });
    const store = createStore();

    await expect(Promise.race([
      store.dispatch(runsApi.endpoints.deleteRun.initiate("run-stalled-browser")).unwrap(),
      new Promise((_, reject) => setTimeout(() => reject(new Error("delete waited for browser")), 250)),
    ])).resolves.toBeUndefined();
    expect(forgetContext).toHaveBeenCalledOnce();
    finishBrowser({ success: true, data: {} });
  });
});
