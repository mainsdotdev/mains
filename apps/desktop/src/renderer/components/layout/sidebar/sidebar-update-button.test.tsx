// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { toast } from "@/components/ui";
import { initialUpdateState, type UpdateState } from "../../../../shared/update-lifecycle";
import { SidebarUpdateButton } from "./sidebar-update-button";

const ready: UpdateState = { ...initialUpdateState, status: "downloaded", info: { version: "v1.2.0" } };

function renderButton(initial = initialUpdateState) {
  const quitAndInstall = vi.fn().mockResolvedValue({ success: true, data: null });
  let push!: (state: UpdateState) => void;
  vi.stubGlobal("api", { updates: {
    getStatus: async () => ({ success: true, data: initial }),
    onStatusChange: (listener: typeof push) => { push = listener; return () => {}; },
    quitAndInstall,
  } });
  const { container } = render(<SidebarUpdateButton />);
  return { container, push, quitAndInstall };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("leaves the sidebar empty until the update has downloaded, then offers only restart", async () => {
  const { container, push, quitAndInstall } = renderButton();
  await act(async () => {});
  for (const status of ["idle", "checking", "not-available", "error", "available", "downloading"] as const) {
    act(() => push({ ...initialUpdateState, status }));
    expect(container.firstChild).toBeNull();
  }

  act(() => push(ready));
  const button = screen.getByRole("button", { name: "Restart to update" });
  expect(container.textContent).toBe("Restart to update");
  expect(screen.getAllByRole("button")).toHaveLength(1);
  expect(quitAndInstall).not.toHaveBeenCalled();
  await act(async () => { fireEvent.click(button); });
  expect(quitAndInstall).toHaveBeenCalledOnce();
});

it("reports a failed restart once and keeps the downloaded update available for retry", async () => {
  const error = vi.spyOn(toast, "error").mockReturnValue("toast");
  const { quitAndInstall } = renderButton({ ...ready, error: "Previous failure" });
  const button = await screen.findByRole("button", { name: "Restart to update" });
  expect(error).not.toHaveBeenCalled();

  quitAndInstall.mockResolvedValueOnce({ success: false, error: "Restart blocked" });
  await act(async () => { fireEvent.click(button); });
  expect(error).toHaveBeenCalledExactlyOnceWith("Restart blocked");
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Restart to update" })); });
  expect(quitAndInstall).toHaveBeenCalledTimes(2);
});
