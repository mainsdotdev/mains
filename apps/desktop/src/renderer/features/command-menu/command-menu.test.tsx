// @vitest-environment jsdom
import { act, render, waitFor } from "@testing-library/react";
import { configureStore } from "@reduxjs/toolkit";
import { Provider } from "react-redux";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import type { GlobalSearchResult } from "@mains/contracts/search";
import workspaceReducer from "@/lib/redux/slices/workspaceSlice";
import type { NativeCommandMenuEvent, NativeCommandMenuRequest } from "../../../shared/native-command-menu";
import { setCommandMenuOpen } from "./command-menu-bridge";
import { CommandMenu } from "./command-menu";

const { hits, draft, loadAtlas, pageAddition } = vi.hoisted(() => {
  const base = { title: "Weekly review", subtitle: null, snippet: null, updatedAt: 0 };
  return {
    hits: [
      { ...base, id: "page-1", kind: "atlas", atlasKind: "page" },
      { ...base, id: "mate-1", kind: "mate" },
      { ...base, id: "book-1", kind: "playbook" },
    ] satisfies GlobalSearchResult[],
    draft: { accountId: "account-1", liveAtlasPages: true, acceptsFiles: true, add: vi.fn() },
    loadAtlas: vi.fn().mockResolvedValue({ item: { id: "page-1", kind: "page", title: base.title } }),
    pageAddition: { kind: "page", page: { pageId: "page-1", title: base.title } },
  };
});

vi.mock("@/lib/redux/api", () => ({
  useGetAccountQuery: () => ({ currentData: { id: "account-1" } }),
  useGetRunArtifactsQuery: () => ({}), useGetRunsQuery: () => ({}),
  useListCollectionsQuery: () => ({}), useListProjectsQuery: () => ({}),
  useGlobalSearchQuery: (_input: unknown, { skip }: { skip: boolean }) => ({ currentData: skip ? [] : hits }),
}));
vi.mock("@/lib/platform", async (load) => ({
  ...await load<typeof import("@/lib/platform")>(), isElectron: true,
  useCapabilities: () => ({ macWindowChrome: true }),
}));
vi.mock("@/hooks/use-active-space", () => ({ useActiveSpace: () => ({}) }));
vi.mock("@/hooks/use-dark-mode", () => ({ useDarkMode: () => ({}) }));
vi.mock("@/hooks/use-document-viewer", () => ({ useDocumentViewer: () => ({}) }));
vi.mock("@/hooks/use-open-link", () => ({ useOpenLink: () => vi.fn() }));
vi.mock("@/features/atlas/hooks/use-open-atlas-page", () => ({ useOpenAtlasPage: () => vi.fn() }));
vi.mock("@/features/workspace/hooks/use-current-chat-draft", () => ({
  useCurrentChatDraft: () => draft, getCurrentChatDraft: () => draft,
}));
vi.mock("@/providers/keyboard-shortcuts-provider", () => ({
  useKeyboardShortcut: () => {}, useKeyboardShortcutBinding: () => undefined,
}));
vi.mock("@/lib/menu-png", () => ({ renderMenuPng: () => Promise.resolve(undefined) }));
vi.mock("./use-command-navigation", () => ({ useCommandNavigation: () => ({}) }));
vi.mock("./command-menu-atlas", () => ({ readAtlasSearchResult: loadAtlas, atlasDraftAddition: async () => pageAddition }));

afterEach(() => {
  setCommandMenuOpen(false);
  vi.unstubAllGlobals();
});

it("publishes the new result types and delivers the selected Atlas action to the active draft", async () => {
  let emit: (event: NativeCommandMenuEvent) => void = () => {};
  const present = vi.fn(async (_request: NativeCommandMenuRequest) => ({ success: true, data: true }));
  vi.stubGlobal("api", { app: { commandMenu: {
    present,
    onEvent(listener: typeof emit) { emit = listener; return () => {}; },
  } } });
  const store = configureStore({ reducer: { workspace: workspaceReducer, backends: () => ({ activeBackendId: null }) } });
  render(<Provider store={store}><MemoryRouter><CommandMenu /></MemoryRouter></Provider>);
  act(() => setCommandMenuOpen(true));
  await waitFor(() => expect(present).toHaveBeenCalled());
  const session = present.mock.calls[0][0].session;
  act(() => emit({ session, kind: "query", text: "weekly", revision: 1 }));

  const atlasId = "result:atlas:page-1";
  await waitFor(() => expect(present).toHaveBeenCalledWith(expect.objectContaining({
    kind: "update",
    snapshot: expect.objectContaining({ rows: expect.arrayContaining([
      expect.objectContaining({ id: atlasId, actions: expect.arrayContaining([
        expect.objectContaining({ id: "add-to-current-chat", title: "Add to Current Chat", dismiss: true }),
      ]) }),
      expect.objectContaining({ id: "result:mate:mate-1", meta: "Mate" }),
      expect.objectContaining({ id: "result:playbook:book-1", meta: "Playbook" }),
    ]) }),
  })));
  act(() => emit({ session, kind: "action", id: atlasId, actionId: "add-to-current-chat", revision: 1, dismiss: true }));
  await waitFor(() => expect(draft.add).toHaveBeenCalledExactlyOnceWith(pageAddition));
  expect(loadAtlas).toHaveBeenCalledExactlyOnceWith({ accountId: "account-1", id: "page-1" });
});
