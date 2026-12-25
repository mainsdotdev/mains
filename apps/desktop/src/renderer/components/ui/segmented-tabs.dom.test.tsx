// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { SegmentedTabs } from "./segmented-tabs";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("sizes the indicator from layout, not a pane's in-progress entrance scale", () => {
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  const layout = { offsetLeft: 2, offsetTop: 3, offsetWidth: 84, offsetHeight: 26 };
  for (const [key, value] of Object.entries(layout)) {
    vi.spyOn(HTMLElement.prototype, key as keyof typeof layout, "get").mockReturnValue(value);
  }
  // A split pane entering at scale(.26) reports shrunken client rects.
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
    new DOMRect(500, 100, 84 * 0.26, 26 * 0.26),
  );

  const { container } = render(
    <SegmentedTabs value="summary" onChange={() => {}} aria-label="Pull request view" variant="plain"
      options={[{ value: "summary", label: "Summary" }, { value: "changes", label: "Changes" }]} />,
  );

  expect(screen.getByRole("tab", { name: "Summary" }).getAttribute("aria-selected")).toBe("true");
  const indicator = container.querySelector<HTMLElement>("[role=tablist] > [aria-hidden]")!;
  expect(indicator.style).toMatchObject({ left: "2px", top: "3px", width: "84px", height: "26px" });
});
