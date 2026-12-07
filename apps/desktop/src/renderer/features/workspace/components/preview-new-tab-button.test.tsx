// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const ui = vi.hoisted(() => ({ open: false, embeddedBrowser: true, openBrowser: vi.fn(), newTab: vi.fn(), hide: vi.fn() }));
vi.mock("@/hooks/use-browser-panel", () => ({ useBrowserPanel: () => ({ open: ui.openBrowser, newTab: ui.newTab }) }));
vi.mock("@/hooks/use-preview-panel", () => ({ usePreviewPanel: () => ({ isOpen: ui.open, hide: ui.hide }) }));
vi.mock("@/lib/platform", () => ({ useCapabilities: () => ({ embeddedBrowser: ui.embeddedBrowser }) }));
import { PreviewNewTabButton } from "./preview-new-tab-button";

beforeEach(() => { vi.clearAllMocks(); ui.open = false; ui.embeddedBrowser = true; ui.newTab.mockResolvedValue(undefined); });
afterEach(cleanup);

describe("preview header actions", () => {
  it("uses the browser opener and keeps the same fixed button when hiding previews", () => {
    const view = render(<PreviewNewTabButton togglePanel />);
    const button = screen.getByRole("button", { name: "New browser tab" });
    fireEvent.click(button);
    expect(ui.openBrowser).toHaveBeenCalledOnce();
    expect(ui.newTab).not.toHaveBeenCalled();
    ui.open = true;
    view.rerender(<PreviewNewTabButton togglePanel />);
    expect(screen.getByRole("button", { name: "Close preview" })).toBe(button);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(button);
    expect(ui.hide).toHaveBeenCalledOnce();
    expect(ui.openBrowser).toHaveBeenCalledOnce();
    ui.open = false;
    view.rerender(<PreviewNewTabButton togglePanel />);
    expect(screen.getByRole("button", { name: "New browser tab" })).toBe(button);
  });
  it("keeps the inline + creating new pages while previews are open", async () => {
    ui.open = true;
    render(<PreviewNewTabButton />);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "New browser tab" })));
    expect(ui.newTab).toHaveBeenCalledOnce();
    expect(ui.openBrowser).not.toHaveBeenCalled();
    expect(ui.hide).not.toHaveBeenCalled();
  });
  it("allows hiding app and document previews when native browsing is unavailable", () => {
    ui.open = true; ui.embeddedBrowser = false;
    render(<PreviewNewTabButton togglePanel />);
    const button = screen.getByRole("button", { name: "Close preview" });
    expect(button.hasAttribute("disabled")).toBe(false);
    fireEvent.click(button);
    expect(ui.hide).toHaveBeenCalledOnce();
  });
});
