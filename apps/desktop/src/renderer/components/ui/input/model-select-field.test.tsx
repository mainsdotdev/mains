// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ModelSelectField } from "./model-select-dropdown";

afterEach(cleanup);

function openField() {
  const change = vi.fn();
  render(<ModelSelectField aria-label="Model" placeholder="Choose a model" variant="claude"
    model="Haiku" models={["Haiku", "Sonnet"]} effortLevel=""
    modelEffortLevelsByModel={{ Haiku: [], Sonnet: ["medium", "xhigh"] }} onModelChange={change} />);
  const trigger = screen.getByRole("button", { name: "Model" });
  fireEvent.click(trigger);
  return { change, trigger };
}

it("searches and commits a model and its advertised effort in one keyboard selection", () => {
  const { change, trigger } = openField();
  const search = screen.getByRole("searchbox");
  fireEvent.change(search, { target: { value: "son" } });
  expect(screen.queryByRole("menuitemradio", { name: "Haiku" })).toBeNull();
  fireEvent.keyDown(search, { key: "ArrowDown" });
  const menu = screen.getByRole("menu", { name: "Sonnet effort level" });
  expect(within(menu).getAllByRole("menuitemradio").map(item => item.textContent)).toEqual(["Medium", "Extra High"]);
  fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" });
  fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
  expect(document.activeElement).toBe(within(menu).getByRole("menuitemradio", { name: "Extra High" }));
  expect(change).not.toHaveBeenCalled();
  fireEvent.click(document.activeElement!);
  expect(change).toHaveBeenCalledExactlyOnceWith("Sonnet", "xhigh");
  expect(document.activeElement).toBe(trigger);
  expect(screen.queryByRole("menu")).toBeNull();
});

it.each([
  ["pi", "thinking level"],
  ["opencode", "effort level"],
] as const)("keeps the %s provider in the group and out of the level menu heading", (variant, label) => {
  const model = "anthropic/Claude Fable 5";
  const change = vi.fn();
  render(<ModelSelectField aria-label="Model" placeholder="Choose a model" variant={variant}
    model={model} models={[model]} effortLevel=""
    modelEffortLevelsByModel={{ [model]: ["high"] }} onModelChange={change} />);
  fireEvent.click(screen.getByRole("button", { name: "Model" }));
  expect(screen.getByText("Anthropic")).toBeTruthy();
  fireEvent.mouseEnter(screen.getByRole("menuitemradio", { name: "Claude Fable 5" }));
  const menu = screen.getByRole("menu", { name: `Claude Fable 5 ${label}` });
  expect(within(menu).getByText("Claude Fable 5")).toBeTruthy();
  expect(menu.textContent).not.toContain("Anthropic");
  fireEvent.click(within(menu).getByRole("menuitemradio", { name: "High" }));
  expect(change).toHaveBeenCalledExactlyOnceWith(model, "high");
});

it("omits composer-only thinking controls and dismisses both panels without a selection", () => {
  const { change, trigger } = openField();
  fireEvent.mouseEnter(screen.getByRole("menuitemradio", { name: "Haiku" }));
  expect(screen.getAllByRole("menu")).toHaveLength(1);
  fireEvent.mouseEnter(screen.getByRole("menuitemradio", { name: "Sonnet" }));
  expect(screen.getAllByRole("menu")).toHaveLength(2);
  fireEvent.mouseDown(document.body);
  expect(screen.queryByRole("menu")).toBeNull();
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
  expect(change).not.toHaveBeenCalled();
});
