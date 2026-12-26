// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { OpenSplitContext } from "@/components/layout/split/context";
import { ChatActionsMenu } from "./chat-actions-menu";

const state = vi.hoisted(() => ({ replica: false, mode: "chat", activeTab: "run-source" }));
const actions = vi.hoisted(() => ({ setSection: vi.fn(), deleteChat: vi.fn() }));
const shares = vi.hoisted(() => ({ getShare: vi.fn(), createShare: vi.fn(), revokeShare: vi.fn() }));
vi.mock("@/hooks/use-mode-config", () => ({ useModeConfig: () => ({ mode: state.mode }) }));
vi.mock("@/hooks/use-suppress-browser-view", () => ({ useSuppressBrowserView: () => {} }));
vi.mock("@/lib/transport/api", () => ({ appApi: { runs: shares } }));
vi.mock("@/lib/redux/hooks", () => ({
  useAppSelector: (select: (value: unknown) => unknown) => select({ workspace: { activeTab: state.activeTab }, backends: { activeBackendId: "remote-connection-alias" } }),
}));
vi.mock("@/lib/redux/api", () => ({
  useGetRunByIdQuery: (id: string) => ({ currentData: id ? {
    id, title: "Source conversation", goal: null, pinnedAt: null, ownerBackendId: "source-backend", isReplica: state.replica,
    mode: state.mode, accountId: "account-1", workspaceId: "workspace-1",
  } : undefined }),
  useListRecentRunsQuery: () => ({ currentData: [
    { id: "side", title: "Explain this", ownerBackendId: "source-backend", accountId: "account-1", workspaceId: "workspace-1", spaceId: "s", sideChatParentId: "project-chat" },
    { id: "other", title: "Another parent", ownerBackendId: "source-backend", accountId: "account-1", workspaceId: "workspace-1", spaceId: "s", sideChatParentId: "another" },
  ] }),
  useListChatSectionsQuery: () => ({ currentData: [{ id: "focus", name: "Focus" }] }),
  useCreateChatSectionMutation: () => [vi.fn()],
  useSetChatSectionMutation: () => [actions.setSection],
}));
vi.mock("../hooks/use-chat-actions", () => ({ useChatActions: () => ({
  renameChat: vi.fn(), toggleChatPin: vi.fn(), forkChat: vi.fn(), copyLastMessage: vi.fn(), archiveChat: vi.fn(), deleteChat: actions.deleteChat,
}) }));
afterEach(() => { cleanup(); vi.clearAllMocks(); state.replica = false; state.mode = "chat"; state.activeTab = "run-source"; });

