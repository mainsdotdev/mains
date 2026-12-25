// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, renderHook, screen, within } from "@testing-library/react";
import { configureStore } from "@reduxjs/toolkit";
import { Provider } from "react-redux";
import { useRef, useState, type PropsWithChildren } from "react";
import type { RunSettingConfig } from "@mains/contracts/run-settings";
import { ModelSelectDropdown } from "@/components/ui";
import workspace from "@/lib/redux/slices/workspaceSlice";
import { useProviderModels } from "./use-provider-models";

const catalog = vi.hoisted(() => ({ models: [] as any[], fetching: false, error: undefined as unknown }));
vi.mock("@/lib/transport", () => ({ appEvents: { providers: { onModelsUpdated: () => vi.fn() } } }));
vi.mock("@/lib/redux/api/providersApi", () => ({
  useGetProviderModelsQuery: (_id: string, { skip }: { skip: boolean }) => skip ? {} :
    { currentData: catalog.models, isFetching: catalog.fetching, error: catalog.error, refetch: vi.fn() },
  useGetProviderCommandsQuery: () => ({ currentData: [] }), useGetProviderSkillsQuery: () => ({ currentData: [] }),
  useGetProviderByIdQuery: () => ({ currentData: { config: {} } }),
}));

function Wrapper({ children }: PropsWithChildren) {
  const [store] = useState(() => configureStore({
    reducer: { workspace, backends: () => ({ activeBackendId: null }) },
  }));
  return <Provider store={store}>{children}</Provider>;
}

afterEach(cleanup);
beforeEach(() => {
  catalog.fetching = false; catalog.error = undefined;
  catalog.models = [
    { id: "a", displayName: "Model A", supportedEffortLevels: [], serviceTiers: [{ id: "fast", name: "Fast" }, { id: "ultrafast", name: "Ultrafast" }] },
    { id: "b", displayName: "Model B", supportedEffortLevels: [], serviceTiers: [] },
  ];
});

it("keeps the Claude model order and moves a saved Default selection to the concrete default", () => {
  const rows = [
    ["opus", "Opus 5.6"], ["claude-opus-5-5", "Opus 5.5"],
    ["sonnet", "Sonnet 5.6"], ["claude-sonnet-5-5", "Sonnet 5.5"], ["fable", "Fable 5.2"],
    ["haiku", "Haiku 5.5"], ["claude-fable-5-1", "Fable 5.1"], ["claude-haiku-4-5-20251001", "Haiku 4.5"],
    ["claude-sonnet-5", "Sonnet 5"],
  ];
  catalog.models = rows.map(([id, displayName]) => ({ id, displayName, isDefault: id === "opus" }));
  const change = vi.fn();

  function Picker({ selectedModel }: { selectedModel: string }) {
    const ref = useRef<HTMLDivElement>(null);
    const models = useProviderModels("claude_code", "claude", selectedModel, change);
    return <ModelSelectDropdown model={models.selectedModelDisplayName} models={models.modelDisplayNames}
      modelEffortLevelsByModel={models.modelEffortLevelsByDisplayName} onModelChange={models.handleModelChange}
      thinkingMode={false} effortLevel="" onEffortLevelChange={vi.fn()} onThinkingModeToggle={vi.fn()}
      isOpen onToggle={vi.fn()} dropdownRef={ref} variant="claude" />;
  }

  const view = render(<Picker selectedModel="opus" />, { wrapper: Wrapper });
  const options = screen.getAllByRole("menuitemradio");
  expect(options).toEqual(rows.map(([, label]) => screen.getByRole("menuitemradio", { name: label })));
  expect(options[0].getAttribute("aria-checked")).toBe("true");
  fireEvent.click(options[1]);
  expect(change).toHaveBeenCalledExactlyOnceWith("claude-opus-5-5", "user");
  change.mockClear();
  view.rerender(<Picker selectedModel="default" />);
  expect(change).toHaveBeenCalledExactlyOnceWith("opus", "automatic");
});

