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
