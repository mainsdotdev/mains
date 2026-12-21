import { describe, expect, it } from "vitest";
import reducer, { moveMatePanes, saveSplitLayout, openPreviewTab, selectPreviewTab, closePreviewTab, setPreviewOpen, syncBrowserPreviewTabs, type PreviewTab } from "./previewSlice";
import { transferRightPaneContext, forgetRunRightPane, forgetWorkspaceRightPanes } from "./appSettingsSlice";
import { runOwnerKey, workspaceBrowserExpansionKey } from "../../../../shared/ui-state-keys";
import { composerOwnerKey } from "@/features/workspace/lib/ui-context";
import { hidePane, openPane, initialLayout } from "@/components/layout/split/layout";
const doc = (id: string, path = `/tmp/${id}.pdf`): PreviewTab => ({ kind: "document", id, doc: { path, fileName: `${id}.pdf`, docType: "pdf" } });
const browser = (id: string): Extract<PreviewTab, { kind: "browser" }> => ({ kind: "browser", id, title: id, faviconUrl: null, isLoading: false, isCrashed: false });

describe("preview tabs", () => {
  it("promotes the chosen Mate next to the browser and leaves private previews on the original chat", () => {
    let state = reducer(undefined, openPreviewTab({ ownerKey: "first", tab: doc("private") }));
    state = reducer(state, openPreviewTab({ ownerKey: "first", tab: browser("site") }));
    const layout = openPane(state.byOwner.first.split!.layout, { kind: "mate", id: "rae", title: "Rae" });
    state = reducer(state, saveSplitLayout({ ownerKey: "first", split: { id: "group", layout } }));
    state = reducer(state, moveMatePanes({ fromKey: "first", toKey: "second", nextKey: "mate:rae" }));
    expect(state.byOwner.first.tabs).toEqual([doc("private")]);
    expect(state.byOwner.second.tabs).toEqual([browser("site")]);
    expect(state.byOwner.second.split?.layout.panes.map(pane => pane.key)).toEqual(["preview:site", "main"]);
    expect(state.byOwner.second.open).toBe(true);
    state = reducer(state, moveMatePanes({ fromKey: "second", toKey: "mates" }));
    expect(state.byOwner.mates.split?.layout.panes.map(pane => pane.key)).toEqual(["preview:site", "main"]);
    expect(state.byOwner.second).toBeUndefined();
  });
  it("retains several browser pages alongside independent app and file tabs", () => {
    let state = reducer(undefined, openPreviewTab({ ownerKey: "ws", tab: browser("page-1") }));
    for (const tab of [doc("pdf"), { kind: "app", id: "canvas", title: "Canvas" } as PreviewTab, browser("page-2")])
      state = reducer(state, openPreviewTab({ ownerKey: "ws", tab }));
    state = reducer(state, selectPreviewTab({ ownerKey: "ws", id: "pdf" }));
    expect(state.byOwner.ws.tabs.map((tab) => tab.id)).toEqual(["page-1", "pdf", "canvas", "page-2"]);
    expect(state.byOwner.ws.activeTabId).toBe("pdf");
  });
  it("focuses an existing file without replacing its instance", () => {
    let state = reducer(undefined, openPreviewTab({ ownerKey: "ws", tab: doc("original", "/tmp/a.pdf") }));
    state = reducer(state, openPreviewTab({ ownerKey: "ws", tab: doc("duplicate", "/tmp/a.pdf") }));
    expect(state.byOwner.ws.tabs).toHaveLength(1);
    expect(state.byOwner.ws.activeTabId).toBe("original");
  });
  it("preserves selection when hidden and chooses the neighboring mixed tab on close", () => {
    let state = reducer(undefined, openPreviewTab({ ownerKey: "ws", tab: browser("page") }));
    state = reducer(state, openPreviewTab({ ownerKey: "ws", tab: doc("pdf") }));
    state = reducer(state, setPreviewOpen({ ownerKey: "ws", open: false }));
    expect(state.byOwner.ws.activeTabId).toBe("pdf");
    expect(state.byOwner.ws.tabs).toHaveLength(2);
    state = reducer(state, setPreviewOpen({ ownerKey: "ws", open: true }));
    state = reducer(state, closePreviewTab({ ownerKey: "ws", id: "pdf" }));
    expect(state.byOwner.ws.activeTabId).toBe("page");
    state = reducer(state, closePreviewTab({ ownerKey: "ws", id: "page" }));
    expect(state.byOwner.ws.open).toBe(false);
    expect(state.byOwner.ws.tabs).toEqual([]);
  });
  it("restores the native selection while closed and preserves an open document selection", () => {
    let state = reducer(undefined, syncBrowserPreviewTabs({
      ownerKey: "ws", tabs: [browser("first"), browser("page")], activeTabId: "page",
    }));
    expect(state.byOwner.ws).toMatchObject({ open: false, activeTabId: "page" });
    state = reducer(state, openPreviewTab({ ownerKey: "ws", tab: doc("pdf") }));
    state = reducer(state, syncBrowserPreviewTabs({ ownerKey: "ws", tabs: [{ ...browser("page"), title: "Loaded" }], activeTabId: "page" }));
    expect(state.byOwner.ws.activeTabId).toBe("pdf");
    expect(state.byOwner.ws.tabs[0]).toMatchObject({ title: "Loaded" });
  });
  it("closing the final browser tab retains the document and its selection", () => {
    let state = reducer(undefined, openPreviewTab({ ownerKey: "ws", tab: browser("page") }));
    state = reducer(state, openPreviewTab({ ownerKey: "ws", tab: doc("pdf") }));
    state = reducer(state, syncBrowserPreviewTabs({ ownerKey: "ws", tabs: [], activeTabId: "" }));
    expect(state.byOwner.ws.activeTabId).toBe("pdf");
    expect(state.byOwner.ws.open).toBe(true);
  });
  it("moves the draft's panes and previews to a new Code chat without changing its neighbor", () => {
    const scope = { backendId: null, spaceId: "space", providerId: "codex", mode: "developer", workspaceId: "ws" };
    const draft = composerOwnerKey(scope, null);
    const chat = composerOwnerKey(scope, "chat-1");
    const other = composerOwnerKey(scope, "chat-2");
    const layout = openPane(initialLayout, { kind: "mate", id: "mate", title: "Mate", runId: "thread" });
    let state = reducer(undefined, saveSplitLayout({ ownerKey: draft, split: { id: "group", owner: "account", layout } }));
    state = reducer(state, openPreviewTab({ ownerKey: draft, tab: doc("file") }));
    state = reducer(state, openPreviewTab({ ownerKey: other, tab: browser("page") }));
    state = reducer(state, transferRightPaneContext({ fromKey: draft, toKey: chat }));
    expect(state.byOwner[draft]).toBeUndefined();
    expect(state.byOwner[chat]).toMatchObject({ activeTabId: "file", split: {
      id: "group", layout: openPane(layout, { kind: "preview", id: "file" }),
    } });
    expect(state.byOwner[other].activeTabId).toBe("page");
    expect(state.byOwner[other].split?.layout.recent).toEqual(["main", "preview:page"]);
  });
  it.each([false, true])("keeps a minimized draft's selection if the run already has a preview group (background tab: %s)", (background) => {
    const draft = "draft";
    const chat = runOwnerKey(null, "new");
    const layout = hidePane(openPane(initialLayout, { kind: "preview", id: "file" }), "preview:file");
    let state = reducer(undefined, openPreviewTab({ ownerKey: draft, tab: doc("file") }));
    state = reducer(state, setPreviewOpen({ ownerKey: draft, open: false }));
    state = reducer(state, saveSplitLayout({ ownerKey: draft, split: { id: "group", owner: "account", layout } }));
    state = reducer(state, setPreviewOpen({ ownerKey: chat, open: false }));
    if (background) state = reducer(state, openPreviewTab({ ownerKey: chat, tab: browser("other"), activate: false }));
    state = reducer(state, transferRightPaneContext({ fromKey: draft, toKey: chat }));
    expect(state.byOwner[chat]).toMatchObject({ activeTabId: "file", open: false, split: {
      id: "group", layout: { recent: ["main"] },
    } });
    state = reducer(state, selectPreviewTab({ ownerKey: chat, id: "file" }));
    expect(state.byOwner[chat].split?.layout.recent).toEqual(["main", "preview:file"]);
    expect(state.byOwner[chat].tabs).toHaveLength(background ? 2 : 1);
  });
  it("cleans deleted owners without losing other workspaces or backend tabs", () => {
    const wsKey = workspaceBrowserExpansionKey(null, "ws");
    const remote = workspaceBrowserExpansionKey("remote", "ws");
    const chat = runOwnerKey(null, "chat");
    const draft = composerOwnerKey({ backendId: null, spaceId: "space", providerId: "codex", mode: "developer", workspaceId: "ws" }, null);
    let state = reducer(undefined, openPreviewTab({ ownerKey: wsKey, tab: doc("ws") }));
    state = reducer(state, openPreviewTab({ ownerKey: draft, tab: doc("draft") }));
    state = reducer(state, openPreviewTab({ ownerKey: remote, tab: doc("remote") }));
    state = reducer(state, openPreviewTab({ ownerKey: chat, tab: doc("chat") }));
    state = reducer(state, forgetRunRightPane({ backendId: "local", runId: "chat" }));
    state = reducer(state, forgetWorkspaceRightPanes({ backendId: "local", workspaceId: "ws" }));
    expect(Object.keys(state.byOwner)).toEqual([remote]);
  });
});
