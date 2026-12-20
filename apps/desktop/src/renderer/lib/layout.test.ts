import { describe, expect, it } from "vitest";
import { getChatPanelLayout, getSidebarLayout, hasSidebarPanel, shouldHidePreviewPanels, shouldHideWorkspacePanels } from "./layout";

describe("getSidebarLayout", () => {
  const collapsed = {
    isMobile: false, pathname: "/code/workspace", sidebarCollapsed: true, navRailAutoHide: false,
    splitActive: false,
  };

  it("extends the collapsed surface under the window controls and keeps the pinned rail beside the body", () => {
    const pinned = getSidebarLayout(collapsed);
    const hidden = getSidebarLayout({ ...collapsed, navRailAutoHide: true });
    expect(pinned.surfaceLeft).toBe("var(--shell-edge-inset)");
    expect(pinned.surfaceLeft).toBe(hidden.surfaceLeft);
    expect(pinned.contentLeft).toBe("calc(var(--nav-rail-width) + 0.5rem)");
    expect(pinned.contentInsetLeft).toContain("var(--nav-rail-width)");
    expect(hidden.contentInsetLeft).toBeUndefined();
  });

  it("restores the sidebar width on desktop and keeps mobile drawers over the page", () => {
    const open = { ...collapsed, sidebarCollapsed: false };
    const desktop = getSidebarLayout(open);
    expect(desktop.surfaceLeft).toBe("calc(var(--nav-rail-width) + var(--sidebar-width))");
    expect(desktop.contentLeft).toBe(desktop.surfaceLeft);
    const mobile = getSidebarLayout({ ...open, isMobile: true });
    expect(mobile.surfaceLeft).toBe("var(--shell-edge-inset)");
    expect(mobile.contentInsetLeft).toBeUndefined();
  });

  it.each(["/bridge", "/pulse", "/plugins", "/playbooks", "/playbooks/"])(
    "extends %s under the window controls regardless of the saved sidebar state", pathname => {
      for (const sidebarCollapsed of [false, true]) {
        const layout = getSidebarLayout({ ...collapsed, pathname, sidebarCollapsed });
        expect(layout.sidebarVisible).toBe(false);
        expect(layout.canToggleSidebar).toBe(false);
        expect(layout.railOverlaysContent).toBe(false);
        expect(layout.surfaceLeft).toBe("var(--shell-edge-inset)");
        expect(layout.contentLeft).toBe("calc(var(--nav-rail-width) + 0.5rem)");
        expect(layout.contentInsetLeft).toContain("var(--nav-rail-width)");
      }
    }
  );

  it.each(["/playbooks/weekly", "/playbooks/weekly/"])(
    "gives %s the same full canvas and profile clearance with a pinned or auto-hidden rail", pathname => {
      for (const sidebarCollapsed of [true, false]) {
        const editor = { ...collapsed, pathname, sidebarCollapsed };
        const pinned = getSidebarLayout(editor);
        expect(pinned).toEqual(getSidebarLayout({ ...editor, navRailAutoHide: true }));
        expect(pinned).toMatchObject({
          sidebarVisible: false,
          canToggleSidebar: false,
          railOverlaysContent: true,
          surfaceLeft: "var(--shell-edge-inset)",
          contentLeft: "var(--shell-edge-inset)",
          contentInsetLeft: undefined,
        });
        expect(getSidebarLayout({ ...editor, isMobile: true }).railOverlaysContent).toBe(false);
      }
    }
  );

  it("keeps the desktop settings sidebar visible when the conversation sidebar is closed", () => {
    const layout = getSidebarLayout({ ...collapsed, pathname: "/settings/appearance" });
    expect(layout.sidebarVisible).toBe(true);
    expect(layout.canToggleSidebar).toBe(false);
    expect(layout.surfaceLeft).toContain("var(--sidebar-width)");
  });

  it.each(["/code/workspace", "/playbooks/weekly"])("keeps split panes on %s clear of the pinned rail", pathname => {
    const layout = getSidebarLayout({ ...collapsed, pathname, splitActive: true });
    expect(layout.railOverlaysContent).toBe(false);
    expect(layout.surfaceLeft).toBe("calc(var(--nav-rail-width) + 0.5rem)");
    expect(layout.contentInsetLeft).toBeUndefined();
  });
});

