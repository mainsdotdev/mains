// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { CHANNELS } from "@mains/contracts/channels";
import { PROVIDER_IDS } from "@mains/contracts/provider-ids";
import type { GitHubWebhookRequest } from "@mains/contracts/pulse-webhooks";
import { ok } from "@mains/contracts/service-response";
import { resetTransport, setTransport } from "@/lib/transport";
import type { Pulse } from "@/lib/redux/api/pulseApi";
import { EMPTY_PULSE_FORM, isPulseFormValid, pulseToForm } from "../hooks/use-pulse-form";
import { PULSE_TEMPLATES } from "../templates";
import { PulseModal } from "./pulse-modal";

const mocks = vi.hoisted(() => ({ create: vi.fn(), update: vi.fn(), calendar: false }));
vi.mock("@/lib/redux/api/pulseApi", () => ({
  useCreatePulseMutation: () => [mocks.create],
  useUpdatePulseMutation: () => [mocks.update],
  useGetRoutineScheduleSupportQuery: () => ({ currentData: { pulseCalendar: mocks.calendar } }),
}));
vi.mock("@/lib/redux/api/accountApi", () => ({ useGetAccountQuery: () => ({ data: { id: "account" } }) }));
vi.mock("@/lib/redux/api/providersApi", () => ({
  useGetEnabledProvidersQuery: () => ({ data: [
    { id: PROVIDER_IDS.codex, displayName: "Codex" },
    { id: PROVIDER_IDS.antigravity, displayName: "Antigravity" },
  ] }),
  useGetProviderModelsQuery: (id: string) => ({
    currentData: id === PROVIDER_IDS.antigravity
      ? [{ id: "hydrogen", displayName: "Hydrogen", supportedEffortLevels: ["high"] }]
      : id === PROVIDER_IDS.codex ? [{ id: "codex-model", displayName: "Codex model" }] : [],
  }),
}));
vi.mock("@/features/workspace/hooks/use-jump-to-run", () => ({ useJumpToRun: () => vi.fn() }));
vi.mock("./pulse-pickers", async (importOriginal) => ({
  ...await importOriginal<typeof import("./pulse-pickers")>(),
  CollectionPicker: () => <button>Select collection</button>,
  WorkspacePicker: ({ onChange }: { onChange(id: string): void }) => <button onClick={() => onChange("workspace")}>Select workspace</button>,
  SchedulePicker: () => <button>Choose schedule</button>,
}));

const originalScroll = HTMLElement.prototype.scrollIntoView;
afterEach(() => {
  cleanup();
  resetTransport();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  mocks.calendar = false;
  if (originalScroll) HTMLElement.prototype.scrollIntoView = originalScroll;
  else Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
});

async function selectProviderModel(user: ReturnType<typeof userEvent.setup>, provider: string, model: string) {
  await user.click(screen.getByRole("button", { name: "Provider" }));
  await user.click(screen.getByRole("menuitemradio", { name: provider }));
  await user.click(screen.getByRole("button", { name: "Model" }));
  await user.click(screen.getByRole("menuitemradio", { name: model }));
}

function savedPulse(overrides: Partial<Pulse> = {}): Pulse {
  return {
    ...EMPTY_PULSE_FORM,
    id: "saved-pulse", accountId: "account", title: "Daily report", prompt: "Summarize changes",
    providerId: "codex", model: "codex-model", mode: "work", timezone: "Europe/Istanbul",
    workspaceId: null, collectionId: null, effortLevel: null, isActive: true, lastRunAt: null,
    nextRunAt: null, lastRunId: null, lastError: null, createdAt: new Date(), updatedAt: new Date(),
    ...overrides,
  };
}

