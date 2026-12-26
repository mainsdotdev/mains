import { configureStore } from "@reduxjs/toolkit";
import { setupListeners } from "@reduxjs/toolkit/query";
import {
  createMigrate,
  persistStore,
  persistReducer,
  type PersistedState,
} from "redux-persist";
import storage from "redux-persist/lib/storage";

import { baseApi } from "./api/baseApi";
import appSettingsReducer from "./slices/appSettingsSlice";
import workspaceReducer from "./slices/workspaceSlice";
import backendsReducer from "./slices/backendsSlice";
import recentItemsReducer from "./slices/recentItemsSlice";
import commandMenuPinsReducer from "./slices/commandMenuPinsSlice";
import runQueueReducer from "./slices/runQueueSlice";
import assistantsReducer from "./slices/assistantsSlice";
import atlasReducer from "./slices/atlasSlice";
import playbooksReducer from "./slices/playbooksSlice";
import terminalReducer from "./slices/terminalSlice";
import { previewPersistConfig } from "./preview-persistence";
import previewReducer from "./slices/previewSlice";
import { workspacePersistConfig } from "./workspace-persistence";
import { onTransportChange } from "../transport";
import { parseAppThemeSettings } from "../app-themes";
import { migrateActiveMode, migrateAssistantInfoPanelWidth, migrateMcpAppPinSettings, removeSidebarViewSettings, removeTabStyleSetting, removeWorkspacePanelSettings } from "./app-settings-persistence";

// Renderer-persisted UI state lives in these slices and nowhere else: the
// whitelists here and in workspace-persistence.ts list what survives a restart.
// Anything reaching for `localStorage` directly is a bug — add a field here instead.
// Web authentication lives in HttpOnly cookies and is deliberately absent here.
// A persisted field that changes shape gets a step here and a `version` bump,
// so a restart never hands the slice a shape its reducers can't read.
const reparseAppTheme = (state: PersistedState) =>
  state && {
    ...state,
    appTheme: parseAppThemeSettings((state as { appTheme?: unknown }).appTheme),
  };

const appSettingsMigrations = {
  // App themes went from a theme id per appearance to a choice per
  // appearance; `parseAppThemeSettings` reads both.
  1: reparseAppTheme,
  // The provider-colour accent was dropped; the parse reads it as the theme's.
  2: reparseAppTheme,
  // Project groups are now the default. Existing saved "none" and the
  // retired "status" option both move to that default once.
  3: (state: PersistedState) => state && {
    ...state,
    workspaceListGrouping: "project",
  },
  4: migrateMcpAppPinSettings,
  5: (state: PersistedState) => migrateAssistantInfoPanelWidth(state, 416),
  6: migrateActiveMode,
  7: (state: PersistedState) => migrateAssistantInfoPanelWidth(state, 480),
  8: removeSidebarViewSettings,
  9: removeTabStyleSetting,
  10: removeWorkspacePanelSettings,
};

const appSettingsPersistConfig = {
  key: "appSettings",
  storage,
  version: 10,
  migrate: createMigrate(appSettingsMigrations),
  whitelist: [
    "sidebarCollapsed",
    "browserPanelOpen",
    "activeRightPaneContextKey",
    "rightPaneByContext",
    "onboardingCompleted",
    "githubProfilePromptCompleted",
    "showSuggestions",
    "sidebarWidth",
    "assistantInfoPanelWidth",
    "browserPanelWidth",
    // Persist the panel width but NOT `documentViewerOpen`/`documentViewerDoc`:
    // the loaded document isn't persisted, so reopening to an empty panel on
    // restart would be confusing — start closed instead.
    "documentViewerWidth",
    "tasksDetailWidth",
    "theme",
    "appTheme",
    "glassEffects",
    "navRailAutoHide",
    "interfaceFontSize",
    "codeFontSize",
    "uiFontFamily",
    "codeFontFamily",
    // Pill vs list is a lasting preference: the panel still appears/hides on
    // its own with the run's agents, but HOW it shows is the user's choice
    // and survives tab switches and restarts.
    "subagentPanelCollapsed",
    "sessionSourcesCollapsed",
    "activeModeByBackend",
    "workspaceListSources",
    "chatListSources",
    "workspaceGroupExpanded",
    "pinnedMcpAppKeysByProvider",
    "onboardingCliAutoSelectApplied",
    "installedAppsHintSeen",
    "dictationLanguage",
    "dictationHintSeen",
    "textGenerationHintSeen",
  ],
};

