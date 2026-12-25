// @vitest-environment jsdom
import { createElement, type ReactNode, type ComponentProps } from "react";
import { configureStore } from "@reduxjs/toolkit";
import { Provider } from "react-redux";
import { MemoryRouter, useNavigate } from "react-router-dom";
import { act, cleanup, fireEvent, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const platform = vi.hoisted(() => ({ embeddedBrowser: true }));
vi.mock("@/lib/platform", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/platform")>();
  return { ...original, capabilities: { ...original.capabilities, get embeddedBrowser() { return platform.embeddedBrowser; } } };
});
vi.mock("../../shared/runtime-platform", () => ({ getRuntimeOS: () => "darwin" }));
const mock = vi.hoisted(() => ({ mode: "developer", setContext: vi.fn(), reassignTabs: vi.fn(), createTab: vi.fn(), createHtmlPreviewTab: vi.fn(), onShortcut: () => () => {} }));
vi.mock("./use-mode-config", () => ({ useModeConfig: () => ({ mode: mock.mode }) }));
import settings from "@/lib/redux/slices/appSettingsSlice";
import workspace, { activateWorkspaceView, setActiveTab, setComposerContextKey } from "@/lib/redux/slices/workspaceSlice";
import preview, { openPreviewTab, setPreviewExpanded } from "@/lib/redux/slices/previewSlice";
import { runOwnerKey, workspaceBrowserExpansionKey } from "../../shared/ui-state-keys";
import { KeyboardShortcutsProvider } from "@/providers/keyboard-shortcuts-provider";
import { BrowserPanelProvider, useBrowserPanel, useBrowserToggleShortcut } from "./use-browser-panel";
function harness(shortcutEnabled = false) {
  const state = configureStore({ reducer: { appSettings: settings, workspace, preview, backends: () => ({ activeBackendId: null }) } });
  state.dispatch(activateWorkspaceView({ key: "ws-1", workspaceId: "ws-1", providerId: "codex" }));
  state.dispatch(setComposerContextKey("chat-1"));
  let navigate!: ReturnType<typeof useNavigate>;
  const hook = renderHook(() => { navigate = useNavigate(); useBrowserToggleShortcut(shortcutEnabled); return useBrowserPanel(); }, {
    wrapper: ({ children }: { children: ReactNode }) => createElement(Provider, { store: state } as ComponentProps<typeof Provider>,
      createElement(MemoryRouter, null, createElement(KeyboardShortcutsProvider, null, createElement(BrowserPanelProvider, null, children)))),
  });
  return { ...hook, state, navigate: (path: string) => navigate(path) };
}
beforeEach(() => {
  vi.clearAllMocks(); mock.mode = "developer"; platform.embeddedBrowser = true;
  mock.setContext.mockResolvedValue({ success: true, data: { activeTabId: "", tabs: [] } });
  let count = 0;
  const created = () => ({ success: true, data: { activeTabId: `page-${++count}`, tabs: Array.from({ length: count }, (_, i) => ({ tabId: `page-${i + 1}`, title: `Page ${i + 1}`, faviconUrl: null, isLoading: false, isCrashed: false })) } });
  mock.createTab.mockImplementation(async () => created());
  mock.createHtmlPreviewTab.mockImplementation(async () => created());
  Object.defineProperty(window, "api", { configurable: true, value: { browser: mock } });
});
afterEach(cleanup);
const pressToggle = () => fireEvent.keyDown(window, { code: "KeyB", key: "b", metaKey: true, altKey: true });
describe("browser toggle shortcut", () => {
  it("opens the in-app browser on desktop", async () => {
    const h = harness(true);
    let unhandled = true;
    await act(async () => { unhandled = pressToggle(); });
    expect(unhandled).toBe(false);
    expect(h.result.current.isOpen).toBe(true);
  });
  it("leaves the key to the host browser on web", async () => {
    platform.embeddedBrowser = false;
    harness(true);
    let unhandled = false;
    await act(async () => { unhandled = pressToggle(); });
    expect(unhandled).toBe(true);
    expect(mock.setContext).not.toHaveBeenCalled();
  });
});
describe("browser preview integration", () => {
  it("opens multiple native pages alongside an existing document in the Code workspace", async () => {
    const h = harness(); const key = "chat-1";
    act(() => h.state.dispatch(openPreviewTab({ ownerKey: key, tab: { kind: "document", id: "pdf", doc: { path: "/a.pdf", fileName: "a.pdf", docType: "pdf" } } })));
    await act(async () => { await h.result.current.openUrl("https://example.com"); await h.result.current.newTab(); });
    expect(mock.createTab).toHaveBeenNthCalledWith(1, "https://example.com", key);
    expect(h.state.getState().preview.byOwner[key].tabs.map((tab) => tab.id)).toEqual(["pdf", "page-1", "page-2"]);
    expect(h.result.current.ownerKey).toBe("chat-1");
    expect(h.result.current.tabOwnerKey).toBe(key);
    act(() => h.state.dispatch(setComposerContextKey("chat-2")));
    expect(h.result.current.isOpen).toBe(false);
    expect(h.result.current.tabOwnerKey).toBe("chat-2");
    act(() => h.state.dispatch(setComposerContextKey("chat-1")));
    expect(h.result.current.isOpen).toBe(true);
    expect(h.state.getState().preview.byOwner[key].tabs).toHaveLength(3);
  });
  it("moves a legacy workspace catalog once, after the matching chat has mounted", async () => {
    const first = runOwnerKey(null, "run-1");
    const second = runOwnerKey(null, "run-2");
    mock.reassignTabs.mockResolvedValue({ success: true, data: { ownerKey: first, activeTabId: "legacy",
      tabs: [{ tabId: "legacy", title: "Saved page" }] } });
    const h = harness();
    act(() => h.state.dispatch(setActiveTab("run-1")));
    expect(mock.reassignTabs).not.toHaveBeenCalled();
    await act(async () => { h.state.dispatch(setComposerContextKey(first)); });
    act(() => {
      h.state.dispatch(setActiveTab("run-2"));
      h.state.dispatch(setComposerContextKey(second));
    });
    expect(mock.reassignTabs).toHaveBeenCalledExactlyOnceWith(workspaceBrowserExpansionKey(null, "ws-1"), first);
    expect(h.state.getState().preview.byOwner[first].activeTabId).toBe("legacy");
    expect(h.state.getState().preview.byOwner[second]).toBeUndefined();
  });
  it("opens HTML previews in the same group", async () => {
    const h = harness();
    await act(async () => h.result.current.openHtmlFile("/tmp/preview.html"));
    expect(mock.createHtmlPreviewTab).toHaveBeenCalledWith("/tmp/preview.html", "chat-1");
    expect(mock.createTab).not.toHaveBeenCalled();
  });
  it("reopens the selected browser tab without creating another", async () => {
    const h = harness();
    await act(async () => h.result.current.newTab());
    await act(async () => h.result.current.openUrl("https://example.com"));
    act(() => h.result.current.close());
    act(() => h.result.current.open());

    const group = h.state.getState().preview.byOwner[h.result.current.tabOwnerKey];
    expect(group.open).toBe(true);
    expect(group.activeTabId).toBe("page-2");
    expect(group.tabs.map((tab) => tab.id)).toEqual(["page-1", "page-2"]);
    expect(mock.createTab).toHaveBeenCalledTimes(2);
  });
  it("opens the saved active native tab before the preview catalog is restored", async () => {
    const h = harness();
    const tabs = ["page-1", "page-2"].map((tabId) => ({
      tabId, title: "New tab", faviconUrl: null, isLoading: false, isCrashed: false,
    }));
    mock.setContext.mockResolvedValue({ success: true, data: { activeTabId: "page-2", tabs } });
    await act(async () => h.result.current.open());

    const group = h.state.getState().preview.byOwner[h.result.current.tabOwnerKey];
    expect(group.open).toBe(true);
    expect(group.activeTabId).toBe("page-2");
    expect(mock.createTab).not.toHaveBeenCalled();
  });
  it("shares the first blank tab across repeated open requests", async () => {
    const h = harness();
    await act(async () => {
      h.result.current.open();
      h.result.current.open();
    });

    expect(mock.createTab).toHaveBeenCalledExactlyOnceWith(undefined, h.result.current.tabOwnerKey);
    expect(h.result.current.isOpen).toBe(true);
  });
  it("hides previews on Settings and restores selection on return without closing tabs", async () => {
    const h = harness(); await act(async () => h.result.current.newTab());
    act(() => h.navigate("/settings")); expect(h.result.current.isOpen).toBe(false);
    act(() => h.navigate("/code/ws-1")); expect(h.result.current.isOpen).toBe(true);
    act(() => h.result.current.close());
    expect(h.state.getState().preview.byOwner[h.result.current.tabOwnerKey].tabs).toHaveLength(1);
  });
  it.each(["work", "chat"])("isolates %s browser tabs by conversation", async (mode) => {
    mock.mode = mode; const h = harness(); await act(async () => h.result.current.newTab());
    act(() => h.state.dispatch(setComposerContextKey("chat-2")));
    expect(h.result.current.isOpen).toBe(false);
    act(() => h.state.dispatch(setComposerContextKey("chat-1")));
    expect(h.result.current.isOpen).toBe(true);
  });
  it("keeps Atlas docked without changing the workspace expansion preference", async () => {
    const h = harness(); await act(async () => h.result.current.newTab());
    const key = h.result.current.tabOwnerKey;
    act(() => h.state.dispatch(setPreviewExpanded({ ownerKey: key, expanded: true })));
    expect(h.result.current.isExpanded).toBe(true);
    act(() => h.navigate("/atlas/page-1"));
    expect(h.result.current.canExpand).toBe(false);
    act(() => h.result.current.toggleExpanded());
    act(() => h.navigate("/code/ws-1"));
    expect(h.result.current.isExpanded).toBe(true);
  });
});
