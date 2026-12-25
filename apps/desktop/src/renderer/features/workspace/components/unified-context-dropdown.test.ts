// @vitest-environment jsdom

import { createElement, createRef } from "react";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { UnifiedContextDropdown } from "./unified-context-dropdown";
import type { SkillInfo } from "@/lib/redux/api/providersApi";
import type { MentionableChat } from "@mains/contracts/chat-mentions";
import type { Assistant, AssistantOverview, AssistantWelcome } from "@mains/contracts/assistants";

const getMentionableApps = vi.hoisted(() => vi.fn());

vi.mock("@/lib/redux/api/shellApi", () => ({
  useGetMentionableAppsQuery: getMentionableApps,
}));

const directory = {
  name: "components",
  fullPath: "/repo/src/components",
  type: "directory" as const,
  hasChildren: true,
};

function renderDropdown(overrides: { filterText?: string; providerId?: string; workspacePath?: string; skills?: SkillInfo[]; isLoadingSkills?: boolean; assistantOverview?: Pick<AssistantOverview, "assistants" | "welcomes">; chats?: MentionableChat[]; isLoadingChats?: boolean } = {}) {
  const onSelectFile = vi.fn();
  const onSelectSkill = vi.fn();
  const onSelectAssistant = vi.fn();
  const onSelectChat = vi.fn();
  const onNavigateFile = vi.fn();
  const onClose = vi.fn();

  render(
    createElement(UnifiedContextDropdown, {
      isOpen: true,
      trigger: "@",
      providerId: overrides.providerId,
      filterText: overrides.filterText ?? "",
      workspacePath: overrides.workspacePath ?? "/repo",
      commands: [],
      skills: overrides.skills ?? [],
      assistantOverview: overrides.assistantOverview,
      onSelectAssistant,
      chats: overrides.chats,
      isLoadingChats: overrides.isLoadingChats,
      onSelectChat,
      isLoadingSkills: overrides.isLoadingSkills,
      onSelectCommand: vi.fn(),
      onSelectSkill,
      onSelectFile,
      onNavigateFile,
      onClose,
      dropdownRef: createRef<HTMLDivElement>(),
    }),
  );

  return { onSelectFile, onSelectSkill, onSelectAssistant, onSelectChat, onNavigateFile, onClose };
}

beforeEach(() => {
  getMentionableApps.mockReset();
  getMentionableApps.mockReturnValue({ currentData: [], isFetching: false });
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    callback(0);
    return 1;
  });
  vi.stubGlobal("cancelAnimationFrame", () => undefined);
  Element.prototype.scrollIntoView = vi.fn();
});

describe("UnifiedContextDropdown skill suggestions", () => {
  it("shows the installed plugin and standalone skill while hiding the plugin's skill", async () => {
    const pluginId = "meetings@marketplace";
    const plugin: SkillInfo = {
      name: "meetings",
      displayName: "Meetings",
      pluginId,
      scope: "plugin",
      mentionPath: `plugin://${pluginId}`,
    };
    const pluginSkill: SkillInfo = {
      name: "meetings:search",
      displayName: "Search meetings",
      pluginId,
      scope: "user",
      path: "/plugins/meetings/skills/search/SKILL.md",
    };
    const pluginScopedSkill: SkillInfo = {
      name: "meetings:review",
      displayName: "Review meetings",
      scope: "plugin",
      path: "/plugins/meetings/skills/review/SKILL.md",
    };
    const standaloneSkill: SkillInfo = { name: "meeting-agenda", displayName: "Meeting agenda", pluginId: null, scope: "user" };
    const { onSelectSkill } = renderDropdown({
      filterText: "meeting",
      workspacePath: "",
      skills: [pluginSkill, pluginScopedSkill, plugin, standaloneSkill],
    });

    expect(screen.getByText("Meeting agenda")).toBeTruthy();
    expect(screen.queryByText("Search meetings")).toBeNull();
    expect(screen.queryByText("Review meetings")).toBeNull();
    await userEvent.setup().click(screen.getByRole("menuitem", { name: /Meetings.*Plugin/ }));
    expect(onSelectSkill).toHaveBeenCalledExactlyOnceWith(plugin);
  });
});

