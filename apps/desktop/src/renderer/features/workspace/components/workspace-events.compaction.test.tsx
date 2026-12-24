// @vitest-environment jsdom
import { createRef, type RefObject } from "react";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { Run, RunEvent } from "../types";
import type { EventGroup } from "../lib/group-events";
import { WorkspaceEvents } from "./workspace-events";
import { ContextUsageRing } from "./context-usage-meter";

vi.mock("./tools/tool-call-group", async () => ({
  ...await import("../lib/group-events"),
  InfoGroup: ({ group }: { group: EventGroup }) => group.events.map((event) => <p key={event.id}>{event.content}</p>),
  ToolCallGroup: ({ group }: { group: EventGroup }) => <p>{group.events[0].content}</p>,
}));
vi.mock("./tools/tool-call-item", () => ({ ToolCallItem: () => null }));
vi.mock("./tools/plan-display", () => ({ PlanDisplay: () => null }));
vi.mock("./editor-content", () => ({ EditorContent: () => null }));
vi.mock("./issue-tab-content", () => ({ IssueTabContent: () => null }));
vi.mock("./signal-tab-content", () => ({ SignalTabContent: () => null }));
vi.mock("./turn-rail", () => ({ TurnRail: () => null }));
vi.mock("./realtime-voice-bar", () => ({ RealtimeVoiceBar: () => null }));
vi.mock("./ascii-loader", () => ({ AsciiLoader: () => <p>Working…</p> }));
vi.mock("./provider-auth-notice", () => ({ ProviderAuthNotice: () => null }));
vi.mock("./turn-changes-card", () => ({ TurnChangesCard: () => null }));
vi.mock("@/hooks/use-mode-config", () => ({ useModeConfig: () => ({ showTurnChanges: false }) }));
vi.mock("@/lib/redux/api", () => ({
  useGetAppSettingsQuery: () => ({ data: { showToolCalls: false } }),
  useGetProviderAccountInfoQuery: () => ({ data: { account: { id: "account" } } }),
  useGetProviderModelsQuery: () => ({ data: [] }),
}));
afterEach(cleanup);

const run: Run = { id: "run", workspaceId: "ws", status: "running", providerId: "codex", mode: "chat", goal: "Write code" };
const start: RunEvent = { id: "artifact-1", type: "log", content: "Compacting context…", timestamp: new Date(1000),
  metadata: { source: "context_compaction", itemId: "compact-1", phase: "start" } };
const complete: RunEvent = { ...start, id: "artifact-2", content: "Context compacted", timestamp: new Date(2000), metadata: { ...start.metadata, phase: "complete" } };
const props = { runs: [run], activeTab: run.id, currentEvents: [start], currentWorkspace: null,
  eventsEndRef: createRef<HTMLDivElement>() as RefObject<HTMLDivElement>, issueTabs: [], variant: "codex" as const };

it("shows progress even with tools hidden, then replaces it with one completed separator", () => {
  const view = render(<WorkspaceEvents {...props} />);
  expect(view.getByRole("status", { name: "Compacting context…" })).toBeTruthy();
  expect(view.queryByText("Working…")).toBeNull();
  expect(view.queryByRole("separator", { name: "Context compacted" })).toBeNull();
  view.rerender(<WorkspaceEvents {...props} currentEvents={[start, complete]} />);
  expect(view.getAllByRole("separator", { name: "Context compacted" })).toHaveLength(1);
  expect(view.queryByText("Compacting context…")).toBeNull();
  expect(view.getByText("Working…")).toBeTruthy();
  view.rerender(<WorkspaceEvents {...props} runs={[{ ...run, status: "succeeded" }]} currentEvents={[start, complete]} />);
  expect(view.getAllByRole("separator", { name: "Context compacted" })).toHaveLength(1);
});

it("does not claim an interrupted compaction completed or show old progress in the next turn", () => {
  const view = render(<WorkspaceEvents {...props} />);
  view.rerender(<WorkspaceEvents {...props} runs={[{ ...run, status: "canceled" }]} />);
  expect(view.queryByText("Compacting context…")).toBeNull();
  expect(view.getByText("Context compaction interrupted")).toBeTruthy();
  expect(view.queryByRole("separator", { name: "Context compacted" })).toBeNull();
  view.rerender(<WorkspaceEvents {...props} currentEvents={[start, {
    id: "prompt", type: "artifact", content: "Next request", timestamp: new Date(3000), metadata: { kind: "user-prompt" },
  }]} />);
  expect(view.queryByText("Compacting context…")).toBeNull();
  expect(view.getByText("Working…")).toBeTruthy();
});

