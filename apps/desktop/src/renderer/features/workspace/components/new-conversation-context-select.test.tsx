// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import type { ChatWorktreeSource } from "@mains/contracts/workspace-intake";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Collection, Workspace } from "@/lib/redux/api";
import { NewConversationContextSelect } from "./new-conversation-context-select";
import { listenForCommandMenuQuickActions } from "@/features/command-menu/command-menu-bridge";

const data = vi.hoisted(() => ({
  mode: "work",
  collections: [{ id: "trips", name: "Trips", icon: null }, { id: "work", name: "Work", icon: null }, { id: "archived", name: "Archived", isArchived: true }],
  projects: [{ id: "mains", name: "mains", icon: null, setupScript: "npm ci", waitForSetup: true }, { id: "other", name: "Other", icon: null }],
  workspaces: [
    { id: "ws-1", name: "mains", projectId: "mains" },
    { id: "ws-2", name: "mains", projectId: "mains" },
    { id: "ws-3", name: "other", projectId: "other" },
    { id: "ws-missing", name: "missing", projectId: null },
    { id: "ws-archived", name: "Archived", projectId: null, isArchived: true },
  ],
  gitStates: [
    { workspaceId: "ws-1", branch: "main", pathExists: true },
    { workspaceId: "ws-2", branch: "feature/new", pathExists: true },
    { workspaceId: "ws-3", branch: "main", pathExists: true },
    { workspaceId: "ws-missing", branch: null, pathExists: false },
  ],
}));

vi.mock("@/hooks/use-mode-config", () => ({ useModeConfig: () => ({ mode: data.mode }) }));
vi.mock("@/lib/redux/api", () => ({
  useGetAccountQuery: () => ({ data: { id: "account" } }),
  useListCollectionsQuery: () => ({ data: data.collections }),
  useListProjectsQuery: () => ({ data: data.projects }),
  useListWorkspacesQuery: () => ({ data: data.workspaces }),
  useListWorkspaceGitStatesQuery: () => ({ data: data.gitStates }),
}));

beforeEach(() => { data.mode = "work"; });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const trips: Pick<Collection, "id" | "name" | "icon"> = { id: "trips", name: "Trips", icon: null };

function setup(project?: Pick<Collection, "id" | "name" | "icon">, workspace: Pick<Workspace, "id" | "name" | "projectId"> | null = null) {
  const onChange = vi.fn();
  render(<NewConversationContextSelect workspace={workspace} project={project} onChange={onChange} />);
  const trigger = screen.getByRole("button");
  vi.spyOn(trigger, "getBoundingClientRect").mockReturnValue({
    top: 400, bottom: 432, left: 200, right: 380, width: 180, height: 32, x: 200, y: 400,
    toJSON: () => ({}),
  });
  return { onChange, trigger, user: userEvent.setup() };
}

