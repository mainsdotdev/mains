// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Assistant } from "@mains/contracts/assistants";
import type { Pulse } from "@/lib/redux/api/pulseApi";
import { AssistantRoutines } from "./assistant-routines";
import { CHANNELS } from "@mains/contracts/channels";
import { fail, ok } from "@mains/contracts/service-response";
import { resetTransport, setTransport } from "@/lib/transport";

const mocks = vi.hoisted(() => ({ pulses: [] as Pulse[] | undefined, error: undefined as unknown, create: vi.fn(), update: vi.fn(), toggle: vi.fn(), run: vi.fn(), remove: vi.fn(), refetch: vi.fn() }));
vi.mock("@/lib/redux/api/pulseApi", () => ({
  useGetPulsesQuery: () => ({ currentData: mocks.pulses, error: mocks.error, refetch: mocks.refetch }),
  useCreateAssistantRoutineMutation: () => [mocks.create, {}], useUpdatePulseMutation: () => [mocks.update, {}],
  useTogglePulseMutation: () => [mocks.toggle, {}], useRunPulseNowMutation: () => [mocks.run, {}], useDeletePulseMutation: () => [mocks.remove, {}],
}));
vi.mock("@/lib/redux/api", () => ({
  useListWorkspacesQuery: () => ({ currentData: [
    { id: "repo", accountId: "account", projectId: "project", name: "feat/ios" },
    { id: "website-root", accountId: "account", projectId: "website", name: "website" },
    { id: "website-worktree", accountId: "account", projectId: "website", name: "preview worktree" },
    { id: "foreign", accountId: "foreign", name: "Foreign" },
    { id: "archived", accountId: "account", name: "Archived", isArchived: true },
    { id: "replica", accountId: "account", name: "Replica", isReplica: true },
  ] }),
  useListWorkspaceGitStatesQuery: () => ({ currentData: [
    { workspaceId: "website-root", branch: "main" },
    { workspaceId: "website-worktree", branch: "feat/preview" },
  ] }),
  useListProjectsQuery: () => ({ currentData: [
    { id: "project", accountId: "account", name: "Mains" },
    { id: "website", accountId: "account", name: "website" },
  ] }),
}));
const assistant = { id: "assistant", accountId: "account", name: "Release", providerId: "codex", model: "fixed-model" } as Assistant;
const pulse = { id: "routine", accountId: "account", assistantId: "assistant", title: "Release digest", prompt: "Check and report release readiness", frequency: "daily", hour: 9, minute: 0, dayOfWeek: null, timezone: "Europe/Istanbul", mode: "work", workspaceId: null, isActive: true, nextRunAt: new Date("2026-11-17T06:00:00Z"), lastRunId: "last-chat", lastAssignmentStatus: "completed" } as Pulse;
const originalScroll = HTMLElement.prototype.scrollIntoView;
beforeEach(() => {
  for (const method of [mocks.create, mocks.update, mocks.toggle, mocks.run, mocks.remove]) method.mockReset().mockReturnValue({ unwrap: () => Promise.resolve({}) });
  mocks.refetch.mockReset(); mocks.pulses = []; mocks.error = undefined;
  HTMLElement.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
});
afterEach(() => { cleanup(); resetTransport(); vi.unstubAllGlobals(); if (originalScroll) HTMLElement.prototype.scrollIntoView = originalScroll; else Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView"); });

describe("assistant routines", () => {
  it("adds a webhook and copies its separate URL and secret from routine settings", async () => {
    const user = userEvent.setup();
    mocks.pulses = [{ ...pulse, scheduleEnabled: false }];
    const webhook = { url: "https://bridge.example.test/hooks/pulse/test", secret: "webhook-test-secret", registered: true };
    const invoke = vi.fn(async (channel: string) => ok({ available: true, lastDelivery: null,
      webhook: channel === CHANNELS.pulse.configureWebhook ? webhook : null }));
    setTransport({ kind: "test", invoke, status: () => "connected", onStatusChange: () => () => {}, subscribe: () => () => {} });
    const view = render(<AssistantRoutines assistant={assistant} onOpenChat={vi.fn()} />);
    try {
      await user.click(screen.getByRole("button", { name: pulse.title }));
      await user.click(screen.getByRole("button", { name: `Edit ${pulse.title}` }));
      const triggers = within(screen.getByRole("region", { name: "Triggers" }));
      expect(triggers.queryByRole("group", { name: "Routine schedule" })).toBeNull();
      await user.click(triggers.getByRole("switch", { name: "Scheduled runs" }));
      expect(triggers.getByRole("group", { name: "Routine schedule" })).toBeTruthy();
      await user.click(await triggers.findByRole("button", { name: "Add webhook" }));
      await user.click(await screen.findByRole("button", { name: "Copy URL" }));
      expect(await navigator.clipboard.readText()).toBe(webhook.url);
      expect((screen.getByLabelText("Webhook secret") as HTMLInputElement).type).toBe("password");
      await user.click(screen.getByRole("button", { name: "Copy secret" }));
      expect(await navigator.clipboard.readText()).toBe(webhook.secret);
      const requestExample = triggers.getByRole("button", { name: "Request example", expanded: false });
      expect(triggers.queryByRole("region", { name: "Webhook request example" })).toBeNull();
      await user.click(requestExample);
      expect(requestExample.getAttribute("aria-expanded")).toBe("true");
      expect(triggers.getByRole("region", { name: "Webhook request example" }).textContent).toContain("Authorization: Bearer <secret>");
      expect(invoke).toHaveBeenCalledWith(CHANNELS.pulse.configureWebhook, [pulse.id, true]);
    } finally { view.unmount(); resetTransport(); }
  });

  it("sends a real webhook test and opens the dispatched chat from delivery history", async () => {
    const user = userEvent.setup();
    mocks.pulses = [pulse];
    const webhook = { url: "https://hooks.example.test/hooks/pulse/test", secret: "webhook-test-secret", registered: true };
    const earlierDelivery = { id: "earlier-delivery", status: "failed", receivedAt: Date.parse("2026-11-18T10:00:00Z"),
      error: "The webhook event could not be read.", runId: null };
    const testDelivery = { id: "test-delivery", status: "started", receivedAt: Date.parse("2026-11-18T10:05:00Z"),
      error: null, runId: "test-chat" };
    let sent = false;
    const invoke = vi.fn(async (channel: string, _args: unknown[]) => {
      if (channel === CHANNELS.pulse.sendWebhookTest) {
        sent = true;
        return ok({ deliveryId: testDelivery.id });
      }
      return ok({ available: true, canSendTest: true, webhook,
        lastDelivery: earlierDelivery, recentDeliveries: sent ? [testDelivery, earlierDelivery] : [earlierDelivery] });
    });
    setTransport({ kind: "test", invoke, status: () => "connected", onStatusChange: () => () => {}, subscribe: () => () => {} });
    const onOpenChat = vi.fn();
    render(<AssistantRoutines assistant={assistant} onOpenChat={onOpenChat} />);

    await user.click(screen.getByRole("button", { name: pulse.title }));
    await user.click(screen.getByRole("button", { name: `Edit ${pulse.title}` }));
    const sendTest = await screen.findByRole("button", { name: "Send test event" });
    expect(screen.getByText("A test event starts a real run.")).toBeTruthy();
    await user.click(sendTest);
    expect(invoke.mock.calls.filter(([channel]) => channel === CHANNELS.pulse.sendWebhookTest))
      .toEqual([[CHANNELS.pulse.sendWebhookTest, [pulse.id]]]);
    expect(await screen.findByText("Test event accepted by the relay.")).toBeTruthy();
    const history = within(screen.getByRole("list", { name: "Recent deliveries" }));
    await history.findByText("Test event · Dispatched");
    const rows = history.getAllByRole("listitem");
    expect(rows).toHaveLength(2);
    expect(within(rows[0]).getByText("Test event · Dispatched")).toBeTruthy();
    expect(within(rows[1]).getByText(earlierDelivery.error)).toBeTruthy();
    await user.click(within(rows[0]).getByRole("button", { name: "Open chat" }));
    expect(onOpenChat).toHaveBeenCalledExactlyOnceWith(testDelivery.runId);
  });

  it("creates a Work routine from the shared form with the assistant's identity", async () => {
    const user = userEvent.setup();
    render(<AssistantRoutines assistant={assistant} onOpenChat={vi.fn()} />);
    expect(screen.getByText(/No routines yet/)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "New routine" }));
    await user.type(screen.getByLabelText("Routine name"), "Daily digest");
    await user.type(screen.getByLabelText("Task and completion criteria"), "Summarize decisions and cite their sources");
    await user.click(screen.getByRole("button", { name: "Create routine" }));
    await waitFor(() => expect(mocks.create).toHaveBeenCalledWith({ accountId: "account", assistantId: "assistant", input: expect.objectContaining({ mode: "work", workspaceId: null, title: "Daily digest", prompt: "Summarize decisions and cite their sources", frequency: "daily", hour: 9, minute: 0, scheduleEnabled: true, timezone: expect.any(String) }) }));
    await waitFor(() => expect(screen.queryByRole("form", { name: "New routine" })).toBeNull());
  });

  it("creates a webhook-only routine and retries registration without saving a second routine", async () => {
    const user = userEvent.setup();
    const webhook = { url: "https://hooks.example.test/hooks/pulse/new", secret: "webhook-test-secret", registered: true };
    const invoke = vi.fn().mockResolvedValueOnce(fail("Relay unavailable"))
      .mockResolvedValueOnce(ok({ available: true, lastDelivery: null, webhook }));
    setTransport({ kind: "test", invoke, status: () => "connected", onStatusChange: () => () => {}, subscribe: () => () => {} });
    mocks.create.mockReturnValue({ unwrap: () => Promise.resolve({ ...pulse, scheduleEnabled: false, nextRunAt: null }) });
    render(<AssistantRoutines assistant={assistant} onOpenChat={vi.fn()} />);

    await user.click(screen.getByRole("button", { name: "New routine" }));
    await user.click(screen.getByRole("radio", { name: "Webhook" }));
    expect(screen.queryByRole("group", { name: "Routine schedule" })).toBeNull();
    expect((screen.getByRole("button", { name: "Add webhook" }) as HTMLButtonElement).disabled).toBe(true);
    await user.type(screen.getByLabelText("Routine name"), "Incoming bugs");
    await user.type(screen.getByLabelText("Task and completion criteria"), "Triage the reported bug");
    await user.click(screen.getByRole("button", { name: "Add webhook" }));
    expect(await screen.findByRole("alert")).toHaveProperty("textContent", "Relay unavailable");
    expect(mocks.create).toHaveBeenCalledWith({ accountId: "account", assistantId: assistant.id,
      input: expect.objectContaining({ title: "Incoming bugs", scheduleEnabled: false }) });
    expect(invoke).toHaveBeenCalledWith(CHANNELS.pulse.configureWebhook, [pulse.id, true]);

    await user.click(screen.getByRole("button", { name: "Retry registration" }));
    await user.click(await screen.findByRole("button", { name: "Copy URL" }));
    expect(await navigator.clipboard.readText()).toBe(webhook.url);
    await user.click(screen.getByRole("button", { name: "Copy secret" }));
    expect(await navigator.clipboard.readText()).toBe(webhook.secret);
    expect(mocks.create).toHaveBeenCalledOnce();
    expect(invoke.mock.calls).toEqual(Array.from({ length: 2 }, () => [CHANNELS.pulse.configureWebhook, [pulse.id, true]]));
    await user.click(screen.getByRole("button", { name: "Done" }));
    expect(screen.queryByRole("region", { name: "Webhook setup" })).toBeNull();
  });
  it("shows project names and active branches and saves the selected worktree", async () => {
    const user = userEvent.setup();
    render(<AssistantRoutines assistant={assistant} onOpenChat={vi.fn()} />);
    await user.click(screen.getByRole("button", { name: "New routine" }));
    await user.type(screen.getByLabelText("Routine name"), "Weekly release check");
    await user.type(screen.getByLabelText("Task and completion criteria"), "Run checks and report blockers");
    await user.click(screen.getByRole("button", { name: "Run in" }));
    for (const name of ["Foreign", "Archived", "Replica"]) expect(screen.queryByRole("option", { name })).toBeNull();
    expect(await screen.findByRole("option", { name: "Work (no workspace)" })).toBeTruthy();
    expect(screen.getByRole("option", { name: "Mains / feat/ios" })).toBeTruthy();
    expect(screen.getByRole("option", { name: "website main" })).toBeTruthy();
    const worktree = screen.getByRole("option", { name: "website feat/preview" });
    expect(worktree.querySelector('svg[aria-hidden="true"]')).toBeTruthy();
    await user.click(worktree);
    expect(screen.getByRole("button", { name: "Run in" }).textContent).toContain("website feat/preview");
    await user.click(within(screen.getByRole("group", { name: "Routine schedule" })).getByRole("button"));
    await user.click(screen.getByRole("button", { name: "Frequency" }));
    await user.click(await screen.findByRole("option", { name: "Weekly" }));
    await user.click(screen.getByRole("button", { name: "Create routine" }));
    await waitFor(() => expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({ input: expect.objectContaining({ mode: "developer", workspaceId: "website-worktree", frequency: "weekly", dayOfWeek: 1 }) })));
  });
  it("replaces the edited card in place and restores it on cancel", async () => {
    mocks.pulses = [
      { ...pulse, id: "before", title: "Morning check" },
      pulse,
      { ...pulse, id: "after", title: "Evening check" },
    ];
    const user = userEvent.setup();
    render(<AssistantRoutines assistant={assistant} onOpenChat={vi.fn()} />);
    const before = screen.getByRole("article", { name: "Morning check" });
    const after = screen.getByRole("article", { name: "Evening check" });

    await user.click(screen.getByRole("button", { name: pulse.title }));
    await user.click(screen.getByRole("button", { name: `Edit ${pulse.title}` }));

    const form = screen.getByRole("form", { name: "Edit routine" });
    expect(screen.queryByRole("article", { name: pulse.title })).toBeNull();
    expect(before.nextElementSibling).toBe(form);
    expect(form.nextElementSibling).toBe(after);

    await user.click(within(form).getByRole("button", { name: "Cancel" }));
    const restored = screen.getByRole("article", { name: pulse.title });
    expect(screen.queryByRole("form", { name: "Edit routine" })).toBeNull();
    expect(before.nextElementSibling).toBe(restored);
    expect(restored.nextElementSibling).toBe(after);
    expect(within(restored).getByRole("button", { name: pulse.title, expanded: true })).toBeTruthy();
  });

  it("opens the queued routine's chat when the matching assignment creates it", async () => {
    mocks.pulses = [{ ...pulse, lastAssignmentId: "previous-task" }];
    const newAssignment = { ...pulse, lastAssignmentId: "new-task", lastAssignmentStatus: "queued" };
    mocks.run.mockReturnValueOnce({ unwrap: async () => ({ ...newAssignment, lastRunId: null }) });
    const user = userEvent.setup();
    const openChat = vi.fn();
    const panel = <AssistantRoutines assistant={assistant} onOpenChat={openChat} />;
    const view = render(panel);

    await user.click(screen.getByRole("button", { name: pulse.title }));
    await user.click(screen.getByRole("button", { name: "Run now" }));
    expect(await screen.findByText("Task queued. Its chat will open when it starts.")).toBeTruthy();
    expect(openChat).not.toHaveBeenCalled();

    mocks.pulses = [{ ...pulse, lastAssignmentId: "previous-task", lastRunId: "an-unrelated-chat" }];
    view.rerender(<AssistantRoutines assistant={assistant} onOpenChat={openChat} />);
    expect(openChat).not.toHaveBeenCalled();

    mocks.pulses = [{ ...newAssignment, lastRunId: "new-chat", lastAssignmentStatus: "running" }];
    view.rerender(<AssistantRoutines assistant={assistant} onOpenChat={openChat} />);
    expect(openChat).toHaveBeenCalledExactlyOnceWith("new-chat");
    expect(screen.queryByText("Task queued. Its chat will open when it starts.")).toBeNull();
  });

  it("discloses routine details and actions independently from the pause switch", async () => {
    mocks.pulses = [pulse, { ...pulse, id: "other", assistantId: "other-assistant", title: "Other assistant" }, { ...pulse, id: "foreign", accountId: "foreign", title: "Foreign account" }];
    mocks.run.mockReturnValueOnce({ unwrap: async () => ({ ...pulse, lastAssignmentId: "new-task", lastRunId: "new-chat" }) });
    const user = userEvent.setup(), openChat = vi.fn();
    render(<AssistantRoutines assistant={assistant} onOpenChat={openChat} />);
    expect(screen.queryByRole("article", { name: "Other assistant" })).toBeNull();
    expect(screen.queryByRole("article", { name: "Foreign account" })).toBeNull();
    const summary = screen.getByRole("button", { name: pulse.title });
    expect(summary.getAttribute("aria-expanded")).toBe("false");
    expect(within(summary).getByText("Daily at 9:00 AM")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Run now" })).toBeNull();
    await user.click(screen.getByRole("switch", { name: "Pause Release digest" }));
    expect(mocks.toggle).toHaveBeenCalledWith({ id: "routine", isActive: false });
    expect(summary.getAttribute("aria-expanded")).toBe("false");
    summary.focus();
    await user.keyboard("{Enter}");
    expect(summary.getAttribute("aria-expanded")).toBe("true");
    expect(within(screen.getByRole("group", { name: "Routine details" })).getByText(pulse.prompt)).toBeTruthy();
    await user.click(summary);
    expect(screen.queryByRole("group", { name: "Routine details" })).toBeNull();
    await user.click(summary);
    await user.click(screen.getByRole("button", { name: "Run now" }));
    expect(mocks.run).toHaveBeenCalledWith("routine");
    expect(openChat).toHaveBeenCalledExactlyOnceWith("new-chat");
    await user.click(screen.getByRole("button", { name: "Open last chat" }));
    expect(openChat).toHaveBeenCalledWith("last-chat");
    await user.click(screen.getByRole("button", { name: "Edit Release digest" }));
    await user.clear(screen.getByLabelText("Routine name"));
    await user.type(screen.getByLabelText("Routine name"), "Updated digest");
    await user.click(screen.getByRole("button", { name: "Save routine" }));
    await waitFor(() => expect(mocks.update).toHaveBeenCalledWith({ id: "routine", input: expect.objectContaining({ title: "Updated digest", timezone: "Europe/Istanbul" }) }));
    expect(screen.queryByRole("form", { name: "Edit routine" })).toBeNull();
    expect(screen.getByRole("article", { name: pulse.title })).toBeTruthy();
    expect(mocks.update.mock.calls[0][0].input).not.toHaveProperty("assistantId");
    expect(mocks.update.mock.calls[0][0].input).not.toHaveProperty("model");
    await user.click(screen.getByRole("button", { name: "Delete Release digest" }));
    expect(mocks.remove).not.toHaveBeenCalled();
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(mocks.remove).toHaveBeenCalledWith("routine"));
  });
  it("preserves the routine draft after a save failure", async () => {
    mocks.create.mockReturnValue({ unwrap: () => Promise.reject({ error: "Scheduler unavailable" }) });
    const user = userEvent.setup();
    render(<AssistantRoutines assistant={assistant} onOpenChat={vi.fn()} />);
    await user.click(screen.getByRole("button", { name: "New routine" }));
    await user.type(screen.getByLabelText("Routine name"), "Keep this draft");
    await user.type(screen.getByLabelText("Task and completion criteria"), "Check the release");
    await user.click(screen.getByRole("button", { name: "Create routine" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Scheduler unavailable");
    expect((screen.getByLabelText("Routine name") as HTMLInputElement).value).toBe("Keep this draft");
  });
  it("offers load retry and prevents starting archived assistants", async () => {
    mocks.pulses = undefined; mocks.error = { error: "Connection lost" };
    const user = userEvent.setup();
    render(<AssistantRoutines assistant={{ ...assistant, isArchived: true }} onOpenChat={vi.fn()} />);
    expect(screen.getByRole("alert").textContent).toContain("Connection lost");
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(mocks.refetch).toHaveBeenCalledOnce();
    expect((screen.getByRole("button", { name: "New routine" }) as HTMLButtonElement).disabled).toBe(true);
  });
});