it("keeps the selected label and effort when the provider is turned off, even for opaque ids", () => {
  const change = vi.fn();
  function Picker({ inactive, id }: { inactive: boolean; id: string }) {
    const ref = useRef<HTMLDivElement>(null);
    const models = useProviderModels("antigravity", "antigravity", id, change, undefined,
      { effortLevel: "low", thinkingMode: true }, change, !inactive, inactive);
    return <ModelSelectDropdown model={models.selectedModelDisplayName} models={models.modelDisplayNames}
      modelEffortLevelsByModel={models.modelEffortLevelsByDisplayName} onModelChange={models.handleModelChange}
      thinkingMode={models.thinkingMode} effortLevel={models.effortLevel} providerInactive={inactive}
      onEffortLevelChange={models.handleEffortLevelChange} onThinkingModeToggle={models.handleThinkingModeToggle}
      isOpen={false} onToggle={vi.fn()} dropdownRef={ref} variant="antigravity" />;
  }
  catalog.models = [{ id: "hydrogen", displayName: "Gemini 4 Hydrogen", supportedEffortLevels: ["low", "high"] }];
  const view = render(<Picker inactive={false} id="hydrogen" />, { wrapper: Wrapper });
  const trigger = () => screen.getByRole("button", { name: /Gemini 4 Hydrogen\s*Low/ });
  expect(trigger().classList.contains("opacity-60")).toBe(false);
  catalog.models = [];
  view.rerender(<Picker key="reopened" inactive id="hydrogen" />);
  expect(trigger().classList.contains("opacity-60")).toBe(true);
  // Existing chats may predate the stored label.
  view.rerender(<Picker inactive id="gemini-4-hydrogen" />);
  expect(trigger().classList.contains("opacity-60")).toBe(true);
  expect(change).not.toHaveBeenCalled();
});

it("retains Pi effort until a completed CLI refresh definitively excludes it", () => {
  const change = vi.fn();
  const selected = { id: "fixture/one", displayName: "fixture/One" };
  catalog.models = [{ ...selected, supportedEffortLevels: ["high", "off"] }];
  const { rerender } = renderHook(() => useProviderModels("pi", "pi", selected.id, undefined, undefined,
    { effortLevel: "off" }, change), { wrapper: Wrapper });
  catalog.fetching = true;
  catalog.models = [{ ...selected, supportedEffortLevels: [] }];
  rerender();
  catalog.fetching = false;
  catalog.error = new Error("CLI unavailable");
  rerender();
  catalog.error = undefined;
  catalog.models = [selected];
  rerender();
  expect(change).not.toHaveBeenCalled();
  catalog.models = [{ ...selected, supportedEffortLevels: ["high", "low"] }];
  rerender();
  expect(change).toHaveBeenCalledExactlyOnceWith({ effortLevel: "", thinkingMode: false }, "automatic");
});

