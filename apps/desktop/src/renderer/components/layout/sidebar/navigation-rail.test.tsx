// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { configureStore } from "@reduxjs/toolkit";
import { Provider } from "react-redux";
import { Link, MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { McpAppEntrypoint } from "@mains/contracts/mcp-apps";

const mocks = vi.hoisted(() => ({ openGlobal: vi.fn(), closePanel: vi.fn(), homeClick: vi.fn(), settingsClick: vi.fn(),
  supportsPlaybooks: true, playbooks: vi.fn(), showMcpApps: undefined as boolean | undefined,
  entries: [] as McpAppEntrypoint[], providerId: "codex", panelOpen: false, expanded: false }));
const app: McpAppEntrypoint = {
  id: "magicpath/account-1", name: "MagicPath", server: "codex_apps", tool: "magicpath.open_canvas",
  resourceUri: "ui://magicpath/canvas", entrypoints: ["global"], preferredModelDisplayMode: "fullscreen",
};
vi.mock("@/hooks/use-app-theme", () => ({
  useResolvedAppTheme: () => ({ light: { translucent: false }, dark: { translucent: false } }),
}));
vi.mock("@/features/workspace/components/realtime-voice-dock", () => ({ RealtimeVoiceDock: () => <span data-testid="voice-dock" /> }));
vi.mock("@/providers/keyboard-shortcuts-provider", () => ({ useKeyboardShortcutBinding: () => null }));
vi.mock("@/lib/redux/api/accountApi", () => ({
  useGetAccountQuery: () => ({ currentData: { displayName: "Okan Bilal", avatarUrl: "https://avatars.githubusercontent.com/u/1" } }),
}));
vi.mock("@/lib/redux/api/playbooksApi", () => ({
  usePlaybookSupportQuery: () => ({ currentData: mocks.supportsPlaybooks }),
  useGetPlaybooksQuery: mocks.playbooks,
}));
vi.mock("@/hooks/use-mcp-app-extensions", () => ({
  useMcpAppExtensions: () => ({ available: true, entries: mocks.entries, isLoading: false }),
}));
vi.mock("@/hooks/use-space-provider-variant", () => ({ useSpaceProviderVariant: () => ({ providerId: mocks.providerId }) }));
vi.mock("@/hooks/use-mcp-app-panel", () => ({
  useMcpAppPanel: () => ({ openGlobal: mocks.openGlobal, close: mocks.closePanel, opening: app.id,
    isOpen: mocks.panelOpen, expanded: mocks.expanded, document: { app } }),
}));
vi.mock("./mcp-app-icon", () => ({ McpAppIcon: () => <span data-testid="app-logo" /> }));
import { NavigationRail } from "./navigation-rail";
import { captureNavigationRailControls } from "./use-navigation-rail-glass";
import { SidebarProfileMenu } from "./sidebar-profile-menu";
import McpAppPage from "@/routes/McpApp";
import { mcpAppPinKey } from "@/lib/mcp-app-extensions";
import appSettingsReducer, { setMcpAppPinned, setNavRailAutoHide } from "@/lib/redux/slices/appSettingsSlice";
import { NAV_RAIL_HIDE_DELAY_MS, NAV_RAIL_REVEAL_DELAY_MS } from "@/lib/layout";

function railStore() { return configureStore({ reducer: { appSettings: appSettingsReducer } }); }
function tree(state: ReturnType<typeof railStore>, pluginsDisabledReason?: string) {
  return <Provider store={state}><MemoryRouter initialEntries={["/code/ws-1"]}>
    <NavigationRail showTasks showMcpApps={mocks.showMcpApps} pluginsDisabledReason={pluginsDisabledReason}
      onHomeClick={mocks.homeClick} />
    <SidebarProfileMenu settingsActive={false} onSettingsClick={mocks.settingsClick} />
    <Routes>
      <Route path="/code/:workspaceId" element={<div>Conversation</div>} />
      <Route path="/assistants" element={<div>Mates page</div>} />
      <Route path="/playbooks" element={<Link to="/playbooks/weekly">Weekly report</Link>} />
      <Route path="/playbooks/:playbookId" element={<div>Playbook editor</div>} />
      <Route path="/apps/:appId" element={<McpAppPage />} />
      <Route path="/plugins" element={<div>Plugins page</div>} />
      <Route path="/atlas" element={<div>Atlas page</div>} />
      <Route path="/pulse" element={<div>Pulse page</div>} />
      <Route path="/tasks" element={<div>Tasks page</div>} />
    </Routes>
  </MemoryRouter></Provider>;
}
function renderRail() {
  const state = railStore();
  return { ...render(tree(state)), state };
}

beforeEach(() => {
  vi.clearAllMocks(); mocks.entries = [app]; mocks.providerId = "codex";
  mocks.panelOpen = false; mocks.expanded = false;
  mocks.showMcpApps = undefined;
  mocks.supportsPlaybooks = true;
  mocks.playbooks.mockReturnValue({ reviewCount: 0 });
  mocks.openGlobal.mockReturnValue(new Promise<void>(() => {}));
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => window.setTimeout(() => callback(0), 0));
  vi.stubGlobal("cancelAnimationFrame", (id: number) => window.clearTimeout(id));
});

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("rail app navigation", () => {
  it("keeps provider selection out of the navigation rail", () => {
    renderRail();
    expect(screen.queryByRole("button", { name: "Codex" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Claude" })).toBeNull();
  });

  it("opens the profile menu just above the avatar, aligned to its left edge", () => {
    renderRail();
    const profile = screen.getByRole("button", { name: "Profile for Okan Bilal" });
    const avatar = profile.firstElementChild!;
    const bounds = new DOMRect(13, 610, 24, 24);
    const avatarBounds = vi.spyOn(avatar, "getBoundingClientRect").mockReturnValue(bounds);
    const width = vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(248);
    const height = vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) {
      return this.hasAttribute("data-dropdown-content") ? 300 : 0;
    });

    try {
      fireEvent.click(profile);
      const menu = screen.getByRole("menu", { name: "Profile" });
      expect(menu.style.minWidth).toBe("248px");
      expect(Number.parseFloat(menu.style.left)).toBe(bounds.left);
      expect(Number.parseFloat(menu.style.top) + Number.parseFloat(menu.style.height)).toBe(bounds.top - 4);
      expect(menu.style.transformOrigin).toBe("bottom left");
    } finally {
      height.mockRestore();
      width.mockRestore();
      avatarBounds.mockRestore();
    }
  });

  it("opens profile settings sections and Help links directly from the same menu", () => {
    const openExternal = vi.fn();
    vi.stubGlobal("api", { shell: { openExternal } });
    renderRail();
    const trigger = screen.getByRole("button", { name: "Profile for Okan Bilal" });
    for (const [label, section] of [["Settings", "general"], ["Appearance", "appearance"], ["Connect", "backends"]]) {
      fireEvent.click(trigger);
      fireEvent.click(within(screen.getByRole("menu", { name: "Profile" })).getByRole("menuitem", { name: label }));
      expect(mocks.settingsClick).toHaveBeenLastCalledWith(section);
      expect(screen.queryByRole("menu", { name: "Profile" })).toBeNull();
    }

    fireEvent.click(trigger);
    expect(screen.queryByRole("menuitem", { name: "Profile" })).toBeNull();
    const help = within(screen.getByRole("group", { name: "Help" }));
    expect(help.getByRole("menuitem", { name: "Changelog" })).toBeTruthy();
    expect(help.getByRole("menuitem", { name: "Report a Bug" })).toBeTruthy();
    fireEvent.click(help.getByRole("menuitem", { name: "Docs" }));
    expect(openExternal).toHaveBeenCalledWith("https://docs.mains.dev");
    expect(screen.queryByRole("menu", { name: "Profile" })).toBeNull();
  });

  it("opens Plugins from Cursor and disables the entry when no plugin providers remain", () => {
    mocks.providerId = "cursor";
    const { state, rerender } = renderRail();
    const plugins = screen.getByRole<HTMLButtonElement>("button", { name: "Plugins" });
    expect(plugins.disabled).toBe(false);
    fireEvent.click(plugins);
    expect(screen.getByText("Plugins page")).toBeTruthy();
    expect(plugins.getAttribute("aria-current")).toBe("page");

    rerender(tree(state, "Enable Claude or Codex in Settings to use plugins."));
    expect(plugins.disabled).toBe(true);
    expect(plugins.hasAttribute("aria-current")).toBe(false);
    mocks.closePanel.mockClear();
    fireEvent.click(plugins);
    expect(mocks.closePanel).not.toHaveBeenCalled();
  });

  it("opens the Playbooks library and keeps its own rail button active in the editor", () => {
    mocks.playbooks.mockReturnValue({ reviewCount: 2 });
    renderRail();
    const mates = screen.getByRole("button", { name: "Mates" });
    const playbooks = screen.getByRole("button", { name: "Playbooks" });
    expect(playbooks.getAttribute("aria-description")).toBe("2 awaiting review");
    expect(within(playbooks).getByText("2")).toBeTruthy();
    fireEvent.click(mates);
    expect(mates.getAttribute("aria-current")).toBe("page");
    fireEvent.click(playbooks);
    expect(mates.hasAttribute("aria-current")).toBe(false);
    expect(playbooks.getAttribute("aria-current")).toBe("page");
    fireEvent.click(screen.getByRole("link", { name: "Weekly report" }));
    expect(screen.getByText("Playbook editor")).toBeTruthy();
    expect(playbooks.getAttribute("aria-current")).toBe("page");
    expect(playbooks.querySelector("svg")?.getAttribute("fill")).toBe("currentColor");
    fireEvent.click(playbooks);
    expect(screen.getByRole("link", { name: "Weekly report" })).toBeTruthy();
  });

  it("hides Playbooks and skips its directory on older backends", () => {
    mocks.supportsPlaybooks = false;
    renderRail();
    expect(screen.queryByRole("button", { name: "Playbooks" })).toBeNull();
    expect(mocks.playbooks).toHaveBeenCalledWith(undefined, expect.objectContaining({ skip: true }));
  });

  it("fills the Mates icon while Mates is the current page", () => {
    renderRail();
    const assistants = screen.getByRole("button", { name: "Mates" });
    const outline = () => assistants.querySelector('svg path:first-of-type[stroke="currentColor"]');
    const fill = () => assistants.querySelector('svg path[fill-rule="evenodd"]');

    expect(outline()).toBeTruthy();
    expect(fill()).toBeNull();
    fireEvent.click(assistants);
    expect(screen.getByText("Mates page")).toBeTruthy();
    expect(assistants.getAttribute("aria-current")).toBe("page");
    expect(fill()).toBeTruthy();
    expect(outline()).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Plugins" }));
    expect(assistants.getAttribute("aria-current")).toBeNull();
    expect(outline()).toBeTruthy();
  });

  it.each(["copilot_cli", "cursor", "opencode"])("opens the Atlas library for %s", (providerId) => {
    mocks.providerId = providerId;
    renderRail();
    const button = screen.getByRole("button", { name: "Atlas" }) as HTMLButtonElement;
    expect(button.disabled).toBe(false);
    fireEvent.click(button);
    expect(screen.getByText("Atlas page")).toBeTruthy();
  });

  it.each(["claude_code", "codex"])("opens Atlas for %s", (providerId) => {
    mocks.providerId = providerId;
    renderRail();
    const button = screen.getByRole("button", { name: "Atlas" }) as HTMLButtonElement;
    expect(button.disabled).toBe(false);
    fireEvent.click(button);
    expect(screen.getByText("Atlas page")).toBeTruthy();
  });

  it.each([false, true])("closes the app before the Home action on the same conversation route (expanded: %s)", (expanded) => {
    mocks.panelOpen = true; mocks.expanded = expanded;
    renderRail();
    fireEvent.click(screen.getByRole("button", { name: "Home" }));
    expect(mocks.closePanel).toHaveBeenCalledOnce();
    expect(mocks.homeClick).toHaveBeenCalledOnce();
    expect(mocks.closePanel.mock.invocationCallOrder[0]).toBeLessThan(mocks.homeClick.mock.invocationCallOrder[0]);
    expect(screen.getByText("Conversation")).toBeTruthy();
  });

  it.each([false, true])("hides the MCP app shortcuts and menu by default while preserving pins (auto-hide: %s)", (autoHide) => {
    const state = railStore();
    const pinKey = mcpAppPinKey(app);
    state.dispatch(setNavRailAutoHide(autoHide));
    state.dispatch(setMcpAppPinned({ providerId: "codex", pinKey, pinned: true, availablePinKeys: [pinKey] }));
    render(tree(state));

    const rail = within(screen.getByRole("navigation", { name: "Pages" }));
    expect(rail.getByRole("button", { name: "Bridge" })).toBeTruthy();
    expect(rail.queryByRole("button", { name: app.name })).toBeNull();
    expect(rail.queryByRole("button", { name: "App options" })).toBeNull();
    expect(state.getState().appSettings.pinnedMcpAppKeysByProvider.codex).toEqual([pinKey]);
  });
});

describe("optional MCP app shortcuts", () => {
  beforeEach(() => { mocks.showMcpApps = true; });

  it("also cancels an app opening before returning Home from its loading page", () => {
    renderRail();
    fireEvent.click(screen.getByRole("button", { name: "App options" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "MagicPath" }));
    expect(screen.getByRole("status").textContent).toBe("Opening MagicPath…");
    fireEvent.click(screen.getByRole("button", { name: "Home" }));
    expect(mocks.closePanel).toHaveBeenCalledOnce();
    expect(mocks.homeClick).toHaveBeenCalledOnce();
  });

  it.each([false, true])("restores Home after closing an MCP app (expanded: %s)", (expanded) => {
    const h = renderRail();
    act(() => h.state.dispatch(setMcpAppPinned({ providerId: "codex", pinKey: mcpAppPinKey(app), pinned: true,
      availablePinKeys: [mcpAppPinKey(app)] })));
    expect(screen.getByRole("button", { name: "Home" }).getAttribute("aria-current")).toBe("page");
    mocks.panelOpen = true; mocks.expanded = expanded;
    h.rerender(tree(h.state));
    expect(screen.getByRole("button", { name: "Home" }).getAttribute("aria-current")).toBeNull();
    expect(screen.getByRole("button", { name: "MagicPath" }).getAttribute("aria-current")).toBe("page");
    mocks.panelOpen = false;
    h.rerender(tree(h.state));
    expect(screen.getByRole("button", { name: "Home" }).getAttribute("aria-current")).toBe("page");
    expect(screen.getByRole("button", { name: "MagicPath" }).getAttribute("aria-current")).toBeNull();
  });

  it("starts with only an options button and lists all apps inside its menu", () => {
    mocks.entries = Array.from({ length: 8 }, (_, i) => ({ ...app, id: `app-${i}`, pluginId: `plugin-${i}`, name: `App ${i + 1}` }));
    const h = renderRail();
    expect(screen.queryByRole("button", { name: /^App \d+$/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "App options" }));
    expect(screen.getAllByRole("menuitem")).toHaveLength(8);
    expect(screen.getAllByRole("menuitemcheckbox")).toHaveLength(8);
    expect(h.state.getState().appSettings.pinnedMcpAppKeysByProvider).toEqual({});
  });

  it("hides the options button when there are no MCP apps, including while its menu was open", () => {
    const h = renderRail();
    fireEvent.click(screen.getByRole("button", { name: "App options" }));
    mocks.entries = [];
    h.rerender(tree(h.state));
    expect(screen.queryByRole("button", { name: "App options" })).toBeNull();
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("opens the loading page immediately while keeping its logo and navigation available", () => {
    renderRail();
    fireEvent.click(screen.getByRole("button", { name: "App options" }));
    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "Pin MagicPath" }));
    expect(mocks.openGlobal).not.toHaveBeenCalled();
    expect(screen.getByRole("menu")).toBeTruthy();
    const appButton = screen.getByRole("button", { name: "MagicPath" }) as HTMLButtonElement;
    fireEvent.click(screen.getByRole("menuitem", { name: "MagicPath" }));
    expect(screen.queryByRole("menu")).toBeNull();
    expect(screen.queryByText("Conversation")).toBeNull();
    expect(screen.getByRole("heading", { name: "MagicPath" })).toBeTruthy();
    expect(screen.getByRole("status").textContent).toBe("Opening MagicPath…");
    expect(mocks.openGlobal).toHaveBeenCalledWith(app);
    expect(appButton.getAttribute("aria-current")).toBe("page");
    expect(appButton.disabled).toBe(false);
    expect(appButton.querySelector('[data-testid="app-logo"]')).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Plugins" }));
    expect(screen.getByText("Plugins page")).toBeTruthy();
  });

  it("limits the rail to five pins and leaves unpinned apps in the menu without filling the gap", () => {
    mocks.entries = Array.from({ length: 7 }, (_, i) => ({ ...app, id: `app-${i}`, pluginId: `plugin-${i}`, name: `App ${i + 1}` }));
    const h = renderRail();
    fireEvent.click(screen.getByRole("button", { name: "App options" }));
    for (let i = 1; i <= 5; i++) fireEvent.click(screen.getByRole("menuitemcheckbox", { name: `Pin App ${i}` }));
    const sixthPin = screen.getByRole("menuitemcheckbox", { name: "Pin App 6" }) as HTMLButtonElement;
    expect(sixthPin.disabled).toBe(true);
    fireEvent.click(sixthPin);
    expect(h.state.getState().appSettings.pinnedMcpAppKeysByProvider.codex).toHaveLength(5);
    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "Unpin App 2" }));
    expect(screen.queryByRole("button", { name: "App 2" })).toBeNull();
    expect(screen.getByRole("menuitem", { name: "App 2" })).toBeTruthy();
    expect(h.state.getState().appSettings.pinnedMcpAppKeysByProvider.codex).toHaveLength(4);
    fireEvent.click(sixthPin);
    const rail = screen.getByRole("navigation", { name: "Pages" });
    expect(within(rail).getAllByRole("button", { name: /^App \d+$/ }).map((button) => button.getAttribute("aria-label")))
      .toEqual(["App 1", "App 3", "App 4", "App 5", "App 6"]);
    expect(screen.getByRole("menu")).toBeTruthy();
    expect(mocks.openGlobal).not.toHaveBeenCalled();
  });

  it("keeps pin preferences when providers change and never pins newly discovered apps automatically", () => {
    const h = renderRail();
    act(() => h.state.dispatch(setMcpAppPinned({ providerId: "codex", pinKey: mcpAppPinKey(app), pinned: true, availablePinKeys: [mcpAppPinKey(app)] })));
    mocks.entries = [app, { ...app, id: "new-app", pluginId: "another-plugin", name: "New app" }];
    h.rerender(tree(h.state));
    expect(screen.getByRole("button", { name: "MagicPath" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "New app" })).toBeNull();
    mocks.providerId = "claude_code";
    h.rerender(tree(h.state));
    expect(screen.queryByRole("button", { name: "MagicPath" })).toBeNull();
    mocks.providerId = "codex";
    h.rerender(tree(h.state));
    expect(screen.getByRole("button", { name: "MagicPath" })).toBeTruthy();
  });

  it("allows keyboard pinning without opening the app and Escape closes the menu", async () => {
    renderRail();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "App options" }));
    expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "MagicPath" }));
    await user.keyboard("{ArrowDown}{Enter}");
    expect(screen.getByRole("menuitemcheckbox", { name: "Unpin MagicPath" }).getAttribute("aria-checked")).toBe("true");
    expect(mocks.openGlobal).not.toHaveBeenCalled();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("retains a pin after account reconnection and opens the current connection", () => {
    mocks.entries = [{ ...app, pluginId: "magicpath@catalog", connectorId: "magicpath", linkId: "old-link" }];
    const h = renderRail();
    fireEvent.click(screen.getByRole("button", { name: "App options" }));
    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "Pin MagicPath" }));
    const keys = h.state.getState().appSettings.pinnedMcpAppKeysByProvider.codex;
    const reconnected = { ...mocks.entries[0], id: "new-connection", linkId: "new-link" };
    mocks.entries = [reconnected];
    h.rerender(tree(h.state));
    expect(h.state.getState().appSettings.pinnedMcpAppKeysByProvider.codex).toEqual(keys);
    fireEvent.click(screen.getByRole("button", { name: "MagicPath" }));
    expect(mocks.openGlobal).toHaveBeenCalledWith(reconnected);
  });

  it("reconciles saved legacy pins and shows one rail icon for multiple accounts", () => {
    const oldId = JSON.stringify([app.server, app.tool, "magicpath", "old-link"]);
    mocks.entries = [
      { ...app, id: "account-one", pluginId: "magicpath@catalog", connectorId: "magicpath", linkId: "one" },
      { ...app, id: "account-two", pluginId: "magicpath@catalog", connectorId: "magicpath", linkId: "two" },
    ];
    const h = renderRail();
    act(() => h.state.dispatch(setMcpAppPinned({ providerId: "codex", pinKey: oldId, pinned: true, availablePinKeys: [oldId] })));
    expect(h.state.getState().appSettings.pinnedMcpAppKeysByProvider.codex).toEqual([mcpAppPinKey(mocks.entries[0])]);
    expect(screen.getAllByRole("button", { name: "MagicPath" })).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "App options" }));
    const pins = screen.getAllByRole("menuitemcheckbox", { name: "Unpin MagicPath" });
    expect(pins).toHaveLength(2);
    fireEvent.click(pins[1]);
    expect(screen.queryByRole("button", { name: "MagicPath" })).toBeNull();
  });
});

