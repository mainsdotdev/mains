// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Link, MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SidebarControls } from "./sidebar-controls";
import { MainContent } from "../main/main-content";
import { SIDEBAR_CONTROLS_WIDTH_VAR } from "@/lib/layout";
import { AppNavigationProvider } from "@/hooks/use-app-navigation";

const native = vi.hoisted(() => ({
  backendId: null as string | null,
  fullscreen: false,
  macWindowChrome: true,
  listeners: new Set<(fullscreen: boolean) => void>(),
}));
vi.mock("@/lib/platform", () => ({
  useCapabilities: () => ({ windowChrome: true, macWindowChrome: native.macWindowChrome }),
  useIsMobile: () => false,
}));
vi.mock("@/providers/keyboard-shortcuts-provider", () => ({ useKeyboardShortcutBinding: () => null }));
vi.mock("@/lib/redux/hooks", () => ({ useAppSelector: () => native.backendId }));

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    disconnect() {}
  });
  native.listeners.clear();
  native.backendId = null;
  native.fullscreen = false;
  native.macWindowChrome = true;
  // The preload subscription delivers a snapshot followed by native changes.
  vi.stubGlobal("api", { app: { onFullscreenChange: (callback: (fullscreen: boolean) => void) => {
    native.listeners.add(callback);
    void Promise.resolve().then(() => { if (native.listeners.has(callback)) callback(native.fullscreen); });
    return () => native.listeners.delete(callback);
  } } });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function Shell() {
  return <MemoryRouter><SidebarControls isOpen canToggle showHistory onClick={() => {}} />
    <MainContent sidebarCollapsed marginLeft="4rem" marginRight="0"><div>Content</div></MainContent></MemoryRouter>;
}
function expectPosition(trafficLightsVisible: boolean) {
  const toggle = screen.getByRole("navigation", { name: "App history" }).parentElement!;
  expect(toggle.style.left).toBe(trafficLightsVisible ? "5.25rem" : "0.75rem");
  expect(toggle.style.top).toBe(trafficLightsVisible
    ? "calc(25px - var(--shell-header-height) / 2 + env(safe-area-inset-top))"
    : "calc(var(--shell-header-top) + env(safe-area-inset-top))");
  expect(screen.getByRole("main").style.getPropertyValue("--shell-header-inset-left"))
    .toBe(`calc(${toggle.style.left} + var(--sidebar-controls-width, 0px) + 0.5rem - var(--nav-rail-width))`);
}
function changeFullscreen(value: boolean) {
  native.fullscreen = value;
  for (const listener of native.listeners) listener(value);
}

describe("native fullscreen titlebar placement", () => {
  it("leaves no traffic-light gap under Windows native chrome", async () => {
    native.macWindowChrome = false;
    render(<Shell />);
    await act(async () => {});
    expectPosition(false);
  });
  it("clears the traffic-light gap when mounting inside an already fullscreen window", async () => {
    native.fullscreen = true;
    render(<Shell />);
    await waitFor(() => expectPosition(false));
  });

  it("retains fullscreen placement after the shell remounts without another native event", async () => {
    const view = render(<Shell />);
    act(() => changeFullscreen(true));
    expectPosition(false);
    view.unmount();
    expect(native.listeners.size).toBe(0);
    render(<Shell />);
    await waitFor(() => expectPosition(false));
  });

  it("tracks repeated enter and leave events for the toggle and collapsed header together", async () => {
    render(<Shell />);
    await act(async () => {});
    expectPosition(true);
    for (const fullscreen of [true, false, true, false]) {
      act(() => changeFullscreen(fullscreen));
      expectPosition(!fullscreen);
    }
  });

});

describe("app history", () => {
  it("places both buttons after the sidebar toggle and releases the measured space on unmount", async () => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ width: 90 } as DOMRect);
    const view = render(<Shell />);
    await act(async () => {});
    expect(screen.getAllByRole("button").map((button) => button.getAttribute("aria-label")))
      .toEqual(["Close sidebar", "Go back", "Go forward"]);
    expect(document.documentElement.style.getPropertyValue(SIDEBAR_CONTROLS_WIDTH_VAR)).toBe("90px");
    view.unmount();
    expect(document.documentElement.style.getPropertyValue(SIDEBAR_CONTROLS_WIDTH_VAR)).toBe("");
  });

  it("skips duplicate routes and starts fresh when the backend changes", async () => {
    const content = () => <MemoryRouter initialEntries={["/outside", "/code"]}>
      <AppNavigationProvider>
        <SidebarControls isOpen canToggle showHistory onClick={() => {}} />
        <Link to="/atlas">Atlas</Link>
        <Link to="/atlas">Atlas again</Link>
      </AppNavigationProvider>
    </MemoryRouter>;
    const view = render(content());
    await act(async () => {});
    const back = screen.getByRole<HTMLButtonElement>("button", { name: "Go back" });
    const forward = screen.getByRole<HTMLButtonElement>("button", { name: "Go forward" });
    expect(back.disabled).toBe(true);
    fireEvent.click(screen.getByText("Atlas"));
    fireEvent.click(screen.getByText("Atlas again"));
    fireEvent.click(back);
    expect(back.disabled).toBe(true);
    expect(forward.disabled).toBe(false);
    native.backendId = "other";
    view.rerender(content());
    expect(back.disabled && forward.disabled).toBe(true);
  });

  it("restores query parameters, respects replacements and discards forward visits on a new branch", async () => {
    function Routes() {
      const { pathname, search } = useLocation();
      return <>
        <SidebarControls isOpen canToggle={pathname !== "/settings"} showHistory onClick={() => {}} />
        <Link to="/atlas?view=pages">Atlas</Link>
        <Link to="/atlas?view=docs" replace>Documents</Link>
        <Link to="/settings?section=appearance">Settings</Link>
        <Link to="/tasks">Tasks</Link>
        <output>{pathname + search}</output>
      </>;
    }
    render(<MemoryRouter initialEntries={["/code/a"]}><AppNavigationProvider><Routes /></AppNavigationProvider></MemoryRouter>);
    await act(async () => {});
    const back = screen.getByRole<HTMLButtonElement>("button", { name: "Go back" });
    const forward = screen.getByRole<HTMLButtonElement>("button", { name: "Go forward" });
    expect(back.disabled && forward.disabled).toBe(true);
    fireEvent.click(screen.getByText("Atlas"));
    fireEvent.click(screen.getByText("Documents"));
    fireEvent.click(screen.getByText("Settings"));
    expect(screen.getByRole("button", { name: "Close sidebar" })).toHaveProperty("disabled", true);
    expect(forward.disabled).toBe(true);
    fireEvent.click(back);
    expect(screen.getByRole("button", { name: "Close sidebar" })).toHaveProperty("disabled", false);
    expect(screen.getByRole("status").textContent).toBe("/atlas?view=docs");
    fireEvent.click(back);
    expect(screen.getByRole("status").textContent).toBe("/code/a");
    expect(back.disabled).toBe(true);
    fireEvent.click(forward);
    expect(screen.getByRole("status").textContent).toBe("/atlas?view=docs");
    expect(forward.disabled).toBe(false);
    fireEvent.click(screen.getByText("Tasks"));
    expect(forward.disabled).toBe(true);
    fireEvent.click(back);
    expect(screen.getByRole("status").textContent).toBe("/atlas?view=docs");
  });
});
