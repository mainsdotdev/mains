// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { TextGenerationChoice } from "@mains/contracts/text-generation";
import { getProviderVariant, type ProviderVariant } from "@/lib/provider-variants";
import { TextGenerationSection } from "./text-generation-section";

const mocks = vi.hoisted(() => ({ models: vi.fn(), refetch: vi.fn() }));
vi.mock("@/lib/redux/api/providersApi", () => ({ useGetProviderModelsQuery: mocks.models }));
vi.mock("@/lib/transport", () => ({ appEvents: { providers: { onModelsUpdated: () => () => undefined } } }));

const onChange = vi.fn();
const show = (textGeneration?: TextGenerationChoice, variant: ProviderVariant = "codex") => render(
  <TextGenerationSection agent={getProviderVariant(variant)} config={{ textGeneration }} disabled={false} onChange={onChange} />,
);
const control = (name: string) => screen.queryByRole("button", { name });
const pick = (name: string, option: string | RegExp) => {
  fireEvent.click(control(name)!);
  fireEvent.click(screen.getByRole("option", { name: option }));
};

beforeEach(() => {
  vi.clearAllMocks();
  document.documentElement.style.fontSize = "16px";
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => window.setTimeout(() => callback(0), 0));
  vi.stubGlobal("cancelAnimationFrame", (id: number) => window.clearTimeout(id));
  mocks.models.mockReturnValue({ refetch: mocks.refetch, currentData: [
    { id: "small", displayName: "Small", supportedEffortLevels: ["low", "high"] },
    { id: "large", displayName: "Large", supportedEffortLevels: ["high", "xhigh"] },
    { id: "plain", displayName: "Plain" },
  ] });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("starts on Automatic and saves one model for every text", () => {
  show();
  expect(screen.getAllByRole("button")).toHaveLength(1);
  expect(control("Text generation model")!.textContent).toContain("Automatic");
  pick("Text generation model", "Small");
  expect(onChange).toHaveBeenCalledExactlyOnceWith({ model: "small" });
});

it("keeps only an effort the new model supports", () => {
  show({ model: "small", effort: "high" });
  pick("Text generation model", "Large");
  expect(onChange).toHaveBeenLastCalledWith({ model: "large", effort: "high" });
  pick("Text generation model", "Plain");
  expect(onChange).toHaveBeenLastCalledWith({ model: "plain" });
  pick("Text generation effort", "Low");
  expect(onChange).toHaveBeenLastCalledWith({ model: "small", effort: "low" });
  pick("Text generation effort", "Automatic");
  expect(onChange).toHaveBeenLastCalledWith({ model: "small" });
  pick("Text generation model", /^Automatic/);
  expect(onChange).toHaveBeenLastCalledWith({});
});

it("offers no effort for a model without levels", () => {
  show({ model: "plain" });
  expect(control("Text generation effort")).toBeNull();
});

it("keeps a saved model visible when the provider stops offering it or cannot list models", () => {
  const saved = { model: "retired", effort: "high" };
  const view = show(saved);
  expect(control("Text generation model")!.textContent).toContain("retired (unavailable)");
  expect(control("Text generation effort")!.textContent).toContain("High");
  view.unmount();

  mocks.models.mockReturnValue({ error: "offline", refetch: mocks.refetch });
  show(saved);
  expect(control("Text generation model")!.textContent).not.toContain("unavailable");
  expect(screen.getByRole("alert").textContent).toBe("Could not load Codex models.");
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  expect(mocks.refetch).toHaveBeenCalledOnce();
});

it.each<[ProviderVariant, string]>([
  ["claude", "Haiku 5.5"], ["codex", "GPT 6 Luna"], ["cursor", "Cursor Auto"], ["antigravity", "Gemini Hydrogen"],
])("names the model behind Automatic for %s", (variant, name) => {
  mocks.models.mockReturnValue({ refetch: mocks.refetch, currentData: variant !== "antigravity" ? [] : [
    { id: "gemini-helium", displayName: "Gemini Helium", isDefault: true },
    { id: "gemini-4-hydrogen", displayName: "Gemini Hydrogen", isTextDefault: true },
  ] });
  show(undefined, variant);
  fireEvent.click(control("Text generation model")!);
  expect(screen.getAllByRole("option")[0].textContent).toBe(`Automatic${name}`);
});

it("does not list Cursor's own Auto next to Automatic", () => {
  mocks.models.mockReturnValue({ refetch: mocks.refetch, currentData: [
    { id: "default", displayName: "Auto" }, { id: "grok-4.6", displayName: "Grok 4.6" },
  ] });
  show(undefined, "cursor");
  fireEvent.click(control("Text generation model")!);
  expect(screen.getAllByRole("option")).toHaveLength(2);
  expect(screen.queryByRole("option", { name: "Auto" })).toBeNull();
});
