// @vitest-environment jsdom
import { StrictMode } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ActionDropdown } from "./action-dropdown";

vi.mock("@/lib/platform", () => ({ useCapabilities: () => ({ macWindowChrome: true }) }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function menu(onSelect: () => void, onClose: () => void) {
  return <StrictMode>
    <ActionDropdown label="Actions" position={{ x: 42, y: 80 }} aboveBrowser onClose={onClose}
      items={[
        { label: "Title", icon: <span>Local icon</span>, symbol: "doc", onSelect: vi.fn() },
        { separator: true },
        { label: "Move", submenu: [{ label: "Notes", selected: true, onSelect }] },
      ]} />
  </StrictMode>;
}

it("shows one native menu with no browser suppression and selects the original action across rerenders", async () => {
  const showDropdown = vi.fn();
  const setSuppressed = vi.fn();
  vi.stubGlobal("api", { app: { showDropdown }, browser: { setSuppressed } });
  let finish!: (result: unknown) => void;
  showDropdown.mockReturnValue(new Promise(resolve => { finish = resolve; }));
  const select = vi.fn(), close = vi.fn(), next = vi.fn();
  const view = render(menu(select, close));
  await waitFor(() => expect(showDropdown).toHaveBeenCalledOnce());
  expect(showDropdown).toHaveBeenCalledWith({
    id: expect.any(String), x: 42, y: 80, items: [
      { label: "Title", symbol: "doc", choice: 0 },
      { separator: true },
      { label: "Move", submenu: [{ label: "Notes", choice: 1, selected: true }] },
    ],
  });
  expect(screen.queryByRole("menu")).toBeNull();
  expect(setSuppressed).not.toHaveBeenCalled();
  view.rerender(menu(next, close));
  await act(async () => finish({ success: true, data: 1 }));
  expect(select).toHaveBeenCalledOnce();
  expect(next).not.toHaveBeenCalled();
  expect(close).toHaveBeenCalledOnce();
  expect(showDropdown).toHaveBeenCalledOnce();
});

it("cancels a menu while its icons are being prepared", async () => {
  const showDropdown = vi.fn();
  vi.stubGlobal("api", { app: { showDropdown } });
  let finish!: (result: string) => void;
  const nativeIcon = vi.fn(() => new Promise<string>(resolve => { finish = resolve; }));
  const view = render(<ActionDropdown label="Tabs" position={{ x: 0, y: 0 }} onClose={vi.fn()}
    items={[{ label: "Chat", nativeIcon, onSelect: vi.fn() }]} />);
  await waitFor(() => expect(nativeIcon).toHaveBeenCalledOnce());
  view.unmount();
  await act(async () => finish("thumbnail"));
  expect(showDropdown).not.toHaveBeenCalled();
});

it("keeps the native menu and the other icons when a single image fails", async () => {
  const showDropdown = vi.fn().mockResolvedValue({ success: true, data: null });
  vi.stubGlobal("api", { app: { showDropdown } });
  render(<ActionDropdown label="Tabs" position={{ x: 0, y: 0 }} onClose={vi.fn()}
    items={[
      { label: "Chat", nativeIcon: async () => "chat-png", onSelect: vi.fn() },
      { label: "Page", symbol: "globe", nativeIcon: async () => { throw new Error("Unavailable"); }, onSelect: vi.fn() },
    ]} />);
  await waitFor(() => expect(showDropdown).toHaveBeenCalledOnce());
  expect(showDropdown.mock.calls[0][0].items).toEqual([
    { label: "Chat", choice: 0, iconPng: "chat-png" },
    { label: "Page", choice: 1, symbol: "globe" },
  ]);
});

it("dismisses its own menu and discards a late selection on unmount", async () => {
  let finish!: (result: unknown) => void;
  const showDropdown = vi.fn().mockReturnValueOnce(new Promise(resolve => { finish = resolve; }))
    .mockResolvedValue({ success: true, data: null });
  vi.stubGlobal("api", { app: { showDropdown } });
  const select = vi.fn(), close = vi.fn();
  const view = render(menu(select, close));
  await waitFor(() => expect(showDropdown).toHaveBeenCalledOnce());
  view.unmount();
  expect(showDropdown).toHaveBeenLastCalledWith({ id: showDropdown.mock.calls[0][0].id, dismiss: true });
  await act(async () => finish({ success: true, data: 1 }));
  expect(select).not.toHaveBeenCalled();
  expect(close).not.toHaveBeenCalled();
});

it("falls back to the accessible dropdown if the native menu cannot open", async () => {
  const showDropdown = vi.fn().mockRejectedValue(new Error("Unavailable"));
  vi.stubGlobal("api", { app: { showDropdown } });
  const select = vi.fn(), close = vi.fn();
  render(menu(select, close));
  fireEvent.click(await screen.findByRole("menuitem", { name: "Move" }));
  fireEvent.click(screen.getByRole("menuitemradio", { name: "Notes", checked: true }));
  expect(select).toHaveBeenCalledOnce();
  expect(close).toHaveBeenCalledOnce();
});
