import { configureStore } from "@reduxjs/toolkit";
import { persistReducer, persistStore } from "redux-persist";
import { describe, expect, it } from "vitest";
import workspaceReducer, {
  activateWorkspaceView,
  forgetRunUiState,
  forgetWorkspaceUiState,
  setDraftText,
  setRunDirectoryDraft,
  setConversationSettings,
  rememberModelDisplayName,
  rememberRunSettings,
  rememberSentModel,
  beginRunSettingsIntent,
  setSelectedFile,
  setActiveTab,
  closeRunTab,
  setReviewFileReviewed,
  setReviewFileCollapsed,
} from "./slices/workspaceSlice";
import { workspacePersistConfig } from "./workspace-persistence";
import { runOwnerKey, workspaceReviewKey } from "../../../shared/ui-state-keys";

const diffFile = {
  name: "example.ts.diff",
  fullPath: "/repo/example.ts",
  type: "file" as const,
  extension: "diff",
};

function memoryStorage() {
  const values = new Map<string, string>();
  return {
    getItem: async (key: string) => values.get(key) ?? null,
    setItem: async (key: string, value: string) => { values.set(key, value); },
    removeItem: async (key: string) => { values.delete(key); },
  };
}

async function persistedWorkspace(storage: ReturnType<typeof memoryStorage>) {
  const reducer = persistReducer(
    { ...workspacePersistConfig, storage },
    workspaceReducer,
  );
  const store = configureStore({
    reducer,
    middleware: (getDefaultMiddleware) => getDefaultMiddleware({ serializableCheck: false }),
  });
  let persistor!: ReturnType<typeof persistStore>;
  await new Promise<void>((resolve) => {
    persistor = persistStore(store, undefined, resolve);
  });
  return { store, persistor };
}

it("upgrades only old Pi defaults and keeps later Ask choices across restarts", async () => {
  const storage = memoryStorage();
  const pi = JSON.stringify(["local", "pi"]);
  const other = JSON.stringify(["local", "claude_code"]);
  const empty = JSON.stringify(["local", "draft", "pi", "pi", "developer", "ws", null]);
  const draft = JSON.stringify(["local", "draft", "pi", "pi", "developer", "ws", null, "draft-1"]);
  const ask = { model: "test", config: { permissionMode: "default", effortLevel: "high" } };
  const full = { ...ask, config: { ...ask.config, permissionMode: "full-access" } };
  await storage.setItem("persist:workspace", JSON.stringify({
    lastRunSettingsByProvider: JSON.stringify({ [pi]: ask, [other]: ask }),
    conversationSettingsByKey: JSON.stringify({ [empty]: ask, [draft]: ask }),
    draftTextByKey: JSON.stringify({ [draft]: "old draft" }),
    _persist: JSON.stringify({ version: 9, rehydrated: true }),
  }));
  const { store, persistor } = await persistedWorkspace(storage);
  expect(store.getState().lastRunSettingsByProvider).toEqual({ [pi]: full, [other]: ask });
  expect(store.getState().conversationSettingsByKey).toEqual({ [empty]: full, [draft]: ask });
  store.dispatch(rememberRunSettings({ backendId: null, providerId: "pi", settings: ask }));
  await persistor.flush();
  persistor.pause();
  const restored = await persistedWorkspace(storage);
  expect(restored.store.getState().lastRunSettingsByProvider[pi].config.permissionMode).toBe("default");
  restored.persistor.pause();
});

