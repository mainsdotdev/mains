import { expect, it, vi } from "vitest";
import { CHANNELS } from "@mains/contracts/channels";
import { emit } from "@mains/backend/ipc-kit/event-bus";
import { startPullRequestNotifications } from "./run-notifications";

const mocks = vi.hoisted(() => ({
  show: vi.fn(),
  on: vi.fn(),
  getRunById: vi.fn(),
  requestWindow: vi.fn(),
}));
vi.mock("electron", () => ({
  Notification: class {
    static isSupported() { return true; }
    on = mocks.on;
    show = mocks.show;
  },
}));
vi.mock("../../windows", () => ({ requestWindow: mocks.requestWindow }));
vi.mock("@mains/backend/modules/runs", () => ({ runsService: { getRunById: mocks.getRunById } }));

it("opens the watched chat from a native PR notification", async () => {
  const dispose = startPullRequestNotifications();
  try {
    emit(CHANNELS.pullRequests.watchUpdated, {
      ref: { owner: "acme", repo: "widget", number: 42 },
      notification: { runId: "watched-chat", title: "Pull request CI failed", body: "acme/widget #42" },
    });
    expect(mocks.show).toHaveBeenCalledOnce();
    expect(mocks.requestWindow).not.toHaveBeenCalled();

    mocks.getRunById.mockResolvedValue({
      id: "watched-chat", providerId: "codex", mode: "developer", workspaceId: "worktree",
      collectionId: null, spaceId: "space", assistantId: null,
    });
    const click = mocks.on.mock.calls.find(([event]) => event === "click")?.[1];
    expect(click).toBeTypeOf("function");
    click();
    await vi.waitFor(() => expect(mocks.requestWindow).toHaveBeenCalledWith({
      kind: "openRun", localBackend: true, run: {
        runId: "watched-chat", providerId: "codex", mode: "developer", workspaceId: "worktree",
        collectionId: null, spaceId: "space", assistantId: null,
      },
    }));
  } finally {
    dispose();
  }
});
