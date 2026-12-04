import { CHANNELS } from "@mains/contracts/channels";
import { emit } from "@mains/backend/ipc-kit/event-bus";
import { expect, it, vi } from "vitest";
import { startBridgeNotifications } from "./bridge-notifications";

const mocks = vi.hoisted(() => ({
  on: vi.fn(),
  show: vi.fn(),
  close: vi.fn(),
  requestWindow: vi.fn(),
}));

vi.mock("electron", () => ({
  Notification: class {
    static isSupported() { return true; }
    on = mocks.on;
    show = mocks.show;
    close = mocks.close;
  },
}));
vi.mock("../../windows", () => ({ requestWindow: mocks.requestWindow }));

it("logs a rejected Bridge notification once and releases the native object", () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const dispose = startBridgeNotifications();
  try {
    emit(CHANNELS.bridge.deviceApprovalRequested, { label: "Test Mac", code: "123456" });
    expect(mocks.show).toHaveBeenCalledOnce();
    const fail = mocks.on.mock.calls.find(([event]) => event === "failed")?.[1];
    expect(fail).toBeTypeOf("function");
    fail({}, "Notifications are not allowed for this application");
    fail({}, "Notifications are not allowed for this application");
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      "[bridge] Native notification failed:",
      "Notifications are not allowed for this application",
    );
    expect(mocks.requestWindow).not.toHaveBeenCalled();
  } finally {
    dispose();
    warn.mockRestore();
  }
  expect(mocks.close).not.toHaveBeenCalled();
});
