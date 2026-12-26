// @vitest-environment jsdom
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getStoredState } from "redux-persist";
import storage from "redux-persist/lib/storage";
import { CHANNELS } from "@mains/contracts/channels";
import { ok } from "@mains/contracts/service-response";
import { resetTransport, setTransport } from "../transport";
import { baseApi } from "./api/baseApi";
import { appSettingsApi, type AppSettings } from "./api/appSettingsApi";
import { persistor, store } from "./index";
import { readPersistedAppSetting } from "./persist-boot";
import { completeGitHubProfilePrompt, setInstalledAppsHintSeen, setSessionSourcesCollapsed, setTextGenerationHintSeen } from "./slices/appSettingsSlice";
import { assistantAccountOwner, rememberAssistantScreen } from "./slices/assistantsSlice";

let settings: AppSettings;
const invoke = vi.fn(async () => ok(settings));

beforeEach(() => {
  settings = {
    id: "settings", accountId: "account", activeSpaceId: "before",
    enableWorktrees: false, showToolCalls: true, preventSleepDuringRuns: false,
    notifyOnRunComplete: false, notifyOnToolApproval: false, showMenuBarIcon: false,
    commitInstructions: "", prInstructions: "", createdAt: 0, updatedAt: 0,
  };
  invoke.mockClear();
  setTransport({
    kind: "test", invoke,
    subscribe: () => () => {},
    status: () => "connected",
    onStatusChange: () => () => {},
  });
});

afterEach(() => {
  store.dispatch(baseApi.util.resetApiState());
  resetTransport();
  vi.restoreAllMocks();
});

afterAll(() => {
  persistor.pause();
});

it("saves the installed-apps hint acknowledgement in persisted app settings", async () => {
  await vi.waitFor(() => expect(persistor.getState().bootstrapped).toBe(true));
  store.dispatch(setInstalledAppsHintSeen(true));
  await persistor.flush();
  expect(readPersistedAppSetting("installedAppsHintSeen", (value): value is boolean => typeof value === "boolean", false)).toBe(true);
});

it("remembers that the Generate notice was shown", async () => {
  await vi.waitFor(() => expect(persistor.getState().bootstrapped).toBe(true));
  expect(store.getState().appSettings.textGenerationHintSeen).toBe(false);
  store.dispatch(setTextGenerationHintSeen(true));
  await persistor.flush();
  expect(await getStoredState({ key: "appSettings", storage })).toMatchObject({ textGenerationHintSeen: true });
});

it("remembers the GitHub profile prompt choice in persisted app settings", async () => {
  await vi.waitFor(() => expect(persistor.getState().bootstrapped).toBe(true));
  store.dispatch(completeGitHubProfilePrompt());
  await persistor.flush();
  expect(await getStoredState({ key: "appSettings", storage })).toMatchObject({ githubProfilePromptCompleted: true });
});

it("remembers the session panel's Sources section state for every workspace", async () => {
  await vi.waitFor(() => expect(persistor.getState().bootstrapped).toBe(true));
  expect(store.getState().appSettings.sessionSourcesCollapsed).toBe(false);
  store.dispatch(setSessionSourcesCollapsed(true));
  await persistor.flush();
  expect(await getStoredState({ key: "appSettings", storage })).toMatchObject({ sessionSourcesCollapsed: true });
  store.dispatch(setSessionSourcesCollapsed(false));
  await persistor.flush();
  expect(await getStoredState({ key: "appSettings", storage })).toMatchObject({ sessionSourcesCollapsed: false });
});

it("persists the last active Mate and each saved panel view by backend and account", async () => {
  await vi.waitFor(() => expect(persistor.getState().bootstrapped).toBe(true));
  const local = assistantAccountOwner("local", "account");
  const remote = assistantAccountOwner("remote", "account");
  store.dispatch(rememberAssistantScreen({ accountKey: local, assistantId: "website", archived: false, panel: { open: false, tab: "memory" } }));
  store.dispatch(rememberAssistantScreen({ accountKey: local, assistantId: "release", archived: false, panel: { open: true, tab: "tools" } }));
  store.dispatch(rememberAssistantScreen({ accountKey: remote, assistantId: "release", archived: false, panel: { open: false, tab: "chats" } }));
  await persistor.flush();
  expect(await getStoredState({ key: "assistants", storage })).toMatchObject({
    screens: {
      [local]: { lastActiveMateId: "release", panels: { website: { open: false, tab: "memory" }, release: { open: true, tab: "tools" } } },
      [remote]: { lastActiveMateId: "release", panels: { release: { open: false, tab: "chats" } } },
    },
  });
});

describe("renderer cache refresh", () => {
  it.each(["focus", "visibilitychange", "online"])(
    "refreshes subscribed data after %s",
    async (event) => {
      const subscription = store.dispatch(appSettingsApi.endpoints.getAppSettings.initiate());
      await subscription.unwrap();
      expect(appSettingsApi.endpoints.getAppSettings.select()(store.getState()).data?.activeSpaceId).toBe("before");

      settings = { ...settings, activeSpaceId: "after", updatedAt: 1 };
      if (event === "visibilitychange") vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
      if (event === "online") window.dispatchEvent(new Event("offline"));
      window.dispatchEvent(new Event(event));

      await vi.waitFor(() => {
        expect(appSettingsApi.endpoints.getAppSettings.select()(store.getState()).data?.activeSpaceId).toBe("after");
      });
      expect(invoke).toHaveBeenCalledTimes(2);
      expect(invoke).toHaveBeenLastCalledWith(CHANNELS.appSettings.get, []);
      subscription.unsubscribe();
    },
  );

  it("does not fetch unused cached queries when focus or connectivity returns", async () => {
    const subscription = store.dispatch(appSettingsApi.endpoints.getAppSettings.initiate());
    await subscription.unwrap();
    subscription.unsubscribe();

    window.dispatchEvent(new Event("focus"));
    window.dispatchEvent(new Event("online"));

    expect(invoke).toHaveBeenCalledTimes(1);
  });
});
