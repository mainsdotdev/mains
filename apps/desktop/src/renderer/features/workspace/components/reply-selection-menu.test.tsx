// @vitest-environment jsdom
import { createRef } from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { AddChatQuoteContext, OpenSplitContext } from "@/components/layout/split/context";
import { ReplySelectionMenu } from "./reply-selection-menu";
import { ResponseFooter } from "./response-footer";

afterEach(() => { cleanup(); window.getSelection()?.removeAllRanges(); });

function setup(sideChatParentId?: string) {
  const transcript = createRef<HTMLDivElement>();
  const add = vi.fn();
  const open = vi.fn();
  render(<OpenSplitContext.Provider value={open}><AddChatQuoteContext.Provider value={add}>
    <div ref={transcript}>
      <ReplySelectionMenu transcript={transcript} run={{ id: "source", spaceId: "s", mode: "developer",
        status: "running", goal: "Work", workspaceId: "workspace", providerId: "codex", sideChatParentId }} />
      <div data-chat-reply>First response</div>
      <div data-chat-reply>Later response</div>
      <div>Tool output</div>
      <ResponseFooter content="Full response" sideChatParentId={sideChatParentId} />
    </div>
  </AddChatQuoteContext.Provider></OpenSplitContext.Provider>);
  function select(from = "First response", to = from) {
    const range = document.createRange();
    range.setStart(screen.getByText(from).firstChild!, 0);
    range.setEnd(screen.getByText(to).firstChild!, 5);
    range.getBoundingClientRect = () => new DOMRect(5, 120, 80, 18);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    fireEvent(document, new Event("selectionchange"));
  }
  return { add, open, select };
}

it("attaches the selected passage in a new side draft while the original response is running", () => {
  const { add, open, select } = setup();
  select();
  fireEvent.mouseDown(screen.getByText("Ask in side chat"));
  fireEvent.click(screen.getByText("Ask in side chat"));
  expect(open).toHaveBeenCalledWith(expect.objectContaining({ kind: "chat", workspaceId: "workspace",
    spaceId: "s", sideChatParentId: "source" }), expect.objectContaining({ selection: "First" }));
  expect(add).not.toHaveBeenCalled();
  expect(window.getSelection()?.isCollapsed).toBe(true);
  expect(screen.queryByText("Ask in side chat")).toBeNull();
});

it("ignores tool output and cross-reply ranges and dismisses the menu with Escape", () => {
  const { select, add, open } = setup();
  select("Tool output");
  expect(screen.queryByRole("group", { name: "Selected text" })).toBeNull();
  select("First response", "Later response");
  expect(screen.queryByRole("group", { name: "Selected text" })).toBeNull();
  select();
  fireEvent.keyDown(document, { key: "Escape" });
  expect(screen.queryByRole("group", { name: "Selected text" })).toBeNull();
  select();
  const action = screen.getByRole("button", { name: "Add to chat" });
  expect(action.querySelector("svg")).toBeNull();
  fireEvent.click(action);
  expect(add).toHaveBeenCalledWith("source", "First");
  expect(open).not.toHaveBeenCalled();
});

it("returns a complete reply or an excerpt to the originating conversation without nesting", () => {
  const { add, select } = setup("parent");
  const footerAction = screen.getByRole("button", { name: "Add to main chat" });
  expect(footerAction.querySelector("svg[aria-hidden=true]")).toBeTruthy();
  fireEvent.click(footerAction);
  expect(add).toHaveBeenCalledWith("parent", "Full response");
  select();
  expect(screen.queryByText("Ask in side chat")).toBeNull();
  const menu = within(screen.getByRole("group", { name: "Selected text" }));
  fireEvent.click(menu.getByRole("button", { name: "Add to chat" }));
  expect(add).toHaveBeenLastCalledWith("parent", "First");
  expect(add).toHaveBeenCalledTimes(2);
});
