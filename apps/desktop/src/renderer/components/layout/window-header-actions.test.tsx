// @vitest-environment jsdom

import { StrictMode } from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LAYOUT_TOGGLE_WIDTH_VAR } from "@/lib/layout";
import { WindowHeaderActions } from "./window-header-actions";

vi.mock("./use-new-menu-actions", () => ({
  useNewMenuActions: () => ({ ready: true, scope: "main", load: async () => ({ actions: [], recents: [] }) }),
}));
const ui = vi.hoisted(() => ({ width: 72, resize: () => {} }));
vi.mock("@/features/workspace/components/chat-actions-menu", () => ({
  ChatActionsMenu: ({ aboveBrowser }: { aboveBrowser: boolean }) => <button data-above-preview={aboveBrowser}>Chat options</button>,
}));

function controls(previewOpen = false, showChatActions = false) {
  return <StrictMode><WindowHeaderActions browserEnabled previewOpen={previewOpen} showChatActions={showChatActions} /></StrictMode>;
}

beforeEach(() => {
  ui.width = 72;
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    return { width: this.hasAttribute("data-layout-toggle") ? ui.width : 0 } as DOMRect;
  });
  vi.stubGlobal("ResizeObserver", class {
    constructor(callback: () => void) { ui.resize = callback; }
    observe() {}
    disconnect() {}
  });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("fixed window header actions", () => {
  it("keeps the same New button across preview changes", () => {
    const view = render(controls());
    const button = screen.getByRole<HTMLButtonElement>("button", { name: "New" });
    expect(button.disabled).toBe(false);
    expect(screen.getAllByRole("button")).toEqual([button]);
    view.rerender(controls(true));
    expect(screen.getAllByRole("button")).toEqual([button]);
  });

  it("publishes the measured group width and clears it when the controls leave", () => {
    const view = render(controls());
    expect(document.documentElement.style.getPropertyValue(LAYOUT_TOGGLE_WIDTH_VAR)).toBe("72px");
    ui.width = 100;
    view.rerender(controls(true, true));
    act(() => ui.resize());
    expect(document.documentElement.style.getPropertyValue(LAYOUT_TOGGLE_WIDTH_VAR)).toBe("100px");
    view.unmount();
    expect(document.documentElement.style.getPropertyValue(LAYOUT_TOGGLE_WIDTH_VAR)).toBe("");
  });

  it("keeps mobile chat actions beside New and can show them above previews", () => {
    render(controls(true, true));
    const options = screen.getByRole("button", { name: "Chat options" });
    expect(screen.getAllByRole("button")).toEqual([options, screen.getByRole("button", { name: "New" })]);
    expect(options.getAttribute("data-above-preview")).toBe("true");
  });
});
