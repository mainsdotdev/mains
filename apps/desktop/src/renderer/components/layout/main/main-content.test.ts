// @vitest-environment jsdom

import { createElement, useMemo, type ComponentProps } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MainHeaderProvider, useSetMainHeader } from "@/hooks/use-main-header";
import { MainContent, getCollapsedHeaderPaddingLeft } from "./main-content";

vi.mock("@/lib/platform", () => ({
  useCapabilities: () => ({ windowChrome: true }),
  useIsMobile: () => false,
}));

type MainContentProps = ComponentProps<typeof MainContent>;

const runHeader = createElement("button", null, "Selected run");

function RunContent({ expanded, collapsed }: { expanded: boolean; collapsed: boolean }) {
  useSetMainHeader(runHeader);
  // children goes in as createElement's third argument, which its typings don't count.
  const props: Omit<MainContentProps, "children"> = {
    marginLeft: collapsed ? "4rem" : "22rem",
    marginRight: "38rem",
    sidebarCollapsed: collapsed,
    headerHidden: expanded,
  };
  return createElement(
    MainContent,
    props as MainContentProps,
    createElement("div", null, "Run transcript"),
  );
}

function HeaderOwner({ label, pending }: { label: string; pending: boolean }) {
  const header = useMemo(() => pending ? null : createElement("button", null, label), [label, pending]);
  useSetMainHeader(header, pending);
  return null;
}

