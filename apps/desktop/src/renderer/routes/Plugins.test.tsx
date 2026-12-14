// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter, useLocation } from "react-router-dom";

const mocks = vi.hoisted(() => ({
  finishLoading: undefined as (() => void) | undefined,
  delayCatalog: false,
  renderCatalog: vi.fn(),
  active: "codex",
  loading: false,
  spaces: [] as { providerId: string; isArchived?: boolean }[],
  runtimes: [] as { id: string; isEnabled: boolean }[],
}));
vi.mock("@/hooks/use-active-space", () => ({
  useActiveSpace: () => ({ activeSpace: { providerId: mocks.active }, isLoaded: true }),
}));
vi.mock("@/lib/redux/api/spaceApi", () => ({
  useGetSpacesQuery: () => ({ currentData: mocks.spaces, isLoading: false }),
}));
vi.mock("@/lib/redux/api/providersApi", () => ({
  useGetProvidersByKindQuery: () => ({ currentData: mocks.loading ? undefined : mocks.runtimes, isLoading: mocks.loading }),
}));
vi.mock("@/features/settings/components/provider-plugins", async () => {
  if (mocks.delayCatalog) await new Promise<void>((resolve) => { mocks.finishLoading = resolve; });
  return { default: (props: { providerId: string }) => {
    mocks.renderCatalog(props);
    return <div>Installed plugins for {props.providerId}</div>;
  } };
});
import PluginsPage from "./Plugins";

function Location() {
  return <div data-testid="location">{useLocation().search}</div>;
}

function page(url = "/plugins") {
  return <MemoryRouter initialEntries={[url]}><PluginsPage /><Location /></MemoryRouter>;
}

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  mocks.renderCatalog.mockClear();
  mocks.active = "codex";
  mocks.loading = false;
  mocks.delayCatalog = false;
  mocks.spaces = ["cursor", "codex", "claude_code", "codex"].map((providerId) => ({ providerId }));
  mocks.runtimes = ["cursor", "codex", "claude_code"].map((id) => ({ id, isEnabled: true }));
});

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("Plugins page", () => {
  it("opens the page shell before its plugin content has loaded", async () => {
    mocks.delayCatalog = true;
    render(page());
    expect(screen.getByRole("heading", { name: "Plugins" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "Codex", selected: true })).toBeTruthy();
    expect(screen.getByRole("status").textContent).toBe("Loading plugins…");
    await waitFor(() => expect(mocks.finishLoading).toBeTypeOf("function"));
    await act(async () => mocks.finishLoading!());
    expect(await screen.findByText("Installed plugins for codex")).toBeTruthy();
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.getByRole("heading", { name: "Plugins" })).toBeTruthy();
  });

  it("offers each compatible provider once from a Cursor chat and supports keyboard switching", async () => {
    mocks.active = "cursor";
    render(page());
    expect(screen.getAllByRole("tab")).toHaveLength(2);
    const claude = screen.getByRole("tab", { name: "Claude", selected: true });
    await screen.findByText("Installed plugins for claude_code");
    fireEvent.keyDown(claude, { key: "ArrowRight" });
    const codex = screen.getByRole("tab", { name: "Codex", selected: true });
    expect(codex.getAttribute("aria-controls")).toBe(screen.getByRole("tabpanel", { name: "Codex" }).id);
    expect(screen.getByText("Installed plugins for codex")).toBeTruthy();
    expect(screen.getByTestId("location").textContent).toBe("?provider=codex");
  });

  it("keeps a mention's plugin in its own catalog until the user switches tabs", async () => {
    const url = "/plugins?provider=claude_code&plugin=gmail%40marketplace&source=chat";
    render(page(url));
    await screen.findByText("Installed plugins for claude_code");
    fireEvent.click(screen.getByRole("tab", { name: "Claude", selected: true }));
    expect(screen.getByTestId("location").textContent).toBe(url.slice("/plugins".length));
    fireEvent.click(screen.getByRole("tab", { name: "Codex" }));
    expect(screen.getByTestId("location").textContent).toBe("?provider=codex&source=chat");
    expect(screen.getByText("Installed plugins for codex")).toBeTruthy();
  });

  it("falls back to the only active provider and clears an unavailable provider's plugin", async () => {
    mocks.loading = true;
    mocks.spaces = [{ providerId: "codex", isArchived: true }, { providerId: "claude_code" }];
    const url = "/plugins?provider=codex&plugin=mail";
    const view = render(page(url));
    expect(screen.getByRole("status").textContent).toBe("Loading plugins…");
    expect(mocks.renderCatalog).not.toHaveBeenCalled();
    mocks.loading = false;
    view.rerender(page(url));
    await screen.findByText("Installed plugins for claude_code");
    expect(screen.getByTestId("location").textContent).toBe("?provider=claude_code");
    expect(screen.getAllByRole("tab")).toHaveLength(1);
    expect(screen.getByRole("tab", { name: "Claude", selected: true })).toBeTruthy();
  });

  it("unmounts the catalog if the last compatible provider is disabled", async () => {
    mocks.runtimes.find((item) => item.id === "claude_code")!.isEnabled = false;
    const view = render(page());
    await screen.findByText("Installed plugins for codex");
    expect(screen.getAllByRole("tab")).toHaveLength(1);
    mocks.spaces = [{ providerId: "cursor" }];
    view.rerender(page());
    expect(screen.queryByRole("tablist")).toBeNull();
    expect(screen.queryByText(/Installed plugins/)).toBeNull();
    expect(screen.getByText(/Enable Claude or Codex/)).toBeTruthy();
  });
});
