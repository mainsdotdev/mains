// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { iconTintClass } from "@/lib/icon-registry";
import * as platform from "@/lib/platform";
import { AtlasPageToolbar } from "./atlas-page-toolbar";

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("Atlas Page toolbar", () => {
  it("opens native Page options in the editor and dispatches the selected export format", async () => {
    vi.spyOn(platform, "useCapabilities").mockReturnValue({ ...platform.capabilities, macWindowChrome: true });
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    const showDropdown = vi.fn().mockResolvedValue({ success: true, data: 2 });
    vi.stubGlobal("api", { app: { showDropdown } });
    const onAction = vi.fn();
    render(<AtlasPageToolbar title="Notes" isFavorite={false} trashed={false}
      collectionId={null} collections={[]} onFavorite={vi.fn()} onAction={onAction} />);
    fireEvent.click(screen.getByRole("button", { name: "Page options" }));
    await waitFor(() => expect(onAction).toHaveBeenCalledExactlyOnceWith({ type: "export", format: "json" }));
    expect(showDropdown.mock.calls[0][0].items).toEqual(expect.arrayContaining([
      expect.objectContaining({ label: "Export", submenu: [
        expect.objectContaining({ label: "Markdown" }), expect.objectContaining({ label: "JSON" }),
      ] }),
      expect.objectContaining({ label: "Move to", submenu: [expect.objectContaining({ label: "No project", selected: true })] }),
      expect.objectContaining({ label: "Move to Trash", disabled: false }),
    ]));
  });

  it.each([
    [undefined, "default"],
    ["icon:globe|blue", "blue"],
  ])("applies a theme-aware tint to the page icon %s", (icon, color) => {
    const { container } = render(<AtlasPageToolbar title="Notes" icon={icon} isFavorite={false} trashed={false}
      collectionId={null} collections={[]} onFavorite={vi.fn()} onAction={vi.fn()} />);
    const glyph = container.querySelector('[aria-current="page"] svg')?.parentElement;
    for (const token of iconTintClass(color).split(" ")) expect(glyph?.classList.contains(token)).toBe(true);
  });

  it.each([
    ["Add page to favorites", "Favorite", false],
    ["Remove page from favorites", "Remove from favorites", true],
    ["Page options", "Page options", false],
  ] as const)("shows %s below the top edge of the window", async (name, label, isFavorite) => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(900, 6, 28, 28));
    render(<AtlasPageToolbar title="Notes" isFavorite={isFavorite} trashed={false}
      collectionId={null} collections={[]} onFavorite={vi.fn()} onAction={vi.fn()} />);
    fireEvent.mouseEnter(screen.getByRole("button", { name }));
    const tooltip = await screen.findByRole("tooltip");
    expect(tooltip.textContent).toBe(label);
    expect(tooltip.style.top).toBe("42px");
  });

  it.each([
    { label: "Export", option: "Markdown", role: "menuitem", action: { type: "export", format: "markdown" } },
    { label: "Move to", option: "Launch", role: "menuitemradio", action: { type: "move", collectionId: "project" } },
  ])("opens $label from right to left and retains its action", ({ label, option, role, action }) => {
    vi.stubGlobal("innerWidth", 1_200);
    vi.stubGlobal("innerHeight", 800);
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(200);
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(180);
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
      x: 970, y: 180, left: 970, right: 1_170, top: 180, bottom: 210,
      width: 200, height: 30, toJSON: () => ({}),
    });
    const onAction = vi.fn();
    render(<AtlasPageToolbar title="Notes" isFavorite={false} trashed={false}
      collectionId={null} collections={[{ id: "project", name: "Launch" }]}
      onFavorite={vi.fn()} onAction={onAction} />);

    fireEvent.click(screen.getByRole("button", { name: "Page options" }));
    fireEvent.click(screen.getByRole("menuitem", { name: label }));
    const submenu = screen.getByRole("menu", { name: label });
    expect(submenu.style.transformOrigin).toBe("top right");
    expect(submenu.style.left).toBe("766px");
    fireEvent.click(screen.getByRole(role, { name: option }));
    expect(onAction).toHaveBeenCalledExactlyOnceWith(action);
    expect(screen.queryByRole("menu")).toBeNull();
  });
});
