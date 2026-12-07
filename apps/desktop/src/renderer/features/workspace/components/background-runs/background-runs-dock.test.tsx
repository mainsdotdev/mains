// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { CHANNELS } from "@mains/contracts/channels";
import type { ToolApprovalRequest } from "@mains/contracts/runs";
import type { ActiveRun } from "@/lib/redux/api";
import { resetTransport, setTransport, type Transport } from "@/lib/transport";
import { useBackgroundRuns } from "../../hooks/use-background-runs";
import { BackgroundRunsDock } from "./background-runs-dock";

vi.mock("../../hooks/use-background-runs", () => ({ useBackgroundRuns: vi.fn() }));

function makeRun(id: string, title: string, createdAt: number): ActiveRun {
  return {
    id, title, createdAt, updatedAt: createdAt,
    accountId: "default", providerId: "codex", mode: "work", status: "running",
    workspace: null, workspaceId: null, collectionId: null, spaceId: null,
    model: null, goal: null, systemPrompt: null, configSnapshot: null,
    toolPolicySnapshot: null, startedAt: null, endedAt: null, lastError: null,
    sessionId: null, isArchived: false, pinnedAt: null,
  };
}

afterEach(() => {
  cleanup();
  resetTransport();
});

it("brings a waiting run to the face of the deck until its input is resolved", async () => {
  const older = makeRun("older", "Older run", 1);
  const newer = makeRun("newer", "Newer run", 2);
  const jumpToRun = vi.fn(async () => {});
  vi.mocked(useBackgroundRuns).mockReturnValue({
    runs: [older, newer],
    activityByRunId: { [older.id]: "Running a check" },
    jumpToRun,
    stopRun: vi.fn(async () => {}),
    stoppingRunIds: [],
  });

  const listeners = new Map<string, (payload: unknown) => void>();
  const transport: Transport = {
    kind: "test",
    status: () => "connected",
    onStatusChange: () => () => {},
    invoke: async () => ({ success: true, data: [] }),
    subscribe(channel, listener) {
      listeners.set(channel, listener);
      return () => { listeners.delete(channel); };
    },
  };
  const emit = (channel: string, payload: unknown) => {
    act(() => listeners.get(channel)?.(payload));
  };
  setTransport(transport);
  await act(async () => { render(<BackgroundRunsDock />); });

  const olderCard = screen.getByRole("button", { name: "Open Older run", hidden: true });
  expect(olderCard.closest("[inert]")).not.toBeNull();

  const approval: ToolApprovalRequest = {
    runId: older.id, requestId: "approval", kind: "tool_approval", toolName: "Bash", timestamp: 1,
  };
  const question: ToolApprovalRequest = {
    runId: older.id, requestId: "question", kind: "ask_user", toolName: "AskUserQuestion", timestamp: 2,
  };
  emit(CHANNELS.runs.toolApprovalRequest, approval);
  emit(CHANNELS.runs.toolApprovalRequest, question);

  expect(screen.getByRole("button", { name: "Open Older run, Bash approval required" })).toBe(olderCard);
  expect(olderCard.closest("[inert]")).toBeNull();
  expect(screen.queryByText("Running a check")).toBeNull();
  fireEvent.click(olderCard);
  expect(jumpToRun).toHaveBeenCalledWith(older);

  emit(CHANNELS.runs.toolApprovalResolved, { requestId: approval.requestId });
  expect(screen.getByRole("button", { name: "Open Older run, Answer needed" })).toBe(olderCard);

  emit(CHANNELS.runs.toolApprovalResolved, { requestId: question.requestId });
  expect(olderCard.closest("[inert]")).not.toBeNull();
  expect(screen.getByText("Running a check")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Open Newer run" }).closest("[inert]")).toBeNull();
});