describe("new conversation context selector", () => {
  it.each(["pointer", "keyboard"])("keeps only the active picker open when switching by %s", async (input) => {
    data.mode = "developer";
    const user = userEvent.setup();
    const onChange = vi.fn();
    const onWorktreeChange = vi.fn();
    render(<NewConversationContextSelect workspace={data.workspaces[1]} onChange={onChange}
      onWorktreeChange={onWorktreeChange} />);
    const workspace = screen.getByRole("button", { name: /^Workspace:/ });
    const worktree = screen.getByRole("button", { name: /^Run in:/ });
    const open = async (trigger: HTMLElement) => {
      if (input === "pointer") return user.click(trigger);
      trigger.focus();
      await user.keyboard("{ArrowDown}");
    };

    await open(workspace);
    await user.type(screen.getByRole("textbox", { name: "Search workspaces" }), "feature");
    await open(worktree);
    expect(screen.queryByRole("menu", { name: "Select workspace" })).toBeNull();
    expect(workspace.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(screen.getByRole("menuitemradio", { name: /Current workspace/ }));

    await open(workspace);
    expect(screen.queryByRole("menu", { name: "Run in" })).toBeNull();
    expect(worktree.getAttribute("aria-expanded")).toBe("false");
    const search = screen.getByRole("textbox", { name: "Search workspaces" }) as HTMLInputElement;
    expect(document.activeElement).toBe(search);
    expect(search.value).toBe("");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(document.activeElement).toBe(workspace));
    expect(screen.queryByRole("menu")).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
    expect(onWorktreeChange).not.toHaveBeenCalled();
  });

  it("highlights the current workspace or a new worktree without a check column", async () => {
    data.mode = "developer";
    const change = vi.fn();
    const choose = vi.fn();
    const user = userEvent.setup();
    function Draft() {
      const [value, setValue] = useState<ChatWorktreeSource>();
      return <NewConversationContextSelect workspace={data.workspaces[1]} onChange={change}
        chatWorktree={value} onWorktreeChange={(source) => { choose(source); setValue(source ?? undefined); }} />;
    }
    render(<Draft />);
    const trigger = screen.getByRole("button", { name: "Run in: Current workspace" });
    trigger.focus();
    await user.keyboard("{ArrowDown}");
    const current = screen.getByRole("menuitemradio", { name: /Current workspace/, checked: true });
    expect(current.classList.contains("bg-primary-200/40")).toBe(true);
    for (const option of screen.getAllByRole("menuitemradio")) {
      expect(option.querySelectorAll("svg")).toHaveLength(1);
    }
    const include = () => screen.getByRole("menuitemcheckbox", { name: "Include changes" });
    expect(include().getAttribute("aria-disabled")).toBe("true");
    await user.click(screen.getByRole("menuitemradio", { name: /New worktree.*feature\/new/ }));
    const source = choose.mock.calls[0][0];
    expect(source).toEqual({ kind: "chat-worktree", projectId: "mains", workspaceId: "ws-2",
      expectedBranch: "feature/new", includeChanges: false, operationId: expect.any(String) });
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.queryByRole("menuitemcheckbox")).toBeNull();
    await user.click(trigger);
    const worktree = screen.getByRole("menuitemradio", { name: /New worktree/, checked: true });
    expect(worktree.classList.contains("dark:bg-primary/5")).toBe(true);
    expect(worktree.querySelectorAll("svg")).toHaveLength(1);
    expect(include().getAttribute("aria-checked")).toBe("false");
    await user.click(include());
    expect(choose.mock.calls[1][0]).toEqual({ ...source, operationId: expect.not.stringMatching(source.operationId), includeChanges: true });
    expect(include().getAttribute("aria-checked")).toBe("true");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(document.activeElement).toBe(trigger));
    expect(trigger.getAttribute("title")).toBe("Includes uncommitted changes");
    expect(trigger.textContent).toBe("New worktree");
    await user.keyboard("{ArrowDown}{ArrowDown}");
    expect(document.activeElement).toBe(include());
    await user.keyboard(" ");
    expect(choose.mock.calls[2][0]).toMatchObject({ includeChanges: false, expectedBranch: "feature/new" });
    expect(include().getAttribute("aria-checked")).toBe("false");
    expect(trigger.hasAttribute("title")).toBe(false);
    await user.click(screen.getByRole("menuitemradio", { name: /Current workspace/, checked: false }));
    expect(choose).toHaveBeenLastCalledWith(null);
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(change).not.toHaveBeenCalled();
  });

  it("disables copying changes until a changed branch is confirmed", async () => {
    data.mode = "developer";
    const user = userEvent.setup();
    const choose = vi.fn();
    render(<NewConversationContextSelect workspace={data.workspaces[1]} onChange={vi.fn()}
      chatWorktree={{ kind: "chat-worktree", projectId: "mains", workspaceId: "ws-2",
        expectedBranch: "old", includeChanges: true, operationId: "draft" }} onWorktreeChange={choose} />);
    expect(screen.getByRole("status").textContent).toContain("Branch changed");
    const trigger = screen.getByRole("button", { name: "Run in: New worktree" });
    expect(trigger.hasAttribute("title")).toBe(false);
    await user.click(trigger);
    const toggle = screen.getByRole("menuitemcheckbox", { name: "Include changes", checked: false });
    expect(toggle.getAttribute("aria-disabled")).toBe("true");
    await user.click(toggle);
    expect(choose).not.toHaveBeenCalled();
  });

  it("explains the wait while the selected project requires setup", () => {
    data.mode = "developer";
    render(<NewConversationContextSelect workspace={data.workspaces[1]} onChange={vi.fn()} disabled
      chatWorktree={{ kind: "chat-worktree", projectId: "mains", workspaceId: "ws-2",
        expectedBranch: "feature/new", includeChanges: false, operationId: "draft" }} onWorktreeChange={vi.fn()} />);
    expect(screen.getByRole("status").textContent).toContain("waiting for setup");
  });

  it.each(["work", "chat"])("selects projects in %s and always opens above the trigger", async (mode) => {
    data.mode = mode;
    const { user, trigger, onChange } = setup(trips);
    expect(trigger.textContent).toBe("Trips");
    await user.click(trigger);
    const menu = screen.getByRole("menu", { name: "Select project" });
    // There is enough space below, but this picker still opens upward.
    expect(Number.parseFloat(menu.style.top)).toBeLessThan(400);
    expect(menu.style.transformOrigin).toBe("bottom left");
    expect(screen.getByRole("menuitemradio", { name: "Trips" }).getAttribute("aria-checked")).toBe("true");
    expect(screen.queryByText("Archived")).toBeNull();
    await user.click(screen.getByRole("menuitemradio", { name: "Work" }));
    expect(onChange).toHaveBeenCalledExactlyOnceWith({ collectionId: "work" });
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("can detach the draft from its project", async () => {
    const { user, trigger, onChange } = setup(trips);
    await user.click(trigger);
    await user.click(screen.getByRole("menuitemradio", { name: "No project" }));
    expect(onChange).toHaveBeenCalledExactlyOnceWith({ collectionId: null });
  });

  it("shows project and branch on each row and selects the exact workspace", async () => {
    data.mode = "developer";
    const { user, trigger, onChange } = setup(undefined, data.workspaces[1]);
    expect(trigger.textContent).toBe("mains/feature/new");
    await user.click(trigger);
    expect(screen.getByRole("menuitemradio", { name: "mains/feature/new" }).getAttribute("aria-checked")).toBe("true");
    expect(screen.queryByText("Archived")).toBeNull();
    expect((screen.getByRole("menuitemradio", { name: "missing" }) as HTMLButtonElement).disabled).toBe(true);
    const choices = screen.getAllByRole("menuitemradio", { name: /\/main$/ });
    expect(choices).toHaveLength(2);
    await user.click(choices[1]);
    expect(onChange).toHaveBeenCalledExactlyOnceWith({ workspaceId: "ws-3" });
  });

  it("supports keyboard selection and dismissal without changing the context", async () => {
    const { user, trigger, onChange } = setup(trips);
    trigger.focus();
    await user.keyboard("{ArrowUp}");
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Search projects" }));
    await user.keyboard("{Escape}");
    expect(onChange).not.toHaveBeenCalled();
    await waitFor(() => expect(document.activeElement).toBe(trigger));
    await user.keyboard("{ArrowUp}{ArrowDown}{ArrowDown}{ArrowDown}{Enter}");
    expect(onChange).toHaveBeenCalledExactlyOnceWith({ collectionId: "work" });
  });

  it("searches both project and branch names and keeps the new-project action available", async () => {
    data.mode = "developer";
    const { user, trigger, onChange } = setup(undefined, data.workspaces[0]);
    await user.click(trigger);
    const search = screen.getByRole("textbox", { name: "Search workspaces" });
    expect(search.getAttribute("placeholder")).toBe("Search workspaces");
    expect(document.activeElement).toBe(search);
    await user.type(search, "MAINS");
    expect(screen.getAllByRole("menuitemradio")).toHaveLength(2);
    await user.clear(search);
    await user.type(search, "no match");
    expect(screen.queryByRole("menuitemradio")).toBeNull();
    expect(screen.getByText("No matching workspaces or branches")).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "New project" })).toBeTruthy();
    await user.clear(search);
    await user.type(search, "feature");
    expect(screen.getAllByRole("menuitemradio")).toHaveLength(1);
    await user.keyboard("{Enter}");
    expect(onChange).toHaveBeenCalledExactlyOnceWith({ workspaceId: "ws-2" });
  });

  it("filters chat projects and keeps Home/End available to edit the search", async () => {
    const { user, trigger, onChange } = setup(trips);
    await user.click(trigger);
    const search = screen.getByRole("textbox", { name: "Search projects" }) as HTMLInputElement;
    await user.type(search, "work");
    expect(screen.getAllByRole("menuitemradio")).toHaveLength(1);
    await user.keyboard("{Home}");
    expect(document.activeElement).toBe(search);
    expect(search.selectionStart).toBe(0);
    await user.keyboard("{End}");
    expect(search.selectionStart).toBe(4);
    await user.keyboard("{Enter}");
    expect(onChange).toHaveBeenCalledExactlyOnceWith({ collectionId: "work" });
  });

  it.each([
    ["developer", "open-add-project"],
    ["work", "create-collection-project"],
    ["chat", "create-collection-project"],
  ])("opens the sidebar's project flow in %s mode", async (mode, action) => {
    data.mode = mode;
    const handler = vi.fn();
    const stopListening = listenForCommandMenuQuickActions(handler);
    try {
      const { user, trigger, onChange } = setup();
      await user.click(trigger);
      await user.click(screen.getByRole("menuitem", { name: "New project" }));
      expect(handler).toHaveBeenCalledExactlyOnceWith(action);
      expect(onChange).not.toHaveBeenCalled();
      expect(screen.queryByRole("menu")).toBeNull();
    } finally {
      stopListening();
    }
  });

  it("toggles shut on the trigger and dismisses outside clicks", async () => {
    const { user, trigger, onChange } = setup();
    expect(trigger.textContent).toBe("No project");
    await user.click(trigger);
    await user.click(trigger);
    expect(screen.queryByRole("menu")).toBeNull();
    await user.click(trigger);
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole("menu")).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
  });
});
