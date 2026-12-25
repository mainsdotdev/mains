// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Collection, RecentRun } from "@/lib/redux/api";
import { ChatItem } from "./chat-item";

const run: RecentRun = {
  id: "chat-1",
  accountId: "account-1",
  workspaceId: null,
  collectionId: null,
  spaceId: "space-1",
  providerId: "codex",
  mode: "chat",
  model: null,
  title: "A full chat title",
  goal: null,
  status: "succeeded",
  systemPrompt: null,
  configSnapshot: null,
  toolPolicySnapshot: null,
  startedAt: null,
  endedAt: null,
  lastError: null,
  sessionId: null,
  isArchived: false,
  pinnedAt: null,
  createdAt: 1,
  updatedAt: Date.now() - 7 * 60_000,
};

let frames: FrameRequestCallback[];
beforeEach(() => {
  frames = [];
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    frames.push(callback);
    return frames.length;
  });
  vi.stubGlobal("cancelAnimationFrame", () => undefined);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
function flushFrames() {
  act(() => {
    const pending = frames;
    frames = [];
    pending.forEach((callback) => callback(0));
  });
}
function setup(
  overrides: Partial<RecentRun> = {},
  collections: Collection[] = [],
  workspaceContext?: { branch: string | null; isWorktree: boolean },
) {
  const callbacks = {
    onSelect: vi.fn(),
    onArchive: vi.fn(),
    onDelete: vi.fn(),
    onRename: vi.fn(),
    onMove: vi.fn(),
    onTogglePin: vi.fn(),
  };
  render(
    <ChatItem
      run={{ ...run, ...overrides }}
      device={overrides.isReplica ? { backendId: "source", label: "Source Mac", online: false, lastSeen: null, platform: "darwin" } : undefined}
      variant="codex"
      isActive={false}
      isPinned={false}
      collections={collections}
      workspaceContext={workspaceContext}
      {...callbacks}
    />,
  );
  const row = screen.getByRole("button", { name: /^A full chat title/ });
  return { row, ...callbacks, user: userEvent.setup() };
}
function openCard(row: HTMLElement) {
  act(() => row.focus());
  fireEvent.keyDown(row, { key: "ArrowRight" });
  flushFrames();
  return screen.getByRole("dialog", { name: run.title! });
}

const project: Collection = {
  id: "project-1",
  accountId: "account-1",
  name: "Work Stuff",
  icon: null,
  isArchived: false,
  sortOrder: 0,
  createdAt: new Date(0),
  updatedAt: new Date(0),
};

describe("ChatItem providers", () => {
  it("uses the Codex provider color for a solo icon in both themes", () => {
    const { row } = setup();
    const mark = within(row).getByTitle("Codex").querySelector("svg");
    expect(Array.from(mark?.classList ?? []).filter((name) => name.includes("text-"))).toEqual(["text-codex"]);
  });

  it("shows every provider once without a counter and keeps the current provider in front", () => {
    const { row } = setup({
      previousProviderIds: ["codex", "claude_code", "unknown", "claude_code", "cursor", "antigravity", "opencode"],
    });
    const stack = within(row).getByTitle("Claude, Cursor, Antigravity, OpenCode, Codex (current)");
    const marks = stack.querySelectorAll(":scope > svg");
    expect(marks).toHaveLength(5);
    expect(stack.textContent).not.toMatch(/\+\d+/);
    expect(marks[0].classList.contains("text-claude")).toBe(true);
    expect(marks[4].classList.contains("text-codex")).toBe(true);
  });
});

describe("ChatItem hover card", () => {
  it("marks actual worktree chats and exposes their branch in the row", () => {
    setup({ mode: "developer" }, [], { branch: "codex/login", isWorktree: true });
    expect(screen.getByRole("img", { name: "Worktree: codex/login" })).toBeTruthy();
  });

  it("does not mark a local checkout as a worktree just because its branch is a feature branch", () => {
    setup({ mode: "developer" }, [], { branch: "feature/login", isWorktree: false });
    expect(screen.queryByRole("img", { name: /Worktree/ })).toBeNull();
  });
  it.each([
    ["work", "Work"],
    ["chat", "Chat"],
  ] as const)("labels a projectless %s chat as %s", (mode, label) => {
    const { row } = setup({ mode });
    expect(within(openCard(row)).getByText(label)).toBeTruthy();
  });

  it("keeps the project name when the chat belongs to one", () => {
    const { row } = setup({ mode: "work", collectionId: project.id }, [project]);
    const card = openCard(row);
    expect(within(card).getByText("Work Stuff")).toBeTruthy();
    expect(within(card).queryByText("Work")).toBeNull();
  });
});