describe("chat actions ownership", () => {
  it.each(["chat", "work"])("omits mutation controls for a synced %s conversation", (mode) => {
    state.mode = mode; state.replica = true;
    render(<ChatActionsMenu />);
    expect(screen.queryByRole("button", { name: "Chat options" })).toBeNull();
  });
  it("keeps source controls when the client uses a different connection alias", () => {
    render(<ChatActionsMenu />);
    expect(screen.getByRole("button", { name: "Chat options" })).toBeTruthy();
  });

  it.each(["work", "chat"])("uses the compact trigger and keeps %s actions", async mode => {
    state.mode = mode;
    render(<ChatActionsMenu compact />);
    const trigger = screen.getByRole("button", { name: "Chat options" });
    expect(trigger.querySelector("svg")?.classList.contains("rotate-180")).toBe(true);
    await userEvent.setup().click(trigger);
    const menu = screen.getByRole("menu", { name: "Chat actions" });
    expect(within(menu).getByRole("menuitem", { name: "Copy recent message" })).toBeTruthy();
    expect(within(menu).queryByRole("menuitem", { name: "Section" })).toBeNull();
  });

  it("reopens a saved side chat in the same project from the parent’s options", async () => {
    state.mode = "developer";
    const open = vi.fn();
    const user = userEvent.setup();
    render(<OpenSplitContext.Provider value={open}><ChatActionsMenu projectRunId="project-chat" /></OpenSplitContext.Provider>);
    await user.click(screen.getByRole("button", { name: "Chat options" }));
    await user.click(screen.getByRole("menuitem", { name: "Side chats (1)" }));
    expect(screen.queryByText("Another parent")).toBeNull();
    await user.click(await screen.findByText("Explain this"));
    expect(open).toHaveBeenCalledWith({ kind: "chat", id: "side", runId: "side", title: "Explain this",
      workspaceId: "workspace-1", spaceId: "s", sideChatParentId: "project-chat" });
  });

  it("opens the project chat actions with the down arrow while a file is selected", async () => {
    state.mode = "developer";
    state.activeTab = "editor";
    actions.setSection.mockReturnValue({ unwrap: () => Promise.resolve() });
    const user = userEvent.setup();
    render(<ChatActionsMenu projectRunId="project-chat" />);
    const trigger = screen.getByRole("button", { name: "Chat options" });
    expect(trigger.querySelector("svg")?.classList.contains("rotate-180")).toBe(true);
    await user.click(trigger);
    const menu = screen.getByRole("menu", { name: "Chat actions" });
    expect(within(menu).getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["Rename", "Pin", "Section", "Share chat", "Archive", "Delete"]);
    await user.click(within(menu).getByRole("menuitem", { name: "Section" }));
    await user.click(await screen.findByText("Focus"));
    expect(actions.setSection).toHaveBeenCalledExactlyOnceWith({ accountId: "account-1", runId: "project-chat", sectionId: "focus" });
  });

  it("leaves project replica headings without an action menu", () => {
    state.mode = "developer";
    state.replica = true;
    render(<ChatActionsMenu projectRunId="replica-chat" />);
    expect(screen.queryByRole("button", { name: "Chat options" })).toBeNull();
  });

  it("previews the link, publishes the selected file, and turns off the link from the same dialog", async () => {
    const id = "0900970e-05ea-4ac1-90f0-97ce433815be";
    const url = `https://share.mains.dev/s/${id}#fixture`;
    const themedURL = `https://share.mains.dev/s/${id}?theme=midnight#fixture`;
    const file = { artifactId: -3, version: "f".repeat(64), name: "guide.md", format: "markdown", byteSize: 2400 };
    const preview = { success: true, data: {
      state: "preview", id, revision: "approved-revision",
      conversation: { version: 1, title: "Source conversation", messages: [
        { role: "user", text: "Create a short guide." },
        { role: "assistant", text: "Here are three places to visit." },
      ] },
      availableFiles: [file, { artifactId: -4, version: "a".repeat(64), name: "notes.txt", format: "text", byteSize: 120 }],
      linkPreview: { theme: "aura", title: "Source conversation" },
    } };
    shares.getShare.mockResolvedValueOnce(preview).mockResolvedValueOnce({
      success: true, data: { state: "active", id, url, expiresAt: Date.now() + 60_000,
        linkPreview: { theme: "midnight", title: "Source conversation" } },
    }).mockResolvedValueOnce(preview);
    shares.createShare.mockResolvedValueOnce({ success: true, data: { id } });
    shares.revokeShare.mockResolvedValueOnce({ success: true, data: null });
    const user = userEvent.setup();
    render(<ChatActionsMenu />);
    await user.click(screen.getByRole("button", { name: "Chat options" }));
    await user.click(screen.getByRole("menuitem", { name: "Share chat" }));
    const dialog = within(await screen.findByRole("dialog", { name: "Share conversation" }));
    const linkPreview = await dialog.findByRole("group", { name: "Link preview" });
    expect(linkPreview.nextElementSibling).toBe(dialog.getByRole("group", { name: "Include files" }));
    expect(dialog.queryByText("Create a short guide.")).toBeNull();
    expect(dialog.queryByText("Here are three places to visit.")).toBeNull();
    expect(shares.getShare).toHaveBeenCalledWith("run-source", true, true);
    const includeGuide = screen.getByRole("checkbox", { name: "guide.md" });
    expect(includeGuide).toHaveProperty("checked", false);
    expect(screen.getByRole("checkbox", { name: "notes.txt" })).toHaveProperty("checked", false);
    await user.click(includeGuide);
    const background = screen.getByRole("status", { name: "Selected background" });
    expect(background.textContent).toBe("Koruluk");
    await user.click(screen.getByRole("button", { name: "Previous background" }));
    expect(background.textContent).toBe("Gün Batımı");
    await user.keyboard("{ArrowRight}");
    expect(background.textContent).toBe("Koruluk");
    await user.click(screen.getByRole("button", { name: "Next background" }));
    expect(background.textContent).toBe("Deniz");
    expect(shares.createShare).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Create link" }));
    expect(shares.createShare).toHaveBeenCalledExactlyOnceWith({
      runId: "run-source", id, revision: "approved-revision", files: [{ artifactId: file.artifactId, version: file.version }],
      previewTheme: "midnight",
    });
    expect(await screen.findByRole("textbox", { name: "Share link" })).toHaveProperty("value", themedURL);
    await user.click(screen.getByRole("button", { name: "Copy link" }));
    expect(await screen.findByRole("button", { name: "Copied" })).toBeTruthy();
    expect(await navigator.clipboard.readText()).toBe(themedURL);
    await user.click(screen.getByRole("button", { name: "Turn off link" }));
    const cancel = screen.getByRole("button", { name: "Cancel" });
    expect(document.activeElement).toBe(cancel);
    await user.click(cancel);
    expect(shares.revokeShare).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Turn off link" }));
    expect(shares.revokeShare).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Turn off link" }));
    expect(shares.revokeShare).toHaveBeenCalledExactlyOnceWith({ runId: "run-source", id });
    expect(await screen.findByRole("group", { name: "Link preview" })).toBeTruthy();
    expect(screen.getByRole("checkbox", { name: "guide.md" })).toHaveProperty("checked", false);
  });
});