describe("UnifiedContextDropdown Mac app mentions", () => {
  it("offers installed apps with a Computer use badge for Codex and selects their context", async () => {
    getMentionableApps.mockReturnValue({
      currentData: [{ bundleId: "com.raycast.macos", name: "Raycast", icon: null }],
      isFetching: false,
    });
    Object.defineProperty(window, "api", {
      configurable: true,
      value: { fileExplorer: { listDir: vi.fn(), searchFiles: vi.fn().mockResolvedValue({ success: true, data: [] }) } },
    });
    const { onSelectSkill } = renderDropdown({ filterText: "raycast", providerId: "codex" });

    const row = screen.getByRole("menuitem", { name: /Raycast.*Computer use/ });
    await userEvent.setup().click(row);

    expect(onSelectSkill).toHaveBeenCalledWith(expect.objectContaining({
      name: "mac-app:com.raycast.macos",
      displayName: "Raycast",
      scope: "computer",
    }));
    expect(getMentionableApps).toHaveBeenCalledWith("raycast", { skip: false });
  });

  it("does not offer computer-use apps for other providers", () => {
    getMentionableApps.mockReturnValue({
      currentData: [{ bundleId: "com.raycast.macos", name: "Raycast", icon: null }],
      isFetching: false,
    });
    Object.defineProperty(window, "api", {
      configurable: true,
      value: { fileExplorer: { listDir: vi.fn(), searchFiles: vi.fn().mockResolvedValue({ success: true, data: [] }) } },
    });
    renderDropdown({ filterText: "raycast", providerId: "claude_code" });

    expect(screen.queryByText("Computer use")).toBeNull();
    expect(getMentionableApps).toHaveBeenCalledWith("raycast", { skip: true });
  });
});

describe("UnifiedContextDropdown assistant calls", () => {
  it("offers ready and legacy mates by responsibility and selects their exact identity by keyboard", async () => {
    Object.defineProperty(window, "api", {
      configurable: true,
      value: { fileExplorer: { listDir: vi.fn(), searchFiles: vi.fn().mockResolvedValue({ success: true, data: [] }) } },
    });
    const assistant: Assistant = {
      id: "testflight", accountId: "default", teamId: "team", name: "Beta checker", description: "TestFlight release checks", instructions: "Verify builds",
      providerId: "codex", spaceId: "codex", model: "model", effort: "high", isArchived: false, avatar: { shape: "cube", color: "mint" },
      conversationSettings: { model: "model", config: {} }, spaceSnapshot: { id: "codex", accountId: "default", name: "Codex", providerId: "codex", mode: "developer", systemPrompt: null },
      createdAt: new Date(), updatedAt: new Date(),
    };
    const configured = { ...assistant, id: "configured", name: "Configured checker" };
    const unfinished = { ...assistant, id: "unfinished", name: "Unfinished checker" };
    const welcome: AssistantWelcome = {
      assistantId: unfinished.id, runId: "setup", state: "ready", wasSkipped: false, answer: null, error: null, createdAt: new Date(),
      question: { header: "Setup", question: "How can I help?", options: [], idleMessage: "Ready", profileSetup: { turns: [] } },
    };
    const { onSelectAssistant, onSelectSkill, onClose } = renderDropdown({
      filterText: "testflight",
      assistantOverview: {
        assistants: [assistant, configured, unfinished, { ...assistant, id: "archived", name: "Archived checker", isArchived: true }],
        welcomes: [welcome, {
          ...welcome, assistantId: configured.id, runId: "configured-setup", state: "skipped", wasSkipped: true,
          question: { ...welcome.question!, profileSetup: { turns: [], saved: true } },
        }],
      },
    });
    expect(screen.getByText("Mates", { exact: true })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Call Beta checker" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Call Configured checker" })).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: "Call Unfinished checker" })).toBeNull();
    expect(screen.queryByRole("menuitem", { name: "Call Archived checker" })).toBeNull();
    await userEvent.setup().keyboard("{Enter}");
    expect(onSelectAssistant).toHaveBeenCalledExactlyOnceWith(assistant);
    expect(onSelectSkill).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledOnce();
  });
});

