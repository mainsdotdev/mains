// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Provider } from "react-redux";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CHANNELS } from "@mains/contracts/channels";
import { store } from "@/lib/redux";
import { addContextItem, clearContextItems } from "@/lib/redux/slices/workspaceSlice";
import { resetTransport, setTransport } from "@/lib/transport";
import { resolveKeyboardShortcut } from "../../../../shared/keyboard-shortcuts";
import { buildRunContextPayload } from "../lib/run-context-payload";
import { ComposerAttachments } from "./composer-attachments";

vi.mock("@/hooks/use-dark-mode", () => ({ useDarkMode: () => ({ darkMode: false }) }));
vi.mock("@/hooks/use-suppress-browser-view", () => ({ useSuppressBrowserView: () => {} }));

const pane = { kind: "terminal", id: "shell", title: "Terminal 1" } as const;
const lines = Array.from({ length: 12 }, (_, index) => `  log ${index + 1}`);
const invoke = vi.fn();
const modifier = resolveKeyboardShortcut("terminal.find", {}) === "Command+F" ? { metaKey: true } : { ctrlKey: true };

beforeEach(() => {
  vi.stubGlobal("matchMedia", () => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("PointerEvent", MouseEvent);
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  invoke.mockReset().mockImplementation(async channel => ({
    success: true, data: channel === CHANNELS.terminal.attach ? {
      session: { ...pane, status: "running", exitCode: null }, sequence: 1,
      data: ["private line", ...lines, "done"].join("\r\n"),
    } : undefined,
  }));
  setTransport({ kind: "test", invoke, status: () => "connected", onStatusChange: () => () => {}, subscribe: () => () => {} });
});
afterEach(() => {
  cleanup();
  store.dispatch(clearContextItems());
  resetTransport();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function mountTerminal() {
  const { Terminal } = await import("@xterm/xterm");
  const { WorkspaceTerminal } = await import("./workspace-terminal");
  const opened = vi.spyOn(Terminal.prototype, "open");
  render(<Provider store={store}>
    <WorkspaceTerminal pane={pane} focused onAddSelection={item => store.dispatch(addContextItem(item))} />
    <ComposerAttachments files={[]} onRemove={vi.fn()} />
  </Provider>);
  await waitFor(() => expect(opened).toHaveBeenCalledOnce());
  const term = opened.mock.instances[0];
  if (!(term instanceof Terminal)) throw new Error("The terminal did not mount");
  await waitFor(() => expect(term.buffer.active.getLine(13)?.translateToString(true)).toBe("done"));
  return term;
}

it("searches real scrollback in both directions without forwarding shortcuts or reconnecting", async () => {
  const term = await mountTerminal();
  const shell = term.textarea!;
  expect(fireEvent.keyDown(shell, { ...modifier, key: "f", code: "KeyF" })).toBe(false);
  const find = screen.getByRole("textbox", { name: "Find in terminal" });
  expect(document.activeElement).toBe(find);
  fireEvent.change(find, { target: { value: "LOG" } });
  expect(screen.getByText("1/12")).toBeTruthy();
  fireEvent.keyDown(find, { key: "Enter", shiftKey: true });
  expect(screen.getByText("12/12")).toBeTruthy();
  fireEvent.keyDown(find, { key: "Enter" });
  expect(screen.getByText("1/12")).toBeTruthy();
  fireEvent.change(find, { target: { value: "missing" } });
  expect(screen.getByText("0/0")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Add to chat" })).toBeNull();
  fireEvent.change(find, { target: { value: "LOG" } });
  expect(screen.getByRole("button", { name: "Add to chat" })).toBeTruthy();
  fireEvent.keyDown(find, { key: "Escape" });
  expect(document.activeElement).toBe(shell);
  expect(term.hasSelection()).toBe(false);
  expect(invoke.mock.calls.map(([channel]) => channel)).toEqual([CHANNELS.terminal.attach]);
});

it("keeps a manually selected excerpt stable across live output, edits and duplicate adds", async () => {
  const term = await mountTerminal();
  fireEvent.click(screen.getByRole("button", { name: "Find in terminal" }));
  const find = await screen.findByRole("textbox", { name: "Find in terminal" });
  fireEvent.change(find, { target: { value: "done" } });
  fireEvent.pointerDown(term.element!, { button: 0 });
  act(() => term.select(0, 1, term.cols * 11 + lines[11].length));
  fireEvent.keyDown(find, { key: "Escape" });
  fireEvent.click(screen.getByRole("button", { name: "Add to chat" }));
  fireEvent.keyDown(term.textarea!, { ...modifier, key: "l", code: "KeyL" });
  await act(() => new Promise<void>(resolve => term.write("\r\nmore output", resolve)));
  const contents = () => buildRunContextPayload(store.getState().workspace.contextItems).initialContext.map(item => item.content);
  expect(contents()).toEqual([lines.join("\n")]);
  fireEvent.click(screen.getByRole("button", { name: "Terminal 1 · 12 lines" }));
  fireEvent.click(screen.getByRole("button", { name: "Edit terminal selection 1" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Edit terminal output" }), { target: { value: "  edited" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  expect(contents()).toEqual(["  edited"]);
  fireEvent.click(screen.getByRole("button", { name: "Remove all terminal output" }));
  expect(contents()).toEqual([]);
  expect(invoke.mock.calls.some(([channel]) => channel === CHANNELS.terminal.write)).toBe(false);
});

it("groups excerpts in one attachment and supports cancelling, deleting one and removing all", () => {
  for (const id of ["1", "2"]) {
    store.dispatch(addContextItem({ kind: "terminal", id, title: `Terminal ${id}`, text: `output ${id}` }));
  }
  render(<Provider store={store}><ComposerAttachments files={[]} onRemove={vi.fn()} /></Provider>);
  const group = screen.getByRole("button", { name: "2 terminal selections · 2 lines" });
  fireEvent.click(group);
  fireEvent.click(screen.getByRole("button", { name: "Edit terminal selection 1" }));
  const field = screen.getByRole("textbox", { name: "Edit terminal output" });
  fireEvent.change(field, { target: { value: "   " } });
  expect(screen.getByRole("button", { name: "Save" })).toHaveProperty("disabled", true);
  fireEvent.keyDown(field, { key: "Escape" });
  expect(screen.getByText("output 1")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Delete terminal selection 2" }));
  expect(store.getState().workspace.contextItems).toEqual([expect.objectContaining({ id: "1", text: "output 1" })]);
  fireEvent.keyDown(document, { key: "Escape" });
  expect(document.activeElement).toBe(group);
  expect(screen.getByRole("button", { name: "Terminal 1 · 1 line" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Remove all terminal output" }));
  expect(store.getState().workspace.contextItems).toEqual([]);
});
