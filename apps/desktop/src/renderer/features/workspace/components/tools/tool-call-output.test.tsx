// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { createTranscriptViewCache, TranscriptViewProvider, useToolExpansion } from "../../lib/transcript-view-state";

const { getOutput } = vi.hoisted(() => ({ getOutput: vi.fn() }));
vi.mock("@/lib/transport", () => ({ appApi: { runs: { getToolOutput: getOutput } } }));
vi.mock("../../hooks", () => ({ usePluginLogoMap: () => new Map(), renderPluginIcon: () => null, normalizeSlug: (name: string) => name }));
vi.mock("./read-display", () => ({ ReadDisplay: ({ output }: { output: unknown }) => {
  const [expanded, setExpanded] = useToolExpansion();
  return <button onClick={() => setExpanded(!expanded)}>Loaded: {String(output)}</button>;
} }));
import { ToolCallItem } from "./tool-call-item";

afterEach(() => { cleanup(); vi.useRealTimers(); vi.clearAllMocks(); });
const event = { id: "tool-12", type: "tool_call" as const, content: "Read: /tmp/a", timestamp: new Date(),
  metadata: { runId: "r", toolName: "Read", status: "done", input: { file_path: "/tmp/a" },
    output: { type: "mains/deferred-tool-output", preview: "Small preview", chars: 100_000 } } };

it("shows a skipped write without a fabricated file diff", () => {
  render(<ToolCallItem event={{ ...event, content: "Write: draft.txt", metadata: {
    toolName: "Write", input: { file_path: "draft.txt", content: "Never written" },
    status: "canceled", skippedAfterQuestion: true,
  } }} />);
  expect(screen.getByText("Skipped after question")).toBeTruthy();
  expect(screen.getByText(/draft\.txt/)).toBeTruthy();
  expect(screen.queryByText(/Never written/)).toBeNull();
});

it("requests full output only on expansion and releases it after closing", async () => {
  vi.useFakeTimers();
  getOutput.mockResolvedValue({ success: true, data: { output: "FULL_CONTENT" } });
  render(<TranscriptViewProvider view={createTranscriptViewCache().get("r")}><ToolCallItem event={event} /></TranscriptViewProvider>);
  expect(getOutput).not.toHaveBeenCalled();
  await act(async () => { fireEvent.click(screen.getByText("/tmp/a")); });
  expect(getOutput).toHaveBeenCalledWith("r", 12);
  expect(screen.getByText("Loaded: FULL_CONTENT")).toBeTruthy();
  fireEvent.click(screen.getByText("Loaded: FULL_CONTENT"));
  act(() => vi.advanceTimersByTime(200));
  expect(screen.queryByText("Loaded: FULL_CONTENT")).toBeNull();
  expect(screen.getByText("/tmp/a")).toBeTruthy();
});

it("offers retry after a failed request", async () => {
  getOutput.mockResolvedValueOnce({ success: false, error: "Offline" }).mockResolvedValueOnce({ success: true, data: { output: "RECOVERED" } });
  render(<TranscriptViewProvider view={createTranscriptViewCache().get("r")}><ToolCallItem event={event} /></TranscriptViewProvider>);
  await act(async () => { fireEvent.click(screen.getByText("/tmp/a")); });
  await act(async () => { fireEvent.click(screen.getByText("Retry loading output: Offline")); });
  expect(getOutput).toHaveBeenCalledTimes(2);
  expect(screen.getByText("Loaded: RECOVERED")).toBeTruthy();
});

const registrationResult = '{"artifactId":42,"name":"Stillwater"}';

it.each([
  { toolName: "RegisterApp", output: [{ type: "inputText", text: registrationResult }] },
  { toolName: "mcp__mains__RegisterApp", output: { content: [{ type: "text", text: registrationResult }] } },
])("expands $toolName with the common input and output panel", ({ toolName, output }) => {
  const input = { name: "Stillwater", entry: "stillwater.html" };
  render(<ToolCallItem isCompact={false} event={{ ...event, content: `${toolName}: Stillwater`,
    metadata: { ...event.metadata, toolName, input, output } }} />);

  const toggle = screen.getByRole("button", { name: /^RegisterApp\s*Stillwater$/ });
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(screen.queryByText("Input")).toBeNull();
  expect(screen.queryByText("Output")).toBeNull();
  fireEvent.click(toggle);
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  expect(screen.getByText("Input").nextElementSibling?.textContent).toBe(JSON.stringify(input, null, 2));
  expect(screen.getByText("Output").nextElementSibling?.textContent).toBe(registrationResult);
});

it("keeps the Mate tool row while its full result loads", async () => {
  const assignment = { title: "Check TestFlight", prompt: "Check the release", status: "completed" };
  getOutput.mockResolvedValue({ success: true, data: { output: JSON.stringify(assignment) } });
  const readAssignment = { ...event, content: "ReadAssistantTask: {}",
    metadata: { ...event.metadata, toolName: "ReadAssistantTask", input: { assignmentId: "a" } } };
  render(<TranscriptViewProvider view={createTranscriptViewCache().get("r")}>
    <ToolCallItem event={readAssignment} isCompact={false} />
  </TranscriptViewProvider>);
  const toggle = screen.getByRole("button", { name: "Read mate assignment" });
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(getOutput).not.toHaveBeenCalled();
  await act(async () => { fireEvent.click(toggle); });

  expect(getOutput).toHaveBeenCalledExactlyOnceWith("r", 12);
  expect(screen.getByRole("button", { name: "Read Check TestFlight" }).getAttribute("aria-expanded")).toBe("true");
  expect(screen.getByText("Completed")).toBeTruthy();
  expect(screen.queryByText(/Small preview/)).toBeNull();
});
