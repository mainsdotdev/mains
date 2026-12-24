// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { mapToolCallToEvent } from "../../lib/run-event-mappers";
import { ToolCallItem } from "./tool-call-item";

const { openFile } = vi.hoisted(() => ({ openFile: vi.fn() }));
vi.mock("../../hooks/use-open-file-in-editor", () => ({ useOpenFileInEditor: () => openFile }));
vi.mock("@/hooks/use-local-image-url", () => ({ useLocalImageUrl: (path: string) => `mains-localimg://${path}` }));
vi.mock("../../hooks", () => ({ usePluginLogoMap: () => new Map(), renderPluginIcon: () => null, normalizeSlug: (name: string) => name }));
afterEach(() => { cleanup(); vi.clearAllMocks(); });

const resolvedPath = "/runs/1/output/cover.png";
const registered = (path: string, role = "deliverable") => JSON.stringify({ artifactId: 42, path, role });

function renderCall(call: Record<string, unknown>, isCompact = false) {
  const event = mapToolCallToEvent({ id: 1, runId: "run-1", toolName: "RegisterDeliverable", status: "done", ...call })!;
  return render(<ToolCallItem event={event} isCompact={isCompact} />);
}

it.each([
  ["RegisterDeliverable", [{ type: "inputText", text: registered(resolvedPath) }]],
  ["mcp__mains__RegisterDeliverable", { content: [{ type: "text", text: registered(resolvedPath) }] }],
])("names the file and previews a registered image for %s", (toolName, output) => {
  const { container } = renderCall({ toolName, input: JSON.stringify({ path: "output/cover.png" }), output: JSON.stringify(output) });

  expect(screen.getByText("Registered deliverable")).toBeTruthy();
  expect(screen.getByText("cover.png")).toBeTruthy();
  expect(screen.queryByRole("img", { name: "cover.png" })).toBeNull();
  fireEvent.click(screen.getByText("Registered deliverable"));
  expect(screen.getByRole("img", { name: "cover.png" }).getAttribute("src")).toBe(`mains-localimg://${resolvedPath}`);
  expect(screen.getByText(resolvedPath)).toBeTruthy();
  expect(container.textContent).not.toContain("artifactId");
});

it("opens the resolved file without expanding the row", () => {
  renderCall({ input: { path: "output/cover.png" }, output: registered(resolvedPath) });
  fireEvent.click(screen.getByRole("link"));
  expect(openFile).toHaveBeenCalledExactlyOnceWith(resolvedPath);
  expect(screen.queryByText(resolvedPath)).toBeNull();
});

it.each([
  ["working", "Registered working file"],
  ["preview", "Registered preview"],
])("tells a %s file apart from a deliverable", (role, label) => {
  renderCall({ input: { path: "/tmp/draft.md", role }, output: registered("/tmp/draft.md", role) });
  fireEvent.click(screen.getByText(label));
  expect(screen.getByText("/tmp/draft.md")).toBeTruthy();
  expect(screen.queryByRole("img")).toBeNull();
});

it.each([
  ["a failed call", "error", [{ type: "inputText", text: "Error: Unsupported output file type" }]],
  ["an MCP error envelope", "done", { isError: true, content: [{ type: "text", text: "Unsupported output file type" }] }],
])("shows why the file was rejected for %s", (_shape, status, output) => {
  renderCall({ status, input: { path: "/tmp/cards.zip" }, output });
  expect(screen.queryByText("Registered deliverable")).toBeNull();
  expect(screen.getByText("Failed")).toBeTruthy();
  fireEvent.click(screen.getByText("Could not register deliverable"));
  expect(screen.getByText("Unsupported output file type")).toBeTruthy();
});

it("does not preview an image that was not registered", () => {
  renderCall({ status: "error", input: { path: "/elsewhere/cover.png" }, output: "Output is outside this conversation's directories" });
  fireEvent.click(screen.getByText("Could not register deliverable"));
  expect(screen.queryByRole("img", { name: "cover.png" })).toBeNull();
});

it("reads as in progress while running", () => {
  renderCall({ status: "running", input: { path: "/tmp/report.pdf" } });
  expect(screen.getByText("Registering deliverable")).toBeTruthy();
  expect(screen.getByText("report.pdf")).toBeTruthy();
});

it("states a cancellation once in full rows", () => {
  renderCall({ status: "canceled", input: { path: "/tmp/report.pdf" } });
  expect(screen.getByText("Registration canceled")).toBeTruthy();
  expect(screen.queryByText("Canceled")).toBeNull();
});

it("keeps the file and outcome readable in compact rows", () => {
  renderCall({ status: "canceled", input: { path: "/tmp/report.pdf" } }, true);
  expect(screen.getByText("report.pdf")).toBeTruthy();
  expect(screen.getByText("Canceled")).toBeTruthy();
});
