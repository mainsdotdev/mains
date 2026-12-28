// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ConditionModel } from "./condition-model";

const mocks = vi.hoisted(() => ({ update: vi.fn(), models: vi.fn() }));
vi.mock("@/lib/redux/api/providersApi", () => ({
  useGetProvidersQuery: () => ({ data: ["codex", "claude_code", "cursor", "opencode", "pi", "antigravity"].map((id) => ({ id, displayName: id, isEnabled: true })) }),
  useGetProviderModelsQuery: (id: string, options: { skip: boolean }) => {
    mocks.models(id, options);
    return { currentData: id === "codex" ? [{ id: "small", displayName: "Small" }] : [] };
  },
}));
vi.mock("@/lib/redux/api/appSettingsApi", () => ({ useUpdateAppSettingsMutation: () => [mocks.update, { isLoading: false }] }));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.update.mockResolvedValue({});
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(cleanup);

it("offers only Claude and Codex and replaces a saved provider that is no longer offered", async () => {
  render(<ConditionModel initial={{ providerId: "cursor", model: "auto" }} />);
  expect(mocks.models).toHaveBeenCalledWith("", { skip: true });
  expect((screen.getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Agent Condition provider" }));
  expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual(["Codex", "Claude"]);
  fireEvent.click(screen.getByRole("option", { name: "Codex" }));
  fireEvent.click(screen.getByRole("button", { name: "Agent Condition model" }));
  fireEvent.click(await screen.findByRole("option", { name: "Small" }));
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(mocks.update).toHaveBeenCalledWith({ playbookCondition: { providerId: "codex", model: "small" } }));
});