beforeEach(() => {
  vi.stubGlobal("api", { app: { onFullscreenChange: () => () => {} } });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("MainContent under the expanded browser", () => {
  it("keeps the run header invisible throughout sidebar toggles and restores it with the panel", () => {
    const content = (expanded: boolean, collapsed: boolean) =>
      createElement(MainHeaderProvider, null, createElement(RunContent, { expanded, collapsed }));
    const view = render(content(true, false));

    for (const collapsed of [false, true, false, true]) {
      view.rerender(content(true, collapsed));
      const header = screen.getByText("Selected run").closest("[data-shell-header]")!;
      expect(getComputedStyle(header).visibility).toBe("hidden");
      expect(screen.queryByRole("button", { name: "Selected run" })).toBeNull();
    }

    view.rerender(content(false, true));
    const header = screen.getByText("Selected run").closest("[data-shell-header]")!;
    expect(getComputedStyle(header).visibility).toBe("visible");
    expect(screen.getByRole("button", { name: "Selected run" })).toBeTruthy();
  });
});

describe("MainContent during sidebar navigation", () => {
  it("lets Tasks start at the top of the surface when it has no shell header", () => {
    const content = (reserveEmptyHeaderSpace: boolean) => createElement(
      MainContent, { reserveEmptyHeaderSpace } as MainContentProps, createElement("div", null, "Tasks"),
    );
    const view = render(content(true));
    const surface = screen.getByText("Tasks").closest("[data-main-content-surface]")!;
    expect(surface.previousElementSibling?.getAttribute("aria-hidden")).toBe("true");
    view.rerender(content(false));
    expect(surface.previousElementSibling).toBeNull();
  });

  it("reserves the pinned navigation rail below the titlebar only", () => {
    const content = (contentInsetLeft?: string) => createElement(
      MainContent, { sidebarCollapsed: true, transparentSurface: true, contentInsetLeft } as MainContentProps,
      createElement("div", null, "Conversation"),
    );
    const view = render(content("51px"));
    const surface = screen.getByText("Conversation").closest<HTMLElement>("[data-main-content-surface]")!;
    expect(surface.style.paddingLeft).toBe("51px");
    const main = screen.getByRole("main");
    expect(main.classList.contains("bg-primary")).toBe(true);
    expect(main.style.paddingLeft).toBe("");
    view.rerender(content());
    expect(surface.style.paddingLeft).toBe("");
    expect(main.classList.contains("bg-primary")).toBe(false);
  });

  it("keeps header padding in sync with the content margin during a sidebar toggle", () => {
    const content = (collapsed: boolean) =>
      createElement(MainHeaderProvider, null, createElement(RunContent, { expanded: false, collapsed }));
    const view = render(content(false));
    const main = screen.getByRole("main");
    const header = main.querySelector<HTMLElement>("[data-shell-header]")!;
    view.rerender(content(true));
    expect(header.style.paddingLeft).toContain("--sidebar-controls-width");
    expect(header.style.transitionDuration).toBe(main.style.transitionDuration);
    // CSS ease-out and Tailwind's ease-out use different curves.
    for (const element of [main, header]) {
      expect(element.classList.contains("ease-out")).toBe(true);
      expect(element.classList.contains("motion-reduce:transition-none")).toBe(true);
    }
  });

  it("keeps the session control inside the page and outside the scrolling transcript as panels resize", () => {
    const actions = createElement("button", null, "Session details");
    const content = (right: string) => {
      const props: Omit<MainContentProps, "children"> = {
        marginLeft: "22rem",
        marginRight: right,
        contentOverlay: actions,
      };
      return createElement(MainHeaderProvider, null,
        createElement(HeaderOwner, { label: "Open chat", pending: false }),
        createElement(MainContent, props as MainContentProps, createElement("div", null, "Transcript")));
    };
    const view = render(content("0.375rem"));
    const session = screen.getByRole("button", { name: "Session details" });
    const surface = session.closest("[data-main-content-surface]");
    expect(surface).toBeTruthy();
    expect(surface?.firstElementChild?.contains(session)).toBe(false);
    for (const right of ["38rem", "45rem", "22rem", "0.375rem"]) {
      view.rerender(content(right));
      expect(screen.getByRole("button", { name: "Session details" })).toBe(session);
      expect(session.closest("[data-main-content-surface]")).toBe(surface);
      expect(session.closest("[data-shell-header]")).toBeNull();
      expect(session.closest("main")).toBe(screen.getByRole("main"));
      expect(screen.getByRole("main").style.marginRight).toBe(right);
    }
  });

  it("preserves the tab while loading, disables stale actions, and clears the header when its page leaves", () => {
    const content = (label: string, pending: boolean, showOwner = true) =>
      createElement(MainHeaderProvider, null,
        showOwner && createElement(HeaderOwner, { label, pending }),
        createElement(MainContent, { marginLeft: "22rem", marginRight: "0", sidebarCollapsed: false } as MainContentProps,
          createElement("div", null, "Transcript")));
    const view = render(content("First chat", true));
    expect(screen.queryByRole("button")).toBeNull();

    view.rerender(content("First chat", false));
    const tab = screen.getByRole("button", { name: "First chat" });
    const header = tab.closest("[data-shell-header]")!;
    view.rerender(content("Second chat", true));
    expect(screen.getByText("First chat")).toBe(tab);
    expect(tab.closest("[data-shell-header]")).toBe(header);
    expect(header.hasAttribute("inert")).toBe(true);
    expect(header.getAttribute("aria-busy")).toBe("true");

    view.rerender(content("Second chat", false));
    expect(screen.getByRole("button", { name: "Second chat" })).toBe(tab);
    expect(header.hasAttribute("inert")).toBe(false);
    expect(header.hasAttribute("aria-busy")).toBe(false);

    view.rerender(content("", true, false));
    expect(screen.queryByRole("button")).toBeNull();
  });
});

describe("getCollapsedHeaderPaddingLeft", () => {
  const desktop = (left: string) => `calc(${left} + var(--sidebar-controls-width, 0px) + 1rem - var(--content-left, calc(var(--nav-rail-width) + 0.5rem)))`;

  it("clears the controls and the tab corner in fullscreen", () => {
    expect(getCollapsedHeaderPaddingLeft(true, true, true, false)).toBe(desktop("0.75rem"));
    expect(getCollapsedHeaderPaddingLeft(true, false, true, false)).toBe(desktop("0.75rem"));
  });

  it("accounts for the native macOS lights only in a window", () => {
    expect(getCollapsedHeaderPaddingLeft(true, true, false, false)).toBe(desktop("5.25rem"));
    expect(getCollapsedHeaderPaddingLeft(true, false, false, false)).toBe(desktop("0.75rem"));
  });

  it("uses just the sidebar toggle on mobile without a navigation rail", () => {
    expect(getCollapsedHeaderPaddingLeft(true, true, true, true)).toBe("3rem");
    expect(getCollapsedHeaderPaddingLeft(true, true, false, true)).toBe("4.5rem");
    expect(getCollapsedHeaderPaddingLeft(true, false, false, true)).toBe("3rem");
  });

  it("adds no header inset while the sidebar is open", () => {
    expect(getCollapsedHeaderPaddingLeft(false, true, false, false)).toBeUndefined();
  });
});
