// @vitest-environment jsdom

import { createElement, Fragment, useMemo, type ComponentProps } from "react";
import { readFileSync } from "node:fs";
import { parse } from "postcss";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MainHeaderProvider, useSetMainHeader } from "@/hooks/use-main-header";
import { MainContent } from "@/components/layout/main/main-content";
import { toastStore } from "@/components/ui";
import { installWebApi } from "@/lib/platform/web-api-shim";
import { ChatHeader } from "./chat-header";

const mocks = vi.hoisted(() => ({
  dispatch: vi.fn(),
  closePanel: vi.fn(),
  toggleExpanded: vi.fn(),
  setChatVisible: vi.fn(),
  setChatMode: vi.fn(),
  setChatHost: vi.fn(),
  expanded: false,
  canExpand: true,
  chatVisible: true,
  chatMode: "input",
  sidebarCollapsed: false,
  ownerKey: undefined as string | undefined,
  embeddedBrowser: true,
}));

vi.mock("@/lib/platform", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/platform")>();
  return {
    ...original,
    capabilities: {
      ...original.capabilities,
      get embeddedBrowser() { return mocks.embeddedBrowser; },
    },
  };
});

vi.mock("@/hooks/use-browser-panel", () => ({
  useBrowserPanel: () => ({
    isOpen: true,
    isExpanded: mocks.expanded,
    canExpand: mocks.canExpand,
    chatMode: mocks.chatMode,
    setChatMode: mocks.setChatMode,
    chatVisible: mocks.chatVisible,
    setChatVisible: mocks.setChatVisible,
    setChatHost: mocks.setChatHost,
    toggleExpanded: mocks.toggleExpanded,
    close: mocks.closePanel,
    ownerKey: mocks.ownerKey,
    tabOwnerKey: mocks.ownerKey,
  }),
}));

vi.mock("@/hooks/use-preview-panel", () => ({ usePreviewPanel: () => ({ activeTab: null }) }));
vi.mock("@/lib/redux/hooks", () => ({
  useAppDispatch: () => mocks.dispatch,
  useAppSelector: (selector: (state: unknown) => unknown) =>
    selector({ workspace: { composerContextKey: mocks.ownerKey }, appSettings: { browserPanelWidth: 520, sidebarCollapsed: mocks.sidebarCollapsed } }),
}));

vi.mock("@/lib/redux/api", () => ({
  useGetRunByIdQuery: (runId: string) => ({ currentData: { id: runId, title: runId, goal: null } }),
}));
vi.mock("./chat-actions-menu", () => ({
  ChatActionsMenu: () => createElement("button", null, "Chat options"),
}));

import { BrowserPanel } from "./browser-panel";
import type { BrowserOverlayFrame } from "../../../../shared/browser-overlay-frame";

function ConversationBrowser({ title, enabled }: { title: string | null; enabled: boolean }) {
  const header = useMemo(() => enabled
    ? title ? createElement(ChatHeader, { runId: title, variant: "codex" }) : null
    : createElement("div", null, "Code workspace tabs"), [title, enabled]);
  useSetMainHeader(header);
  const browserTabsInHeader = enabled && mocks.expanded;
  const mainProps: Omit<ComponentProps<typeof MainContent>, "children"> = {
    marginLeft: "22rem",
    marginRight: browserTabsInHeader ? "0.375rem" : "38rem",
    browserTabsInHeader,
    sidebarCollapsed: mocks.sidebarCollapsed,
    headerHidden: mocks.expanded && !enabled,
  };
  return createElement(Fragment, null,
    createElement(MainContent, mainProps as ComponentProps<typeof MainContent>,
      createElement("div", null, "Chat transcript")),
    createElement(BrowserPanel, { tabsInMainHeader: browserTabsInHeader }),
  );
}

class ResizeObserverStub {
  observe() {}
  disconnect() {}
}

const blankTab = {
  tabId: "blank-tab",
  url: "about:blank",
  title: "New tab",
  faviconUrl: null,
  canGoBack: false,
  canGoForward: false,
  isLoading: false,
  isCrashed: false,
  zoomFactor: 1,
  deviceEmulation: {
    enabled: false,
    presetId: "responsive",
    width: 393,
    height: 852,
    deviceScaleFactor: 2,
    scale: 1,
  },
};

const appIcon = 'svg path[d^="M20.5001 12V17"]';
const paletteReview = { action: "install", name: "Palette", fileName: "palette.html", revision: "a".repeat(64) };
const paletteTab = {
  ...blankTab,
  tabId: "local-preview",
  url: "mains-preview://local-preview/",
  title: paletteReview.name,
  isHtmlPreview: true as const,
};

function createBrowserApi() {
  const unsubscribe = () => undefined;
  return {
    attach: vi.fn().mockResolvedValue({
      success: true,
      data: { activeTabId: blankTab.tabId, tabs: [blankTab] },
    }),
    detach: vi.fn().mockResolvedValue({ success: true, data: null }),
    setBounds: vi.fn().mockResolvedValue({ success: true, data: null }),
    setVisible: vi.fn().mockResolvedValue({ success: true, data: null }),
    setSuppressed: vi.fn().mockResolvedValue({ success: true, data: null }),
    onOverlayFrame: vi.fn((_listener: (frame: BrowserOverlayFrame | null) => void) => unsubscribe),
    overlayFrameReady: vi.fn().mockResolvedValue({ success: true, data: null }),
    createTab: vi.fn().mockResolvedValue({ success: true, data: null }),
    prepareHtmlAppSetup: vi.fn().mockResolvedValue({ success: true, data: paletteReview }),
    confirmHtmlAppSetup: vi.fn().mockResolvedValue({ success: true, data: null }),
    closeTab: vi.fn().mockResolvedValue({ success: true, data: { activeTabId: "", tabs: [] } }),
    activateTab: vi.fn().mockResolvedValue({ success: true, data: null }),
    navigate: vi.fn().mockResolvedValue({ success: true, data: null }),
    getState: vi.fn().mockResolvedValue({
      success: true,
      data: { activeTabId: blankTab.tabId, tabs: [blankTab] },
    }),
    getDownloads: vi.fn().mockResolvedValue({ success: true, data: [] }),
    getHistory: vi.fn().mockResolvedValue({ success: true, data: [] }),
    captureScreenshot: vi.fn().mockResolvedValue({
      success: false,
      error: "No browser tab",
    }),
    deleteCapture: vi.fn().mockResolvedValue({ success: true, data: null }),
    setSelectMode: vi.fn().mockResolvedValue({ success: true, data: { enabled: false } }),
    onStateChanged: vi.fn((_listener: (state: { activeTabId: string; tabs: (typeof blankTab & { isHtmlPreview?: true; isHtmlAppUpdate?: true })[] }) => void) => unsubscribe),
    onSelectModeChanged: vi.fn((_listener: (state: { enabled: boolean }) => void) => unsubscribe),
    onSelection: vi.fn(() => unsubscribe),
    onFindResult: vi.fn(() => unsubscribe),
    onShortcut: vi.fn(() => unsubscribe),
    onDownloadsChanged: vi.fn(() => unsubscribe),
    onHistoryChanged: vi.fn((_listener: (entries: unknown[]) => void) => unsubscribe),
  };
}

