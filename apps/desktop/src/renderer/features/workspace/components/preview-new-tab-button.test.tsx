// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const ui = vi.hoisted(() => ({ embeddedBrowser: true, newTab: vi.fn() }));
vi.mock("@/hooks/use-browser-panel", () => ({ useBrowserPanel: () => ({ newTab: ui.newTab }) }));
vi.mock("@/lib/platform", () => ({ useCapabilities: () => ({ embeddedBrowser: ui.embeddedBrowser }) }));
import { PreviewNewTabButton } from "./preview-new-tab-button";

beforeEach(() => { vi.clearAllMocks(); ui.embeddedBrowser = true; ui.newTab.mockResolvedValue(undefined); });
afterEach(cleanup);

describe("preview header actions", () => {
  it("creates a new browser tab from the preview strip", async () => {
    render(<PreviewNewTabButton />);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "New browser tab" })));
    expect(ui.newTab).toHaveBeenCalledOnce();
  });
  it("disables new browser tabs when native browsing is unavailable", () => {
    ui.embeddedBrowser = false;
    render(<PreviewNewTabButton />);
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "New browser tab" }).disabled).toBe(true);
  });
});
