// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { useRef, useState } from "react";
import { ModelSelectDropdown } from "@/components/ui";
import { configureStore } from "@reduxjs/toolkit";
import { Provider } from "react-redux";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RateLimitInfo } from "../../../../shared/adapter.types";
import type { Space } from "../../../../shared/space";

const mocks = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@/lib/transport", () => ({
  getTransport: () => ({ invoke: mocks.invoke }),
}));
import { baseApi } from "@/lib/redux/api/baseApi";
import { CHANNELS } from "@mains/contracts/channels";
import ComposerProviderList from "./composer-provider-list";

const spaces: Space[] = [
  {
    id: "claude-space",
    name: "Claude",
    providerId: "claude_code",
    icon: "icon:claude",
  },
  { id: "codex-space", name: "Codex", providerId: "codex", icon: "icon:codex" },
  { id: "cursor-space", name: "Cursor", providerId: "cursor", icon: "icon:cursor" },
  { id: "opencode-space", name: "OpenCode", providerId: "opencode", icon: "icon:opencode" },
  {
    id: "copilot-space",
    name: "Copilot",
    providerId: "copilot_cli",
    icon: "icon:copilot",
  },
] as Space[];
const stores: ReturnType<typeof makeStore>[] = [];
function makeStore() {
  return configureStore({
    reducer: { [baseApi.reducerPath]: baseApi.reducer },
    middleware: (getDefaultMiddleware) =>
      getDefaultMiddleware().concat(baseApi.middleware),
  });
}
function renderSelector() {
  const store = makeStore();
  stores.push(store);
  const onSpaceChange = vi.fn();
  render(
    <Provider store={store}>
      <ComposerProviderList
        spaces={spaces}
        activeSpaceId={spaces[0].id}
        onSpaceChange={onSpaceChange}
      />
    </Provider>,
  );
  return { onSpaceChange };
}
async function advance(ms = 300) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}
async function hover(name: string) {
  fireEvent.mouseEnter(screen.getByRole("button", { name }));
  await advance();
  await advance(50);
}