it("reopens a workspace saved with Changes open and discards its transient diff", async () => {
  const storage = memoryStorage();
  const file = { name: "readme.md", fullPath: "/other/readme.md", type: "file" };
  await storage.setItem("persist:workspace", JSON.stringify({
    sidebarTab: JSON.stringify("changes"),
    selectedFile: JSON.stringify(diffFile),
    workspaceViews: JSON.stringify({
      first: { sidebarTab: "changes", activeTab: "run-first", selectedFile: diffFile, reviewTabOpen: true },
      second: { sidebarTab: "files", activeTab: "run-second", selectedFile: file },
    }),
    _persist: JSON.stringify({ version: 8, rehydrated: true }),
  }));
  const { store, persistor } = await persistedWorkspace(storage);
  try {
    expect(store.getState()).not.toHaveProperty("sidebarTab");
    expect(store.getState().selectedFile).toBeNull();
    expect(store.getState().workspaceViews).toEqual({
      first: { activeTab: "run-first", selectedFile: null, reviewTabOpen: true },
      second: { activeTab: "run-second", selectedFile: file },
    });
    store.dispatch(activateWorkspaceView({ key: "first", workspaceId: "ws-first", providerId: "codex" }));
    expect(store.getState()).toMatchObject({
      activeWorkspaceId: "ws-first", activeTab: "run-first", selectedFile: null, reviewTabOpen: true,
    });
  } finally {
    persistor.pause();
  }
});