const persistedAppSettingsReducer = persistReducer(
  appSettingsPersistConfig,
  appSettingsReducer,
);
const persistedPreviewReducer = persistReducer(previewPersistConfig, previewReducer);
const persistedWorkspaceReducer = persistReducer(
  workspacePersistConfig,
  workspaceReducer,
);

// Persist only the saved backend list; `activeBackendId` is intentionally left
// out so the app always starts on the local backend and the user reconnects.
const backendsPersistConfig = {
  key: "backends",
  storage,
  whitelist: ["saved"],
};
const persistedBackendsReducer = persistReducer(
  backendsPersistConfig,
  backendsReducer,
);

// Cover framing is local to this device. Open tabs and chat drafts stay in-session.
const persistedAtlasReducer = persistReducer({
  key: "atlas",
  storage,
  version: 1,
  whitelist: ["coverPositions"],
}, atlasReducer);

// Mate selection, panels and chat views are scoped to the owning backend and account.
const persistedAssistantsReducer = persistReducer({
  key: "assistants",
  storage,
  version: 1,
  whitelist: ["views", "screens"],
}, assistantsReducer);

const persistedRecentItemsReducer = persistReducer({
  key: "recentItems",
  version: 1,
  storage,
  whitelist: ["byOwner", "workspacesByOwner"],
}, recentItemsReducer);

const persistedCommandMenuPinsReducer = persistReducer({
  key: "commandMenuPins",
  version: 1,
  storage,
  whitelist: ["byOwner"],
}, commandMenuPinsReducer);

export const store = configureStore({
  reducer: {
    [baseApi.reducerPath]: baseApi.reducer,
    appSettings: persistedAppSettingsReducer,
    workspace: persistedWorkspaceReducer,
    backends: persistedBackendsReducer,
    // Unsent messages and their delivery mode live only in this renderer.
    runQueue: runQueueReducer,
    atlas: persistedAtlasReducer,
    playbooks: playbooksReducer,
    assistants: persistedAssistantsReducer,
    terminal: terminalReducer,
    preview: persistedPreviewReducer,
    recentItems: persistedRecentItemsReducer,
    commandMenuPins: persistedCommandMenuPinsReducer,
  },
  middleware: (getDefaultMiddleware) =>
    getDefaultMiddleware({
      // Dev-only deep-state checks walk the whole store on every dispatch; the
      // RTK Query cache (`api`) is by far the largest subtree and RTKQ already
      // enforces immutability internally. Excluding it keeps the startup
      // dispatch storm from monopolizing the main thread in dev.
      immutableCheck: {
        ignoredPaths: ["api"],
      },
      serializableCheck: {
        ignoredActions: [
          "api/executeQuery/pending",
          "api/executeQuery/fulfilled",
          "api/executeMutation/pending",
          "api/executeMutation/fulfilled",
          "persist/PERSIST",
          "persist/REHYDRATE",
        ],
        ignoredPaths: ["api.queries", "api.mutations"],
      },
    }).concat(baseApi.middleware),
  devTools: process.env.NODE_ENV !== "production",
});

// Connect window focus/visibility and network events to RTK Query's refetch
// policies. Register once for this renderer's shared store.
setupListeners(store.dispatch);

// When the active backend transport changes (local ↔ remote), clear cached
// query data so the UI refetches everything from the newly-active backend.
onTransportChange(() => {
  store.dispatch(baseApi.util.resetApiState());
});

export const persistor = persistStore(store);

export type RootState = ReturnType<typeof store.getState>;
export type AppDispatch = typeof store.dispatch;