describe("getChatPanelLayout", () => {
  const chat = {
    isMobile: false,
    splitActive: false,
    rightEdgeOccupied: false,
    sessionPanelOpen: true,
    hasSubagents: false,
    subagentPanelCollapsed: false,
  };

  it("reserves space for session details only until the standalone chat panel closes", () => {
    expect(getChatPanelLayout(chat).contentInsetRight).toContain("var(--session-panel-width)");
    expect(getChatPanelLayout({ ...chat, sessionPanelOpen: false }).contentInsetRight).toBeUndefined();
  });

  it.each(["splitActive", "rightEdgeOccupied", "isMobile"] as const)(
    "keeps the session panel floating when %s is true", (flag) => {
      expect(getChatPanelLayout({ ...chat, [flag]: true }).contentInsetRight).toBeUndefined();
    },
  );

  it("shares one inset with the subagent list and releases it when only the pill remains", () => {
    const both = { ...chat, hasSubagents: true };
    const list = { ...both, sessionPanelOpen: false };
    const inset = getChatPanelLayout(chat).contentInsetRight;
    expect(getChatPanelLayout(both)).toEqual({ subagentPanelShown: true, contentInsetRight: inset });
    expect(getChatPanelLayout(list).contentInsetRight).toBe(inset);
    expect(getChatPanelLayout({ ...list, subagentPanelCollapsed: true }).contentInsetRight).toBeUndefined();
    expect(getChatPanelLayout({ ...both, splitActive: true }).subagentPanelShown).toBe(false);
  });
});

describe("hasSidebarPanel", () => {
  it("keeps the list panel for conversations, settings, Atlas and Tasks", () => {
    for (const route of ["/", "/code", "/code/runs/123", "/code/workspace-id", "/settings", "/assistants", "/assistants/detail", "/atlas", "/atlas/page-id", "/tasks"]) {
      expect(hasSidebarPanel(route)).toBe(true);
    }
    expect(hasSidebarPanel("/tasks-other")).toBe(false);
    expect(hasSidebarPanel("/assistants-other")).toBe(false);
    expect(shouldHidePreviewPanels("/assistants")).toBe(false);
    expect(shouldHideWorkspacePanels("/assistants")).toBe(true);
  });

  it("keeps workspace tools out of the Atlas library and editor", () => {
    for (const route of ["/atlas", "/atlas/page-id", "/atlas/images/new"]) {
      expect(shouldHidePreviewPanels(route)).toBe(false);
      expect(shouldHideWorkspacePanels(route)).toBe(true);
    }
    expect(shouldHideWorkspacePanels("/code/run-1")).toBe(false);
    expect(shouldHideWorkspacePanels("/settings")).toBe(true);
    expect(shouldHideWorkspacePanels("/atlas-other")).toBe(false);
    expect(hasSidebarPanel("/atlas-other")).toBe(false);
  });

  it("gives standalone pages the rail and full content width", () => {
    for (const route of ["/pulse", "/plugins", "/bridge", "/relay", "/unknown"]) {
      expect(hasSidebarPanel(route)).toBe(false);
    }
  });

  it("allows previews in Playbooks without the sidebar or workspace tools", () => {
    for (const route of ["/playbooks", "/playbooks/weekly"]) {
      expect(hasSidebarPanel(route)).toBe(false);
      expect(shouldHidePreviewPanels(route)).toBe(false);
      expect(shouldHideWorkspacePanels(route)).toBe(true);
    }
  });
});
