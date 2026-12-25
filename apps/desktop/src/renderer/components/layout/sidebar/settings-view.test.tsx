// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setSidebarCollapsed } from "@/lib/redux/slices/appSettingsSlice";
import SettingsPage from "@/routes/Settings";
import SettingsView from "./settings-view";

const mocks = vi.hoisted(() => ({
  mobile: false,
  dispatch: vi.fn(),
  account: { id: "account", displayName: "Alex", avatarUrl: "", email: "alex@example.com" },
  updateAccount: vi.fn(() => ({ unwrap: async () => undefined })),
}));

vi.mock("@/hooks/use-active-space", () => ({ useActiveSpace: () => ({ activeSpace: { mode: "developer" } }) }));
vi.mock("@/hooks/use-auto-update", () => ({ useAutoUpdate: () => ({ state: { status: "not-available" } }) }));
vi.mock("@/hooks/use-dark-mode", () => ({ useDarkMode: () => ({ darkMode: false }) }));
vi.mock("@/lib/redux/hooks", () => ({ useAppDispatch: () => mocks.dispatch }));
vi.mock("@/lib/platform", async (original) => {
  const platform = await original<typeof import("@/lib/platform")>();
  return {
    ...platform,
    capabilities: { ...platform.capabilities, nativeNotifications: true },
    useIsMobile: () => mocks.mobile,
  };
});
vi.mock("@/lib/redux/api", () => ({
  useGetAccountQuery: () => ({ data: mocks.account, currentData: mocks.account, refetch: vi.fn() }),
  useUpdateAccountMutation: () => [mocks.updateAccount],
  useGetAppSettingsQuery: () => ({}),
  useListProjectsQuery: () => ({ data: [
    { id: "widget & tools", name: "Widget tools", icon: "emoji:🛠" },
    { id: "replica", name: "Widget mirror", isReplica: true },
  ] }),
  useListCollectionsQuery: () => ({ data: [
    { id: "trip", name: "Trip", icon: null },
    { id: "old", name: "Old trip", icon: null, isArchived: true },
  ] }),
  useSetNotifyOnRunCompleteMutation: () => [vi.fn()],
  useSetNotifyOnToolApprovalMutation: () => [vi.fn()],
  useSetPreventSleepDuringRunsMutation: () => [vi.fn()],
  useSetShowToolCallsMutation: () => [vi.fn()],
}));

function renderSettings(withPage = false) {
  const router = createMemoryRouter([
    {
      path: "/settings",
      element: <><SettingsView onClose={vi.fn()} />{withPage && <SettingsPage />}</>,
    },
  ], { initialEntries: ["/settings?section=general"] });
  render(<RouterProvider router={router} />);
  return { router, user: userEvent.setup(), search: screen.getByRole("searchbox", { name: "Search settings" }) };
}

beforeEach(() => {
  mocks.mobile = false;
  mocks.dispatch.mockClear();
  mocks.updateAccount.mockClear();
});
afterEach(cleanup);

describe("Settings sidebar search", () => {
  it("finds both profile fields in General and saves only edits from the form above Run", async () => {
    const { router, user, search } = renderSettings(true);
    const form = screen.getByRole("form", { name: "Profile" });
    const name = within(form).getByRole<HTMLInputElement>("textbox", { name: "Display Name" });
    const avatar = within(form).getByRole("textbox", { name: "Avatar URL" });
    const save = within(form).getByRole<HTMLButtonElement>("button", { name: "Save" });
    expect(name.value).toBe("Alex");
    expect(save.disabled).toBe(true);
    expect(avatar.compareDocumentPosition(save) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(save.compareDocumentPosition(screen.getByText("Run")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    await user.type(search, "profile");
    expect(screen.getByRole("button", { name: "Display Name, General" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Avatar URL, General" }));
    expect(router.state.location.search).toBe("?section=general&setting=avatar-url");
    expect(document.activeElement).toBe(screen.getByRole("group", { name: "Avatar URL" }));

    await user.type(avatar, "https://example.com/avatar.png");
    expect(mocks.updateAccount).not.toHaveBeenCalled();
    await user.click(save);
    expect(mocks.updateAccount).toHaveBeenCalledExactlyOnceWith({ avatarUrl: "https://example.com/avatar.png" });
    expect(save.disabled).toBe(true);
  });

  it("opens the matched control after its settings page loads", async () => {
    const { router, user, search } = renderSettings(true);
    expect(document.activeElement).not.toBe(search);

    await user.type(search, "run complete");
    expect(screen.getByRole("button", { name: "Run Complete, Notifications" })).toBeTruthy();
    await user.keyboard("{Enter}");

    const target = await screen.findByRole("group", { name: "Run Complete" });
    expect(router.state.location.search).toBe("?section=notifications&setting=run-complete");
    expect(document.activeElement).toBe(target);
    expect(within(target).getByRole("switch", { name: "Notify when runs complete" })).toBeTruthy();
  });

  it("restores the settings groups and returns focus to the field when cleared", async () => {
    const { user, search } = renderSettings();
    expect(screen.queryByRole("button", { name: "Clear search" })).toBeNull();

    await user.type(search, "zzzxqqq");
    expect(screen.getByRole("status").textContent).toBe("No settings found");
    await user.click(screen.getByRole("button", { name: "Clear search" }));
    expect(document.activeElement).toBe(search);
    expect(screen.getByRole("group", { name: "App" })).toBeTruthy();

    await user.type(search, "hoo");
    expect(screen.getByRole("button", { name: "Hooks, Codex" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Keyboard Shortcut, Lens" })).toBeNull();
    await user.keyboard("{Escape}");
    expect((search as HTMLInputElement).value).toBe("");
  });

  it("searches local project names and dismisses the narrow sidebar on navigation", async () => {
    mocks.mobile = true;
    const { router, user, search } = renderSettings();
    await user.type(search, "widget");
    expect(screen.queryByRole("button", { name: "Widget mirror, Code Projects" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Widget tools, Code Projects" }));

    const params = new URLSearchParams(router.state.location.search);
    expect(params.get("section")).toBe("projects");
    expect(params.get("kind")).toBe("code");
    expect(params.get("id")).toBe("widget & tools");
    expect(mocks.dispatch).toHaveBeenCalledWith(setSidebarCollapsed(true));
  });

  it("shows code and work projects in separate groups at the same time", async () => {
    const { router, user } = renderSettings();
    const code = screen.getByRole("group", { name: "Code Projects" });
    const work = screen.getByRole("group", { name: "Work Projects" });
    expect(within(code).getAllByRole("button").map((button) => button.textContent)).toEqual([
      expect.stringContaining("Widget tools"),
    ]);
    expect(within(work).getAllByRole("button")).toHaveLength(1);

    await user.click(within(work).getByRole("button", { name: "Trip" }));
    expect(router.state.location.search).toBe("?section=projects&kind=collection&id=trip");
    expect(within(work).getByRole("button", { name: "Trip" }).getAttribute("aria-current")).toBe("page");
  });
});
