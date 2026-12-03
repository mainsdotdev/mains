// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AccountInfo } from "@/lib/redux/api/providersApi";
import AntigravitySettings from "./antigravity";

const { mocks, useAccount } = vi.hoisted(() => {
  const mocks = {
    info: undefined as AccountInfo | undefined,
    installed: true,
    refetch: vi.fn(),
    updateProvider: vi.fn(),
    updateCli: vi.fn(),
  };
  const useAccount = () => ({
    currentData: mocks.info, isLoading: false, isFetching: false, isError: false, refetch: mocks.refetch,
  });
  return { mocks, useAccount };
});

const provider = { id: "antigravity", config: { effortLevel: "high", mode: "auto" } };
vi.mock("@/lib/redux/api/providersApi", () => ({ useGetProviderAccountInfoQuery: useAccount }));
vi.mock("@/lib/redux/api", () => ({
  useGetProviderAccountInfoQuery: useAccount,
  useDetectInstalledClisQuery: () => ({ data: { antigravity: mocks.installed }, isFetching: false, refetch: vi.fn() }),
  useGetProviderByIdQuery: () => ({ data: provider, isLoading: false }),
  useGetSpacesQuery: () => ({ data: [] }),
  useUpdateProviderCliMutation: () => [mocks.updateCli, { isLoading: false }],
  useUpdateProviderMutation: () => [mocks.updateProvider, { isLoading: false }],
  useArchiveSpaceMutation: () => [vi.fn()],
  useUnarchiveSpaceMutation: () => [vi.fn()],
  useSetActiveSpaceMutation: () => [vi.fn()],
}));

beforeEach(() => {
  vi.clearAllMocks();
  Element.prototype.scrollIntoView = vi.fn();
  mocks.installed = true;
  mocks.info = {
    account: { type: "antigravity" },
    requiresOpenaiAuth: false,
    antigravityPermissionModes: ["default", "auto", "plan"],
    cli: { version: "1.5.23", channel: null, outdated: false, authLoginCommand: "'/test/bin/agy' acp --login" },
  };
});
afterEach(cleanup);

function showSettings() {
  render(<MemoryRouter><AntigravitySettings /></MemoryRouter>);
}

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
  expect(screen.getByRole("button", { name: "Copy sign-in command" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Recheck" }));
  expect(mocks.refetch).toHaveBeenCalledOnce();
});
