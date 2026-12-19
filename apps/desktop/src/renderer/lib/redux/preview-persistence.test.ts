// @vitest-environment jsdom
import { configureStore } from "@reduxjs/toolkit";
import { persistReducer, persistStore } from "redux-persist";
import { expect, it } from "vitest";
import { hidePane, initialLayout, movePane, openPane } from "@/components/layout/split/layout";
import { runOwnerKey } from "../../../shared/ui-state-keys";
import { persistablePreviewGroups, previewPersistConfig } from "./preview-persistence";
import preview, { openPreviewTab, saveSplitLayout, syncBrowserPreviewTabs } from "./slices/previewSlice";

it("rehydrates independent chats including order, widths, minimized editors and selected preview", async () => {
  let serialized: string | null = null;
  const storage = {
    getItem: async () => serialized,
    setItem: async (_key: string, data: string) => { serialized = data; },
    removeItem: async () => { serialized = null; },
  };
  async function load() {
    const reducer = persistReducer({ ...previewPersistConfig, storage }, preview);
    const store = configureStore({
      reducer,
      middleware: defaults => defaults({ serializableCheck: false }),
    });
    const persistor = await new Promise<ReturnType<typeof persistStore>>(resolve => {
      const instance = persistStore(store, undefined, () => resolve(instance));
    });
    return { store, persistor };
  }

  const ownerKey = runOwnerKey(null, "a");
  const other = runOwnerKey(null, "b");
  const { store, persistor } = await load();
  const page = openPane(initialLayout, { kind: "page", id: "page", title: "Notes" });
  const mate = openPane(page, { kind: "mate", id: "assistant", title: "Mate", runId: "thread" });
  const panes = openPane(hidePane(mate, "page:page"), { kind: "preview", id: "browser" });
  const layout = { ...movePane(panes, "preview:browser", "main"), ratios: [0.4, 0.35, 0.25] };
  const split = { id: "group-a", owner: "account", layout };
  store.dispatch(saveSplitLayout({ ownerKey, split }));
  store.dispatch(openPreviewTab({ ownerKey, tab: { kind: "document", id: "file", doc: {
    path: "/tmp/a.pdf", fileName: "a.pdf", docType: "pdf",
  } } }));
  store.dispatch(openPreviewTab({ ownerKey, tab: { kind: "browser", id: "browser", title: "Web",
    faviconUrl: "data:image/png;base64,private", isLoading: true, isCrashed: false } }));
  store.dispatch(saveSplitLayout({ ownerKey: other, split: { id: "group-b", owner: "account", layout: page } }));
  await persistor.flush();
  persistor.pause();
  expect(serialized).not.toContain("private");
  const restored = await load();
  const groups = restored.store.getState().byOwner;
  expect(groups[ownerKey]).toMatchObject({ split: { id: split.id, owner: split.owner, layout: { ratios: layout.ratios } }, open: true, activeTabId: "browser" });
  expect(groups[ownerKey].split?.layout.panes.map(pane => pane.key)).toEqual(["preview:browser", "main", "page:page", "mate:assistant", "preview:file"]);
  expect(groups[ownerKey].split?.layout.recent).toEqual(["main", "mate:assistant", "preview:file", "preview:browser"]);
  expect(groups[ownerKey].tabs.map(tab => tab.id)).toEqual(["file", "browser"]);
  expect(groups[other].split?.layout).toEqual(page);
  restored.store.dispatch(syncBrowserPreviewTabs({ ownerKey, tabs: [], activeTabId: "" }));
  expect(restored.store.getState().byOwner[ownerKey].activeTabId).toBe("file");
  restored.persistor.pause();
});

it("drops expired sessions and object URLs without discarding other panels or leaving an empty stage", () => {
  const book = openPane(initialLayout, { kind: "playbook", id: "flow", title: "Book" });
  const layout = openPane(hidePane(book, "main"), { kind: "preview", id: "chat" });
  const saved = persistablePreviewGroups({ chat: {
    tabs: [{ kind: "app", id: "session", title: "Tool" },
      { kind: "document", id: "file", doc: { path: "blob:temporary", docType: "pdf", fileName: "a.pdf" } }],
    open: true, expanded: false, activeTabId: "session",
    split: { id: "group", owner: "account", layout },
  } });
  expect(saved.chat).toMatchObject({ tabs: [], open: false, activeTabId: null });
  expect(saved.chat.split?.layout).toEqual(hidePane(book, "main"));
});

it("preserves a minimized document when the active app cannot be restored", () => {
  const file = openPane(initialLayout, { kind: "preview", id: "file" });
  const layout = openPane(hidePane(file, "preview:file"), { kind: "preview", id: "session" });
  const saved = persistablePreviewGroups({ chat: {
    tabs: [{ kind: "document", id: "file", doc: { path: "/tmp/file.pdf", docType: "pdf", fileName: "file.pdf" } },
      { kind: "app", id: "session", title: "Tool" }],
    open: true, expanded: false, activeTabId: "session", split: { layout },
  } });
  expect(saved.chat.open).toBe(false);
  expect(saved.chat.split?.layout).toEqual(hidePane(file, "preview:file"));
});
