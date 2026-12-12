// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { CHANNELS } from "@mains/contracts/channels";
import { ok } from "@mains/contracts/service-response";
import { resetTransport, setTransport } from "@/lib/transport";
import type { Pulse } from "@/lib/redux/api/pulseApi";
import { EMPTY_PULSE_FORM, isPulseFormValid, pulseToForm } from "../hooks/use-pulse-form";
import { PulseModal } from "./pulse-modal";

const mocks = vi.hoisted(() => ({ create: vi.fn(), update: vi.fn() }));
vi.mock("@/lib/redux/api/pulseApi", () => ({
  useCreatePulseMutation: () => [mocks.create],
  useUpdatePulseMutation: () => [mocks.update],
}));
vi.mock("@/lib/redux/api/accountApi", () => ({ useGetAccountQuery: () => ({ data: { id: "account" } }) }));
vi.mock("@/hooks/use-mode-config", () => ({ useModeConfig: () => ({ mode: "work" }) }));
vi.mock("@/features/workspace/hooks/use-jump-to-run", () => ({ useJumpToRun: () => vi.fn() }));
vi.mock("./pulse-pickers", () => ({
  CollectionPicker: () => null,
  ProviderPicker: ({ onChange }: { onChange(id: string): void }) => <button onClick={() => onChange("codex")}>Select Codex</button>,
  ModelPicker: ({ onChange }: { onChange(id: string): void }) => <button onClick={() => onChange("codex-model")}>Select model</button>,
  PulseEffortPicker: () => null,
  SchedulePicker: () => <button>Choose schedule</button>,
}));

afterEach(() => { cleanup(); resetTransport(); vi.unstubAllGlobals(); });

it("shows Pulse webhook credentials in the creation wizard before it closes", async () => {
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  const webhook = { url: "https://hooks.example.test/pulse", secret: "test-secret", registered: true };
  const invoke = vi.fn(async () => ok({ available: true, lastDelivery: null, webhook }));
  setTransport({ kind: "test", invoke, status: () => "connected", onStatusChange: () => () => {}, subscribe: () => () => {} });
  mocks.create.mockReturnValue({ unwrap: () => Promise.resolve({ id: "new-pulse" }) });
  const user = userEvent.setup();
  const onClose = vi.fn();
  render(<PulseModal isOpen onClose={onClose} />);

  expect(screen.getByRole("radio", { name: "Scheduled" }).getAttribute("aria-checked")).toBe("true");
  expect(screen.getByRole("button", { name: "Choose schedule" })).toBeTruthy();
  await user.click(screen.getByRole("radio", { name: "Webhook" }));
  expect(screen.queryByRole("button", { name: "Choose schedule" })).toBeNull();
  await user.type(screen.getByLabelText("Automation title"), "New bug report");
  await user.type(screen.getByLabelText("Automation prompt"), "Summarize the incident");
  await user.click(screen.getByRole("button", { name: "Select Codex" }));
  await user.click(screen.getByRole("button", { name: "Select model" }));
  await user.click(screen.getByRole("button", { name: "Add webhook" }));

  expect(await screen.findByLabelText("Webhook URL")).toHaveProperty("value", webhook.url);
  expect(screen.getByLabelText("Webhook secret")).toHaveProperty("type", "password");
  expect(mocks.create).toHaveBeenCalledWith({ accountId: "account", input: expect.objectContaining({ scheduleEnabled: false, model: "codex-model" }) });
  expect(invoke).toHaveBeenCalledExactlyOnceWith(CHANNELS.pulse.configureWebhook, ["new-pulse", true]);
  expect(onClose).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Done" }));
  expect(onClose).toHaveBeenCalledOnce();
});

it("requires an explicit replacement before saving a retired Copilot schedule", () => {
  const pulse = {
    ...EMPTY_PULSE_FORM, title: "Daily report", prompt: "Summarize changes", workspaceId: "repo",
    providerId: "copilot_cli", model: "auto", thinkingMode: true, effortLevel: "high", hour: 14,
  } as Pulse;
  const draft = pulseToForm(pulse);
  expect(draft).toMatchObject({
    title: pulse.title, prompt: pulse.prompt, workspaceId: "repo", hour: 14,
    providerId: "", model: "", thinkingMode: false, effortLevel: "",
  });
  expect(isPulseFormValid(draft)).toBe(false);
  expect(isPulseFormValid({ ...draft, providerId: "codex", model: "new-model" })).toBe(true);
});
