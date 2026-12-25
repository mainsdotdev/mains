// @vitest-environment jsdom

import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { configureStore } from "@reduxjs/toolkit";
import { Provider } from "react-redux";
import { afterEach, expect, it, vi } from "vitest";
import appSettingsReducer, { setInstalledAppsHintSeen } from "@/lib/redux/slices/appSettingsSlice";
import type { InstalledHtmlApp } from "../../../../shared/html-apps";
import * as platform from "@/lib/platform";
import { InstalledAppsMenu } from "./installed-apps-menu";

const defaultIcon = "data:image/png;base64,ZGVmYXVsdA==";
const app = { id: "pomodoro-id", name: "Pomodoro", defaultIcon };

function menuStore(hintSeen = false) {
  const store = configureStore({ reducer: { appSettings: appSettingsReducer } });
  if (hintSeen) store.dispatch(setInstalledAppsHintSeen(true));
  return store;
}

function renderMenu(store = menuStore()) {
  return render(<Provider store={store}><InstalledAppsMenu buttonClass={() => ""} /></Provider>);
}

function mockCatalog(initialApps: InstalledHtmlApp[]) {
  const list = vi.fn().mockResolvedValue({ success: true, data: initialApps });
  let listener: (() => void) | undefined;
  const onIconsChanged = (callback: () => void) => {
    listener = callback;
    return () => { listener = undefined; };
  };
  const publish = (apps: InstalledHtmlApp[]) => {
    list.mockResolvedValue({ success: true, data: apps });
    listener?.();
  };
  return { api: { list, onIconsChanged }, publish };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("uses an app submenu on macOS and still requires confirmation to uninstall", async () => {
  vi.spyOn(platform, "useCapabilities").mockReturnValue({ ...platform.capabilities, macWindowChrome: true });
  const showDropdown = vi.fn().mockResolvedValue({ success: true, data: 4 });
  const uninstall = vi.fn();
  vi.stubGlobal("api", { app: { showDropdown }, htmlApps: { ...mockCatalog([app]).api, uninstall } });
  const user = userEvent.setup();
  renderMenu(menuStore(true));
  await user.click(await screen.findByRole("button", { name: "Installed apps" }));
  await screen.findByRole("alertdialog", { name: "Uninstall Pomodoro?" });
  expect(showDropdown.mock.calls[0][0].items).toMatchObject([{ label: "Pomodoro", submenu: [
    { label: "Open" }, { separator: true }, { label: "Edit in Codex" }, { label: "Edit in Claude" },
    { label: "App settings" }, { label: "Uninstall app" },
  ] }]);
  expect(screen.queryByRole("menu")).toBeNull();
  expect(uninstall).not.toHaveBeenCalled();
});

it("hides the icon until the first install and highlights it once", async () => {
  const catalog = mockCatalog([]);
  const open = vi.fn().mockResolvedValue({ success: true, data: null });
  vi.stubGlobal("api", { htmlApps: { ...catalog.api, open } });
  const user = userEvent.setup();
  const store = menuStore();
  const { unmount } = renderMenu(store);

  expect(screen.queryByRole("button", { name: "Installed apps" })).toBeNull();

  await act(async () => catalog.publish([app]));
  const menuButton = await screen.findByRole("button", { name: "Installed apps" });
  expect(screen.queryByRole("tooltip")).toBeNull();
  expect(menuButton.getAttribute("data-highlighted")).toBe("true");
  expect(menuButton.classList.contains("bg-accent/20")).toBe(true);
  expect(menuButton.classList.contains("text-accent")).toBe(true);
  expect(menuButton.classList.contains("ring-1")).toBe(false);
  await user.hover(menuButton);
  expect((await screen.findByRole("tooltip")).textContent).toBe("Installed apps");
  await user.click(menuButton);
  expect(store.getState().appSettings.installedAppsHintSeen).toBe(true);
  expect(menuButton.hasAttribute("data-highlighted")).toBe(false);
  const row = await screen.findByRole("menuitem", { name: "Pomodoro" });
  expect(row.querySelector("img")?.getAttribute("src")).toBe(defaultIcon);
  await user.click(row);
  expect(open).toHaveBeenCalledExactlyOnceWith("pomodoro-id");
  expect(screen.queryByRole("menu")).toBeNull();

  await act(async () => catalog.publish([app, { ...app, id: "plants-id", name: "Plant Shelf" }]));
  expect(menuButton.hasAttribute("data-highlighted")).toBe(false);

  await act(async () => catalog.publish([]));
  unmount();
  await act(async () => { renderMenu(store); });
  await act(async () => catalog.publish([app]));
  expect(screen.getByRole("button", { name: "Installed apps" }).hasAttribute("data-highlighted")).toBe(false);
});

it("keeps the first highlight until Mains regains focus and clears it shortly after", async () => {
  vi.useFakeTimers();
  const hasFocus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
  const catalog = mockCatalog([app]);
  vi.stubGlobal("api", { htmlApps: catalog.api });
  const store = menuStore();
  await act(async () => { renderMenu(store); });

  const menuButton = screen.getByRole("button", { name: "Installed apps" });
  act(() => vi.advanceTimersByTime(3500));
  expect(menuButton.getAttribute("data-highlighted")).toBe("true");
  expect(store.getState().appSettings.installedAppsHintSeen).toBe(false);

  hasFocus.mockReturnValue(true);
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
    vi.advanceTimersByTime(3500);
  });
  expect(menuButton.hasAttribute("data-highlighted")).toBe(false);
  expect(screen.queryByRole("tooltip")).toBeNull();
  expect(store.getState().appSettings.installedAppsHintSeen).toBe(true);
});