it("offers each Pi model's CLI levels, including an explicit Off only where advertised", () => {
  catalog.models = [
    { id: "fixture/a", displayName: "fixture/First", supportedEffortLevels: ["off", "FutureLevel", "xhigh"] },
    { id: "fixture/b", displayName: "fixture/Second", supportedEffortLevels: ["low", "max"] },
    { id: "fixture/c", displayName: "fixture/Plain", supportedEffortLevels: [] },
  ];
  const change = vi.fn();
  function Picker() {
    const [config, setConfig] = useState<RunSettingConfig>({ effortLevel: "", thinkingMode: true });
    const [selected, select] = useState("fixture/a");
    const [open, setOpen] = useState(false);
    const ref = useRef<HTMLDivElement>(null);
    const models = useProviderModels("pi", "pi", selected, select, undefined, config, (patch, source) => {
      change(patch.effortLevel, source);
      setConfig(current => ({ ...current, ...patch }));
    });
    return <ModelSelectDropdown model={models.selectedModelDisplayName} models={models.modelDisplayNames}
      modelEffortLevelsByModel={models.modelEffortLevelsByDisplayName} onModelChange={models.handleModelChange}
      thinkingMode={models.thinkingMode} effortLevel={models.effortLevel}
      onEffortLevelChange={models.handleEffortLevelChange} onThinkingModeToggle={models.handleThinkingModeToggle}
      isOpen={open} onToggle={() => setOpen(!open)} onClose={() => setOpen(false)} dropdownRef={ref} variant="pi" />;
  }

  render(<Picker />, { wrapper: Wrapper });
  expect(change).not.toHaveBeenCalled();
  const trigger = screen.getByRole("button", { name: /First/ });
  const openLevels = (model: RegExp) => {
    fireEvent.click(trigger);
    fireEvent.mouseEnter(screen.getByRole("menuitemradio", { name: model }));
    return within(screen.getByRole("menu", { name: /thinking level/ })).getAllByRole("menuitemradio");
  };
  const first = openLevels(/First/);
  expect(first.map(item => item.textContent)).toEqual(["Off", "FutureLevel", "Extra High"]);
  fireEvent.click(first[0]);
  expect(change).toHaveBeenLastCalledWith("off", "user");
  expect(trigger.textContent).toContain("Off");
  const second = openLevels(/Second/);
  expect(second.map(item => item.textContent)).toEqual(["Low", "Max"]);
  fireEvent.click(second[1]);
  expect(change).toHaveBeenLastCalledWith("max", "user");
  expect(trigger.textContent).toContain("Second");
  expect(trigger.textContent).toContain("Max");
  fireEvent.click(trigger);
  const plain = screen.getByRole("menuitemradio", { name: /Plain/ });
  fireEvent.mouseEnter(plain);
  expect(screen.queryByRole("menu", { name: /thinking level/ })).toBeNull();
  fireEvent.click(plain);
  expect(change).toHaveBeenLastCalledWith("", "automatic");
  expect(trigger.textContent).not.toContain("Max");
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

  render(<Picker />, { wrapper: Wrapper });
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
      { permissionProfile: "project-edit", sandboxMode: "read-only" }, change), { wrapper: Wrapper });
    expect(h.result.current.permissionMode).toBe("profile:project-edit");
    await act(() => h.result.current.handlePermissionModeChange("profile:other-project"));
    expect(change).toHaveBeenLastCalledWith({ permissionProfile: "other-project" });
    await act(() => h.result.current.handlePermissionModeChange("workspace-write"));
    expect(change).toHaveBeenLastCalledWith({ permissionProfile: "", sandboxMode: "workspace-write" });
  });

  it("stores the advertised Ultrafast id as a user choice", async () => {
    const change = vi.fn();
    const h = renderHook(() => useProviderModels("codex", "codex", "a", undefined, undefined, { serviceTier: "fast" }, change), { wrapper: Wrapper });
    await act(() => h.result.current.handleServiceTierChange("ultrafast"));
    expect(change).toHaveBeenCalledExactlyOnceWith({ serviceTier: "ultrafast" }, "user");
    await act(() => h.result.current.handleServiceTierChange("invented-tier"));
    expect(change).toHaveBeenCalledOnce();
  });

  it("corrects an unsupported tier on model change without changing new-chat defaults", () => {
    const change = vi.fn();
    const h = renderHook(({ model }) => useProviderModels("codex", "codex", model, undefined, undefined,
      { serviceTier: "ultrafast" }, change), { wrapper: Wrapper, initialProps: { model: "a" } });
    expect(h.result.current.serviceTier).toBe("ultrafast");
    expect(change).not.toHaveBeenCalled();
    h.rerender({ model: "b" });
    expect(change).toHaveBeenCalledExactlyOnceWith({ serviceTier: "default" }, "automatic");
  });

  it.each(["fetching", "error"])("keeps the stored tier while the catalog has an %s state", (state) => {
    catalog.fetching = state === "fetching"; catalog.error = state === "error" ? { message: "Offline" } : undefined;
    const change = vi.fn();
    renderHook(() => useProviderModels("codex", "codex", "b", undefined, undefined, { serviceTier: "ultrafast" }, change), { wrapper: Wrapper });
    expect(change).not.toHaveBeenCalled();
  });
});