describe("workspace persistence — open chats", () => {
  it("removes saved Signal tabs while restoring other tabs and chats", async () => {
    const storage = memoryStorage();
    const view = {
      activeTab: "issue:current", previousNonEditorTab: "signal:old",
      openSignalTabs: [{ signal: { entityId: "old" } }], openRunIds: ["run-b", "signal:old"],
    };
    await storage.setItem("persist:workspace", JSON.stringify({
      activeTab: JSON.stringify("signal:old"),
      openSignalTabs: JSON.stringify(view.openSignalTabs),
      openRunIds: JSON.stringify(["run-a", "signal:old"]),
      workspaceViews: JSON.stringify({ view }),
      _persist: JSON.stringify({ version: 7, rehydrated: true }),
    }));

    const { store, persistor } = await persistedWorkspace(storage);
    try {
      expect(store.getState()).toMatchObject({ activeTab: "editor", openRunIds: ["run-a"] });
      expect(store.getState()).not.toHaveProperty("openSignalTabs");
      expect(store.getState().workspaceViews.view).toEqual({
        activeTab: "issue:current", previousNonEditorTab: null, openRunIds: ["run-b"],
      });
    } finally {
      persistor.pause();
    }
  });

  it("removes old review notes while restoring the Review mode selection", async () => {
    const storage = memoryStorage();
    const view = { activeTab: "review", previousNonEditorTab: "note:old", openNoteTabs: [{ id: "old" }], reviewTabOpen: true };
    await storage.setItem("persist:workspace", JSON.stringify({
      activeTab: JSON.stringify("note:old"),
      previousNonEditorTab: JSON.stringify("note:old"),
      openNoteTabs: JSON.stringify([{ id: "old" }]),
      openRunIds: JSON.stringify(["run-a", "note:old"]),
      workspaceViews: JSON.stringify({ view }),
      _persist: JSON.stringify({ version: 6, rehydrated: true }),
    }));

    const { store, persistor } = await persistedWorkspace(storage);
    try {
      expect(store.getState()).toMatchObject({ activeTab: "editor", previousNonEditorTab: null, openRunIds: ["run-a"] });
      expect(store.getState()).not.toHaveProperty("openNoteTabs");
      expect(store.getState().workspaceViews.view).toEqual({ activeTab: "review", previousNonEditorTab: null, reviewTabOpen: true });
    } finally {
      persistor.pause();
    }
  });

  it("restores the Atlas new-image draft for the provider-independent composer", async () => {
    const storage = memoryStorage();
    const oldKey = JSON.stringify(["local", "atlas-image", "account", "codex-space", "new", "collection"]);
    const newKey = JSON.stringify(["local", "atlas-image", "account", null, "new", "collection"]);
    await storage.setItem("persist:workspace", JSON.stringify({
      composerContextKey: JSON.stringify(oldKey),
      draftTextByKey: JSON.stringify({ [oldKey]: "$imagegen A mountain", other: "An unrelated draft" }),
      _persist: JSON.stringify({ version: 2, rehydrated: true }),
    }));
    const restored = await persistedWorkspace(storage);
    expect(restored.store.getState().composerContextKey).toBe(newKey);
    expect(restored.store.getState().draftTextByKey).toEqual({ [newKey]: "$imagegen A mountain", other: "An unrelated draft" });
    restored.persistor.pause();
  });

  it("merges older profile views while keeping the current tab and closed chats intact", async () => {
    const storage = memoryStorage();
    const claude = JSON.stringify(["local", "s1", "claude_code", "developer", "repo"]);
    const codex = JSON.stringify(["local", "s2", "codex", "developer", "repo"]);
    const other = JSON.stringify(["other", "s1", "claude_code", "developer", "repo"]);
    await storage.setItem("persist:workspace", JSON.stringify({
      workspaceViewKey: JSON.stringify(claude),
      activeTab: JSON.stringify("current"),
      openRunIds: JSON.stringify(["current"]),
      workspaceViews: JSON.stringify({
        [claude]: { activeTab: "closed", openRunIds: ["closed"] },
        [codex]: { activeTab: "codex-chat", openRunIds: ["codex-chat"] },
        [other]: { activeTab: "remote", openRunIds: ["remote"] },
      }),
      _persist: JSON.stringify({ version: 3, rehydrated: true }),
    }));
    const restored = await persistedWorkspace(storage);
    const state = restored.store.getState();
    expect(state.workspaceViewKey).toBe(JSON.stringify(["local", null, null, "developer", "repo"]));
    expect(state.openRunIds).toEqual(["codex-chat", "current"]);
    expect(state.activeTab).toBe("current");
    expect(state.workspaceViews[JSON.stringify(["other", null, null, "developer", "repo"])].openRunIds).toEqual(["remote"]);
    restored.persistor.pause();
  });

  it("restores open and closed tab choices after restart and workspace changes", async () => {
    const storage = memoryStorage();
    const first = await persistedWorkspace(storage);
    const activate = (id: string) => activateWorkspaceView({ key: id, workspaceId: id, providerId: "codex" });
    first.store.dispatch(activate("ws-a"));
    first.store.dispatch(setActiveTab("run-a"));
    first.store.dispatch(setActiveTab("closed-chat"));
    first.store.dispatch(setActiveTab("run-a"));
    first.store.dispatch(closeRunTab("closed-chat"));
    first.store.dispatch(activate("ws-b"));
    first.store.dispatch(setActiveTab("run-b"));
    await first.persistor.flush(); first.persistor.pause();
    const restored = await persistedWorkspace(storage);
    expect(restored.store.getState().openRunIds).toEqual(["run-b"]);
    restored.store.dispatch(activate("ws-a"));
    expect(restored.store.getState().openRunIds).toEqual(["run-a"]);
    restored.persistor.pause();
  });

  it("retains an older build's selected chat when enabling the project chat sidebar", async () => {
    const storage = memoryStorage();
    await storage.setItem("persist:workspace", JSON.stringify({
      activeTab: JSON.stringify("existing-chat"),
      _persist: JSON.stringify({ version: 1, rehydrated: true }),
    }));
    const restored = await persistedWorkspace(storage);
    expect(restored.store.getState().openRunIds).toEqual(["existing-chat"]);
    restored.persistor.pause();
  });
});

