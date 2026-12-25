import { beforeEach, expect, it, vi } from "vitest";
import { CHANNELS } from "@mains/contracts/channels";
import { emit } from "@mains/backend/ipc-kit/event-bus";
import { showRunFinishedNotification, startPullRequestNotifications } from "./run-notifications";

const mocks = vi.hoisted(() => ({
  show: vi.fn(),
  close: vi.fn(),
  on: vi.fn(),
  getRunById: vi.fn(),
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
vi.mock("@mains/backend/modules/runs", () => ({ runsService: { getRunById: mocks.getRunById } }));

const watchEvent = {
  ref: { owner: "acme", repo: "widget", number: 42 },
  notification: { runId: "watched-chat", title: "Pull request CI failed", body: "acme/widget #42" },
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getRunById.mockResolvedValue({
    id: "watched-chat", providerId: "codex", mode: "developer", workspaceId: "worktree",
    collectionId: null, spaceId: "space", assistantId: null,
  });
});

it("skips the native notification for a canceled run", () => {
  showRunFinishedNotification("run", "canceled");
  expect(mocks.show).not.toHaveBeenCalled();
});

it("opens the watched chat from a native PR notification", async () => {
  const dispose = startPullRequestNotifications();
  try {
    emit(CHANNELS.pullRequests.watchUpdated, watchEvent);
    expect(mocks.show).toHaveBeenCalledOnce();
    expect(mocks.requestWindow).not.toHaveBeenCalled();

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

it("logs a rejected PR notification once and releases the native object", () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const dispose = startPullRequestNotifications();
  try {
    emit(CHANNELS.pullRequests.watchUpdated, watchEvent);
    const fail = mocks.on.mock.calls.find(([event]) => event === "failed")?.[1];
    expect(fail).toBeTypeOf("function");
    fail({}, "Notifications are not allowed for this application");
    fail({}, "Notifications are not allowed for this application");
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      "[runs] Native notification failed:",
      "Notifications are not allowed for this application",
    );
    expect(mocks.getRunById).not.toHaveBeenCalled();
    expect(mocks.requestWindow).not.toHaveBeenCalled();
  } finally {
    dispose();
    warn.mockRestore();
  }
  expect(mocks.close).not.toHaveBeenCalled();
});
