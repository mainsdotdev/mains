// @vitest-environment jsdom

import { PROVIDER_IDS } from "@mains/contracts/provider-ids";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StructuredOutputsModal } from "./structured-outputs-modal";

vi.mock("@/lib/redux/api", () => ({
  useGetProviderByIdQuery: () => ({ data: { config: {} } }),
  useUpdateProviderMutation: () => [vi.fn()],
}));

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    disconnect() {}
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it.each([PROVIDER_IDS.codex, PROVIDER_IDS.claude])(
  "shows an empty property name error only after leaving the field in %s settings",
  async (providerId) => {
    const user = userEvent.setup();
    render(<StructuredOutputsModal isOpen onClose={vi.fn()} providerId={providerId} />);

    await user.click(screen.getByRole("button", { name: "New schema" }));
    const schemaName = screen.getByPlaceholderText("Schema name");
    await user.type(schemaName, "Example schema");

    const addProperty = screen.getByRole("button", { name: "+ Add property" });
    const save = screen.getByRole<HTMLButtonElement>("button", { name: "Save" });
    await user.click(addProperty);

    const propertyName = screen.getByPlaceholderText("Property name");
    expect(propertyName.getAttribute("aria-invalid")).toBeNull();
    expect(save.disabled).toBe(true);

    await user.click(propertyName);
    expect(propertyName.getAttribute("aria-invalid")).toBeNull();
    await user.click(addProperty);

    const secondPropertyName = screen.getAllByPlaceholderText("Property name")[1];
    expect(propertyName.getAttribute("aria-invalid")).toBe("true");
    expect(secondPropertyName.getAttribute("aria-invalid")).toBeNull();

    await user.type(propertyName, "result");
    expect(propertyName.getAttribute("aria-invalid")).toBeNull();
    expect(save.disabled).toBe(true);

    await user.type(secondPropertyName, "count");
    expect(save.disabled).toBe(false);
  },
);