describe("rail auto-hide", () => {
  const rail = () => screen.getByRole("complementary", { name: "Primary navigation" });
  const edge = () => document.querySelector("[data-nav-rail-edge]") as HTMLElement;
  const revealed = () => rail().getAttribute("data-revealed");
  function renderAutoHidden() {
    const h = renderRail();
    act(() => h.state.dispatch(setNavRailAutoHide(true)));
    return h;
  }
  function revealFromEdge() {
    fireEvent.pointerEnter(edge());
    act(() => vi.advanceTimersByTime(NAV_RAIL_REVEAL_DELAY_MS));
    fireEvent.pointerLeave(edge());
    fireEvent.pointerEnter(rail());
  }

  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

  it("captures the visible icons inside the rail's tooltip wrappers", async () => {
    renderAutoHidden();
    const nav = within(rail()).getByRole("navigation", { name: "Pages" });
    const viewport = nav.firstElementChild as HTMLElement;
    const bounds = new DOMRect(5, 100, 48, 150);
    const home = within(nav).getByRole("button", { name: "Home" });
    const mates = within(nav).getByRole("button", { name: "Mates" });
    const atlas = within(nav).getByRole("button", { name: "Atlas" });
    expect(home.parentElement?.style.display).toBe("contents");
    vi.spyOn(home, "getBoundingClientRect").mockReturnValue(new DOMRect(12, 110, 34, 34));
    vi.spyOn(mates, "getBoundingClientRect").mockReturnValue(new DOMRect(12, 153, 34, 34));
    vi.spyOn(atlas, "getBoundingClientRect").mockReturnValue(new DOMRect(12, 260, 34, 34));

    let artwork = "";
    vi.stubGlobal("Image", class {
      src = "";
      async decode() { artwork = decodeURIComponent(this.src.split(",")[1]); }
    });
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ drawImage: vi.fn() } as unknown as CanvasRenderingContext2D);
    vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue("data:image/png;base64,test");

    expect(await captureNavigationRailControls(viewport, bounds)).toBe("test");
    expect(Array.from(artwork.matchAll(/<button[^>]*aria-label="([^"]+)"/g), match => match[1])).toEqual(["Home", "Mates"]);
    expect(artwork.match(/<svg\b/g)).toHaveLength(3);
  });

  it("keeps the rail in its column, with the voice dock, while the setting is off", () => {
    renderRail();
    expect(edge()).toBeNull();
    expect(rail().getAttribute("data-auto-hide")).toBeNull();
    expect(rail().style.transform).toBe("");
    expect(within(rail()).getByRole("img", { name: "Mains" })).toBeTruthy();
    expect(screen.getByTestId("voice-dock")).toBeTruthy();
  });

  it("slides in after the pointer rests on the left edge and away after it leaves", () => {
    renderAutoHidden();
    expect(revealed()).toBe("false");
    expect(screen.queryByTestId("voice-dock")).toBeNull();
    fireEvent.pointerEnter(edge());
    act(() => vi.advanceTimersByTime(NAV_RAIL_REVEAL_DELAY_MS - 1));
    expect(revealed()).toBe("false");
    act(() => vi.advanceTimersByTime(1));
    expect(revealed()).toBe("true");
    expect(rail().style.opacity).toBe("1");
    expect(within(rail()).queryByRole("img", { name: "Mains" })).toBeNull();

    // Moving from the edge onto the rail keeps it open, however long the pointer stays.
    fireEvent.pointerLeave(edge());
    fireEvent.pointerEnter(rail());
    act(() => vi.advanceTimersByTime(5000));
    expect(revealed()).toBe("true");

    fireEvent.pointerLeave(rail());
    act(() => vi.advanceTimersByTime(NAV_RAIL_HIDE_DELAY_MS - 1));
    expect(revealed()).toBe("true");
    act(() => vi.advanceTimersByTime(1));
    expect(revealed()).toBe("false");
  });

  it("ignores a pointer that only crosses the edge", () => {
    renderAutoHidden();
    fireEvent.pointerEnter(edge());
    act(() => vi.advanceTimersByTime(NAV_RAIL_REVEAL_DELAY_MS / 2));
    fireEvent.pointerLeave(edge());
    act(() => vi.advanceTimersByTime(5000));
    expect(revealed()).toBe("false");
  });

  it("returns within the grace period without sliding away", () => {
    renderAutoHidden();
    revealFromEdge();
    fireEvent.pointerLeave(rail());
    act(() => vi.advanceTimersByTime(NAV_RAIL_HIDE_DELAY_MS - 50));
    fireEvent.pointerEnter(rail());
    act(() => vi.advanceTimersByTime(5000));
    expect(revealed()).toBe("true");
  });

  it("stays while one of its menus is open and slides away once it closes", async () => {
    mocks.showMcpApps = true;
    renderAutoHidden();
    revealFromEdge();
    fireEvent.click(screen.getByRole("button", { name: "App options" }));
    expect(screen.getByRole("menu")).toBeTruthy();
    fireEvent.pointerLeave(rail());
    act(() => vi.advanceTimersByTime(5000));
    expect(revealed()).toBe("true");

    fireEvent.click(screen.getByRole("button", { name: "App options" }));
    expect(screen.queryByRole("menu")).toBeNull();
    // MutationObserver records arrive as a microtask.
    await act(async () => {});
    act(() => vi.advanceTimersByTime(NAV_RAIL_HIDE_DELAY_MS));
    expect(revealed()).toBe("false");
  });

  it("keeps the avatar menu open while the rail hides", () => {
    renderAutoHidden();
    const profile = screen.getByRole("button", { name: "Profile for Okan Bilal" });
    expect(rail().contains(profile)).toBe(false);
    expect(profile.textContent).toBe("");
    expect(within(rail()).queryByRole("button", { name: "Settings" })).toBeNull();
    expect(profile.querySelector("img")?.getAttribute("src")).toContain("avatars.githubusercontent.com");
    revealFromEdge();
    fireEvent.click(profile);
    expect(within(screen.getByRole("menu", { name: "Profile" })).getByText("Okan Bilal")).toBeTruthy();
    fireEvent.pointerLeave(rail());
    expect(within(screen.getByRole("group", { name: "Help" })).getByRole("menuitem", { name: "Docs" })).toBeTruthy();
    expect(screen.getAllByRole("menu")).toHaveLength(1);
    act(() => vi.advanceTimersByTime(NAV_RAIL_HIDE_DELAY_MS));
    expect(revealed()).toBe("false");
    const settingsItem = screen.getByRole("menuitem", { name: "Settings" });
    expect(screen.getAllByRole("menuitem").at(-1)).toBe(settingsItem);
    fireEvent.click(settingsItem);
    expect(mocks.settingsClick).toHaveBeenCalledExactlyOnceWith("general");
    expect(screen.queryByRole("menu", { name: "Profile" })).toBeNull();
  });

  it("slides in for keyboard focus, but not for focus a click leaves behind", () => {
    renderAutoHidden();
    let keyboard = false;
    const matches = Element.prototype.matches;
    // jsdom never matches :focus-visible; stand in for the browser's heuristic.
    vi.spyOn(Element.prototype, "matches").mockImplementation(function (this: Element, selector: string) {
      return selector === ":focus-visible" ? keyboard && this === document.activeElement : matches.call(this, selector);
    });
    act(() => screen.getByRole("button", { name: "Home" }).focus());
    expect(revealed()).toBe("false");
    act(() => (document.activeElement as HTMLElement).blur());

    keyboard = true;
    act(() => screen.getByRole("button", { name: "Home" }).focus());
    expect(revealed()).toBe("true");
    act(() => screen.getByRole("button", { name: "Plugins" }).focus());
    act(() => vi.advanceTimersByTime(5000));
    expect(revealed()).toBe("true");
    act(() => (document.activeElement as HTMLElement).blur());
    act(() => vi.advanceTimersByTime(NAV_RAIL_HIDE_DELAY_MS));
    expect(revealed()).toBe("false");
  });

  it("starts hidden again when the setting is turned off and back on while revealed", () => {
    const h = renderAutoHidden();
    revealFromEdge();
    expect(revealed()).toBe("true");
    act(() => h.state.dispatch(setNavRailAutoHide(false)));
    expect(rail().getAttribute("data-revealed")).toBeNull();
    expect(screen.getByTestId("voice-dock")).toBeTruthy();
    act(() => h.state.dispatch(setNavRailAutoHide(true)));
    expect(revealed()).toBe("false");
  });
});
