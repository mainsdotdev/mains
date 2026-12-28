// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { CHANNELS } from "@mains/contracts/channels";
import type { ToolApprovalRequest } from "@mains/contracts/runs";
import { PaneVisibleContext } from "@/hooks/pane-context";
import { resetTransport, setTransport } from "@/lib/transport";
import { useShownRequest, useWaitingChatCount } from "./use-waiting-chats";

afterEach(() => {
  cleanup();
  resetTransport();
});

function Count() {
  return <output>{useWaitingChatCount()}</output>;
}
function Shown({ runId }: { runId: string }) {
  useShownRequest(runId);
  return null;
}
function App({ shown, visible = true }: { shown?: string; visible?: boolean }) {
  return <><Count /><PaneVisibleContext value={visible}>{shown && <Shown runId={shown} />}</PaneVisibleContext></>;
}
const request = (runId: string, requestId: string): ToolApprovalRequest =>
  ({ runId, requestId, kind: "tool_approval", toolName: "Bash", timestamp: 1 });

it("counts waiting chats, not requests, and only those the user cannot see", async () => {
  const listeners = new Map<string, (payload: unknown) => void>();
  setTransport({
    kind: "test",
    status: () => "connected",
    onStatusChange: () => () => {},
    invoke: async () => ({ success: true, data: [request("background", "1"), request("background", "2")] }),
    subscribe(channel, listener) {
      listeners.set(channel, listener);
      return () => { listeners.delete(channel); };
    },
  });
  const emit = (channel: string, payload: unknown) => act(() => listeners.get(channel)?.(payload));
  const count = () => screen.getByRole("status").textContent;

  const { rerender } = render(<App />);
  await act(async () => {});
  expect(count()).toBe("1");

  rerender(<App shown="open" />);
  emit(CHANNELS.runs.toolApprovalRequest, request("open", "3"));
  expect(count()).toBe("1");
  rerender(<App shown="open" visible={false} />);
  expect(count()).toBe("2");
  rerender(<App shown="background" />);
  expect(count()).toBe("1");

  emit(CHANNELS.runs.toolApprovalResolved, { requestId: "3" });
  expect(count()).toBe("0");
});
