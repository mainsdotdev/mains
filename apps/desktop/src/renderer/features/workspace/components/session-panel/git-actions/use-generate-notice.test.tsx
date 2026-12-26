// @vitest-environment jsdom
import { configureStore } from "@reduxjs/toolkit";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Provider } from "react-redux";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import appSettings from "@/lib/redux/slices/appSettingsSlice";
import { useGenerateNotice } from "./use-generate-notice";

afterEach(cleanup);

function setup() {
  const store = configureStore({ reducer: { appSettings } });
  const run = vi.fn();
  function Form() {
    const { notice, generate } = useGenerateNotice();
    const { pathname, search } = useLocation();
    return <><button onClick={() => generate("codex", run)}>Generate</button><output>{pathname + search}</output>{notice}</>;
  }
  render(<Provider store={store}><MemoryRouter><Form /></MemoryRouter></Provider>);
  const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
  return { store, run, press, seen: () => store.getState().appSettings.textGenerationHintSeen };
}

it("explains the setting once, then generates right away", () => {
  const { run, press, seen } = setup();
  press("Generate");
  expect(screen.getByRole("alertdialog").textContent).toContain("now Codex");
  expect(run).not.toHaveBeenCalled();
  press("Continue");
  expect(run).toHaveBeenCalledOnce();
  expect(seen()).toBe(true);
  press("Generate");
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(run).toHaveBeenCalledTimes(2);
});

it("opens the active provider's settings instead of generating", () => {
  const { run, press, seen } = setup();
  press("Generate");
  press("Open Settings");
  expect(screen.getByRole("status").textContent).toBe("/settings?section=codex&setting=text-generation");
  expect(run).not.toHaveBeenCalled();
  expect(seen()).toBe(true);
});

it("closes on Escape without generating or showing again", () => {
  const { run, press } = setup();
  press("Generate");
  fireEvent.keyDown(screen.getByRole("alertdialog"), { key: "Escape" });
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(run).not.toHaveBeenCalled();
  press("Generate");
  expect(run).toHaveBeenCalledOnce();
});