it.each([["Codex", "codex"], ["Claude", "claude_code"]])("opens an app edit in %s from the options flyout", async (label, provider) => {
  const list = vi.fn().mockResolvedValue({ success: true, data: [app] });
  const open = vi.fn();
  const edit = vi.fn().mockResolvedValue({ success: true, data: null });
  vi.stubGlobal("api", { htmlApps: { list, open, edit } });
  const user = userEvent.setup();
  renderMenu(menuStore(true));

  const menuButton = await screen.findByRole("button", { name: "Installed apps" });
  expect(menuButton.hasAttribute("data-highlighted")).toBe(false);
  await user.click(menuButton);
  const menu = screen.getByRole("menu", { name: "Installed apps" });
  expect(menu.classList.contains("dark:bg-primary-950")).toBe(true);
  expect(menu.classList.contains("glass-menu")).toBe(false);
  const options = within(menu).getByRole("menuitem", { name: "Options for Pomodoro" });
  expect(options.querySelectorAll("svg")).toHaveLength(1);
  expect(screen.queryByRole("menuitem", { name: "App settings" })).toBeNull();

  await user.hover(options);
  const flyout = await screen.findByRole("menu", { name: "Options for Pomodoro" });
  expect(flyout.classList.contains("dark:bg-primary-950")).toBe(true);
  const actions = within(flyout);
  expect(actions.getAllByRole("menuitem")).toEqual(
    ["Edit in Codex", "Edit in Claude", "App settings", "Uninstall app"].map((name) => actions.getByRole("menuitem", { name })),
  );
  await user.click(actions.getByRole("menuitem", { name: `Edit in ${label}` }));
  expect(edit).toHaveBeenCalledExactlyOnceWith("pomodoro-id", provider);
  expect(open).not.toHaveBeenCalled();
  expect(screen.queryByRole("menu")).toBeNull();
});