describe("workspace persistence — generated diffs", () => {
  it("does not save a selected diff without its transient content", async () => {
    const storage = memoryStorage();
    const { store, persistor } = await persistedWorkspace(storage);
    store.dispatch(activateWorkspaceView({ key: "repo", workspaceId: "repo", providerId: "codex" }));
    store.dispatch(setSelectedFile(diffFile));
    await persistor.flush();

    const saved = JSON.parse((await storage.getItem("persist:workspace"))!);
    expect(JSON.parse(saved.selectedFile)).toBeNull();

    const realFile = { name: "example.ts", fullPath: "/repo/example.ts", type: "file" as const };
    store.dispatch(setSelectedFile(realFile));
    await persistor.flush();
    const savedRealFile = JSON.parse((await storage.getItem("persist:workspace"))!);
    expect(JSON.parse(savedRealFile.selectedFile)).toEqual(realFile);
    persistor.pause();
  });

  it("drops a diff selection from an older saved workspace state", async () => {
    const storage = memoryStorage();
    await storage.setItem("persist:workspace", JSON.stringify({
      selectedFile: JSON.stringify(diffFile),
      _persist: JSON.stringify({ version: -1, rehydrated: true }),
    }));

    const { store, persistor } = await persistedWorkspace(storage);
    expect(store.getState().selectedFile).toBeNull();
    persistor.pause();
  });
});

describe("workspace persistence — removed UI state", () => {
  it("drops previously saved subagent selections during rehydration", async () => {
    const storage = memoryStorage();
    await storage.setItem("persist:workspace", JSON.stringify({
      selectedSubagentIdByRun: JSON.stringify({ "run-a": "tool-call-a" }),
      _persist: JSON.stringify({ version: -1, rehydrated: true }),
    }));

    const { store, persistor } = await persistedWorkspace(storage);
    expect(store.getState()).not.toHaveProperty("selectedSubagentIdByRun");
    await persistor.flush();
    const saved = JSON.parse((await storage.getItem("persist:workspace"))!);
    expect(saved).not.toHaveProperty("selectedSubagentIdByRun");
    persistor.pause();
  });

  it("does not resurrect a deleted workspace view or draft after restart", async () => {
    const storage = memoryStorage();
    const view = JSON.stringify(["local", "space", "codex", "developer", "ws-a"]);
    const draft = JSON.stringify(["local", "draft", "space", "codex", "developer", "ws-a", null]);
    const { store, persistor } = await persistedWorkspace(storage);
    store.dispatch(activateWorkspaceView({ key: view, workspaceId: "ws-a", providerId: "codex" }));
    store.dispatch(setDraftText({ key: draft, text: "unsent" }));
    store.dispatch(setConversationSettings({ key: draft, settings: { model: "draft-model", config: { sandboxMode: "read-only" } } }));
    store.dispatch(forgetWorkspaceUiState({ backendId: "local", workspaceId: "ws-a" }));
    await persistor.flush();
    persistor.pause();

    const restored = await persistedWorkspace(storage);
    expect(restored.store.getState().workspaceViews[view]).toBeUndefined();
    expect(restored.store.getState().draftTextByKey[draft]).toBeUndefined();
    expect(restored.store.getState().conversationSettingsByKey[draft]).toBeUndefined();
    expect(restored.store.getState().workspaceViewKey).toBeNull();
    restored.persistor.pause();
  });
});

