import { describe, expect, it } from "vitest";
import { getChatPanelLayout, hasSidebarPanel, shouldHideRightPanel, shouldHideWorkspacePanels } from "./layout";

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
    expect(shouldHideRightPanel("/assistants")).toBe(false);
    expect(shouldHideWorkspacePanels("/assistants")).toBe(true);
  });

  it("keeps workspace tools out of the Atlas library and editor", () => {
    for (const route of ["/atlas", "/atlas/page-id", "/atlas/images/new"]) {
      expect(shouldHideRightPanel(route)).toBe(false);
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
      expect(shouldHideRightPanel(route)).toBe(false);
      expect(shouldHideWorkspacePanels(route)).toBe(true);
    }
  });
});
