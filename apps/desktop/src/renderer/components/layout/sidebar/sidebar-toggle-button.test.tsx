// @vitest-environment jsdom
import type { ReactNode } from "react";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SidebarToggleButton } from "./sidebar-toggle-button";
import { MainContent } from "../main/main-content";
import { NAV_RAIL_HIDDEN_OFFSET } from "@/lib/layout";

const native = vi.hoisted(() => ({
  fullscreen: false,
  macWindowChrome: true,
  listeners: new Set<(fullscreen: boolean) => void>(),
}));
vi.mock("@/lib/platform", () => ({
  useCapabilities: () => ({ windowChrome: true, macWindowChrome: native.macWindowChrome }),
  useIsMobile: () => false,
}));
vi.mock("@/providers/keyboard-shortcuts-provider", () => ({ useKeyboardShortcutBinding: () => null }));
vi.mock("@/components/ui", () => ({ Button: ({ children, onClick, "aria-label": label }: {
  children: ReactNode; onClick: () => void; "aria-label": string;
}) => <button onClick={onClick} aria-label={label}>{children}</button> }));

beforeEach(() => {
  native.listeners.clear();
  native.fullscreen = false;
  native.macWindowChrome = true;
  // The preload subscription delivers a snapshot followed by native changes.
  vi.stubGlobal("api", { app: { onFullscreenChange: (callback: (fullscreen: boolean) => void) => {
    native.listeners.add(callback);
    void Promise.resolve().then(() => { if (native.listeners.has(callback)) callback(native.fullscreen); });
    return () => native.listeners.delete(callback);
  } } });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function Shell() {
  return <><SidebarToggleButton isOpen onClick={() => {}} />
    <MainContent sidebarCollapsed marginLeft="4rem" marginRight="0"><div>Content</div></MainContent></>;
}
function expectPosition(trafficLightsVisible: boolean, headerInset: string) {
  const toggle = screen.getByRole("button", { name: "Close sidebar" }).parentElement!.parentElement!;
  expect(toggle.style.left).toBe(trafficLightsVisible ? "5.25rem" : "0.75rem");
  expect(toggle.style.top).toBe(trafficLightsVisible
    ? "calc(25px - var(--shell-header-height) / 2 + env(safe-area-inset-top))"
    : "calc(var(--shell-header-top) + env(safe-area-inset-top))");
  // Desktop insets add back the column an auto-hidden rail gives up.
  expect(screen.getByRole("main").style.getPropertyValue("--shell-header-inset-left"))
    .toBe(`calc(${headerInset} + ${NAV_RAIL_HIDDEN_OFFSET})`);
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
    expectPosition(false, "3rem");
  });
  it("clears the traffic-light gap when mounting inside an already fullscreen window", async () => {
    native.fullscreen = true;
    render(<Shell />);
    await waitFor(() => expectPosition(false, "0.75rem"));
  });

  it("retains fullscreen placement after the shell remounts without another native event", async () => {
    const view = render(<Shell />);
    act(() => changeFullscreen(true));
    expectPosition(false, "0.75rem");
    view.unmount();
    expect(native.listeners.size).toBe(0);
    render(<Shell />);
    await waitFor(() => expectPosition(false, "0.75rem"));
  });

  it("tracks repeated enter and leave events for the toggle and collapsed header together", async () => {
    render(<Shell />);
    await act(async () => {});
    expectPosition(true, "4.5rem");
    for (const fullscreen of [true, false, true, false]) {
      act(() => changeFullscreen(fullscreen));
      expectPosition(!fullscreen, fullscreen ? "0.75rem" : "4.5rem");
    }
  });

});
