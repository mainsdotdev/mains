// @vitest-environment jsdom

import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OpenSplitContext } from "@/components/layout/split/context";
import { useOpenChatMention } from "./use-open-chat-mention";

const mocks = vi.hoisted(() => ({ jump: vi.fn(), load: vi.fn(), initiate: vi.fn(), error: vi.fn(), postAction: vi.fn() }));
vi.mock("./use-jump-to-run", () => ({ useJumpToRun: () => mocks.jump }));
vi.mock("@/components/ui", () => ({ toast: { error: mocks.error } }));
vi.mock("@/lib/redux/hooks", () => ({
  useAppDispatch: () => () => ({ unwrap: mocks.load }),
  useAppSelector: (select: (state: unknown) => unknown) => select({ workspace: { composerContextKey: "chat-owner" } }),
}));
vi.mock("@/lib/redux/api/runsApi", () => ({ runsApi: { endpoints: { getRunById: { initiate: mocks.initiate } } } }));

const open = async (runId: string) => {
  const { result } = renderHook(() => useOpenChatMention());
  await act(async () => { await result.current(runId); });
};

beforeEach(() => {
  vi.resetAllMocks();
  mocks.postAction.mockResolvedValue({ success: true });
  vi.stubGlobal("api", { browserChat: { postAction: mocks.postAction } });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("useOpenChatMention", () => {
  it("reopens a mentioned side chat in a pane without replacing the main tab", async () => {
    const openSplit = vi.fn();
    mocks.load.mockResolvedValue({ id: "side", workspaceId: "app", spaceId: "s", sideChatParentId: "main" });
    const { result } = renderHook(() => useOpenChatMention(), { wrapper: ({ children }) =>
      <OpenSplitContext.Provider value={openSplit}>{children}</OpenSplitContext.Provider> });
    await act(async () => { await result.current("side"); });
    expect(openSplit).toHaveBeenCalledWith(expect.objectContaining({ kind: "chat", runId: "side", sideChatParentId: "main" }));
    expect(mocks.jump).not.toHaveBeenCalled();
  });

  it("routes a synced side chat to the replica reader even when a local split is available", async () => {
    const openSplit = vi.fn();
    const side = { id: "side", isReplica: true, workspaceId: "remote", spaceId: "s", sideChatParentId: "main" };
    mocks.load.mockResolvedValue(side);
    const { result } = renderHook(() => useOpenChatMention(), { wrapper: ({ children }) =>
      <OpenSplitContext.Provider value={openSplit}>{children}</OpenSplitContext.Provider> });
    await act(async () => { await result.current("side"); });
    expect(openSplit).not.toHaveBeenCalled();
    expect(mocks.jump).toHaveBeenCalledWith(side);
  });

  it("opens the chat where it lives now", async () => {
    const run = { id: "login", workspaceId: "app", isArchived: false };
    mocks.load.mockResolvedValue(run);
    await open("login");
    expect(mocks.initiate).toHaveBeenCalledWith("login", { subscribe: false, forceRefetch: true });
    expect(mocks.jump).toHaveBeenCalledExactlyOnceWith(run);
    expect(mocks.error).not.toHaveBeenCalled();
  });

  it.each([
    ["deleted", null, "This chat is no longer available"],
    ["archived", { id: "login", isArchived: true }, "This chat is archived"],
  ])("explains a %s chat instead of leaving the page", async (_label, run, message) => {
    mocks.load.mockResolvedValue(run);
    await open("login");
    expect(mocks.jump).not.toHaveBeenCalled();
    expect(mocks.error).toHaveBeenCalledExactlyOnceWith(message);
  });

  it("asks the main window to open the chat from the browser's floating chat", async () => {
    const original = window.location.href;
    window.history.replaceState(null, "", "?browserChatOverlay=1");
    try {
      await open("login");
      expect(mocks.postAction).toHaveBeenCalledExactlyOnceWith({ type: "openChat", ownerKey: "chat-owner", runId: "login" });
      expect(mocks.load).not.toHaveBeenCalled();
      expect(mocks.jump).not.toHaveBeenCalled();
    } finally {
      window.history.replaceState(null, "", original);
    }
  });
});
