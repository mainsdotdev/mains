// @vitest-environment jsdom

import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  mode: "developer" as "developer" | "work" | "chat",
  transport: { kind: "ipc", invoke: vi.fn() },
  dispatch: vi.fn(),
  execute: vi.fn(),
  fork: vi.fn(),
  continue: vi.fn(),
  getById: vi.fn(),
  createRealtimeConversation: vi.fn(),
  getAccount: vi.fn(),
}));

vi.mock("@/lib/transport", () => ({
  getTransport: () => mocks.transport,
  appApi: {
    account: { get: mocks.getAccount },
    runs: {
      execute: mocks.execute,
      fork: mocks.fork,
      continue: mocks.continue,
      getById: mocks.getById,
      createRealtimeConversation: mocks.createRealtimeConversation,
      canResume: vi.fn(),
    },
  },
}));
vi.mock("../lib/conversation-settings-writer", () => ({ waitForConversationSettings: vi.fn().mockResolvedValue(undefined) }));

vi.mock("@/components/ui", () => ({
  toast: { error: vi.fn() },
}));

vi.mock("@/lib/redux/hooks", () => ({
  useAppDispatch: () => mocks.dispatch,
}));

vi.mock("@/lib/redux/api", () => ({
  workspaceApi: {
    util: { invalidateTags: vi.fn() },
  },
}));

vi.mock("@/hooks/use-active-space", () => ({
  useActiveSpace: () => ({
    activeSpaceId: "space-1",
    activeSpace: { id: "space-1", mode: mocks.mode },
  }),
}));

import { useRunOperations } from "./use-run-operations";

beforeEach(() => {
  mocks.transport = { kind: "ipc", invoke: vi.fn() };
  mocks.mode = "developer";
  mocks.dispatch.mockReset();
  mocks.execute.mockReset();
  mocks.fork.mockReset().mockResolvedValue({ success: true, data: { runId: "branch" } });
  mocks.continue.mockReset();
  mocks.continue.mockResolvedValue({ success: true, data: { runId: "run-1", resumed: true } });
  mocks.getById.mockResolvedValue({ success: true, data: null });
  mocks.createRealtimeConversation.mockReset();
  mocks.createRealtimeConversation.mockResolvedValue({ success: true, data: { runId: "voice-run" } });
  mocks.execute.mockResolvedValue({
    success: true,
    data: { runId: "run-1" },
  });
  mocks.getAccount.mockReset();
  mocks.getAccount.mockResolvedValue({
    success: true,
    data: { id: "account-1" },
  });
});

function renderOperations(sideChatParentId?: string) {
  return renderHook(() =>
    useRunOperations({
      sideChatParentId,
      registerNewRun: async (runId) => runId,
      loadRunDetails: vi.fn(),
      onRunUpdated: vi.fn(),
    }),
  );
}

describe("side chat creation", () => {
  it("keeps the workspace and sends the parent id only on a supporting host", async () => {
    mocks.transport = { kind: "ws", invoke: vi.fn().mockResolvedValueOnce({ success: true, data: { capabilities: [] } })
      .mockResolvedValueOnce({ success: true, data: { capabilities: ["sideChats"] } }) };
    const { result } = renderOperations("active-parent");
    const send = () => result.current.executeRun("Explain this", "project", "codex");
    await act(async () => { expect(await send()).toBeNull(); });
    expect(mocks.execute).not.toHaveBeenCalled();
    await act(async () => { expect(await send()).toBe("run-1"); });
    expect(mocks.execute).toHaveBeenCalledWith(expect.objectContaining({
      sideChatParentId: "active-parent", workspaceId: "project", mode: "developer",
    }));
  });
});

describe("forking a conversation", () => {
  it("never lets an older host discard a Claude message boundary", async () => {
    const capabilities = ["idleConversationFork"];
    mocks.transport = { kind: "ws", invoke: vi.fn().mockResolvedValue({ success: true, data: { capabilities } }) };
    const { result } = renderOperations();
    const target = { lastMessageArtifactId: 35 };
    await act(async () => { expect(await result.current.forkRun("original", target)).toBeNull(); });
    expect(mocks.fork).not.toHaveBeenCalled();
    capabilities.push("claudeMessageFork");
    await act(async () => { expect(await result.current.forkRun("original", target)).toBe("branch"); });
    expect(mocks.fork.mock.calls).toEqual([[{ sourceRunId: "original", accountId: "account-1", lastMessageArtifactId: 35 }]]);
    expect(mocks.execute).not.toHaveBeenCalled();
  });

  it("does not let an older remote host turn a bounded fork into an automatic send", async () => {
    mocks.transport = { kind: "ws", invoke: vi.fn().mockResolvedValue({ success: true, data: { capabilities: ["runs"] } }) };
    const { result } = renderOperations();
    await act(async () => { expect(await result.current.forkRun("original", "turn-1")).toBeNull(); });
    expect(mocks.fork).not.toHaveBeenCalled();
  });

  it("forwards an exact boundary to an idle-fork capable server", async () => {
    mocks.transport = { kind: "ws", invoke: vi.fn().mockResolvedValue({ success: true, data: { capabilities: ["idleConversationFork"] } }) };
    const { result } = renderOperations();
    await act(async () => { expect(await result.current.forkRun("original", "turn-1")).toBe("branch"); });
    expect(mocks.fork.mock.calls).toEqual([[{ sourceRunId: "original", accountId: "account-1", lastTurnId: "turn-1" }]]);
  });

  it.each(["turn-1", undefined])("opens the selected branch without submitting a prompt (%s)", async (lastTurnId) => {
    const { result } = renderOperations();
    await act(async () => { expect(await result.current.forkRun("original", lastTurnId)).toBe("branch"); });
    expect(mocks.fork.mock.calls).toEqual([[{ sourceRunId: "original", accountId: "account-1", ...(lastTurnId ? { lastTurnId } : {}) }]]);
    expect(mocks.execute).not.toHaveBeenCalled();
    expect(mocks.continue).not.toHaveBeenCalled();
  });
});

