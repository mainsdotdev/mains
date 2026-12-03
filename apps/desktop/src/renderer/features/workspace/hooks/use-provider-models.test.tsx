// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { useRef, useState } from "react";
import type { RunSettingConfig } from "@mains/contracts/run-settings";
import { ModelSelectDropdown } from "@/components/ui";
import { useProviderModels } from "./use-provider-models";

const catalog = vi.hoisted(() => ({ models: [] as any[], fetching: false, error: undefined as unknown }));
vi.mock("@/lib/redux/hooks", () => ({ useAppDispatch: () => vi.fn(), useAppSelector: () => "" }));
vi.mock("@/lib/transport", () => ({ appEvents: { providers: { onModelsUpdated: () => vi.fn() } } }));
vi.mock("@/lib/redux/api/providersApi", () => ({
  useGetProviderModelsQuery: () => ({ data: catalog.models, isFetching: catalog.fetching, error: catalog.error, refetch: vi.fn() }),
  useGetProviderCommandsQuery: () => ({ data: [] }), useGetProviderSkillsQuery: () => ({ data: [] }),
  useGetProviderByIdQuery: () => ({ data: { config: {} } }),
}));

afterEach(cleanup);
beforeEach(() => {
  catalog.fetching = false; catalog.error = undefined;
  catalog.models = [
    { id: "a", displayName: "Model A", supportedEffortLevels: [], serviceTiers: [{ id: "fast", name: "Fast" }, { id: "ultrafast", name: "Ultrafast" }] },
    { id: "b", displayName: "Model B", supportedEffortLevels: [], serviceTiers: [] },
  ];
});

it("shows the Gemini effort selected in the model menu using the conversation's effortLevel", () => {
  catalog.models = [{
    id: "gemini-4-hydrogen", displayName: "Gemini 4 Hydrogen",
    supportedEffortLevels: ["low", "medium", "high", "xhigh"],
  }];
  const change = vi.fn();
  function Picker() {
    const [config, setConfig] = useState<RunSettingConfig>({ effortLevel: "", thinkingMode: false });
    const [open, setOpen] = useState(false);
    const ref = useRef<HTMLDivElement>(null);
    const models = useProviderModels("antigravity", "antigravity", "gemini-4-hydrogen", undefined, undefined, config, (patch, source) => {
      change(patch, source);
      setConfig((current) => ({ ...current, ...patch }));
    });
    return <ModelSelectDropdown model={models.selectedModelDisplayName} models={models.modelDisplayNames}
      modelEffortLevelsByModel={models.modelEffortLevelsByDisplayName} onModelChange={models.handleModelChange}
      thinkingMode={models.thinkingMode} effortLevel={models.effortLevel}
      onEffortLevelChange={models.handleEffortLevelChange} onThinkingModeToggle={models.handleThinkingModeToggle}
      isOpen={open} onToggle={() => setOpen(!open)} onClose={() => setOpen(false)} dropdownRef={ref} variant="antigravity" />;
  }

  render(<Picker />);
  const trigger = screen.getByRole("button", { name: /Gemini 4 Hydrogen/ });
  const openEffortMenu = () => {
    fireEvent.click(trigger);
    fireEvent.mouseEnter(screen.getByRole("menuitemradio", { name: /Gemini 4 Hydrogen/ }));
    return screen.getByRole("menuitemradio", { name: "Extra High" });
  };
  const effort = openEffortMenu();
  fireEvent.mouseDown(effort);
  fireEvent.click(effort);
  expect(change).toHaveBeenCalledExactlyOnceWith({ effortLevel: "xhigh", thinkingMode: true }, "user");
  expect(trigger.textContent).toContain("Extra High");
  expect(openEffortMenu().getAttribute("aria-checked")).toBe("true");
});

describe("Codex speed preferences", () => {
  it("keeps native profile preferences distinct and clears them when a legacy sandbox is selected", async () => {
    const change = vi.fn();
    const h = renderHook(() => useProviderModels("codex", "codex", "a", undefined, undefined,
      { permissionProfile: "project-edit", sandboxMode: "read-only" }, change));
    expect(h.result.current.permissionMode).toBe("profile:project-edit");
    await act(() => h.result.current.handlePermissionModeChange("profile:other-project"));
    expect(change).toHaveBeenLastCalledWith({ permissionProfile: "other-project" });
    await act(() => h.result.current.handlePermissionModeChange("workspace-write"));
    expect(change).toHaveBeenLastCalledWith({ permissionProfile: "", sandboxMode: "workspace-write" });
  });

  it("stores the advertised Ultrafast id as a user choice", async () => {
    const change = vi.fn();
    const h = renderHook(() => useProviderModels("codex", "codex", "a", undefined, undefined, { serviceTier: "fast" }, change));
    await act(() => h.result.current.handleServiceTierChange("ultrafast"));
    expect(change).toHaveBeenCalledExactlyOnceWith({ serviceTier: "ultrafast" }, "user");
    await act(() => h.result.current.handleServiceTierChange("invented-tier"));
    expect(change).toHaveBeenCalledOnce();
  });

  it("corrects an unsupported tier on model change without changing new-chat defaults", () => {
    const change = vi.fn();
    const h = renderHook(({ model }) => useProviderModels("codex", "codex", model, undefined, undefined,
      { serviceTier: "ultrafast" }, change), { initialProps: { model: "a" } });
    expect(h.result.current.serviceTier).toBe("ultrafast");
    expect(change).not.toHaveBeenCalled();
    h.rerender({ model: "b" });
    expect(change).toHaveBeenCalledExactlyOnceWith({ serviceTier: "default" }, "automatic");
  });

  it.each(["fetching", "error"])("keeps the stored tier while the catalog has an %s state", (state) => {
    catalog.fetching = state === "fetching"; catalog.error = state === "error" ? { message: "Offline" } : undefined;
    const change = vi.fn();
    renderHook(() => useProviderModels("codex", "codex", "b", undefined, undefined, { serviceTier: "ultrafast" }, change));
    expect(change).not.toHaveBeenCalled();
  });
});