describe("UnifiedContextDropdown chats", () => {
  const chat: MentionableChat = { runId: "login", title: "Refactor components", providerId: "codex", context: "Web app", updatedAt: 1 };
  const files = (searchFiles: () => Promise<unknown>) => Object.defineProperty(window, "api", {
    configurable: true, value: { fileExplorer: { listDir: vi.fn(), searchFiles: vi.fn(searchFiles) } },
  });
  const active = () => document.querySelector('[data-dropdown-active="true"]')?.textContent;

  it("lists a chat with its project above the files, while Enter still picks the file", async () => {
    files(async () => ({ success: true, data: [directory] }));
    const { onSelectFile, onSelectChat } = renderDropdown({ filterText: "components", chats: [chat] });
    // Nothing but the chat has loaded yet.
    expect(active()).toContain("Refactor components");
    await screen.findByRole("button", { name: "Browse components folder" });
    expect(screen.getAllByRole("menuitem").map((row) => row.textContent)).toEqual(["Refactor componentsWeb app", expect.stringContaining("components")]);
    expect(active()).not.toContain("Refactor");
    await userEvent.setup().keyboard("{Enter}");
    expect(onSelectFile).toHaveBeenCalledExactlyOnceWith(expect.objectContaining(directory));
    expect(onSelectChat).not.toHaveBeenCalled();
  });

  it("selects a chat with the arrow keys, or with Enter when nothing else matches", async () => {
    files(async () => ({ success: true, data: [directory] }));
    const first = renderDropdown({ filterText: "components", chats: [chat] });
    await screen.findByRole("button", { name: "Browse components folder" });
    await userEvent.setup().keyboard("{ArrowUp}{Enter}");
    expect(first.onSelectChat).toHaveBeenCalledExactlyOnceWith(chat);
    cleanup();

    const only = renderDropdown({ filterText: "refactor", workspacePath: "", chats: [chat] });
    await userEvent.setup().keyboard("{Enter}");
    expect(only.onSelectChat).toHaveBeenCalledExactlyOnceWith(chat);
    expect(only.onClose).toHaveBeenCalledOnce();
  });

  it("keeps a row the user moved to when files load later", async () => {
    let finish = (_result: unknown) => {};
    files(() => new Promise((resolve) => { finish = resolve; }));
    const { onSelectChat } = renderDropdown({ filterText: "components", chats: [chat, { ...chat, runId: "second", title: "Second chat" }] });
    await waitFor(() => expect(window.api.fileExplorer.searchFiles).toHaveBeenCalled());
    const user = userEvent.setup();
    await user.keyboard("{ArrowDown}");
    finish({ success: true, data: [directory] });
    await screen.findByRole("button", { name: "Browse components folder" });
    await user.keyboard("{Enter}");
    expect(onSelectChat).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ runId: "second" }));
  });

  it("waits for chats before saying nothing matches", () => {
    renderDropdown({ filterText: "login", workspacePath: "", isLoadingChats: true });
    expect(screen.getByText("Loading...")).toBeTruthy();
    expect(screen.queryByText("No matches")).toBeNull();
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("UnifiedContextDropdown folders", () => {
  it("browses a Windows search result using a relative path and matches drive casing", async () => {
    Object.defineProperty(window, "api", {
      configurable: true,
      value: { fileExplorer: { searchFiles: vi.fn().mockResolvedValue({ success: true, data: [{ ...directory, fullPath: "c:\\Repo\\src\\components" }] }) } },
    });
    const { onNavigateFile } = renderDropdown({ filterText: "components", workspacePath: "C:\\Repo" });
    await userEvent.setup().click(await screen.findByRole("button", { name: "Browse components folder" }));
    expect(onNavigateFile).toHaveBeenCalledWith("src/components/");
    expect(screen.getByText("src")).toBeTruthy();
  });

  it("accepts Windows separators when entering a folder filter", async () => {
    const listDir = vi.fn().mockResolvedValue({ success: true, data: [] });
    const searchFiles = vi.fn().mockResolvedValue({ success: true, data: [] });
    Object.defineProperty(window, "api", { configurable: true, value: { fileExplorer: { listDir, searchFiles } } });
    renderDropdown({ filterText: "src\\components\\", workspacePath: "C:\\Repo" });
    await waitFor(() => expect(listDir).toHaveBeenCalledWith({ dirPath: "C:\\Repo\\src\\components" }));
    expect(searchFiles).not.toHaveBeenCalled();
  });

  it("does not mistake another repository with the same prefix for a workspace child", async () => {
    Object.defineProperty(window, "api", {
      configurable: true,
      value: { fileExplorer: { listDir: vi.fn().mockResolvedValue({ success: true, data: [{ name: "notes.md", fullPath: "/repo-other/src/notes.md", type: "file" }] }) } },
    });
    renderDropdown();
    expect(await screen.findByText("/repo-other/src")).toBeTruthy();
  });

  it("keeps the combined menu loading while skills are still being discovered", async () => {
    const searchFiles = vi.fn().mockResolvedValue({ success: true, data: [] });
    Object.defineProperty(window, "api", {
      configurable: true,
      value: { fileExplorer: { searchFiles } },
    });
    renderDropdown({ providerId: "codex", filterText: "presentations", isLoadingSkills: true });
    await waitFor(() => expect(searchFiles).toHaveBeenCalledOnce());
    await waitFor(() => expect(screen.queryByText("Loading files…")).toBeNull());
    expect(screen.queryByText("No matches")).toBeNull();
    expect(screen.getByText("Loading...")).toBeTruthy();
  });

  it("mentions a folder from the row and keeps browsing as a separate action", async () => {
    const listDir = vi.fn().mockResolvedValue({
      success: true,
      data: [directory],
    });
    Object.defineProperty(window, "api", {
      configurable: true,
      value: { fileExplorer: { listDir, searchFiles: vi.fn() } },
    });
    const user = userEvent.setup();
    const { onSelectFile, onNavigateFile, onClose } = renderDropdown();

    const folderRow = await screen.findByRole("menuitem", {
      name: /components/,
    });
    await user.click(folderRow);

    expect(onSelectFile).toHaveBeenCalledWith(expect.objectContaining(directory));
    expect(onNavigateFile).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("browses into a folder from its arrow without mentioning it", async () => {
    Object.defineProperty(window, "api", {
      configurable: true,
      value: {
        fileExplorer: {
          listDir: vi.fn().mockResolvedValue({ success: true, data: [directory] }),
          searchFiles: vi.fn(),
        },
      },
    });
    const user = userEvent.setup();
    const { onSelectFile, onNavigateFile, onClose } = renderDropdown();

    const browseButton = await screen.findByRole("button", {
      name: "Browse components folder",
    });
    browseButton.focus();
    await user.keyboard("{Enter}");

    expect(onNavigateFile).toHaveBeenCalledWith("components/");
    expect(onSelectFile).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("requests directories when searching the whole workspace", async () => {
    const searchFiles = vi.fn().mockResolvedValue({
      success: true,
      data: [directory],
    });
    Object.defineProperty(window, "api", {
      configurable: true,
      value: {
        fileExplorer: { listDir: vi.fn(), searchFiles },
      },
    });
    renderDropdown({ filterText: "components" });

    await waitFor(() => {
      expect(searchFiles).toHaveBeenCalledWith({
        rootPath: "/repo",
        query: "components",
        max: 150,
        includeDirectories: true,
      });
    });
  });
});
