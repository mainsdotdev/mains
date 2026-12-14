// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ArchivedRun, ArchivedWorkspace } from "@/lib/redux/api";
import ArchiveSettings, {
  ArchivedWorkspaceRow,
  groupArchivedRuns,
} from "./archived-workspaces";

const api = vi.hoisted(() => ({
  runs: [] as ArchivedRun[],
  restore: vi.fn(),
}));

vi.mock("@/lib/redux/api", () => ({
  useListArchivedRunsQuery: () => ({ data: api.runs }),
  useListArchivedWorkspacesQuery: () => ({ data: [] }),
  useUnarchiveRunMutation: () => [api.restore, {}],
  useUnarchiveWorkspaceMutation: () => [vi.fn()],
  useDeleteRunMutation: () => [vi.fn(), {}],
  useDeleteWorkspaceMutation: () => [vi.fn(), {}],
}));

function archivedWorkspace(
  overrides: Partial<ArchivedWorkspace> = {},
): ArchivedWorkspace {
  return {
    id: "workspace-1",
    accountId: "default",
    projectId: "project-1",
    name: "Archived workspace",
    rootPath: "/tmp/workspace-1",
    repoUrl: null,
    baseBranch: "main",
    metadata: null,
    status: "done",
    isArchived: true,
    sortOrder: 0,
    pinnedAt: null,
    createdAt: new Date("2026-08-01T00:00:00Z"),
    updatedAt: new Date("2026-08-02T00:00:00Z"),
    projectName: "Project",
    pathExists: true,
    worktree: null,
    ...overrides,
  };
}

describe("ArchivedWorkspaceRow", () => {
  it("shows a missing Project and disables only Unarchive", () => {
    const markup = renderToStaticMarkup(
      createElement(ArchivedWorkspaceRow, {
        workspace: archivedWorkspace({ projectName: null }),
        onDelete: vi.fn(),
        onUnarchive: vi.fn(),
      }),
    );

    expect(markup).toContain("Project missing");
    expect(markup.match(/ disabled=""/g)).toHaveLength(1);
    expect(markup).toMatch(/<button[^>]*disabled=""[^>]*>Unarchive<\/button>/);
  });

  it("keeps Unarchive available when the Project exists", () => {
    const markup = renderToStaticMarkup(
      createElement(ArchivedWorkspaceRow, {
        workspace: archivedWorkspace(),
        onDelete: vi.fn(),
        onUnarchive: vi.fn(),
      }),
    );

    expect(markup).not.toContain("Project missing");
    expect(markup).not.toContain('disabled=""');
  });
});

function archivedRun(overrides: Partial<ArchivedRun> = {}): ArchivedRun {
  return {
    id: "run-1",
    accountId: "default",
    workspaceId: null,
    collectionId: null,
    spaceId: null,
    providerId: "claude_code",
    mode: "developer",
    model: null,
    title: "A run",
    goal: null,
    status: "succeeded",
    systemPrompt: null,
    configSnapshot: null,
    toolPolicySnapshot: null,
    startedAt: null,
    endedAt: null,
    lastError: null,
    sessionId: null,
    isArchived: true,
    pinnedAt: null,
    createdAt: Date.parse("2026-08-01T00:00:00Z"),
    updatedAt: Date.parse("2026-08-02T00:00:00Z"),
    workspace: null,
    collection: null,
    ...overrides,
  };
}

const scout = { id: "mate-1", name: "Scout", avatar: { shape: "cube", color: "mint" } } as const;