beforeEach(() => {
  vi.useFakeTimers();
  mocks.invoke.mockReset().mockResolvedValue({ success: true, data: null });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
});
afterEach(() => {
  cleanup();
  stores
    .splice(0)
    .forEach((store) => store.dispatch(baseApi.util.resetApiState()));
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("switches provider without closing an empty model menu and selects from the new catalog", () => {
  const store = makeStore();
  stores.push(store);
  const select = vi.fn();
  function Picker() {
    const [spaceId, setSpace] = useState(spaces[0].id);
    const [open, setOpen] = useState(false);
    const ref = useRef<HTMLDivElement>(null);
    const codex = spaceId === spaces[1].id;
    return <ModelSelectDropdown renderProviders={() => (
      <ComposerProviderList spaces={spaces.slice(0, 2)} activeSpaceId={spaceId} onSpaceChange={setSpace} />
    )} variant={codex ? "codex" : "claude"} model="" models={codex ? ["Test model"] : []}
      modelEffortLevelsByModel={{}} onModelChange={select} thinkingMode={false} effortLevel=""
      onEffortLevelChange={vi.fn()} onThinkingModeToggle={vi.fn()} isOpen={open}
      onToggle={() => setOpen(!open)} onClose={() => setOpen(false)} dropdownRef={ref} />;
  }
  render(<Provider store={store}><Picker /></Provider>);
  fireEvent.click(screen.getByText("No models found"));
  const menu = screen.getByRole("menu", { name: "Model selection" });
  const icons = within(menu).getByRole("group", { name: "Providers" });
  // An SVG may supply its own title. Only the icons should be visible.
  expect(within(icons).queryAllByText(/Claude|Codex/, { ignore: "svg, svg *" })).toHaveLength(0);
  for (const button of within(icons).getAllByRole("button")) {
    expect(button.querySelector("svg")).toBeTruthy();
  }
  expect(menu.style.height).toBe("240px");
  expect(within(icons).getByRole("button", { name: "Claude" }).getAttribute("aria-pressed")).toBe("true");
  expect(screen.getByRole("status").textContent).toBe("No models available");
  fireEvent.click(screen.getByRole("button", { name: "Codex" }));
  expect(screen.getByRole("menu", { name: "Model selection" })).toBe(menu);
  expect(menu.style.height).toBe("240px");
  expect(within(icons).getByRole("button", { name: "Codex" }).getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(screen.getByRole("menuitemradio", { name: "Test model" }));
  expect(select).toHaveBeenCalledWith("Test model");
  expect(screen.queryByRole("menu")).toBeNull();
});

it("keeps an inactive model and effort on its trigger and explains the status only on hover", async () => {
  const store = makeStore();
  stores.push(store);
  const handoff = vi.fn();
  function Picker() {
    const [open, setOpen] = useState(false);
    const ref = useRef<HTMLDivElement>(null);
    return <ModelSelectDropdown providerInactive isLoading variant="codex" model="GPT Astra"
      renderProviders={() => <ComposerProviderList spaces={[spaces[0]]} activeSpaceId={spaces[1].id} handoff onSpaceChange={handoff} />}
      models={["Stale catalog"]} modelEffortLevelsByModel={{}} onModelChange={vi.fn()}
      thinkingMode effortLevel="high" onEffortLevelChange={vi.fn()} onThinkingModeToggle={vi.fn()}
      isOpen={open} onToggle={() => setOpen(!open)} onClose={() => setOpen(false)} dropdownRef={ref} />;
  }
  render(<Provider store={store}><Picker /></Provider>);
  const trigger = screen.getByRole("button", { name: /GPT Astra\s*High/i });
  expect(screen.queryByText(/disabled/i)).toBeNull();
  fireEvent.mouseEnter(trigger);
  await advance();
  expect(screen.getByRole("tooltip").textContent).toContain("Codex is disabled");
  fireEvent.mouseLeave(trigger);
  fireEvent.click(trigger);
  expect(screen.queryByRole("menuitemradio")).toBeNull();
  expect(screen.queryByRole("button", { name: "Codex" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Handoff to Claude" }));
  expect(handoff).toHaveBeenCalledExactlyOnceWith("claude-space");
});

describe("space usage hover cards", () => {
  it("loads only after hovering and preserves space selection", async () => {
    const { onSpaceChange } = renderSelector();
    expect(mocks.invoke).not.toHaveBeenCalled();
    fireEvent.mouseEnter(screen.getByRole("button", { name: "Claude" }));
    await advance(200);
    expect(mocks.invoke).not.toHaveBeenCalled();
    await advance(100);
    expect(mocks.invoke).toHaveBeenCalledExactlyOnceWith(
      CHANNELS.providers.getRateLimits,
      ["claude_code"],
    );
    expect(screen.getByRole("tooltip").id).toBe("space-usage-claude-space");
    fireEvent.click(screen.getByRole("button", { name: "Claude" }));
    await advance();
    expect(onSpaceChange).toHaveBeenCalledWith("claude-space");
    expect(screen.queryByRole("tooltip")).toBeNull();
  });

  it("shows a loading state, then Claude windows with remaining quotas and reset times", async () => {
    let resolve!: (value: unknown) => void;
    mocks.invoke.mockReturnValue(
      new Promise((done) => {
        resolve = done;
      }),
    );
    renderSelector();
    await hover("Claude");
    expect(screen.getByRole("status").textContent).toBe(
      "Loading usage limits…",
    );
    const limits: RateLimitInfo = {
      primary: {
        label: "Current session",
        usedPercent: 99.4,
        resetsAt: 1900000000,
      },
      secondary: { label: "Weekly", usedPercent: 80 },
    };
    await act(async () => {
      resolve({ success: true, data: limits });
    });
    await advance(50);
    expect(screen.getByText(`${(0.6).toLocaleString()}% left`)).toBeTruthy();
    expect(screen.getByText("20% left")).toBeTruthy();
    expect(screen.getByText(/^Resets /)).toBeTruthy();
    expect(
      screen
        .getByRole("progressbar", { name: "Current session" })
        .getAttribute("aria-valuenow"),
    ).toBe("0.6");
  });

  it("uses the hovered provider and retains separate Codex allowance buckets", async () => {
    mocks.invoke.mockResolvedValue({
      success: true,
      data: {
        rateLimitsByLimitId: {
          codex: { primary: { usedPercent: 30, windowDurationMins: 300 } },
          base_model_inference: {
            secondary: { usedPercent: 15, windowDurationMins: 10080 },
          },
        },
      },
    });
    renderSelector();
    await hover("Codex");
    expect(mocks.invoke).toHaveBeenCalledExactlyOnceWith(
      CHANNELS.providers.getRateLimits,
      ["codex", "summary"],
    );
    const card = within(screen.getByRole("tooltip"));
    expect(card.getByText("Advanced usage")).toBeTruthy();
    expect(card.getByText("Model Reserve")).toBeTruthy();
    expect(card.getByText("5 hour usage limit")).toBeTruthy();
    expect(card.getByText("Weekly usage limit")).toBeTruthy();
    expect(card.getByText("70% left")).toBeTruthy();
    expect(card.getByText("85% left")).toBeTruthy();
  });

  it("shows Cursor’s remaining plan quota and reset time", async () => {
    mocks.invoke.mockResolvedValue({ success: true, data: {
      primary: { label: "Weekly usage limit", usedPercent: 42.5, resetsAt: 1900000000 },
    } });
    renderSelector();
    await hover("Cursor");

    expect(mocks.invoke).toHaveBeenCalledExactlyOnceWith(CHANNELS.providers.getRateLimits, ["cursor"]);
    const card = within(screen.getByRole("tooltip"));
    expect(card.getByText(`${(57.5).toLocaleString()}% left`)).toBeTruthy();
    expect(card.getByText(/^Resets /)).toBeTruthy();
    expect(card.getByRole("progressbar", { name: "Weekly usage limit" }).getAttribute("aria-valuenow")).toBe("57.5");
  });

  it("shows all of the OpenCode Go quota windows on the OpenCode card", async () => {
    const resetsAt = 1900000000;
    mocks.invoke.mockResolvedValue({ success: true, data: {
      limitId: "opencode-go", rateLimitsByLimitId: {
        rolling: { primary: { label: "5 hour usage limit", usedPercent: 30, resetsAt } },
        weekly: { primary: { label: "Weekly usage limit", usedPercent: 100, resetsAt } },
        monthly: { primary: { label: "Monthly usage limit", usedPercent: 50, resetsAt } },
      },
    } });
    renderSelector();
    await hover("OpenCode");

    expect(mocks.invoke).toHaveBeenCalledExactlyOnceWith(CHANNELS.providers.getRateLimits, ["opencode"]);
    const card = within(screen.getByRole("tooltip"));
    expect(card.getByText("Go usage limits")).toBeTruthy();
    expect(card.getAllByRole("progressbar").map((bar) => bar.getAttribute("aria-valuenow"))).toEqual(["70", "0", "50"]);
    expect(card.getAllByText(/^Resets /)).toHaveLength(3);
  });

  it("polls only summaries on hover and renders finite and unlimited Codex spending", async () => {
    const cap = { used: "1.50", limit: "30", remainingPercent: 95, resetsAt: 1810000000 };
    mocks.invoke.mockResolvedValue({ success: true, data: {
      rateLimitsByLimitId: {
        codex: { individualLimit: { ...cap, unit: "usd" } },
        base_model_inference: { individualLimit: { ...cap, limit: "unlimited", remainingPercent: 100 }, spendControlReached: true },
      },
      rateLimitResetCredits: { availableCount: 1, detailsSkipped: true },
    } });
    renderSelector();
    expect(mocks.invoke).not.toHaveBeenCalled();
    await hover("Codex");
    const card = within(screen.getByRole("tooltip"));
    expect(card.getByText("$1.50 of $30.00 used")).toBeTruthy();
    expect(card.getByText("1.50 credits used")).toBeTruthy();
    expect(card.getByText("95% left")).toBeTruthy();
    expect(card.getByText("Unlimited")).toBeTruthy();
    expect(card.getAllByRole("progressbar")).toHaveLength(1);
    expect(card.queryByText("100% left")).toBeNull();
    expect(card.queryByText("Limit reached")).toBeNull();
    expect(card.queryByText("Use reset")).toBeNull();
    await advance(60_100);
    expect(mocks.invoke.mock.calls).toEqual([
      [CHANNELS.providers.getRateLimits, ["codex", "summary"]],
      [CHANNELS.providers.getRateLimits, ["codex", "summary"]],
    ]);
  });

  it("labels retired spaces without requesting usage from the removed provider", async () => {
    renderSelector();
    await hover("Copilot");
    expect(screen.getByText("Copilot · Read-only history")).toBeTruthy();
    expect(mocks.invoke).not.toHaveBeenCalled();
  });

  it.each([
    [{ success: true, data: null }, "No usage data available"],
    [{ success: false, error: "Unavailable" }, "Couldn’t load usage limits"],
  ])(
    "distinguishes missing data and failed requests",
    async (response, message) => {
      mocks.invoke.mockResolvedValue(response);
      renderSelector();
      await hover("Claude");
      expect(screen.getByRole("status").textContent).toBe(message);
      expect(screen.queryByRole("progressbar")).toBeNull();
    },
  );

  it("supports focus and Escape and reuses recent data on the next hover", async () => {
    renderSelector();
    const button = screen.getByRole("button", { name: "Claude" });
    fireEvent.focus(button);
    await advance();
    expect(button.getAttribute("aria-describedby")).toBe(
      screen.getByRole("tooltip").id,
    );
    fireEvent.keyDown(button, { key: "Escape" });
    await advance();
    expect(screen.queryByRole("tooltip")).toBeNull();
    await hover("Claude");
    expect(screen.getByRole("tooltip")).toBeTruthy();
    expect(mocks.invoke).toHaveBeenCalledTimes(1);
  });
});
