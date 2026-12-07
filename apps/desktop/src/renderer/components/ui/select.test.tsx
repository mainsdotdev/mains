// @vitest-environment jsdom
import { useState } from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Select from "./select";

const options = [{ value: "react", label: "React" }, { value: "typescript", label: "TypeScript" }, { value: "css", label: "CSS" }];
function Multiple({ onSubmit = vi.fn(), onCreate = (name: string) => name, maxSelected }: {
  onSubmit?: () => void; onCreate?: (name: string) => string; maxSelected?: number;
}) {
  const [value, setValue] = useState<string[]>([]);
  return <form onSubmit={(event) => { event.preventDefault(); onSubmit(); }}>
    <Select aria-label="Topics" multiple value={value} onChange={setValue} options={options}
      placeholder="Choose topics" searchPlaceholder="Search topics" onCreateOption={onCreate} maxSelected={maxSelected} />
    <output aria-label="Selected values">{JSON.stringify(value)}</output>
  </form>;
}
beforeEach(() => {
  document.documentElement.style.fontSize = "16px";
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => window.setTimeout(() => callback(0), 0));
  vi.stubGlobal("cancelAnimationFrame", (id: number) => window.clearTimeout(id));
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("Select", () => {
  it("lets callers override the trigger and portaled dropdown styles independently", () => {
    render(<Select aria-label="Topic" value="react" onChange={vi.fn()} options={options}
      className="bg-primary-100 rounded-2xl" dropdownClassName="bg-primary-200 dark:bg-primary-800 border-0" />);
    const trigger = screen.getByRole("button", { name: "Topic" });
    expect(trigger.classList.contains("bg-primary-100")).toBe(true);
    expect(trigger.classList.contains("bg-[color:color-mix(in_srgb,currentColor_6%,transparent)]")).toBe(false);
    expect(trigger.classList.contains("rounded-2xl")).toBe(true);

    fireEvent.click(trigger);
    const dropdown = screen.getByRole("listbox").closest("[data-dropdown-portal]")!;
    expect(dropdown.classList.contains("bg-primary-200")).toBe(true);
    expect(dropdown.classList.contains("dark:bg-primary-800")).toBe(true);
    expect(dropdown.classList.contains("dark:bg-(--glass-fill-menu)")).toBe(false);
    expect(trigger.classList.contains("bg-primary-200")).toBe(false);
  });

  it("keeps single selection behavior and closes after choosing an option", () => {
    function Single() {
      const [value, setValue] = useState("react");
      return <Select aria-label="Topic" value={value} onChange={setValue} options={options} />;
    }
    render(<Single />);
    fireEvent.click(screen.getByRole("button", { name: "Topic" }));
    fireEvent.click(screen.getByRole("option", { name: "TypeScript" }));
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(screen.getByRole("button", { name: "Topic" }).textContent).toContain("TypeScript");
  });
  it("labels groups and moves keyboard focus directly between their options", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Select aria-label="Topic" value="react" onChange={onChange} options={[
      { ...options[0], group: "Libraries" },
      { ...options[1], group: "Languages" },
      { ...options[2], group: "Languages" },
    ]} />);
    const trigger = screen.getByRole("button", { name: "Topic" });
    await user.click(trigger);
    const library = within(screen.getByRole("group", { name: "Libraries" })).getByRole("option", { name: "React" });
    const language = within(screen.getByRole("group", { name: "Languages" })).getByRole("option", { name: "TypeScript" });
    expect(document.activeElement).toBe(library);
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(language);
    await user.keyboard("{Enter}");
    expect(onChange).toHaveBeenCalledExactlyOnceWith("typescript");
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });
  it("selects and deselects several options without closing the list", () => {
    render(<Multiple />);
    fireEvent.click(screen.getByRole("button", { name: "Topics" }));
    expect(screen.getByRole("listbox").getAttribute("aria-multiselectable")).toBe("true");
    fireEvent.click(screen.getByRole("option", { name: "React" }));
    fireEvent.click(screen.getByRole("option", { name: "TypeScript" }));
    expect(screen.getByRole("option", { name: "React" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("option", { name: "TypeScript" }).getAttribute("aria-selected")).toBe("true");
    fireEvent.click(screen.getByRole("option", { name: "React" }));
    expect(screen.getByLabelText("Selected values").textContent).toBe('["typescript"]');
    expect(screen.getByRole("listbox")).toBeTruthy();
  });
  it("keeps the list attached when its enclosing layout resizes", async () => {
    let resize!: ResizeObserverCallback;
    const observe = vi.fn(), disconnect = vi.fn();
    vi.stubGlobal("ResizeObserver", class {
      constructor(callback: ResizeObserverCallback) { resize = callback; }
      observe = observe;
      disconnect = disconnect;
    });
    const { unmount } = render(<Multiple />);
    const trigger = screen.getByRole("button", { name: "Topics" });
    let bottom = 300;
    vi.spyOn(trigger, "getBoundingClientRect").mockImplementation(() =>
      ({ top: bottom - 32, bottom, left: 80, width: 400 }) as DOMRect);
    fireEvent.click(trigger);
    const dropdown = screen.getByRole("listbox").parentElement!;
    expect(dropdown.style.top).toBe("300px");
    // A centered dialog moves its trigger when content below it changes height.
    bottom = 284;
    expect(observe).toHaveBeenCalledWith(trigger.closest("form"));
    resize([], {} as ResizeObserver);
    await waitFor(() => expect(dropdown.style.top).toBe("284px"));
    unmount();
    expect(disconnect).toHaveBeenCalledOnce();
  });
  it("opens below when the options fit and flips above when space runs out", async () => {
    vi.stubGlobal("innerHeight", 400);
    vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(100);
    render(<Select aria-label="Topic" value="react" onChange={vi.fn()} options={options} />);
    const trigger = screen.getByRole("button", { name: "Topic" });
    let bottom = 275;
    vi.spyOn(trigger, "getBoundingClientRect").mockImplementation(() =>
      ({ top: bottom - 32, bottom, left: 80, width: 200 }) as DOMRect);

    fireEvent.click(trigger);
    const dropdown = screen.getByRole("listbox").parentElement!;
    expect(dropdown.style.top).toBe("275px");
    expect(dropdown.style.maxHeight).toBe("117px");

    bottom = 380;
    fireEvent.resize(window);
    await waitFor(() => expect(dropdown.style.bottom).toBe("52px"));
    expect(dropdown.style.top).toBe("");
    expect(dropdown.style.maxHeight).toBe("240px");
    expect(dropdown.dataset.animationDirection).toBe("up");
    expect(trigger.classList.contains("rounded-b-xl")).toBe(true);
    expect(document.activeElement).toBe(screen.getByRole("option", { name: "React" }));
  });
  it("creates a typed option with Enter and resolves an existing label without creating duplicates", () => {
    const submit = vi.fn(), create = vi.fn((name: string) => name);
    render(<Multiple onSubmit={submit} onCreate={create} />);
    fireEvent.click(screen.getByRole("button", { name: "Topics" }));
    const search = screen.getByRole("searchbox", { name: "Search topics" });
    fireEvent.change(search, { target: { value: "Design" } });
    fireEvent.keyDown(search, { key: "Enter" });
    expect(create).toHaveBeenCalledWith("Design");
    expect((search as HTMLInputElement).value).toBe("");
    fireEvent.change(search, { target: { value: "rEaCt" } });
    fireEvent.keyDown(search, { key: "Enter" });
    expect(create).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText("Selected values").textContent).toBe('["Design","react"]');
    expect(submit).not.toHaveBeenCalled();
  });
  it("clears the search and returns focus without closing the list or changing selection", async () => {
    const user = userEvent.setup();
    render(<Multiple />);
    await user.click(screen.getByRole("button", { name: "Topics" }));
    await user.click(screen.getByRole("option", { name: "React" }));
    const search = screen.getByRole<HTMLInputElement>("searchbox", { name: "Search topics" });
    expect(screen.queryByRole("button", { name: "Clear search" })).toBeNull();
    await user.type(search, "css");
    expect(screen.queryByRole("option", { name: "React" })).toBeNull();

    await user.click(screen.getByRole("button", { name: "Clear search" }));
    expect(search.value).toBe("");
    expect(document.activeElement).toBe(search);
    expect(screen.getByRole("listbox")).toBeTruthy();
    expect(screen.getByRole("option", { name: "React" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.queryByRole("button", { name: "Clear search" })).toBeNull();
  });
  it("supports keyboard selection and Escape without submitting the enclosing form", async () => {
    const user = userEvent.setup(), submit = vi.fn();
    render(<Multiple onSubmit={submit} />);
    const trigger = screen.getByRole("button", { name: "Topics" });
    await user.click(trigger);
    await user.type(screen.getByRole("searchbox", { name: "Search topics" }), "rea");
    await user.keyboard("{ArrowDown} ");
    expect(screen.getByLabelText("Selected values").textContent).toBe('["react"]');
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("listbox")).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(trigger));
    expect(submit).not.toHaveBeenCalled();
  });
  it("enforces the selection limit while allowing removal and another selection", () => {
    render(<Multiple maxSelected={2} />);
    fireEvent.click(screen.getByRole("button", { name: "Topics" }));
    fireEvent.click(screen.getByRole("option", { name: "React" }));
    fireEvent.click(screen.getByRole("option", { name: "TypeScript" }));
    expect((screen.getByRole("option", { name: "CSS" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Remove React" }));
    fireEvent.click(screen.getByRole("option", { name: "CSS" }));
    expect(screen.getByLabelText("Selected values").textContent).toBe('["typescript","css"]');
  });
});