it("shows Pulse webhook credentials in the creation wizard before it closes", async () => {
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  const webhook = { url: "https://hooks.example.test/pulse", secret: "test-secret", registered: true };
  const github = { url: "https://hooks.example.test/github", secret: "github-test-secret" };
  const invoke = vi.fn(async (channel: string, args: unknown[]) => {
    if (channel === CHANNELS.pulse.githubWebhook) {
      const request = args[1] as GitHubWebhookRequest;
      return ok({ webhook: request.action === "save" ? { ...github, ...request.filter } : null });
    }
    return ok({ available: true, lastDelivery: null, webhook });
  });
  setTransport({ kind: "test", invoke, status: () => "connected", onStatusChange: () => () => {}, subscribe: () => () => {} });
  mocks.create.mockReturnValue({ unwrap: () => Promise.resolve({ id: "new-pulse" }) });
  const user = userEvent.setup();
  const onClose = vi.fn();
  render(<PulseModal isOpen mode="work" onClose={onClose} />);

  const headerIcon = () => screen.getByRole("heading", { name: "New pulse" }).parentElement?.querySelector("svg");
  expect(screen.getByRole("radio", { name: "Scheduled" }).getAttribute("aria-checked")).toBe("true");
  expect(screen.getByRole("button", { name: "Select collection" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Choose schedule" })).toBeTruthy();
  expect(headerIcon()?.getAttribute("stroke")).toBeNull();
  await user.click(screen.getByRole("radio", { name: "Webhook" }));
  expect(screen.queryByRole("button", { name: "Choose schedule" })).toBeNull();
  expect(headerIcon()?.getAttribute("stroke")).toBe("currentColor");
  await user.type(screen.getByLabelText("Automation title"), "New bug report");
  await user.type(screen.getByLabelText("Automation prompt"), "Summarize the incident");
  await selectProviderModel(user, "Codex", "Codex model");
  await user.click(screen.getByRole("button", { name: "Add webhook" }));

  expect(await screen.findByLabelText("Webhook URL")).toHaveProperty("value", webhook.url);
  expect(screen.getByLabelText("Webhook secret")).toHaveProperty("type", "password");
  expect(mocks.create).toHaveBeenCalledWith({ accountId: "account", input: expect.objectContaining({ scheduleEnabled: false, model: "codex-model" }) });
  expect(invoke).toHaveBeenCalledExactlyOnceWith(CHANNELS.pulse.configureWebhook, ["new-pulse", true]);
  await user.click(screen.getByRole("button", { name: "GitHub webhook" }));
  await user.click(await screen.findByRole("button", { name: "GitHub event" }));
  await user.type(screen.getByRole("searchbox", { name: "Search GitHub events" }), "pull_request");
  await user.click(screen.getByRole("option", { name: "pull_request" }));
  const actions = screen.getByRole("button", { name: "Actions (optional)" });
  await user.click(actions);
  await user.click(screen.getByRole("option", { name: "opened" }));
  await user.click(screen.getByRole("option", { name: "reopened" }));
  expect(screen.getByRole("option", { name: "reopened" }).getAttribute("aria-selected")).toBe("true");
  await user.click(actions);
  await user.click(screen.getByRole("button", { name: "Enable GitHub webhook" }));
  expect(await screen.findByLabelText("GitHub webhook URL")).toHaveProperty("value", github.url);
  expect(screen.getByLabelText("GitHub webhook secret")).toHaveProperty("type", "password");
  expect(invoke).toHaveBeenLastCalledWith(CHANNELS.pulse.githubWebhook, ["new-pulse", {
    action: "save", filter: { event: "pull_request", actions: ["opened", "reopened"] },
  }]);
  await user.click(screen.getByRole("button", { name: "GitHub event" }));
  await user.click(screen.getByRole("option", { name: "push" }));
  expect(actions).toHaveProperty("disabled", true);
  await user.click(screen.getByRole("button", { name: "Save filter" }));
  expect(invoke).toHaveBeenLastCalledWith(CHANNELS.pulse.githubWebhook, ["new-pulse", {
    action: "save", filter: { event: "push", actions: [] },
  }]);
  expect(onClose).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Done" }));
  expect(onClose).toHaveBeenCalledOnce();
});

it("creates a Code Pulse with the selected Antigravity model, effort and workspace", async () => {
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  mocks.create.mockReturnValue({ unwrap: async () => ({ id: "new-pulse" }) });
  const user = userEvent.setup();
  render(<PulseModal isOpen mode="developer" onClose={vi.fn()} />);

  expect(screen.queryByRole("button", { name: "Select collection" })).toBeNull();
  await user.type(screen.getByLabelText("Automation title"), "Release check");
  await user.type(screen.getByLabelText("Automation prompt"), "Summarize changes");
  await user.click(screen.getByRole("button", { name: "Select workspace" }));
  await selectProviderModel(user, "Antigravity", "Hydrogen");
  await user.click(screen.getByRole("button", { name: "Off" }));
  await user.click(screen.getByRole("menuitemradio", { name: "High" }));
  await user.click(screen.getByRole("button", { name: "Create" }));

  expect(mocks.create).toHaveBeenCalledWith({ accountId: "account", input: expect.objectContaining({
    mode: "developer", workspaceId: "workspace", collectionId: null,
    providerId: PROVIDER_IDS.antigravity, model: "hydrogen", thinkingMode: true, effortLevel: "high",
  }) });
});

it.each(["work", "chat"] as const)("excludes Antigravity from %s Pulses", async (mode) => {
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  const user = userEvent.setup();
  render(<PulseModal isOpen mode={mode} onClose={vi.fn()} />);
  await user.click(screen.getByRole("button", { name: "Provider" }));
  expect(screen.getByRole("menuitemradio", { name: "Codex" })).toBeTruthy();
  expect(screen.queryByRole("menuitemradio", { name: "Antigravity" })).toBeNull();
});

it("requires an explicit replacement before saving a retired Copilot schedule", () => {
  const pulse = savedPulse({
    mode: "developer", workspaceId: "repo",
    providerId: "copilot_cli", model: "auto", thinkingMode: true, effortLevel: "high", hour: 14,
  });
  const draft = pulseToForm(pulse);
  expect(draft).toMatchObject({
    title: pulse.title, prompt: pulse.prompt, workspaceId: "repo", hour: 14,
    providerId: "", model: "", thinkingMode: false, effortLevel: "",
  });
  expect(isPulseFormValid(draft)).toBe(false);
  expect(isPulseFormValid({ ...draft, providerId: "codex", model: "new-model" })).toBe(true);
});

it("saves a calendar schedule with the selected start date, interval, weekdays and time", async () => {
  HTMLElement.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  mocks.calendar = true;
  mocks.create.mockReturnValue({ unwrap: async () => ({ id: "new-pulse" }) });
  const user = userEvent.setup();
  render(<PulseModal isOpen mode="work" onClose={vi.fn()} />);
  await user.type(screen.getByLabelText("Automation title"), "Release check");
  await user.type(screen.getByLabelText("Automation prompt"), "Summarize changes");
  await selectProviderModel(user, "Codex", "Codex model");

  const startDate = screen.getByRole("combobox", { name: "Start date" });
  await user.click(startDate);
  expect(await screen.findByRole("dialog", { name: "Calendar" })).toBeTruthy();
  await user.clear(startDate);
  await user.type(startDate, "08.01.2090", { skipClick: true });
  await user.click(screen.getByRole("button", { name: "Repeat interval" }));
  await user.click(await screen.findByRole("option", { name: "2" }));
  await user.click(screen.getByRole("button", { name: "Repeat unit" }));
  await user.click(await screen.findByRole("option", { name: "weeks" }));
  await user.click(screen.getByRole("button", { name: "Thursday" }));
  await user.click(screen.getByRole("button", { name: "Time" }));
  await user.click(await screen.findByRole("option", { name: "4:15 PM" }));
  await user.click(screen.getByRole("button", { name: "Create" }));

  expect(mocks.create).toHaveBeenCalledWith({ accountId: "account", input: expect.objectContaining({
    mode: "work", providerId: "codex", frequency: "weekly", hour: 16, minute: 15, dayOfWeek: 1,
    schedule: { startDate: "2090-01-08", interval: 2, daysOfWeek: [1, 4] },
  }) });
});

it.each([true, false])("edits a schedule-only Pulse without the footer toggle (schedule enabled: %s)", async (scheduleEnabled) => {
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  setTransport({
    kind: "test", invoke: vi.fn(async () => ok({ available: false })),
    status: () => "connected", onStatusChange: () => () => {}, subscribe: () => () => {},
  });
  const schedule = { startDate: "2025-01-31", interval: 2, daysOfWeek: [] };
  const pulse = savedPulse({ frequency: "monthly", schedule, hasWebhook: false, scheduleEnabled });
  mocks.update.mockReturnValue({ unwrap: async () => pulse });
  const user = userEvent.setup();
  render(<PulseModal isOpen mode="work" pulse={pulse} onClose={vi.fn()} />);

  expect(screen.queryByRole("region", { name: "Webhook" })).toBeNull();
  expect(screen.queryByRole("switch", { name: "Scheduled runs" })).toBeNull();
  if (!scheduleEnabled) await user.click(screen.getByRole("button", { name: "Enable schedule" }));
  expect(screen.getByRole("combobox", { name: "Start date" })).toHaveProperty("value", "31.01.2025");
  await user.type(screen.getByLabelText("Automation title"), " updated");
  await user.click(screen.getByRole("button", { name: "Save" }));
  expect(mocks.update).toHaveBeenCalledWith({ id: pulse.id, input: expect.objectContaining({
    title: "Daily report updated", timezone: "Europe/Istanbul", frequency: "monthly", schedule, scheduleEnabled: true,
  }) });
});

it.each([false, true])("lets saved webhooks be managed without adding triggers (scheduled runs: %s)", async (scheduleEnabled) => {
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  const webhook = { url: "https://hooks.example.test/pulse", secret: "test-secret", registered: true };
  const invoke = vi.fn(async (channel: string) => ok({
    available: true, lastDelivery: null, webhook: channel === CHANNELS.pulse.configureWebhook ? null : webhook,
  }));
  setTransport({ kind: "test", invoke, status: () => "connected", onStatusChange: () => () => {}, subscribe: () => () => {} });
  const pulse = savedPulse({ hasWebhook: true, scheduleEnabled });
  const user = userEvent.setup();
  render(<PulseModal isOpen mode="work" pulse={pulse} onClose={vi.fn()} />);

  const headerIcon = screen.getByRole("heading", { name: "Edit automation" }).parentElement?.querySelector("svg");
  expect(headerIcon?.getAttribute("stroke")).toBe("currentColor");
  expect(await screen.findByLabelText("Webhook URL")).toHaveProperty("value", webhook.url);
  expect(!!screen.queryByRole("switch", { name: "Scheduled runs" })).toBe(scheduleEnabled);
  expect(!!screen.queryByRole("button", { name: "Choose schedule" })).toBe(scheduleEnabled);

  await user.click(screen.getByRole("button", { name: "Remove webhook" }));
  await waitFor(() => expect(screen.queryByRole("region", { name: "Webhook" })).toBeNull());
  expect(invoke).toHaveBeenCalledWith(CHANNELS.pulse.configureWebhook, [pulse.id, false]);
  expect(screen.queryByRole("button", { name: "Add webhook" })).toBeNull();
});

it("uses a Monday–Friday weekly schedule for weekday templates without offering weekday as a unit", async () => {
  HTMLElement.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  mocks.calendar = true;
  mocks.create.mockReturnValue({ unwrap: async () => ({ id: "new-pulse" }) });
  const user = userEvent.setup();
  const template = PULSE_TEMPLATES.find(item => item.id === "standup-summary");
  render(<PulseModal isOpen mode="work" initialTemplate={template} onClose={vi.fn()} />);

  const unit = screen.getByRole("button", { name: "Repeat unit" });
  expect(unit.textContent).toBe("week");
  await user.click(unit);
  await screen.findByRole("listbox");
  expect(screen.getAllByRole("option").map(option => option.textContent)).toEqual(["hour", "day", "week", "month"]);
  await user.keyboard("{Escape}");
  await user.click(screen.getByRole("button", { name: "Time" }));
  await user.click(await screen.findByRole("option", { name: "9:30 AM" }));
  await selectProviderModel(user, "Codex", "Codex model");
  await user.click(screen.getByRole("button", { name: "Create" }));

  expect(mocks.create).toHaveBeenCalledWith({ accountId: "account", input: expect.objectContaining({
    frequency: "weekly", hour: 9, minute: 30, dayOfWeek: 1,
    schedule: expect.objectContaining({ interval: 1, daysOfWeek: [1, 2, 3, 4, 5] }),
  }) });
});