describe("ChatItem quick actions", () => {
  it("offers pinning for developer conversations in the row, hover card and menu", async () => {
    const { row, user, onTogglePin } = setup({ mode: "developer" });
    expect(within(row).getByRole("button", { name: "Pin chat" })).toBeTruthy();
    const card = openCard(row);
    expect(within(card).getByRole("button", { name: "Pin chat" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Chat options" }));
    const menu = screen.getByRole("menu", { name: "Chat actions" });
    await user.click(within(menu).getByRole("menuitem", { name: "Pin" }));
    expect(onTogglePin).toHaveBeenCalledOnce();
  });

  it.each(["work", "chat"] as const)("keeps pinning available for %s conversations", async (mode) => {
    const { user, onTogglePin } = setup({ mode });
    await user.click(screen.getByRole("button", { name: "Chat options" }));
    await user.click(screen.getByRole("menuitem", { name: "Pin" }));
    expect(onTogglePin).toHaveBeenCalledOnce();
  });

  it("opens a replica without offering rename, pin, move, archive or delete", async () => {
    const { row, user, onSelect, onRename, onTogglePin, onArchive, onDelete } = setup({ isReplica: true, ownerBackendId: "source" });
    expect(screen.queryByRole("button", { name: "Chat options" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Pin chat" })).toBeNull();
    fireEvent.contextMenu(row);
    fireEvent.keyDown(row, { key: "ArrowRight" });
    flushFrames();
    expect(screen.queryByRole("button", { name: "Rename chat" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Archive chat" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Delete chat" })).toBeNull();
    await user.click(row);
    expect(onSelect).toHaveBeenCalledOnce();
    for (const mutation of [onRename, onTogglePin, onArchive, onDelete]) expect(mutation).not.toHaveBeenCalled();
  });

  it("keeps the native browser behind the actions menu and its Move submenu until dismissal", async () => {
    const setSuppressed = vi.fn<(lease: string, suppressed: boolean) => void>();
    const setVisible = vi.fn();
    vi.stubGlobal("api", { browser: { setSuppressed, setVisible } });
    const { user } = setup();
    expect(setSuppressed).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Chat options" }));
    expect(setSuppressed).toHaveBeenCalledExactlyOnceWith(expect.any(String), true);
    const [lease] = setSuppressed.mock.calls[0];
    await user.click(screen.getByRole("menuitem", { name: "Move" }));
    const submenuItem = screen.getByRole("menuitemradio", { name: "No project" });
    fireEvent.keyDown(submenuItem, { key: "ArrowLeft" });
    expect(screen.getByRole("menu", { name: "Chat actions" })).toBeTruthy();
    expect(setSuppressed).toHaveBeenCalledExactlyOnceWith(lease, true);

    fireEvent.keyDown(screen.getByRole("menu", { name: "Chat actions" }), { key: "Escape" });
    expect(screen.queryByRole("menu", { name: "Chat actions" })).toBeNull();
    expect(setSuppressed.mock.calls).toEqual([[lease, true], [lease, false]]);
    expect(setVisible).not.toHaveBeenCalled();
  });

  it("opens the focused rename editor and keeps it focused through card cleanup", async () => {
    const { row, user, onRename, onSelect } = setup();
    const card = openCard(row);
    expect(within(card).getByLabelText("Last updated 7m")).toBeTruthy();
    await user.click(within(card).getByRole("button", { name: "Rename chat" }));
    flushFrames();
    const input = screen.getByRole("textbox", { name: "Chat title" });
    expect(document.activeElement).toBe(input);
    expect(screen.queryByRole("dialog")).toBeNull();
    await user.clear(input);
    await user.type(input, "Renamed from the card{Enter}");
    expect(onRename).toHaveBeenCalledExactlyOnceWith("Renamed from the card");
    expect(onSelect).not.toHaveBeenCalled();
  });

  it.each(["Pin chat", "Archive chat", "Delete chat"])(
    "runs %s without invoking the other row actions",
    async (label) => {
      const { row, user, onSelect, onArchive, onTogglePin, onDelete } = setup();
      const card = openCard(row);
      await user.click(within(card).getByRole("button", { name: label }));
      flushFrames();
      expect(onSelect).not.toHaveBeenCalled();
      expect(onArchive).toHaveBeenCalledTimes(label === "Archive chat" ? 1 : 0);
      expect(onTogglePin).toHaveBeenCalledTimes(label === "Pin chat" ? 1 : 0);
      expect(onDelete).toHaveBeenCalledTimes(label === "Delete chat" ? 1 : 0);
      expect(screen.queryByRole("dialog")).toBeNull();
    },
  );

  it("hides the hover card while the existing options menu is open", async () => {
    const { row, user, onSelect } = setup();
    openCard(row);
    const options = screen.getByRole("button", { name: "Chat options" });
    // The menu button's keyboard event must not select its containing row.
    fireEvent.keyDown(options, { key: "Enter" });
    await user.click(options);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("menu", { name: "Chat actions" })).toBeTruthy();
    expect(onSelect).not.toHaveBeenCalled();
  });
});
