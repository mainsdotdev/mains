// @vitest-environment jsdom

import { createElement } from "react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { assistantMentionTextColor } from "@/features/assistants/components/assistant-avatar";
import { atlasPageMentionToken } from "@mains/contracts/atlas";

const { openFile, openDocument, openLink, openChat } = vi.hoisted(() => ({ openFile: vi.fn(), openDocument: vi.fn(), openLink: vi.fn(), openChat: vi.fn() }));
vi.mock("../hooks/use-open-chat-mention", () => ({ useOpenChatMention: () => openChat }));
vi.mock("../hooks/use-open-file-in-editor", () => ({ useOpenFileInEditor: () => openFile }));
vi.mock("@/hooks/use-document-viewer", () => ({ useDocumentViewer: () => ({ open: openDocument }) }));
vi.mock("@/hooks/use-open-link", () => ({ useOpenLink: () => openLink }));
import { appApi } from "@/lib/transport";

import {
  PromptMarkdown,
  promptMessageMentionsFile,
} from "./prompt-markdown";

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.clearAllMocks(); });

function Location() {
  const location = useLocation();
  return createElement("output", { "aria-label": "Location" }, location.pathname + location.search);
}

describe("PromptMarkdown", () => {
  it("preserves the starting number of a sent prompt", () => {
    const { container } = render(createElement(MemoryRouter, null,
      createElement(PromptMarkdown, null, "2. adımı uygulamak kolay mı?"),
    ));

    expect(container.querySelector("ol")?.start).toBe(2);
  });

  it("restores saved Atlas icons, opens pages and preserves sentence punctuation", () => {
    const pages = [
      { pageId: "roadmap-1", title: "Product Roadmap", icon: "emoji:🗺️" },
      { pageId: "notes-2", title: "Release Notes" },
    ];
    const [roadmap, notes] = pages.map(({ pageId }) => atlasPageMentionToken(pageId));
    const { container } = render(createElement(MemoryRouter, null, createElement(PromptMarkdown, {
      atlasPages: pages,
    }, `Read ${roadmap}. Compare it to ${notes}.`)));

    const roadmapLink = screen.getByRole("link", { name: "Product Roadmap" });
    expect(roadmapLink.textContent).toContain("🗺️");
    expect(screen.getByRole("link", { name: "Release Notes" }).querySelector("svg")).toBeTruthy();
    expect(container.textContent).toBe("Read 🗺️Product Roadmap. Compare it to Release Notes.");
    fireEvent.click(roadmapLink);
    expect(openLink).toHaveBeenCalledExactlyOnceWith("/atlas/roadmap-1");
  });

  it("shows mentioned chats by title and opens them, except in a chat synced from another computer", () => {
    const chats = [{ runId: "login", title: "Fix login", providerId: "codex" }, { runId: "login-2", title: `Long ${"title ".repeat(20)}`, providerId: "removed-agent" }];
    const message = (canOpenChats?: boolean) => createElement(MemoryRouter, null,
      createElement(PromptMarkdown, { chats, canOpenChats }, "Continue @chat-login. See @chat-login-2, not `@chat-login` or @chat-unknown"));
    const { container, rerender } = render(message());

    fireEvent.click(screen.getByRole("button", { name: "Fix login" }));
    expect(openChat).toHaveBeenCalledExactlyOnceWith("login");
    const long = screen.getByRole("button", { name: /^Long title/ });
    expect(long.textContent).toMatch(/^.{40,47}…$/);
    expect(long.title).toBe(chats[1].title);
    expect(long.querySelector("svg")).toBeTruthy();
    expect(container.querySelector("code")?.textContent).toBe("@chat-login");
    expect(container.textContent).toContain("or @chat-unknown");

    rerender(message(false));
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByText("Fix login")).toBeTruthy();
  });

  it("renders a saved assistant's exact token as its human name without a skill destination", () => {
    const avatar = { shape: "cube", color: "mint" } as const;
    render(createElement(MemoryRouter, null, createElement(PromptMarkdown, {
      skills: [{ name: "123", token: "@assistant-123", displayName: "TestFlight", scope: "assistant", assistantAvatar: avatar }],
    }, "@assistant-123 check build 42")));
    expect(screen.getByText("TestFlight").parentElement?.style.color).toBe(assistantMentionTextColor(avatar));
    expect(document.querySelector('[data-avatar-shape="cube"]')).toBeTruthy();
    expect(screen.queryByText(/@assistant-123/)).toBeNull();
    fireEvent.click(screen.getByText("TestFlight"));
    expect(openDocument).not.toHaveBeenCalled();
    expect(openFile).not.toHaveBeenCalled();
  });

  it("opens a sent skill mention's Markdown document through the composer navigation", async () => {
    const path = "/Users/user/.claude/skills/frontend-design/SKILL.md";
    const checkPath = vi.spyOn(appApi.fileExplorer, "getPathInfo").mockResolvedValue({
      success: true, data: { exists: true, isFile: true, isDirectory: false },
    });
    render(createElement(MemoryRouter, null, createElement(PromptMarkdown, {
      skills: [{ name: "frontend-design", path }], providerId: "claude_code",
    }, "$frontend-design nedir bu")));

    fireEvent.click(screen.getByText("frontend-design"));
    await waitFor(() => expect(openDocument).toHaveBeenCalledExactlyOnceWith({ path, fileName: "SKILL.md", docType: "md" }));
    expect(checkPath).toHaveBeenCalledExactlyOnceWith(path);
    expect(openFile).not.toHaveBeenCalled();
  });

  it("activates a skill with the keyboard without submitting a form", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn((event: { preventDefault: () => void }) => event.preventDefault());
    vi.spyOn(appApi.fileExplorer, "getPathInfo").mockResolvedValue({
      success: true, data: { exists: true, isFile: true, isDirectory: false },
    });
    render(createElement(MemoryRouter, null, createElement("form", { onSubmit },
      createElement(PromptMarkdown, { skills: [{ name: "design", path: "/skills/design/SKILL.md" }] }, "$design"))));

    await user.tab();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(openDocument).toHaveBeenCalledOnce());
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("opens sent plugin mentions with their provider and exact plugin identity", () => {
    const pluginId = "gmail@market/place?version=1";
    render(createElement(MemoryRouter, { initialEntries: ["/code"] },
      createElement(PromptMarkdown, { skills: [{ name: "gmail", displayName: "Gmail", scope: "plugin", mentionPath: `plugin://${pluginId}` }], providerId: "codex" }, "$gmail"),
      createElement(Location)));

    fireEvent.click(screen.getByText("Gmail"));
    const target = new URL(screen.getByLabelText("Location").textContent!, "https://mains.local");
    expect(target.pathname).toBe("/plugins");
    expect(target.searchParams.get("plugin")).toBe(pluginId);
    expect(target.searchParams.get("provider")).toBe("codex");
    expect(openDocument).not.toHaveBeenCalled();
  });

  it("keeps mentions with no destination and computer app mentions inert", () => {
    render(createElement(MemoryRouter, null, createElement(PromptMarkdown, { skills: [
      { name: "missing" }, { name: "mac-app", displayName: "Raycast", scope: "computer", path: "/Applications/Raycast.app" },
    ] }, "$missing @Raycast")));
    fireEvent.click(screen.getByText("missing"));
    fireEvent.click(screen.getByText("Raycast"));
    expect(screen.queryByRole("button")).toBeNull();
    expect(openDocument).not.toHaveBeenCalled();
    expect(openFile).not.toHaveBeenCalled();
  });

  it("opens the source file of a sent code selection", () => {
    const path = "/workspace/hero.tsx";
    render(createElement(MemoryRouter, null, createElement(PromptMarkdown, null, `check @${path}#L12-18`)));
    fireEvent.click(screen.getByText("hero.tsx:12-18"));
    expect(openFile).toHaveBeenCalledExactlyOnceWith(path);
  });

  it("opens a sent file mention through the same editor navigation as the composer", () => {
    const path = "/workspace/components/bridge-hero-section.tsx";
    render(createElement(MemoryRouter, null, createElement(PromptMarkdown, {
      files: [{ fullPath: path, basename: "bridge-hero-section.tsx" }],
    }, `refactor @${path}`)));

    expect(screen.getByRole("button", { name: "bridge-hero-section.tsx" })).toBeTruthy();
    fireEvent.click(screen.getByText("bridge-hero-section.tsx"));
    expect(openFile).toHaveBeenCalledExactlyOnceWith(path);
  });

  it("opens a sent file mention with the keyboard without submitting a form", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn((event: { preventDefault: () => void }) => event.preventDefault());
    const path = "/workspace/hero.tsx";
    render(createElement(MemoryRouter, null, createElement("form", { onSubmit },
      createElement(PromptMarkdown, { files: [{ fullPath: path, basename: "hero.tsx" }] }, `refactor @${path}`))));

    await user.tab();
    await user.keyboard("{Enter}");
    expect(openFile).toHaveBeenCalledExactlyOnceWith(path);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("keeps directory mentions inert", () => {
    const path = "/workspace/components";
    render(createElement(MemoryRouter, null, createElement(PromptMarkdown, {
      files: [{ fullPath: path, basename: "components", isDirectory: true }],
    }, `refactor @${path}`)));

    fireEvent.click(screen.getByText("components"));
    expect(screen.queryByRole("button")).toBeNull();
    expect(openFile).not.toHaveBeenCalled();
  });

  it("renders GFM tables and keeps composer context as chips", () => {
    const filePath = "/workspace/blog-page-client.tsx";
    const tick = String.fromCharCode(96);
    const source = [
      "| Priority | Recommendation |",
      "| --- | --- |",
      "| High | Use " +
        tick +
        "h1" +
        tick +
        " with $research and @" +
        filePath +
        " |",
    ].join("\n");

    const { container } = render(
      createElement(
        MemoryRouter,
        null,
        createElement(
          PromptMarkdown,
          {
            skills: [{ name: "research", displayName: "Research" }],
            files: [{ fullPath: filePath, basename: "blog-page-client.tsx" }],
          },
          source,
        ),
      ),
    );

    expect(container.querySelector("table")).not.toBeNull();
    expect(screen.getByText("Priority").tagName).toBe("TH");
    expect(screen.getByText("h1").tagName).toBe("CODE");
    expect(screen.getByTitle("Research")).not.toBeNull();
    expect(screen.getByTitle(filePath)).not.toBeNull();
  });

  it("leaves context-looking text literal inside code", () => {
    const tick = String.fromCharCode(96);
    const { container } = render(
      createElement(
        MemoryRouter,
        null,
        createElement(
          PromptMarkdown,
          { skills: [{ name: "research", displayName: "Research" }] },
          tick + "$research" + tick,
        ),
      ),
    );

    expect(container.querySelector("code")?.textContent).toBe("$research");
    expect(screen.queryByTitle("Research")).toBeNull();
  });
});

describe("promptMessageMentionsFile", () => {
  it("distinguishes an inline file chip from a code selection", () => {
    const path = "/workspace/page.tsx";

    expect(promptMessageMentionsFile("Read @" + path, path)).toBe(true);
    expect(promptMessageMentionsFile("Read @" + path + "#L12", path)).toBe(
      false,
    );
  });
});