describe("groupArchivedRuns", () => {
  const life = { id: "collection-1", name: "Life", icon: "emoji:❤️" };

  it("splits code runs from chats and names each group by its own owner", () => {
    const sections = groupArchivedRuns(
      [
        archivedRun({
          id: "code-1",
          workspace: { id: "ws-1", name: "mains", isArchived: false, icon: null },
        }),
        archivedRun({ id: "code-2" }),
        archivedRun({
          id: "chat-1",
          mode: "chat",
          collectionId: life.id,
          collection: life,
        }),
        archivedRun({ id: "chat-2", mode: "work" }),
      ],
      "",
    );

    expect(
      sections.map((section) => [
        section.key,
        section.groups.map((group) => [group.title, group.runs.length]),
      ]),
    ).toEqual([
      [
        "code",
        [
          ["mains", 1],
          ["No workspace", 1],
        ],
      ],
      [
        "chats",
        [
          ["Life", 1],
          ["No project", 1],
        ],
      ],
    ]);
  });

  it("files a chat with no project under No project", () => {
    const [chats] = groupArchivedRuns(
      [archivedRun({ mode: "chat" })],
      "",
    );

    expect(chats.key).toBe("chats");
    expect(chats.groups.map((group) => group.title)).toEqual(["No project"]);
  });

  it("carries each group's own icon", () => {
    const [code, chats] = groupArchivedRuns(
      [
        archivedRun({
          id: "code-1",
          workspace: {
            id: "ws-1",
            name: "mains",
            isArchived: false,
            icon: "icon:rocket",
          },
        }),
        archivedRun({
          id: "chat-1",
          mode: "chat",
          collectionId: life.id,
          collection: life,
        }),
      ],
      "",
    );

    expect(code.groups[0].icon).toBe("icon:rocket");
    expect(chats.groups[0].icon).toBe("emoji:❤️");
  });

  it("matches a chat on its project name and drops empty sections", () => {
    const sections = groupArchivedRuns(
      [
        archivedRun({
          id: "code-1",
          workspace: { id: "ws-1", name: "mains", isArchived: false, icon: null },
        }),
        archivedRun({
          id: "chat-1",
          mode: "chat",
          collectionId: life.id,
          collection: life,
        }),
      ],
      "life",
    );

    expect(sections).toHaveLength(1);
    expect(sections[0].key).toBe("chats");
    expect(sections[0].groups[0].runs.map((run) => run.id)).toEqual(["chat-1"]);
  });

  it("groups Mate chats by identity across modes and searches by Mate name", () => {
    const otherScout = { ...scout, id: "mate-2", avatar: { shape: "sphere", color: "blue" } } as const;
    const [section] = groupArchivedRuns([
      archivedRun({ id: "work", mode: "work", assistantId: scout.id, assistant: scout }),
      archivedRun({
        id: "code",
        assistantId: scout.id,
        assistant: scout,
        workspace: { id: "ws-1", name: "mains", isArchived: false, icon: null },
      }),
      archivedRun({ id: "other", mode: "work", assistantId: otherScout.id, assistant: otherScout }),
      archivedRun({ id: "regular", mode: "chat", title: "Another conversation" }),
    ], "scout");

    expect(section.key).toBe("mates");
    expect(section.groups.map(({ assistant, runs }) => [assistant, runs.map(({ id }) => id)]))
      .toEqual([[scout, ["work", "code"]], [otherScout, ["other"]]]);
  });
});

describe("Archive Settings Mate chats", () => {
  afterEach(() => {
    cleanup();
    api.restore.mockReset();
    vi.unstubAllGlobals();
  });

  it("shows the Mate avatar and provider icons, then opens the restored chat in Chats", async () => {
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
    const chat = archivedRun({
      id: "archived-chat",
      title: "Archived chat",
      mode: "work",
      assistantId: scout.id,
      assistant: scout,
      providerId: "codex",
      previousProviderIds: ["claude_code", "claude_code"],
    });
    api.runs = [chat];
    api.restore.mockReturnValue({ unwrap: async () => ({ ...chat, isArchived: false }) });
    function Destination() {
      const { search } = useLocation();
      return createElement("output", { "aria-label": "Mate destination" }, search);
    }
    const view = render(createElement(MemoryRouter, { initialEntries: ["/settings?section=archive"] },
      createElement(Routes, null,
        createElement(Route, { path: "/settings", element: createElement(ArchiveSettings) }),
        createElement(Route, { path: "/assistants", element: createElement(Destination) }),
      ),
    ));
    fireEvent.click(screen.getByRole("tab", { name: "Runs" }));

    expect(screen.getByRole("heading", { name: "Mate chats" })).toBeTruthy();
    expect(screen.getByText(scout.name).parentElement!.querySelector('[data-avatar-shape="cube"]')).toBeTruthy();
    const icons = view.container.querySelector('[title="Claude, Codex (current)"]');
    expect(icons?.querySelectorAll("svg")).toHaveLength(2);
    expect(screen.queryByText(/^(Codex|Claude)$/, { ignore: "script, style, title" })).toBeNull();

    const group = screen.getByText(scout.name).closest("section")!;
    fireEvent.click(within(group).getByRole("button", { name: "Restore" }));
    expect(api.restore).toHaveBeenCalledWith(chat.id);
    const destination = await screen.findByLabelText("Mate destination");
    expect(Object.fromEntries(new URLSearchParams(destination.textContent ?? "")))
      .toEqual({ assistant: scout.id, run: chat.id, tab: "chats" });
  });
});