it("edits an existing app's appearance and desktop settings in one dialog", async () => {
  const icon = "data:image/png;base64,aWNvbg==";
  const catalog = mockCatalog([app]);
  const chooseIcon = vi.fn().mockResolvedValue({ success: true, data: icon });
  const saveAppearance = vi.fn(async () => {
    const renamed = { ...app, name: "Focus Timer", icon, alwaysOnTop: true, notifications: true };
    catalog.publish([renamed]);
    return { success: true, data: renamed };
  });
  vi.stubGlobal("api", { htmlApps: { ...catalog.api, chooseIcon, saveAppearance } });
  const user = userEvent.setup();
  renderMenu();

  await user.click(await screen.findByRole("button", { name: "Installed apps" }));
  await user.keyboard("{ArrowDown}{ArrowRight}");
  const flyout = await screen.findByRole("menu", { name: "Options for Pomodoro" });
  expect(document.activeElement).toBe(within(flyout).getByRole("menuitem", { name: "Edit in Codex" }));
  await user.keyboard("{End}{ArrowUp}{Enter}");
  await screen.findByRole("dialog", { name: "App settings" });
  const alwaysOnTop = screen.getByRole("switch", { name: "Always on top" });
  const notifications = screen.getByRole("switch", { name: "Allow notifications" });
  expect(alwaysOnTop.getAttribute("aria-checked")).toBe("false");
  expect(notifications.getAttribute("aria-checked")).toBe("false");
  await user.click(alwaysOnTop);
  await user.click(notifications);
  expect(screen.getByRole("img", { name: "App icon preview" }).getAttribute("src")).toBe(defaultIcon);
  const name = screen.getByRole("textbox", { name: "Name" });
  await user.clear(name);
  await user.type(name, "Focus Timer");
  await user.click(screen.getByRole("button", { name: "Choose image" }));
  expect((await screen.findByRole("img", { name: "App icon preview" })).getAttribute("src")).toBe(icon);
  await user.click(screen.getByRole("button", { name: "Use default" }));
  expect(screen.getByRole("img", { name: "App icon preview" }).getAttribute("src")).toBe(defaultIcon);
  await user.click(screen.getByRole("button", { name: "Choose image" }));
  await user.click(screen.getByRole("button", { name: "Save" }));
  expect(saveAppearance).toHaveBeenCalledExactlyOnceWith(app.id, { name: "Focus Timer", icon, alwaysOnTop: true, notifications: true });
  expect(screen.queryByRole("dialog")).toBeNull();
  await user.click(screen.getByRole("button", { name: "Installed apps" }));
  const row = await screen.findByRole("menuitem", { name: "Focus Timer" });
  expect(row.querySelector("img")?.getAttribute("src")).toBe(icon);
});

it("confirms uninstall from the options flyout and hides the menu when the last app is removed", async () => {
  const catalog = mockCatalog([app]);
  const uninstall = vi.fn(async () => {
    catalog.publish([]);
    return { success: true, data: null };
  });
  vi.stubGlobal("api", { htmlApps: { ...catalog.api, uninstall } });
  const user = userEvent.setup();
  renderMenu();

  const trigger = await screen.findByRole("button", { name: "Installed apps" });
  await user.click(trigger);
  await user.hover(screen.getByRole("menuitem", { name: "Options for Pomodoro" }));
  const uninstallItem = await screen.findByRole("menuitem", { name: "Uninstall app" });
  expect(uninstallItem.classList.contains("text-danger")).toBe(true);
  expect(uninstallItem.querySelector("svg")?.getAttribute("stroke")).toBe("currentColor");
  await user.click(uninstallItem);
  const confirmation = screen.getByRole("alertdialog", { name: "Uninstall Pomodoro?" });
  expect(screen.queryByRole("dialog", { name: "App settings" })).toBeNull();
  expect(uninstall).not.toHaveBeenCalled();
  await user.click(within(confirmation).getByRole("button", { name: /^Cancel/ }));
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(uninstall).not.toHaveBeenCalled();
  await waitFor(() => expect(document.activeElement).toBe(trigger));

  await user.click(trigger);
  await user.hover(screen.getByRole("menuitem", { name: "Options for Pomodoro" }));
  await user.click(await screen.findByRole("menuitem", { name: "Uninstall app" }));
  await user.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: /^Uninstall/ }));
  expect(uninstall).toHaveBeenCalledExactlyOnceWith(app.id);
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(screen.queryByRole("button", { name: "Installed apps" })).toBeNull();
});