it("hides the Context window until usage is available even when compaction is supported", () => {
  const compactContext = { disabled: false, onSelect: vi.fn(async () => {}) };
  const usage = { totalTokens: 0, maxTokens: 0, percentage: 0, ts: 1000 };
  const view = render(<ContextUsageRing usage={null} compactContext={compactContext} />);
  expect(view.container.firstChild).toBeNull();

  view.rerender(<ContextUsageRing usage={usage} compactContext={compactContext} />);
  expect(view.container.firstChild).toBeNull();

  view.rerender(<ContextUsageRing usage={{ ...usage, maxTokens: 475_000 }} compactContext={compactContext} />);
  expect(view.getByRole("button", { name: "Context window 0% used" })).toBeTruthy();
});

it("starts compaction from the Context window and displays its ordinary transcript progress", async () => {
  const usage = { totalTokens: 156_400, maxTokens: 475_000, percentage: 33, model: "gpt-6.2-sol", ts: 1000 };
  const idleRun: Run = { ...run, status: "succeeded" };
  const onSelect = vi.fn(async () => {
    view.rerender(page(run, [start]));
  });
  const page = (currentRun: Run, currentEvents: RunEvent[]) => (
    <>
      <ContextUsageRing usage={usage} compactContext={{ disabled: currentRun.status === "running", onSelect }} />
      <WorkspaceEvents {...props} runs={[currentRun]} currentEvents={currentEvents} />
    </>
  );
  const view = render(page(idleRun, []));
  const trigger = view.getByRole("button", { name: "Context window 33% used" });
  fireEvent.mouseEnter(trigger);
  expect(view.getByRole("button", { name: "Compact" })).toBeTruthy();
  fireEvent.mouseLeave(trigger);
  fireEvent.click(trigger);
  expect(view.getByRole("dialog", { name: "Context window" })).toBeTruthy();
  fireEvent.click(view.getByRole("button", { name: "Compact" }));
  await waitFor(() => expect(view.getByRole("status", { name: "Compacting context…" })).toBeTruthy());
  expect(onSelect).toHaveBeenCalledOnce();
  expect(view.queryByText("Working…")).toBeNull();
  fireEvent.click(trigger);
  expect((view.getByRole("button", { name: "Compact" }) as HTMLButtonElement).disabled).toBe(true);
  view.rerender(page(idleRun, [start, complete]));
  expect(view.getAllByRole("separator", { name: "Context compacted" })).toHaveLength(1);
  expect(view.queryByRole("status", { name: "Compacting context…" })).toBeNull();
});

it("keeps Compact reachable across the hover gap and truncates the model within its row", () => {
  vi.useFakeTimers();
  try {
    const model = "provider/a-model-name-that-is-too-long-for-the-context-window";
    const onSelect = vi.fn(async () => {});
    const view = render(<ContextUsageRing
      usage={{ model, totalTokens: 18_680, maxTokens: 475_000, percentage: 4, ts: 1000 }}
      compactContext={{ disabled: false, onSelect }}
    />);
    const trigger = view.getByRole("button", { name: "Context window 4% used" });
    fireEvent.mouseEnter(trigger);
    fireEvent.mouseLeave(trigger);
    act(() => vi.advanceTimersByTime(150));
    const panel = view.getByRole("dialog", { name: "Context window" });
    fireEvent.mouseEnter(panel);
    act(() => vi.advanceTimersByTime(300));

    const compact = view.getByRole("button", { name: "Compact" });
    const modelName = view.getByTitle(model);
    expect(compact.parentElement).toBe(modelName.parentElement?.parentElement);
    expect(modelName.classList.contains("truncate")).toBe(true);
    expect(compact.classList.contains("button-neutral")).toBe(true);
    fireEvent.mouseLeave(panel);
    act(() => vi.advanceTimersByTime(300));
    expect(view.queryByRole("dialog", { name: "Context window" })).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});