describe("workspace persistence — reviewed files", () => {
  it("restores reviewed patches after restart and persists workspace cleanup", async () => {
    const storage = memoryStorage();
    const key = workspaceReviewKey(null, "ws-a");
    const first = await persistedWorkspace(storage);
    first.store.dispatch(setReviewFileReviewed({ backendId: null, workspaceId: "ws-a", path: "a.ts", patchId: "patch", reviewed: true }));
    first.store.dispatch(setReviewFileCollapsed({ backendId: null, workspaceId: "ws-a", path: "a.ts", patchId: "patch", collapsed: false }));
    first.store.dispatch(setReviewFileCollapsed({ backendId: null, workspaceId: "ws-a", path: "b.ts", patchId: "patch-b", collapsed: true }));
    await first.persistor.flush();
    first.persistor.pause();

    const restored = await persistedWorkspace(storage);
    expect(restored.store.getState().reviewFileStatesByWorkspace[key]).toEqual({
      "a.ts": { patchId: "patch", reviewed: true, collapsed: false },
      "b.ts": { patchId: "patch-b", reviewed: false, collapsed: true },
    });
    restored.store.dispatch(forgetWorkspaceUiState({ backendId: "local", workspaceId: "ws-a" }));
    await restored.persistor.flush();
    restored.persistor.pause();

    const cleaned = await persistedWorkspace(storage);
    expect(cleaned.store.getState().reviewFileStatesByWorkspace).toEqual({});
    cleaned.persistor.pause();
  });

  it("initializes reviewed files when restoring an older saved state", async () => {
    const storage = memoryStorage();
    await storage.setItem("persist:workspace", JSON.stringify({
      activeTab: JSON.stringify("review"),
      _persist: JSON.stringify({ version: 0, rehydrated: true }),
    }));
    const restored = await persistedWorkspace(storage);
    expect(restored.store.getState().reviewFileStatesByWorkspace).toEqual({});
    restored.persistor.pause();
  });

  it("migrates existing reviewed marks to collapsed file states without keeping the old ledger", async () => {
    const storage = memoryStorage();
    const key = workspaceReviewKey(null, "ws-a");
    await storage.setItem("persist:workspace", JSON.stringify({
      reviewedFilesByWorkspace: JSON.stringify({ [key]: { "a.ts": "patch-a" } }),
      _persist: JSON.stringify({ version: 0, rehydrated: true }),
    }));
    const restored = await persistedWorkspace(storage);
    expect(restored.store.getState().reviewFileStatesByWorkspace[key]).toEqual({ "a.ts": { patchId: "patch-a", reviewed: true, collapsed: true } });
    expect(restored.store.getState()).not.toHaveProperty("reviewedFilesByWorkspace");
    await restored.persistor.flush();
    expect(JSON.parse((await storage.getItem("persist:workspace"))!)).not.toHaveProperty("reviewedFilesByWorkspace");
    restored.persistor.pause();
  });
});