describe("BrowserPanel browser menu", () => {
  beforeEach(() => {
    vi.stubGlobal("ResizeObserver", ResizeObserverStub);
    mocks.expanded = false;
    mocks.canExpand = true;
    mocks.chatVisible = true;
    mocks.chatMode = "input";
    mocks.sidebarCollapsed = false;
    mocks.ownerKey = undefined;
    mocks.embeddedBrowser = true;
  });

  afterEach(() => {
    cleanup();
    toastStore.dismissAll();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
    delete (window as unknown as { api?: unknown }).api;
  });

  it("stays silent on web, where every native browser call fails", async () => {
    mocks.embeddedBrowser = false;
    mocks.ownerKey = "chat-1";
    installWebApi();
    const view = render(createElement(BrowserPanel));
    await act(async () => {});
    mocks.ownerKey = "chat-2";
    view.rerender(createElement(BrowserPanel));
    await act(async () => {});

    expect(toastStore.toasts).toEqual([]);
  });

  it.each([
    { outcome: "completed opening", updates: 2 },
    { outcome: "close during opening", updates: 1 },
    { outcome: "reduced motion", updates: 0 },
  ])("syncs Preview bounds on $outcome", async ({ outcome, updates }) => {
    const api = createBrowserApi();
    Object.defineProperty(window, "api", { configurable: true, value: { browser: api } });
    const animated = outcome !== "reduced motion";
    let x = animated ? 900 : 520;
    const transition = { transitionProperty: "transform", playState: "running" };
    const measure = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      return this.closest("[data-preview-panel]") ? new DOMRect(x, 100, 370, 490) : new DOMRect();
    });
    const preview = (animatedIn: boolean) => createElement("div", {
      "data-preview-panel": "",
      ref: (node: HTMLDivElement | null) => {
        if (node) node.getAnimations = () => animated ? [transition as unknown as Animation] : [];
      },
    }, createElement(BrowserPanel, { embedded: true, previewAnimatedIn: animatedIn }));
    const nextFrame = () => act(async () => { await new Promise((resolve) => requestAnimationFrame(resolve)); });
    const bounds = (left: number) => ({ x: left, y: 100, width: 370, height: 490 });
    try {
      const { rerender, unmount } = render(preview(false));
      await screen.findByRole("toolbar", { name: "Browser navigation" });
      expect(api.attach).not.toHaveBeenCalled();

      rerender(preview(true));
      expect(api.attach).toHaveBeenCalledExactlyOnceWith(bounds(x));
      await nextFrame();
      if (animated) {
        x = 640;
        await nextFrame();
        expect(api.setBounds).toHaveBeenCalledExactlyOnceWith(bounds(640));

        if (outcome === "close during opening") {
          unmount();
          expect(api.detach).toHaveBeenCalledOnce();
        } else {
          transition.playState = "finished";
          x = 520;
          await nextFrame();
          expect(api.setBounds).toHaveBeenLastCalledWith(bounds(520));
        }
      }

      x = 500;
      await nextFrame();
      expect(api.setBounds).toHaveBeenCalledTimes(updates);
    } finally {
      measure.mockRestore();
    }
  });

  it("attaches a chat link when a closed browser becomes a visible split pane", async () => {
    const api = createBrowserApi();
    const page = { ...blankTab, tabId: "link", title: "Article", url: "https://example.com/article" };
    api.getState.mockResolvedValue({ success: true, data: { activeTabId: page.tabId, tabs: [page] } });
    Object.defineProperty(window, "api", { configurable: true, value: { browser: api } });
    const preview = (open: boolean) => createElement(BrowserPanel, {
      embedded: true, previewAnimatedIn: open, splitTabId: open ? page.tabId : null,
    });
    const { container, rerender } = render(preview(false));
    expect(api.attach).not.toHaveBeenCalled();

    rerender(preview(true));
    await screen.findByDisplayValue(page.url);
    await waitFor(() => expect(api.attach).toHaveBeenCalledOnce());

    // Minimize until the exit transition has unmounted the viewport, then restore it.
    rerender(preview(false));
    await waitFor(() => expect(container.querySelector("[data-browser-panel]")).toBeNull());
    rerender(preview(true));
    await waitFor(() => expect(api.attach).toHaveBeenCalledTimes(2));
  });

  it("reattaches the native viewport when switching directly between browser panes in two chats", async () => {
    const api = createBrowserApi();
    Object.defineProperty(window, "api", { configurable: true, value: { browser: api } });
    const preview = () => createElement(BrowserPanel, { embedded: true, previewAnimatedIn: true });
    mocks.ownerKey = "first-chat";
    const { rerender } = render(preview());
    await waitFor(() => expect(api.attach).toHaveBeenCalledOnce());
    mocks.ownerKey = "second-chat";
    rerender(preview());
    await waitFor(() => expect(api.attach).toHaveBeenCalledTimes(2));
    expect(mocks.closePanel).not.toHaveBeenCalled();
  });

  it.each(["settle", "switch", "close"])("never attaches at the small split entrance bounds (%s)", async (outcome) => {
    const api = createBrowserApi();
    Object.defineProperty(window, "api", { configurable: true, value: { browser: api } });
    let rect = new DOMRect(688, 97, 683, 645);
    const measure = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(() => rect);
    let finish!: () => void;
    const animation = { playState: "running", finished: new Promise<void>(resolve => { finish = resolve; }) };
    const preview = (splitTabId: string | null) => createElement("div", {
      "data-split-pane": splitTabId,
      ref: (node: HTMLDivElement | null) => {
        if (node) node.getAnimations = () => splitTabId === "link" && animation.playState === "running"
          ? [animation as unknown as Animation] : [];
      },
    }, createElement(BrowserPanel, { embedded: true, previewAnimatedIn: !!splitTabId, splitTabId }));
    try {
      const { rerender } = render(preview(outcome === "switch" ? blankTab.tabId : null));
      if (outcome === "switch") {
        await waitFor(() => expect(api.attach).toHaveBeenCalledOnce());
        api.attach.mockClear();
        api.activateTab.mockClear();
      }
      rect = new DOMRect(1193, 17, 178, 168);
      rerender(preview("link"));
      await screen.findByRole("toolbar", { name: "Browser navigation" });
      if (outcome === "switch") expect(api.detach).toHaveBeenCalledBefore(api.activateTab);
      expect(api.attach).not.toHaveBeenCalled();
      if (outcome === "close") rerender(preview(null));
      rect = new DOMRect(458, 97, 453, 645);
      animation.playState = "finished";
      await act(async () => {
        finish();
        await new Promise(resolve => requestAnimationFrame(resolve));
      });
      if (outcome === "close") expect(api.attach).not.toHaveBeenCalled();
      else {
        await waitFor(() => expect(api.attach).toHaveBeenCalledOnce());
        expect(api.attach.mock.calls[0][0]).toEqual({ x: 458, y: 97, width: 453, height: 645 });
      }
    } finally {
      measure.mockRestore();
    }
  });

  it("resyncs the native viewport after split entrance and equal-width movement", async () => {
    const api = createBrowserApi();
    Object.defineProperty(window, "api", { configurable: true, value: { browser: api } });
    let rect = new DOMRect(980, 12, 156, 182);
    const measure = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(() => rect);
    try {
      const { container } = render(createElement("div", { "data-split-pane": "preview" },
        createElement(BrowserPanel, { embedded: true, previewAnimatedIn: true })));
      const host = container.firstElementChild!;
      await waitFor(() => expect(api.attach).toHaveBeenCalled());
      // The bounds listeners are installed after the native attach resolves.
      await act(async () => { await api.attach.mock.results[0].value; });
      rect = new DOMRect(540, 97, 600, 700);
      fireEvent.animationEnd(host);
      expect(api.setBounds).toHaveBeenLastCalledWith({ x: 540, y: 97, width: 600, height: 700 });
      rect = new DOMRect(5, 97, 600, 700);
      fireEvent.transitionEnd(host);
      expect(api.setBounds).toHaveBeenLastCalledWith({ x: 5, y: 97, width: 600, height: 700 });
    } finally {
      measure.mockRestore();
    }
  });

  it("focuses the address when a blank tab becomes active through a native state update", async () => {
    const api = createBrowserApi();
    Object.defineProperty(window, "api", { configurable: true, value: { browser: api } });
    render(createElement(BrowserPanel));
    const address = await screen.findByRole("combobox", { name: "Search or enter address" }) as HTMLInputElement;
    await waitFor(() => expect(document.activeElement).toBe(address));
    fireEvent.change(address, { target: { value: "unfinished search" } });

    const nextTab = { ...blankTab, tabId: "new-blank-tab" };
    const stateChanged = api.onStateChanged.mock.calls[0][0];
    act(() => stateChanged({ activeTabId: nextTab.tabId, tabs: [blankTab, nextTab] }));
    expect(address.value).toBe("");
    await act(async () => { await new Promise((resolve) => requestAnimationFrame(resolve)); });
    expect(document.activeElement).toBe(address);

    const newTabButton = screen.getByRole("button", { name: "New browser tab" });
    newTabButton.focus();
    act(() => stateChanged({ activeTabId: nextTab.tabId, tabs: [blankTab, { ...nextTab, isLoading: true }] }));
    await new Promise((resolve) => requestAnimationFrame(resolve));
    expect(document.activeElement).toBe(newTabButton);

    const thirdTab = { ...blankTab, tabId: "third-blank-tab" };
    act(() => stateChanged({ activeTabId: thirdTab.tabId, tabs: [blankTab, nextTab, thirdTab] }));
    await waitFor(() => expect(document.activeElement).toBe(address));
  });

  it("keeps loaded tabs from taking focus into the address bar", async () => {
    const api = createBrowserApi();
    const loadedTab = { ...blankTab, url: "https://mains.dev/", title: "Mains" };
    api.getState.mockResolvedValue({ success: true, data: { activeTabId: loadedTab.tabId, tabs: [loadedTab] } });
    Object.defineProperty(window, "api", { configurable: true, value: { browser: api } });
    render(createElement(BrowserPanel));
    await screen.findByRole("tab", { name: "Mains" });
    await new Promise((resolve) => requestAnimationFrame(resolve));
    expect(document.activeElement).not.toBe(screen.getByRole("combobox", { name: "Search or enter address" }));
  });

  it("keeps the full address editable while showing the current site and page title", async () => {
    const api = createBrowserApi();
    const page = { ...blankTab, url: "https://www.example.com:8443/docs?q=split#tabs", title: "Using tabs" };
    api.getState.mockResolvedValue({ success: true, data: { activeTabId: page.tabId, tabs: [page] } });
    Object.defineProperty(window, "api", { configurable: true, value: { browser: api } });

    render(createElement(BrowserPanel, { embedded: true }));
    const toolbar = within(await screen.findByRole("toolbar", { name: "Browser navigation" }));
    await toolbar.findByText("example.com:8443");
    expect(toolbar.getByText("Using tabs")).toBeTruthy();
    expect(toolbar.getByText("/docs?q=split#tabs")).toBeTruthy();
    const address = toolbar.getByRole("combobox") as HTMLInputElement;
    expect(address.value).toBe(page.url);

    const changed = api.onStateChanged.mock.calls[0][0];
    const next = { ...page, url: "https://mains.dev/", title: "https://mains.dev/" };
    act(() => changed({ activeTabId: next.tabId, tabs: [next] }));
    expect(toolbar.getByText("mains.dev")).toBeTruthy();
    expect(toolbar.queryByText("Using tabs")).toBeNull();
    expect(toolbar.queryByText(next.url)).toBeNull();
    expect(address.value).toBe(next.url);
  });

  it("keeps back, forward and reload in order and swaps reload for stop during loading", async () => {
    const api = { ...createBrowserApi(), back: vi.fn(), forward: vi.fn(), reload: vi.fn(), stop: vi.fn() };
    const page = { ...blankTab, url: "https://example.com/", canGoBack: true, canGoForward: true };
    api.getState.mockResolvedValue({ success: true, data: { activeTabId: page.tabId, tabs: [page] } });
    Object.defineProperty(window, "api", { configurable: true, value: { browser: api } });
    render(createElement(BrowserPanel, { embedded: true }));
    const toolbar = within(await screen.findByRole("toolbar", { name: "Browser navigation" }));
    await toolbar.findByText("example.com");
    const buttons = toolbar.getAllByRole("button").filter(button => button.getAttribute("aria-label") !== "Clear address");
    expect(buttons.map(button => button.getAttribute("aria-label"))).toEqual([
      "Back", "Forward", "Reload", "Annotate browser", "Open browser menu",
    ]);
    buttons.slice(0, 3).forEach(button => fireEvent.click(button));
    expect(api.back).toHaveBeenCalledOnce();
    expect(api.forward).toHaveBeenCalledOnce();
    expect(api.reload).toHaveBeenCalledOnce();

    const changed = api.onStateChanged.mock.calls[0][0];
    act(() => changed({ activeTabId: page.tabId, tabs: [{ ...page, isLoading: true }] }));
    fireEvent.click(toolbar.getByRole("button", { name: "Stop" }));
    expect(api.stop).toHaveBeenCalledOnce();
  });

  it("labels installation and confirms only the reviewed HTML preview", async () => {
    const api = createBrowserApi();
    let finishSuppression!: (result: { success: true; data: null }) => void;
    api.setSuppressed.mockImplementationOnce(() => new Promise((resolve) => { finishSuppression = resolve; }));
    const user = userEvent.setup();
    Object.defineProperty(window, "api", { configurable: true, value: { browser: api } });
    render(createElement(BrowserPanel));
    await screen.findByRole("tab", { name: "New tab" });
    expect(screen.queryByRole("button", { name: "Install as app" })).toBeNull();

    const stateChanged = api.onStateChanged.mock.calls[0][0];
    act(() => stateChanged({ activeTabId: paletteTab.tabId, tabs: [blankTab, paletteTab] }));
    const installButton = screen.getByRole("button", { name: "Install as app" });
    expect(installButton.textContent).toBe("Install as app");
    expect(installButton.querySelector(appIcon)).not.toBeNull();
    await user.click(installButton);
    expect(api.prepareHtmlAppSetup).toHaveBeenCalledExactlyOnceWith(paletteTab.tabId);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    await act(async () => finishSuppression({ success: true, data: null }));
    const dialog = await screen.findByRole("alertdialog", { name: "Install Palette?" });
    expect(within(dialog).getByText(paletteReview.fileName)).toBeTruthy();
    expect(api.confirmHtmlAppSetup).not.toHaveBeenCalled();
    const [[lease]] = api.setSuppressed.mock.calls;
    expect(api.setSuppressed).toHaveBeenCalledExactlyOnceWith(lease, true);

    await user.click(within(dialog).getByRole("button", { name: /^Cancel/ }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(api.confirmHtmlAppSetup).not.toHaveBeenCalled();
    expect(api.setSuppressed).toHaveBeenLastCalledWith(lease, false);

    await user.click(installButton);
    const reopened = await screen.findByRole("alertdialog", { name: "Install Palette?" });
    await user.click(within(reopened).getByRole("button", { name: "Install" }));
    expect(api.confirmHtmlAppSetup).toHaveBeenCalledExactlyOnceWith(paletteTab.tabId, paletteReview.revision);
    expect(screen.queryByRole("alertdialog")).toBeNull();

    act(() => stateChanged({ activeTabId: blankTab.tabId, tabs: [blankTab, paletteTab] }));
    expect(screen.queryByRole("button", { name: "Install as app" })).toBeNull();
  });

  it("paints only the current tab's frozen frame behind a dialog", async () => {
    const api = createBrowserApi();
    api.getState.mockResolvedValue({ success: true, data: { activeTabId: paletteTab.tabId, tabs: [paletteTab] } });
    Object.defineProperty(window, "api", { configurable: true, value: { browser: api } });
    const { container } = render(createElement(BrowserPanel));
    await screen.findByRole("tab", { name: paletteTab.title });
    await waitFor(() => expect(api.attach).toHaveBeenCalled());

    const deliverFrame = api.onOverlayFrame.mock.calls[0][0];
    const frame = { id: "frame-1", tabId: paletteTab.tabId, url: paletteTab.url, src: "data:image/png;base64,Y2FwdHVyZQ==" };
    act(() => deliverFrame({ ...frame, tabId: "other-tab" }));
    expect(container.querySelector("[data-browser-overlay-frame]")).toBeNull();
    act(() => deliverFrame(frame));
    const image = container.querySelector("[data-browser-overlay-frame]");
    expect(image?.getAttribute("src")).toBe(frame.src);
    expect(api.overlayFrameReady).not.toHaveBeenCalled();
    fireEvent.load(image!);
    await waitFor(() => expect(api.overlayFrameReady).toHaveBeenCalledExactlyOnceWith(frame.id));

    act(() => deliverFrame(null));
    expect(container.querySelector("[data-browser-overlay-frame]")).toBeNull();
  });

  it.each(["preload", "main process"])("suggests one restart when the %s lacks the new installer", async (staleProcess) => {
    const api = createBrowserApi();
    api.getState.mockResolvedValue({ success: true, data: { activeTabId: paletteTab.tabId, tabs: [paletteTab] } });
    api.prepareHtmlAppSetup.mockRejectedValue(new Error(
      "Error invoking remote method 'browser:prepareHtmlAppSetup': Error: No handler registered for 'browser:prepareHtmlAppSetup'",
    ));
    const browser = staleProcess === "preload" ? { ...api, prepareHtmlAppSetup: undefined } : api;
    Object.defineProperty(window, "api", { configurable: true, value: { browser } });
    render(createElement(BrowserPanel));

    const install = await screen.findByRole("button", { name: "Install as app" });
    const user = userEvent.setup();
    await user.click(install);
    await user.click(install);
    expect(toastStore.toasts).toEqual([
      expect.objectContaining({ message: "Restart Mains to load the app installer.", type: "error" }),
    ]);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(api.confirmHtmlAppSetup).not.toHaveBeenCalled();
  });

  it("confirms an update using the installed app name", async () => {
    const api = createBrowserApi();
    const review = { action: "update", name: "Focus Timer", fileName: "app.html", revision: "b".repeat(64) };
    api.prepareHtmlAppSetup.mockResolvedValue({ success: true, data: review });
    Object.defineProperty(window, "api", { configurable: true, value: { browser: api } });
    render(createElement(BrowserPanel));
    await screen.findByRole("tab", { name: "New tab" });
    const tab = { ...blankTab, tabId: "app-edit", url: "mains-preview://app-edit/", title: "Timer", isHtmlPreview: true, isHtmlAppUpdate: true } as const;
    act(() => api.onStateChanged.mock.calls[0][0]({ activeTabId: tab.tabId, tabs: [blankTab, tab] }));
    const updateButton = screen.getByRole("button", { name: "Update app" });
    expect(screen.getByRole("tab", { name: "Timer" }).querySelector(appIcon)).not.toBeNull();
    expect(screen.getByRole("tab", { name: "New tab" }).querySelector(appIcon)).toBeNull();
    expect(updateButton.querySelector(appIcon)).not.toBeNull();
    await userEvent.click(updateButton);
    const dialog = await screen.findByRole("alertdialog", { name: "Update Focus Timer?" });
    expect(api.prepareHtmlAppSetup).toHaveBeenCalledExactlyOnceWith(tab.tabId);
    await userEvent.click(within(dialog).getByRole("button", { name: "Update" }));
    expect(api.confirmHtmlAppSetup).toHaveBeenCalledExactlyOnceWith(tab.tabId, review.revision);
  });

  it("exits annotation mode with Escape while the toolbar is focused and no items are selected", async () => {
    const api = createBrowserApi();
    const loadedTab = { ...blankTab, url: "https://mains.dev/", title: "Mains" };
    const state = { success: true, data: { activeTabId: loadedTab.tabId, tabs: [loadedTab] } };
    api.getState.mockResolvedValue(state);
    api.attach.mockResolvedValue(state);
    Object.defineProperty(window, "api", { configurable: true, value: { browser: api } });
    render(createElement(BrowserPanel));
    await screen.findByRole("tab", { name: "Mains" });
    const modeChanged = api.onSelectModeChanged.mock.calls[0][0];
    act(() => modeChanged({ enabled: true }));
    const annotate = screen.getByRole("button", { name: "Exit annotation mode" });
    annotate.focus();
    fireEvent.keyDown(annotate, { key: "Escape" });
    expect(api.setSelectMode).toHaveBeenCalledExactlyOnceWith(false);
    act(() => modeChanged({ enabled: false }));
    fireEvent.keyDown(annotate, { key: "Escape" });
    expect(api.setSelectMode).toHaveBeenCalledOnce();
  });

  it("keeps a docked-only browser closable without an expansion control", async () => {
    mocks.canExpand = false;
    Object.defineProperty(window, "api", {
      configurable: true,
      value: { browser: createBrowserApi() },
    });
    render(createElement(BrowserPanel));
    await screen.findByRole("tab", { name: "New tab" });
    expect(screen.queryByRole("button", { name: "Expand browser" })).toBeNull();
    expect(screen.getByRole("button", { name: "Close browser" })).toBeTruthy();
    expect(screen.getByRole("complementary", { name: "Embedded browser" }).style.width)
      .toBe("var(--browser-panel-width)");
  });

  it("closes the panel after closing its final tab", async () => {
    const api = createBrowserApi();
    Object.defineProperty(window, "api", { configurable: true, value: { browser: api } });
    render(createElement(BrowserPanel));
    await screen.findByRole("tab", { name: "New tab" });

    fireEvent.click(screen.getByRole("button", { name: "Close New tab" }));

    await waitFor(() => expect(mocks.closePanel).toHaveBeenCalledOnce());
    expect(api.closeTab).toHaveBeenCalledExactlyOnceWith(blankTab.tabId);
  });

  it("keeps the panel open when another tab remains or closing fails", async () => {
    const api = createBrowserApi();
    const remaining = { ...blankTab, tabId: "remaining-tab", title: "Remaining" };
    api.closeTab.mockResolvedValueOnce({ success: true, data: { activeTabId: remaining.tabId, tabs: [remaining] } });
    Object.defineProperty(window, "api", { configurable: true, value: { browser: api } });
    render(createElement(BrowserPanel));
    await screen.findByRole("tab", { name: "New tab" });

    fireEvent.click(screen.getByRole("button", { name: "Close New tab" }));
    await screen.findByRole("tab", { name: "Remaining" });
    expect(mocks.closePanel).not.toHaveBeenCalled();

    api.closeTab.mockResolvedValueOnce({ success: false, error: "Could not close tab" } as never);
    fireEvent.click(screen.getByRole("button", { name: "Close Remaining" }));
    await waitFor(() => expect(api.closeTab).toHaveBeenCalledTimes(2));
    expect(mocks.closePanel).not.toHaveBeenCalled();
    expect(screen.getByRole("tab", { name: "Remaining" })).toBeTruthy();
  });

  it("also closes when the native browser reports its final tab closed", async () => {
    const api = createBrowserApi();
    Object.defineProperty(window, "api", { configurable: true, value: { browser: api } });
    render(createElement(BrowserPanel));
    await screen.findByRole("tab", { name: "New tab" });

    act(() => api.onStateChanged.mock.calls[0][0]({ activeTabId: "", tabs: [] }));

    expect(mocks.closePanel).toHaveBeenCalledOnce();
    expect(api.closeTab).not.toHaveBeenCalled();
  });

  it("does not close when switching to a conversation with no browser tabs", async () => {
    const api = createBrowserApi();
    Object.defineProperty(window, "api", { configurable: true, value: { browser: api } });
    const { rerender } = render(createElement(BrowserPanel));
    await screen.findByRole("tab", { name: "New tab" });

    mocks.ownerKey = "another-conversation";
    api.getState.mockResolvedValue({ success: true, data: { ownerKey: mocks.ownerKey, activeTabId: "", tabs: [] } } as never);
    api.getState.mockClear();
    rerender(createElement(BrowserPanel));
    await waitFor(() => expect(api.getState).toHaveBeenCalledOnce());

    expect(mocks.closePanel).not.toHaveBeenCalled();
  });

  it("places expand beside close and fills the workspace on expansion", async () => {
    const api = createBrowserApi();
    Object.defineProperty(window, "api", {
      configurable: true,
      value: { browser: api },
    });

    const { unmount } = render(createElement(BrowserPanel));
    await screen.findByRole("tab", { name: "New tab" });
    const expand = screen.getByRole("button", { name: "Expand browser" });
    const close = screen.getByRole("button", { name: "Close browser" });
    expect(expand.compareDocumentPosition(close) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(expand);
    expect(mocks.toggleExpanded).toHaveBeenCalledOnce();

    unmount();
    mocks.expanded = true;
    const { rerender } = render(createElement(BrowserPanel));
    await screen.findByRole("tab", { name: "New tab" });
    expect(screen.getByRole("complementary", { name: "Embedded browser" }).getAttribute("style"))
      .toContain("calc(100% - var(--content-left)");
    expect(screen.getByRole("button", { name: "Restore browser panel" })).toBeTruthy();
    expect(screen.getByLabelText("Browser chat")).toBeTruthy();
    expect(screen.getByLabelText("Browser chat").className).toContain("absolute inset-0");
    mocks.chatMode = "details";
    rerender(createElement(BrowserPanel));
    fireEvent.click(screen.getByRole("button", { name: "Collapse chat to input" }));
    expect(mocks.setChatMode).toHaveBeenCalledWith("input");
    mocks.chatMode = "input";
    rerender(createElement(BrowserPanel));
    expect(screen.getByRole("button", { name: "Interact with browser page" })).toBeTruthy();
    await waitFor(() => expect(api.setVisible).toHaveBeenCalledWith(false), { timeout: 2000 });
    fireEvent.click(screen.getByRole("button", { name: "Interact with browser page" }));
    expect(mocks.setChatVisible).toHaveBeenCalledWith(false);
    api.setVisible.mockClear();
    mocks.chatVisible = false;
    rerender(createElement(BrowserPanel));
    expect(screen.queryByLabelText("Browser chat")).toBeNull();
    await waitFor(() => expect(api.setVisible).toHaveBeenCalledWith(true));
    expect(screen.queryByLabelText("Resize browser panel")).toBeNull();
  });

  it("keeps the floating chat open while navigating and changing browser tabs", async () => {
    mocks.expanded = true;
    const secondTab = { ...blankTab, tabId: "second", title: "Second tab" };
    const api = createBrowserApi();
    api.getState.mockResolvedValue({
      success: true,
      data: { activeTabId: blankTab.tabId, tabs: [blankTab, secondTab] },
    });
    Object.defineProperty(window, "api", {
      configurable: true,
      value: { browser: api },
    });

    render(createElement(BrowserPanel));
    fireEvent.click(await screen.findByRole("tab", { name: "Second tab" }));
    const address = screen.getByRole("combobox", { name: "Search or enter address" });
    fireEvent.change(address, { target: { value: "https://mains.dev" } });
    fireEvent.keyDown(address, { key: "Enter" });
    fireEvent.click(screen.getByRole("button", { name: "New browser tab" }));

    expect(api.activateTab).toHaveBeenCalledWith("second");
    expect(api.navigate).toHaveBeenCalledWith("https://mains.dev");
    expect(api.createTab).toHaveBeenCalled();
    expect(mocks.setChatVisible).not.toHaveBeenCalled();
  });

  it("keeps the chat heading and its options beside the browser tabs while floating chat stays mounted", async () => {
    mocks.expanded = true;
    const api = createBrowserApi();
    Object.defineProperty(window, "api", {
      configurable: true,
      value: { browser: api, app: { onFullscreenChange: () => () => {} } },
    });
    const content = (title: string, enabled = true) => createElement(
      MainHeaderProvider,
      null,
      createElement(ConversationBrowser, { title, enabled }),
    );
    const view = render(content("First chat"));
    const tabs = await screen.findByRole("tablist", { name: "Browser tabs" });
    const chatStage = screen.getByLabelText("Browser chat");
    for (const title of ["First chat", "Second chat"]) {
      view.rerender(content(title));
      const chatTitle = screen.getByRole("button", { name: title });
      const actions = screen.getByRole("button", { name: "Chat options" });
      const panel = screen.getByRole("complementary", { name: "Embedded browser" });
      expect(chatTitle.closest("main")).toBeTruthy();
      expect(chatTitle.hasAttribute("aria-current")).toBe(false);
      expect(actions.parentElement).toBe(chatTitle.parentElement);
      expect(screen.getByRole("tab", { name: "New tab" }).getAttribute("aria-selected")).toBe("true");
      expect(tabs.closest("main")).toBe(chatTitle.closest("main"));
      expect(panel.contains(chatTitle)).toBe(false);
      expect(panel.contains(tabs)).toBe(false);
      expect(panel.style.top).toBe("var(--shell-content-top)");
      expect(chatTitle.compareDocumentPosition(tabs) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(actions.compareDocumentPosition(tabs) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      // The main header already reserves the layout controls. A second inset
      // would slide Restore left of where Expand sat in the docked strip.
      const restore = screen.getByRole("button", { name: "Restore browser panel" });
      expect(restore.closest("[data-shell-header]")?.className.split(" ")).not.toContain("pr-2");
      expect(screen.getByLabelText("Browser chat")).toBe(chatStage);
    }
    fireEvent.click(screen.getByRole("button", { name: "Chat options" }));
    expect(mocks.toggleExpanded).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Second chat" }));
    expect(mocks.toggleExpanded).toHaveBeenCalledTimes(1);

    // Code keeps its existing browser-only toolbar, including floating chat.
    view.rerender(content("Second chat", false));
    expect(screen.queryByRole("button", { name: "Second chat" })).toBeNull();
    expect(screen.getByRole("tablist", { name: "Browser tabs" }).closest("[data-browser-panel]")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Chat options" })).toBeNull();
    expect(screen.getByLabelText("Browser chat")).toBe(chatStage);

    // Docked panels leave the conversation heading in the main header.
    mocks.expanded = false;
    view.rerender(content("Second chat"));
    const restoredChatTitle = screen.getByRole("button", { name: "Second chat" });
    expect(restoredChatTitle.closest("main")).toBeTruthy();
    expect(restoredChatTitle.getAttribute("aria-current")).toBe("true");
    expect(screen.getByRole("tablist", { name: "Browser tabs" }).closest("[data-browser-panel]")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Chat options" }).closest("main")).toBeTruthy();
    expect(mocks.setChatVisible).not.toHaveBeenCalled();
  });

  it("keeps the browser surface corners as tabs move between the Work/Chat header and the panel", async () => {
    // Exercise the real corner rules with the tabs portaled away from the panel.
    const stylesheet = parse(readFileSync("src/renderer/index.css", "utf8"));
    const styles = document.createElement("style");
    styles.textContent = "[data-browser-content] { border-top-left-radius: 16px; }";
    stylesheet.walkRules((rule) => {
      if (rule.selector.includes("[data-browser-content]")) styles.textContent += rule.toString();
    });
    document.head.append(styles);

    try {
      const api = createBrowserApi();
      const secondTab = { ...blankTab, tabId: "second", title: "Second tab" };
      const tabs = [blankTab, secondTab];
      const state = { activeTabId: blankTab.tabId, tabs };
      api.attach.mockResolvedValue({ success: true, data: state });
      api.getState.mockResolvedValue({ success: true, data: state });
      Object.defineProperty(window, "api", {
        configurable: true,
        value: { browser: api, app: { onFullscreenChange: () => () => {} } },
      });
      const content = (title: string | null = null, enabled = true) => createElement(
        MainHeaderProvider,
        null,
        createElement("div", { className: "app-root" }, createElement(ConversationBrowser, { title, enabled })),
      );
      const view = render(content());
      await screen.findByRole("tab", { name: "New tab" });
      mocks.expanded = true;
      view.rerender(content());
      const firstTab = await screen.findByRole("tab", { name: "New tab" });
      const panel = screen.getByRole("complementary", { name: "Embedded browser" });
      const surface = panel.querySelector("[data-browser-content]")!;
      expect(panel.contains(firstTab)).toBe(false);
      expect(getComputedStyle(surface).borderTopLeftRadius).toBe("16px");
      fireEvent.mouseEnter(firstTab);
      expect(getComputedStyle(surface).borderTopLeftRadius).toBe("16px");

      const onStateChanged = api.onStateChanged.mock.calls[0][0];
      act(() => onStateChanged({ activeTabId: secondTab.tabId, tabs }));
      expect(getComputedStyle(surface).borderTopLeftRadius).toBe("16px");
      act(() => onStateChanged(state));
      expect(getComputedStyle(surface).borderTopLeftRadius).toBe("16px");

      mocks.sidebarCollapsed = true;
      view.rerender(content());
      expect(getComputedStyle(surface).borderTopLeftRadius).toBe("16px");
      mocks.sidebarCollapsed = false;
      view.rerender(content("Existing chat"));
      expect(getComputedStyle(surface).borderTopLeftRadius).toBe("16px");

      view.rerender(content(null, false));
      expect(panel.contains(screen.getByRole("tab", { name: "New tab" }))).toBe(true);
      expect(getComputedStyle(surface).borderTopLeftRadius).toBe("16px");
      mocks.expanded = false;
      view.rerender(content());
      expect(getComputedStyle(surface).borderTopLeftRadius).toBe("16px");
    } finally {
      styles.remove();
    }
  });

  it("compacts the floating chat when the browser toolbar is used", async () => {
    mocks.expanded = true;
    mocks.chatMode = "details";
    const api = createBrowserApi();
    Object.defineProperty(window, "api", {
      configurable: true,
      value: { browser: api },
    });

    render(createElement(BrowserPanel));
    const newTab = await screen.findByRole("button", { name: "New browser tab" });
    fireEvent.pointerDown(newTab);
    expect(mocks.setChatMode).toHaveBeenCalledWith("input");
  });

  it("opens on a blank tab, keeps global sections available, and disables page actions", async () => {
    const api = createBrowserApi();
    Object.defineProperty(window, "api", {
      configurable: true,
      value: { browser: api },
    });

    render(createElement(BrowserPanel));
    await screen.findByRole("tab", { name: "New tab" });

    fireEvent.click(screen.getByRole("button", { name: "Open browser menu" }));

    const menu = await screen.findByRole("menu", { name: "Browser menu" });
    expect(menu).toBeTruthy();
    expect(api.captureScreenshot).not.toHaveBeenCalled();
    expect(api.setVisible).toHaveBeenCalledWith(false);

    for (const name of [
      "Find in page",
      "Print…",
      "Show device toolbar",
      "Take a screenshot",
      "Capture full page",
    ]) {
      expect(
        (
          screen
            .getByText(name, { exact: true })
            .closest("button") as HTMLButtonElement
        ).disabled,
      ).toBe(true);
    }

    for (const name of ["Zoom out", "Zoom in", "Reset zoom"]) {
      expect(
        (screen.getByRole("menuitem", { name }) as HTMLButtonElement).disabled,
      ).toBe(true);
    }

    for (const name of ["Downloads", "History", "Clear browsing data"]) {
      expect(
        (screen.getByRole("menuitem", { name }) as HTMLButtonElement).disabled,
      ).toBe(false);
    }

    fireEvent.click(screen.getByRole("menuitem", { name: "History" }));
    await waitFor(() => {
      expect(screen.getByText("No history yet")).toBeTruthy();
    });
  });

  it("lets a history suggestion receive a click on a blank tab", async () => {
    const user = userEvent.setup();
    const api = createBrowserApi();
    api.getHistory.mockResolvedValue({
      success: true,
      data: [
        {
          id: "mains",
          url: "https://mains.dev/",
          title: "Mains",
          faviconUrl: null,
          visitedAt: "2026-09-23T15:00:00.000Z",
          visitCount: 1,
        },
      ],
    });
    Object.defineProperty(window, "api", {
      configurable: true,
      value: { browser: api },
    });

    render(createElement(BrowserPanel));
    const input = await screen.findByRole("combobox", {
      name: "Search or enter address",
    });
    await screen.findByRole("tab", { name: "New tab" });
    await waitFor(() => expect(api.getHistory).toHaveBeenCalled());

    await user.click(input);
    const suggestion = await screen.findByRole("option", { name: /Mains/ });
    await waitFor(() => {
      expect(api.setVisible).toHaveBeenCalledWith(false);
    });
    expect(api.captureScreenshot).not.toHaveBeenCalled();

    await user.click(suggestion.querySelector("button") as HTMLButtonElement);
    expect(api.navigate).toHaveBeenCalledWith("https://mains.dev/");
  });

  it("groups recent pages by site, opens its home page, and updates when history changes", async () => {
    const user = userEvent.setup();
    const api = createBrowserApi();
    const recent = {
      id: "mains-recent",
      url: "https://mains.dev/projects?view=recent#work",
      title: "Projects",
      faviconUrl: null,
      visitedAt: "2026-09-30T15:00:00.000Z",
      visitCount: 1,
    };
    api.getHistory.mockResolvedValue({
      success: true,
      data: [
        recent,
        { ...recent, id: "mains-older", url: "https://mains.dev/notes", title: "Notes" },
        { ...recent, id: "mains-www", url: "https://www.mains.dev/bookmarks" },
        { ...recent, id: "other-site", url: "https://example.com/article", title: "Article" },
      ],
    });
    Object.defineProperty(window, "api", {
      configurable: true,
      value: { browser: api },
    });

    render(createElement(BrowserPanel));
    const section = await screen.findByRole("region", { name: "Recent sites" });
    expect(Array.from(section.querySelectorAll("button"), (button) => button.textContent)).toEqual(["mains.dev", "example.com"]);
    expect(screen.queryByText("A fresh tab, ready when you are.")).toBeNull();

    await user.click(screen.getByRole("button", { name: "mains.dev" }));
    expect(api.navigate).toHaveBeenCalledWith("https://mains.dev/");
    expect(api.createTab).not.toHaveBeenCalled();

    const historyChanged = api.onHistoryChanged.mock.calls[0][0];
    act(() => historyChanged([]));
    await screen.findByText("A fresh tab, ready when you are.");
    expect(screen.queryByRole("region", { name: "Recent sites" })).toBeNull();
  });

  it("hides a loaded page after a failed preview so a suggestion can be clicked", async () => {
    const user = userEvent.setup();
    const api = createBrowserApi();
    const loadedTab = {
      ...blankTab,
      url: "https://mains.dev/",
      title: "Mains",
    };
    api.getState.mockResolvedValue({
      success: true,
      data: { activeTabId: loadedTab.tabId, tabs: [loadedTab] },
    });
    api.attach.mockResolvedValue({
      success: true,
      data: { activeTabId: loadedTab.tabId, tabs: [loadedTab] },
    });
    api.getHistory.mockResolvedValue({
      success: true,
      data: [
        {
          id: "okan",
          url: "https://okanbilal.com/",
          title: "Okan Bilal",
          faviconUrl: null,
          visitedAt: "2026-09-23T15:00:00.000Z",
          visitCount: 1,
        },
      ],
    });
    Object.defineProperty(window, "api", {
      configurable: true,
      value: { browser: api },
    });

    render(createElement(BrowserPanel));
    const input = await screen.findByRole("combobox", {
      name: "Search or enter address",
    });
    await waitFor(() => expect(api.getHistory).toHaveBeenCalled());

    await user.click(input);
    await user.clear(input);
    await user.type(input, "okan");
    const suggestion = await screen.findByRole("option", {
      name: /Okan Bilal/,
    });
    await waitFor(() => {
      expect(api.captureScreenshot).toHaveBeenCalledWith("viewport");
      expect(api.setVisible).toHaveBeenCalledWith(false);
    });

    await user.click(suggestion.querySelector("button") as HTMLButtonElement);
    expect(api.navigate).toHaveBeenCalledWith("https://okanbilal.com/");
  });

  it.each(["mouse", "keyboard"])("clears the address with the %s, keeps input focus and refreshes suggestions without navigating", async (interaction) => {
    const user = userEvent.setup();
    const api = createBrowserApi();
    const loadedTab = { ...blankTab, url: "https://mains.dev/", title: "Mains" };
    const state = { success: true, data: { activeTabId: loadedTab.tabId, tabs: [loadedTab] } };
    api.getState.mockResolvedValue(state);
    api.attach.mockResolvedValue(state);
    api.getHistory.mockResolvedValue({
      success: true,
      data: [
        { id: "mains", url: "https://mains.dev/", title: "Mains", faviconUrl: null, visitedAt: "2026-10-02T01:00:00.000Z", visitCount: 1 },
        { id: "docs", url: "https://docs.mains.dev/", title: "Docs", faviconUrl: null, visitedAt: "2026-10-02T00:00:00.000Z", visitCount: 1 },
      ],
    });
    Object.defineProperty(window, "api", { configurable: true, value: { browser: api } });
    render(createElement(BrowserPanel));
    await screen.findByRole("tab", { name: "Mains" });
    const input = screen.getByRole("combobox", { name: "Search or enter address" }) as HTMLInputElement;
    await user.click(input);
    await user.clear(input);
    await user.type(input, "docs");
    await screen.findByRole("option", { name: /Docs/ });
    expect(screen.queryByRole("option", { name: /^Mains/ })).toBeNull();
    const clear = screen.getByRole("button", { name: "Clear address" });
    if (interaction === "keyboard") {
      await user.tab();
      expect(document.activeElement).toBe(clear);
      await user.keyboard("{Enter}");
    } else {
      await user.click(clear);
    }
    expect(input.value).toBe("");
    expect(document.activeElement).toBe(input);
    expect(screen.queryByRole("button", { name: "Clear address" })).toBeNull();
    await screen.findByRole("option", { name: /^Mains/ });
    expect(api.navigate).not.toHaveBeenCalled();
    await user.type(input, "new search");
    await user.keyboard("{Enter}");
    expect(api.navigate).toHaveBeenCalledWith("new search");
  });

  it("shows suggestions only after the native page has been hidden", async () => {
    const user = userEvent.setup();
    const api = createBrowserApi();
    const loadedTab = {
      ...blankTab,
      url: "https://mains.dev/",
      title: "Mains",
    };
    api.getState.mockResolvedValue({
      success: true,
      data: { activeTabId: loadedTab.tabId, tabs: [loadedTab] },
    });
    let resolveCapture!: (value: { success: false; error: string }) => void;
    api.captureScreenshot.mockReturnValue(
      new Promise((resolve) => {
        resolveCapture = resolve;
      }),
    );
    Object.defineProperty(window, "api", {
      configurable: true,
      value: { browser: api },
    });

    render(createElement(BrowserPanel));
    await screen.findByRole("tab", { name: "Mains" });
    await user.click(
      screen.getByRole("combobox", { name: "Search or enter address" }),
    );
    await waitFor(() => expect(api.captureScreenshot).toHaveBeenCalled());
    expect(screen.queryByRole("listbox", { name: "Address suggestions" })).toBeNull();
    expect(api.setVisible).not.toHaveBeenCalledWith(false);

    resolveCapture({ success: false, error: "Failed to capture page" });
    await screen.findByRole("listbox", { name: "Address suggestions" });
    expect(api.setVisible).toHaveBeenCalledWith(false);
  });
});