describe("useRunOperations collection payload", () => {
  it("sends Atlas page identity separately from the user's first and follow-up messages", async () => {
    mocks.mode = "work";
    const { result } = renderOperations();
    await act(async () => {
      await result.current.executeRun("hi", undefined, "codex", undefined, undefined, [], undefined, undefined, undefined, undefined, "page-1");
      await result.current.continueRun("run-1", "expand this", undefined, undefined, [], undefined, undefined, undefined, "page-1");
    });
    expect(mocks.execute).toHaveBeenCalledWith(expect.objectContaining({ goal: "hi", atlasPageId: "page-1" }));
    expect(mocks.continue).toHaveBeenCalledWith(expect.objectContaining({ message: "expand this", atlasPageId: "page-1" }));
  });

  it("carries local prompt identity through execute and ordinary continue without queue acceptance fields", async () => {
    const { result } = renderOperations();
    await act(async () => {
      await result.current.executeRun("Hello", "workspace-1", "codex", undefined, undefined, [], undefined, undefined, undefined, "local-start");
      await result.current.continueRun("run-1", "Hello again", undefined, undefined, [], undefined, undefined, "local-continue");
    });
    expect(mocks.execute).toHaveBeenCalledWith(expect.objectContaining({ clientPromptId: "local-start" }));
    expect(mocks.continue).toHaveBeenCalledWith(expect.objectContaining({ clientPromptId: "local-continue" }));
    expect(mocks.continue.mock.calls[0][0]).not.toHaveProperty("clientUserMessageId");
  });

  it("reports failed voice preparation without starting a text run and allows a retry", async () => {
    mocks.createRealtimeConversation.mockResolvedValueOnce({ success: false, error: "Codex is not enabled" });
    const { result } = renderOperations();
    await act(async () => { expect(await result.current.createVoiceConversation("workspace-1")).toBeNull(); });
    expect(result.current.error).toBe("Codex is not enabled");
    expect(result.current.isLoading).toBe(false);
    await act(async () => { expect(await result.current.createVoiceConversation("workspace-1")).toBe("voice-run"); });
    expect(result.current.error).toBeNull();
    expect(mocks.execute).not.toHaveBeenCalled();
  });

  it("creates an empty voice conversation with draft settings without executing a prompt", async () => {
    const { result } = renderOperations();
    const settings = { model: "selected-model", config: { modelReasoningEffort: "ultra" } };
    let runId: string | null = null;
    await act(async () => {
      runId = await result.current.createVoiceConversation("workspace-1", "stale-collection", ["/tmp"], settings);
    });
    expect(runId).toBe("voice-run");
    expect(mocks.createRealtimeConversation).toHaveBeenCalledWith({
      accountId: "account-1", spaceId: "space-1", mode: "developer", workspaceId: "workspace-1", collectionId: undefined,
      additionalDirectories: ["/tmp"], conversationSettings: settings,
    });
    expect(mocks.execute).not.toHaveBeenCalled();
  });

  it("keeps collection membership and omits a stale workspace for fresh Work voice", async () => {
    mocks.mode = "work";
    const { result } = renderOperations();
    await act(async () => {
      await result.current.createVoiceConversation("stale-workspace", "collection-1");
    });
    expect(mocks.createRealtimeConversation).toHaveBeenCalledWith(expect.objectContaining({
      workspaceId: undefined, collectionId: "collection-1", spaceId: "space-1", mode: "work",
    }));
    expect(mocks.execute).not.toHaveBeenCalled();
  });

  it("omits a stale Work/Chat collection when starting a Developer run", async () => {
    const { result } = renderOperations();

    await act(async () => {
      await result.current.executeRun(
        "Fix the bug",
        "/tmp/workspace",
        "claude_code",
        undefined,
        undefined,
        undefined,
        "collection-from-work-mode",
      );
    });

    expect(mocks.execute).toHaveBeenCalledWith(
      expect.objectContaining({
        collectionId: undefined,
        spaceId: "space-1",
        workspaceId: "/tmp/workspace",
      }),
    );
    expect(mocks.execute.mock.calls[0][0]).not.toHaveProperty("additionalDirectories");
  });

  it("keeps collection membership for a Work run", async () => {
    mocks.mode = "work";
    const { result } = renderOperations();

    await act(async () => {
      await result.current.executeRun(
        "Write a report",
        undefined,
        "claude_code",
        undefined,
        undefined,
        undefined,
        "collection-1",
      );
    });

    expect(mocks.execute).toHaveBeenCalledWith(
      expect.objectContaining({ collectionId: "collection-1", mode: "work" }),
    );
  });

  it("sends the current experience while leaving an ordinary Chat run in Chat", async () => {
    mocks.mode = "chat";
    const { result } = renderOperations();
    await act(async () => result.current.executeRun("Hello", undefined, "codex"));
    expect(mocks.execute).toHaveBeenCalledWith(expect.objectContaining({ spaceId: "space-1", mode: "chat" }));
  });
});