describe("workspace persistence — conversation settings", () => {
  it("restores model labels separately for providers and backends that share a model id", async () => {
    const storage = memoryStorage();
    const { store, persistor } = await persistedWorkspace(storage);
    const labels = {
      [JSON.stringify(["local", "antigravity", "hydrogen"])]: "Gemini 4 Hydrogen",
      [JSON.stringify(["local", "cursor", "hydrogen"])]: "Hydrogen",
      [JSON.stringify(["remote", "antigravity", "hydrogen"])]: "Hydrogen Preview",
    };
    for (const [key, name] of Object.entries(labels)) store.dispatch(rememberModelDisplayName({ key, name }));
    await persistor.flush();
    persistor.pause();
    const restored = await persistedWorkspace(storage);
    expect(restored.store.getState().modelDisplayNameByKey).toEqual(labels);
    restored.persistor.pause();
  });

  it("keeps the previous single-model preference on upgrade", async () => {
    const storage = memoryStorage();
    const sent = { providerId: "codex", spaceId: "codex-work", model: "astra", effort: { modelReasoningEffort: "high" } };
    await storage.setItem("persist:workspace", JSON.stringify({
      lastSentModelByBackend: JSON.stringify({ local: sent }),
      _persist: JSON.stringify({ version: 4, rehydrated: true }),
    }));
    const restored = await persistedWorkspace(storage);
    expect(restored.store.getState().recentSentModelsByBackend).toEqual({ local: [sent] });
    restored.persistor.pause();
  });

  it("persists the last accepted model per provider and backend in submission order", async () => {
    const storage = memoryStorage();
    const { store, persistor } = await persistedWorkspace(storage);
    const astra = { spaceId: "codex-work", providerId: "codex", settings: { model: "astra", config: { modelReasoningEffort: "high" } } };
    const haiku = { spaceId: "claude", providerId: "claude_code", settings: { model: "haiku", config: { effortLevel: "medium" } } };
    store.dispatch(rememberSentModel({ ...astra, backendId: null, order: 2 }));
    store.dispatch(rememberSentModel({ ...haiku, backendId: null, order: 1 }));
    store.dispatch(rememberSentModel({ ...haiku, backendId: "remote", order: 1 }));
    store.dispatch(rememberSentModel({ ...astra, backendId: null, order: 0, settings: { model: "older", config: {} } }));
    await persistor.flush();
    persistor.pause();
    const restored = await persistedWorkspace(storage);
    expect(restored.store.getState().recentSentModelsByBackend).toMatchObject({
      local: [
        { providerId: "codex", spaceId: "codex-work", model: "astra", effort: { modelReasoningEffort: "high" } },
        { providerId: "claude_code", model: "haiku" },
      ],
      remote: [{ providerId: "claude_code", model: "haiku", effort: { effortLevel: "medium" } }],
    });
    expect(restored.store.getState().lastSentOrderByProvider).toEqual({});
    restored.persistor.pause();
  });

  it("restores last-used preferences for each provider/backend with Plan and Goal off", async () => {
    const storage = memoryStorage();
    const { store, persistor } = await persistedWorkspace(storage);
    const settings = { model: "model-a", config: { sandboxMode: "read-only", modelReasoningEffort: "", thinkingMode: false, serviceTier: "", planMode: true, goalMode: true } };
    store.dispatch(rememberRunSettings({ backendId: null, providerId: "codex", settings }));
    store.dispatch(beginRunSettingsIntent({ backendId: null, providerId: "codex", ownerKey: "in-flight-run" }));
    store.dispatch(rememberRunSettings({ backendId: "remote", providerId: "codex", settings: { ...settings, model: "remote-model" } }));
    await persistor.flush();
    persistor.pause();
    const restored = await persistedWorkspace(storage);
    expect(restored.store.getState().runSettingsIntentByProvider).toEqual({});
    expect(restored.store.getState().lastRunSettingsRevisionByProvider).toEqual({});
    expect(restored.store.getState().lastRunSettingsByProvider).toMatchObject({
      '["local","codex"]': { model: "model-a", config: { modelReasoningEffort: "", thinkingMode: false, serviceTier: "", planMode: false, goalMode: false } },
      '["remote","codex"]': { model: "remote-model", config: { planMode: false, goalMode: false } },
    });
    restored.persistor.pause();
  });
  it("restores draft selections and reloads existing chat preferences from the backend", async () => {
    const storage = memoryStorage();
    const draft = JSON.stringify(["local", "draft", "space", "codex", "developer", "ws-a", null]);
    const run = JSON.stringify(["local", "run", "run-a"]);
    const settings = { model: "model-a", config: { sandboxMode: "read-only", modelReasoningEffort: "high" } };
    const { store, persistor } = await persistedWorkspace(storage);
    store.dispatch(setConversationSettings({ key: draft, settings }));
    store.dispatch(setConversationSettings({ key: run, settings }));
    await persistor.flush();
    persistor.pause();
    const restored = await persistedWorkspace(storage);
    expect(restored.store.getState().conversationSettingsByKey).toEqual({ [draft]: settings });
    restored.persistor.pause();
  });
});

describe("workspace persistence — additional directories", () => {
  it("retains an empty list for the same chat and backend after restart", async () => {
    const storage = memoryStorage();
    const local = runOwnerKey("local", "run-a");
    const remote = runOwnerKey("remote", "run-a");
    const first = await persistedWorkspace(storage);
    first.store.dispatch(setRunDirectoryDraft({ key: local, directories: [] }));
    first.store.dispatch(setRunDirectoryDraft({ key: remote, directories: ["/remote/project"] }));
    await first.persistor.flush();
    first.persistor.pause();

    const restored = await persistedWorkspace(storage);
    expect(restored.store.getState().runDirectoryDrafts).toEqual({ [local]: [], [remote]: ["/remote/project"] });
    restored.store.dispatch(forgetRunUiState({ backendId: "local", runId: "run-a" }));
    expect(restored.store.getState().runDirectoryDrafts).toEqual({ [remote]: ["/remote/project"] });
    restored.persistor.pause();
  });
});
