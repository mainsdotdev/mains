// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AccountInfo } from "@/lib/redux/api/providersApi";
import AntigravitySettings from "./antigravity";

const { mocks, useAccount } = vi.hoisted(() => {
  const mocks = {
    info: undefined as AccountInfo | undefined,
    spaces: [] as { id: string; isArchived: boolean }[],
    installed: true,
    detectRefetch: vi.fn(),
    refetch: vi.fn(),
    updateProvider: vi.fn(),
    updateCli: vi.fn(),
    archiveSpace: vi.fn(() => ({ unwrap: async () => undefined })),
    unarchiveSpace: vi.fn(() => ({ unwrap: async () => undefined })),
  };
  const useAccount = () => ({
    currentData: mocks.info, isLoading: false, isFetching: false, isError: false, refetch: mocks.refetch,
  });
  return { mocks, useAccount };
});

const provider = { id: "antigravity", config: { effortLevel: "high", mode: "auto" } };
vi.mock("@/lib/redux/api/providersApi", () => ({
  useGetProviderAccountInfoQuery: useAccount,
  useGetProviderModelsQuery: () => ({ currentData: [], refetch: vi.fn() }),
}));
vi.mock("@/lib/transport", () => ({ appEvents: { providers: { onModelsUpdated: () => () => undefined } } }));
vi.mock("@/lib/redux/api", () => ({
  useGetProviderAccountInfoQuery: useAccount,
  useDetectInstalledClisQuery: () => ({ data: { antigravity: mocks.installed }, isFetching: false, refetch: mocks.detectRefetch }),
  useGetProviderByIdQuery: () => ({ data: provider, isLoading: false }),
  useGetSpacesQuery: () => ({ data: mocks.spaces, isFetching: false }),
  useUpdateProviderCliMutation: () => [mocks.updateCli, { isLoading: false }],
  useUpdateProviderMutation: () => [mocks.updateProvider, { isLoading: false }],
  useArchiveSpaceMutation: () => [mocks.archiveSpace, { isLoading: false }],
  useUnarchiveSpaceMutation: () => [mocks.unarchiveSpace, { isLoading: false }],
}));

beforeEach(() => {
  vi.clearAllMocks();
  Element.prototype.scrollIntoView = vi.fn();
  mocks.installed = true;
  mocks.spaces = [
    { id: "antigravity", isArchived: false },
    { id: "claude", isArchived: false },
  ];
  mocks.info = {
    account: { type: "antigravity" },
    requiresOpenaiAuth: false,
    antigravityPermissionModes: ["default", "auto", "plan"],
    cli: { version: "1.5.23", channel: null, outdated: false, authLoginCommand: "'/test/bin/agy' acp --login" },
  };
});
afterEach(cleanup);

function showSettings() {
  return render(<MemoryRouter><AntigravitySettings /></MemoryRouter>);
}

it("toggles the seeded agent from its provider settings", () => {
  const view = showSettings();
  const toggle = screen.getByRole<HTMLButtonElement>("switch", { name: "Active agent", checked: true });
  expect(toggle.disabled).toBe(false);
  fireEvent.click(toggle);
  expect(mocks.archiveSpace).toHaveBeenCalledExactlyOnceWith("antigravity");

  mocks.spaces = mocks.spaces.map((space) => space.id === "antigravity" ? { ...space, isArchived: true } : space);
  view.rerender(<MemoryRouter><AntigravitySettings /></MemoryRouter>);

  const inactiveToggle = screen.getByRole<HTMLButtonElement>("switch", { name: "Active agent", checked: false });
  expect(inactiveToggle.disabled).toBe(false);
  fireEvent.click(inactiveToggle);
  expect(mocks.unarchiveSpace).toHaveBeenCalledExactlyOnceWith("antigravity");
  expect(screen.getByRole("heading", { name: "Antigravity" })).toBeTruthy();
});

it("allows an agent with a missing CLI to be turned off but requires detection to turn it back on", () => {
  mocks.installed = false;
  const view = showSettings();
  fireEvent.click(screen.getByRole("switch", { name: "Active agent", checked: true }));
  expect(mocks.archiveSpace).toHaveBeenCalledExactlyOnceWith("antigravity");

  mocks.spaces[0].isArchived = true;
  view.rerender(<MemoryRouter><AntigravitySettings /></MemoryRouter>);
  const toggle = screen.getByRole<HTMLButtonElement>("switch", { name: "Active agent", checked: false });
  expect(toggle.disabled).toBe(true);
  fireEvent.click(toggle);
  expect(mocks.unarchiveSpace).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole("button", { name: "Recheck" }));
  expect(mocks.detectRefetch).toHaveBeenCalledOnce();
  mocks.installed = true;
  view.rerender(<MemoryRouter><AntigravitySettings /></MemoryRouter>);
  expect(toggle.disabled).toBe(false);
  fireEvent.click(toggle);
  expect(mocks.unarchiveSpace).toHaveBeenCalledExactlyOnceWith("antigravity");
});

it("locks the last active agent even when a custom Space is visible", () => {
  mocks.spaces = [
    { id: "antigravity", isArchived: false },
    { id: "claude", isArchived: true },
    { id: "custom", isArchived: false },
  ];
  showSettings();

  const toggle = screen.getByRole<HTMLButtonElement>("switch", { name: "Active agent", checked: true });
  expect(toggle.disabled).toBe(true);
  expect(screen.getByText("At least one agent must stay active.")).toBeTruthy();
  fireEvent.click(toggle);
  expect(mocks.archiveSpace).not.toHaveBeenCalled();
});

it("shows the signed-in account and installed CLI and saves an advertised permission default", () => {
  mocks.updateProvider.mockReturnValue({ unwrap: () => Promise.resolve(provider) });
  showSettings();

  expect(screen.getByRole("heading", { name: "Antigravity" })).toBeTruthy();
  expect(screen.getByText("Signed in")).toBeTruthy();
  expect(screen.getByText("Version 1.5.23")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Update CLI" })).toBeTruthy();
  const permission = screen.getByRole("button", { name: "Default Antigravity permission mode" });
  expect(permission.textContent).toBe("Auto");
  fireEvent.click(permission);
  expect(screen.queryByRole("option", { name: /accept edits/i })).toBeNull();
  fireEvent.click(screen.getByRole("option", { name: /plan/i }));
  expect(mocks.updateProvider).toHaveBeenCalledWith({
    id: "antigravity",
    payload: { config: { ...provider.config, mode: "plan" } },
  });
});

it("shows the configured sign-in command and lets the user recheck", () => {
  mocks.info = { ...mocks.info!, account: null, antigravityPermissionModes: undefined };
  showSettings();

  expect(screen.getByText("Not signed in")).toBeTruthy();
  expect(screen.getByText("'/test/bin/agy' acp --login")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Copy command" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Recheck" }));
  expect(mocks.refetch).toHaveBeenCalledOnce();
});
