// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ChatActionsMenu } from "./chat-actions-menu";

const state = vi.hoisted(() => ({ replica: false, mode: "chat", activeTab: "run-source" }));
const actions = vi.hoisted(() => ({ setSection: vi.fn(), deleteChat: vi.fn() }));
vi.mock("@/hooks/use-mode-config", () => ({ useModeConfig: () => ({ mode: state.mode }) }));
vi.mock("@/hooks/use-suppress-browser-view", () => ({ useSuppressBrowserView: () => {} }));
vi.mock("@/lib/redux/hooks", () => ({
  useAppSelector: (select: (value: unknown) => unknown) => select({ workspace: { activeTab: state.activeTab }, backends: { activeBackendId: "remote-connection-alias" } }),
}));
vi.mock("@/lib/redux/api", () => ({
  useGetRunByIdQuery: (id: string) => ({ currentData: id ? {
    id, title: "Source conversation", goal: null, pinnedAt: null, ownerBackendId: "source-backend", isReplica: state.replica,
    mode: state.mode, accountId: "account-1", workspaceId: "workspace-1",
  } : undefined }),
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
    expect(within(menu).getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["Rename", "Pin", "Section", "Archive", "Delete"]);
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
});
