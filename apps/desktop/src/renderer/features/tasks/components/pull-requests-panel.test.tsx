// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { PullRequestsPanel } from "./pull-requests-panel";

const search = vi.hoisted(() => vi.fn(() => ({ currentData: { items: [], hasNextPage: false } })));

vi.mock("@/lib/platform", () => ({
  useIsMobile: () => true,
  useCapabilities: () => ({ macWindowChrome: true }),
}));
vi.mock("@/lib/redux/api", () => ({
  useGetPrAvailabilityQuery: () => ({ currentData: { connected: true } }),
  useGetSelectedResourcesQuery: () => ({ currentData: { items: [{ id: "widget", externalId: "acme/widget" }] } }),
  useSearchPullRequestsQuery: search,
  useLazySearchPullRequestsQuery: () => [vi.fn(), {}],
}));
vi.mock("@/features/settings/components/connections/github/github-modal", () => ({ default: () => null }));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("uses the native pull request menu to set the state and repository filters", async () => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  const showDropdown = vi.fn()
    .mockResolvedValueOnce({ success: true, data: 2 })
    .mockResolvedValueOnce({ success: true, data: 5 });
  vi.stubGlobal("api", { app: { showDropdown } });
  render(<PullRequestsPanel scope={{ provider: null, resourceId: null }} selectedNodeId={null} onSelectPr={vi.fn()} />);
  const trigger = screen.getByRole("button", { name: "Filter pull requests" });
  fireEvent.click(trigger);
  await waitFor(() => expect(search).toHaveBeenLastCalledWith(
    expect.objectContaining({ lifecycle: "merged" }), expect.anything(),
  ));
  expect(showDropdown.mock.calls[0][0].items).toMatchObject([
    { label: "State", disabled: true },
    { label: "Open" }, { label: "Merged", choice: 2 }, { label: "Closed" },
    { label: "Any state", selected: true },
    { separator: true },
    { label: "Repository", submenu: [{ label: "acme/widget (0)", choice: 5 }] },
  ]);
  fireEvent.click(trigger);
  await waitFor(() => expect(search).toHaveBeenLastCalledWith(
    expect.objectContaining({ lifecycle: "merged", repos: ["acme/widget"] }), expect.anything(),
  ));
});
