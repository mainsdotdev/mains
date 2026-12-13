// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Assistant, AssistantMemory } from "@mains/contracts/assistants";
import { AssistantMemoryPanel } from "./assistant-memory";

const mutations = vi.hoisted(() => ({ save: vi.fn(), remove: vi.fn() }));
vi.mock("@/lib/redux/api/assistantsApi", () => ({
  useSaveAssistantMemoryMutation: () => [mutations.save, {}],
  useRemoveAssistantMemoryMutation: () => [mutations.remove, {}],
}));
vi.mock("@/hooks/use-suppress-browser-view", () => ({ useSuppressBrowserView: () => true }));

const mate = { id: "mate", accountId: "account", teamId: "team", name: "Release" } as Assistant;
const memory: AssistantMemory = {
  id: "release-check", accountId: mate.accountId, teamId: mate.teamId, assistantId: mate.id,
  title: "Release checklist", content: "**Check signing** before publishing.\n\nVerify the release notes.",
  pinned: true, revision: 3, sourceRunId: null, createdAt: new Date(0), updatedAt: new Date(0),
};

beforeEach(() => {
  mutations.save.mockReset();
  mutations.remove.mockReset().mockReturnValue({ unwrap: async () => undefined });
});
afterEach(cleanup);

describe("Mate memory cards", () => {
  it("keeps Add memory visible and disabled while the new memory form is open", () => {
    render(<AssistantMemoryPanel assistant={mate} memories={[]} />);
    const add = screen.getByRole<HTMLButtonElement>("button", { name: "Add memory" });
    fireEvent.click(add);
    const form = within(screen.getByRole("form", { name: "Add memory" }));
    expect(screen.getByRole("heading", { name: "Saved memories" }).nextElementSibling).toBe(add);
    expect(add.disabled).toBe(true);
    expect(document.activeElement).toBe(form.getByRole("textbox", { name: "Title" }));
    fireEvent.click(form.getByRole("button", { name: "Cancel" }));
    expect(add.disabled).toBe(false);
  });

  it("shows a one-line preview and its origin and hides the list while editing", async () => {
    const shared = { ...memory, id: "team-note", title: "Team note", assistantId: null, sourceRunId: "team-chat-id" };
    render(<AssistantMemoryPanel assistant={mate} memories={[memory, shared]} />);
    const card = within(screen.getByRole("article", { name: memory.title }));
    expect(card.getByRole("heading", { name: memory.title })).toBeTruthy();
    expect(card.getByText("Check signing before publishing. Verify the release notes.").classList.contains("truncate")).toBe(true);
    expect(card.getByText("Added by you")).toBeTruthy();
    expect(within(screen.getByRole("article", { name: shared.title })).getByText("Source conversation team-cha")).toBeTruthy();
    const editLabel = `Edit ${memory.title}`;
    fireEvent.click(card.getByRole("button", { name: editLabel }));
    const editor = within(screen.getByRole("form", { name: "Edit memory" }));
    expect(editor.getByRole<HTMLTextAreaElement>("textbox", { name: "Memory" }).value).toBe(memory.content);
    expect(document.activeElement).toBe(editor.getByRole("textbox", { name: "Title" }));
    expect(screen.queryAllByRole("article")).toHaveLength(0);
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Add memory" }).disabled).toBe(true);
    fireEvent.click(editor.getByRole("button", { name: "Cancel" }));
    expect(screen.getAllByRole("article")).toHaveLength(2);

    mutations.save.mockReturnValueOnce({ unwrap: async () => memory });
    fireEvent.click(screen.getByRole("button", { name: editLabel }));
    fireEvent.click(screen.getByRole("button", { name: "Save memory" }));
    await waitFor(() => expect(screen.getAllByRole("article")).toHaveLength(2));
    expect(screen.queryByRole("form", { name: "Edit memory" })).toBeNull();
  });

  it("asks for confirmation and removes only the confirmed memory revision", async () => {
    render(<AssistantMemoryPanel assistant={mate} memories={[memory]} />);
    const trigger = screen.getByRole("button", { name: `Remove ${memory.title}` });
    fireEvent.click(trigger);
    const dialog = within(screen.getByRole("alertdialog", { name: "Remove memory?" }));
    expect(mutations.remove).not.toHaveBeenCalled();
    fireEvent.click(dialog.getByRole("button", { name: /^Cancel/ }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(mutations.remove).not.toHaveBeenCalled();
    await waitFor(() => expect(document.activeElement).toBe(trigger));

    fireEvent.click(trigger);
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(mutations.remove).toHaveBeenCalledExactlyOnceWith({ accountId: mate.accountId, id: memory.id, revision: memory.revision });
  });

  it("shows a removal error in the panel and keeps the note", async () => {
    mutations.remove.mockReturnValueOnce({ unwrap: async () => { throw new Error("Memory changed. Reload it before deleting"); } });
    render(<AssistantMemoryPanel assistant={mate} memories={[memory]} />);
    fireEvent.click(screen.getByRole("button", { name: `Remove ${memory.title}` }));
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Delete" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Memory changed. Reload it before deleting");
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(screen.getByRole("article", { name: memory.title })).toBeTruthy();
  });
});
