// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { Run } from "../types";
import { WorkspaceTabs } from "./workspace-tabs";

vi.mock("@/lib/platform", () => ({ useIsMobile: () => false }));
vi.mock("@/hooks/use-browser-panel", () => ({
  useBrowserPanel: () => ({ isOpen: false, isExpanded: false, toggleExpanded: () => {} }),
}));
vi.mock("./chat-actions-menu", () => ({ ChatActionsMenu: () => null }));

afterEach(cleanup);

it("shows both providers in the conversation header after a handoff, as the sidebar row does", () => {
  const conversation = {
    id: "run", workspaceId: "ws", status: "succeeded", providerId: "claude_code", mode: "developer",
    goal: "Hello", title: "Hello Greeting", previousProviderIds: ["codex"],
  } as Run;
  render(<WorkspaceTabs conversation={conversation} activeTab="run" issueTabs={[]}
    onSelectEditorTab={() => {}} onSelectRunTab={() => {}} onSelectIssueTab={() => {}} onCloseIssueTab={() => {}} />);

  expect(screen.getByTitle("Codex, Claude (current)")).toBeTruthy();
});
