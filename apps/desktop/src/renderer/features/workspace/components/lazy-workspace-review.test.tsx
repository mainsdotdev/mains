// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { LazyWorkspaceReview } from "./lazy-workspace-review";

const load = vi.hoisted(() => vi.fn());
vi.mock("./workspace-review", () => ({
  get WorkspaceReview() {
    load();
    return function MockReview() { return <div>File changes</div>; };
  },
}));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("retries a failed Review import in place without reloading the window", async () => {
  load.mockImplementationOnce(() => { throw new Error("Viewer unavailable"); });
  vi.spyOn(console, "error").mockImplementation(() => {});
  render(<LazyWorkspaceReview workspaceId="ws" rootPath="/repo"
    isExpanded={false} onToggleExpanded={vi.fn()} chatVisible={false}
    onToggleChat={vi.fn()} setChatHost={vi.fn()} onCommentAdded={vi.fn()} />);

  const retry = await screen.findByRole("button", { name: "Try again" });
  expect(screen.getByText(/Viewer unavailable/)).toBeTruthy();
  fireEvent.click(retry);
  expect(await screen.findByText("File changes")).toBeTruthy();
  expect(load).toHaveBeenCalledTimes(2);
});
