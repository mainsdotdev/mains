// @vitest-environment jsdom
import { useEffect, useImperativeHandle, useRef, useState } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { configureStore } from "@reduxjs/toolkit";
import { Provider } from "react-redux";
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import atlasReducer, { closeAtlasPageTab, openAtlasPageTab } from "@/lib/redux/slices/atlasSlice";
import { MainHeaderProvider, useMainHeader } from "@/hooks/use-main-header";
import type { AtlasPageEditorHandle } from "@/features/atlas/components/atlas-page-editor";
import Atlas from "./Atlas";
import { OpenSplitContext, PaneChromeContext } from "@/components/layout/split/context";
import { AtlasPageToolbar } from "@/features/atlas/components/atlas-page-toolbar";
import type { ProviderVariant } from "@/lib/provider-variants";
import { requestAtlasPage, type AtlasPageAction, type AtlasPendingPageAction } from "@/features/atlas/lib/page-actions";
import { useModeConfig } from "@/hooks/use-mode-config";

const mocks = vi.hoisted(() => ({
  flush: vi.fn(), create: vi.fn(), error: vi.fn(), performAction: vi.fn(),
  providerVariant: "codex" as ProviderVariant,
  spaceMode: "chat" as "chat" | "work" | "developer",
  readAccount: vi.fn(),
  transport: "backend-a",
  items: [] as { id: string; title: string; kind: "page"; trashedAt: string | null }[],
  fetching: false,
  listError: false,
}));
vi.mock("@/lib/redux/api", () => ({
  useGetAppSettingsQuery: () => ({ data: { activeSpaceId: "active-space" }, isLoading: false }),
  useGetSpacesQuery: () => ({ data: [{ id: "active-space", accountId: "account-1", providerId: mocks.providerVariant === "claude" ? "claude_code" : mocks.providerVariant, mode: mocks.spaceMode }], isLoading: false }),
  useGetAccountQuery: () => {
  mocks.readAccount();
  return { data: { id: "account-1" } };
} }));
vi.mock("@/hooks/use-space-provider-variant", async () => {
  const { getProviderVariant } = await import("@/lib/provider-variants");
  return { useSpaceProviderVariant: () => getProviderVariant(mocks.providerVariant) };
});
vi.mock("@/lib/redux/api/atlasApi", () => ({
  useListAtlasQuery: () => ({ data: mocks.items, currentData: mocks.items, isFetching: mocks.fetching, isError: mocks.listError }),
  useCreateAtlasPageMutation: () => [mocks.create, {}],
}));
vi.mock("@/lib/transport", () => ({ getTransport: () => mocks.transport }));
vi.mock("@/components/ui", async (original) => ({
  ...await original<typeof import("@/components/ui")>(), toast: { error: mocks.error },
}));
vi.mock("@/features/atlas/components/atlas-page-editor", () => ({
  default: function Editor({ id, handleRef, onTitleChange, requestedAction, onActionHandled }: {
    id: string; handleRef: React.Ref<AtlasPageEditorHandle>; onTitleChange: (title: string) => void;
    requestedAction?: AtlasPendingPageAction; onActionHandled?: (token: string) => void;
  }) {
    useImperativeHandle(handleRef, () => ({ flush: () => mocks.flush(id), collectionId: "project-1", performAction: (action: AtlasPageAction) => mocks.performAction(id, action) }), [id]);
    const handled = useRef<string | null>(null);
    useEffect(() => {
      if (!requestedAction || handled.current === requestedAction.token) return;
      handled.current = requestedAction.token;
      onActionHandled?.(requestedAction.token);
      mocks.performAction(id, requestedAction.action);
    }, [id, requestedAction, onActionHandled]);
    const [title, setTitle] = useState(mocks.items.find(item => item.id === id)?.title ?? "Untitled page");
    useEffect(() => { onTitleChange(title); }, [title, onTitleChange]);
    const mode = useModeConfig().mode;
    return <><AtlasPageToolbar title={title} isFavorite={false} trashed={false} collectionId={null}
      collections={[]} onFavorite={vi.fn()} onAction={vi.fn()} /><div data-testid="editor">{id}</div><output data-testid="editor-mode">{mode}</output><button onClick={() => setTitle("Edited title")}>Rename page</button></>;
  },
}));
vi.mock("@/features/atlas/components/atlas-library", () => ({ AtlasLibrary: function Library() {
  const navigate = useNavigate();
  const mode = useModeConfig().mode;
  return <><div>Library</div><output data-testid="library-mode">{mode}</output>{mocks.items.map((item) => <button key={item.id} onClick={() => navigate(`/atlas/${item.id}`)}>Open {item.title}</button>)}</>;
} }));

function Home() { return <output data-testid="home-mode">{useModeConfig().mode}</output>; }
vi.mock("@/features/atlas/components/atlas-image-creator", () => ({ default: () => <div>Image creator</div> }));

function HeaderHost() {
  const { header, trailingAction } = useMainHeader();
  const location = useLocation();
  const navigate = useNavigate();
  return <><div data-testid="main-header">{header}{trailingAction}</div><output data-testid="route">{location.pathname}{location.search}</output>
    <output data-testid="pending-action">{location.state?.atlasPageAction?.token ?? ""}</output>
    <button onClick={() => navigate("/atlas?type=page")}>Pages library</button>
    <button onClick={() => navigate("/")}>Home</button></>;
}
const ownerKey = '["local","account-1"]';
function createPage() {
  act(() => requestAtlasPage({ ownerKey, create: true }));
}

function setup(
  path = "/atlas/one",
  open: React.ContextType<typeof OpenSplitContext> = null,
  prepareNextEditor?: NonNullable<React.ContextType<typeof PaneChromeContext>>["prepareNextEditor"],
) {
  const store = configureStore({ reducer: {
    atlas: atlasReducer,
    appSettings: () => ({ sidebarCollapsed: false }),
    backends: () => ({ activeBackendId: null }),
  } });
  render(<Provider store={store}><MemoryRouter initialEntries={[path]}>
    <PaneChromeContext.Provider value={prepareNextEditor ? { position: 0, grip: null, minimize: null, prepareNextEditor } : null}>
    <OpenSplitContext.Provider value={open}><MainHeaderProvider><HeaderHost /><Routes>
      <Route path="/atlas/images/new" element={<Atlas imageCreation />} />
      <Route path="/atlas/images/runs/:runId" element={<Atlas imageCreation />} />
      <Route path="/atlas/:itemId?" element={<Atlas />} /><Route path="/" element={<Home />} /></Routes></MainHeaderProvider></OpenSplitContext.Provider>
    </PaneChromeContext.Provider>
  </MemoryRouter></Provider>);
  return store;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.providerVariant = "codex";
  mocks.spaceMode = "chat";
  mocks.transport = "backend-a";
  mocks.items = [{ id: "one", title: "Page One", kind: "page", trashedAt: null }, { id: "two", title: "Page Two", kind: "page", trashedAt: null }];
  mocks.fetching = false;
  mocks.listError = false;
  mocks.performAction.mockResolvedValue(undefined);
  mocks.flush.mockResolvedValue(true);
  mocks.create.mockImplementation(() => ({ unwrap: async () => {
    mocks.items = [...mocks.items, { id: "new-page", title: "Untitled page", kind: "page", trashedAt: null }];
    return { item: { id: "new-page" } };
  } }));
});
afterEach(cleanup);

describe("Atlas page panels", () => {
  it.each(["/atlas/images/new", "/atlas/images/runs/image-run"])("opens %s without creating a Page tab", async (path) => {
    setup(path);
    expect(await screen.findByText("Image creator")).toBeTruthy();
    expect(screen.getByTestId("main-header").textContent).toBe("New image");
    expect(screen.queryByTestId("editor")).toBeNull();
    expect(screen.queryAllByRole("tab")).toHaveLength(0);
  });
  it("starts another image in the current project from the shell header", async () => {
    setup("/atlas/images/runs/image-run?project=project");
    const newImage = await screen.findByRole("button", { name: "New image" });
    const header = screen.getByTestId("main-header");
    expect(header.contains(newImage)).toBe(true);
    fireEvent.click(newImage);
    expect(screen.getByTestId("route").textContent).toBe("/atlas/images/new?project=project");
    expect(screen.getByText("New image")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "New image" })).toBeNull();
  });
  it.each(["chat", "developer"] as const)("uses Work throughout Atlas and restores %s when returning Home", async (mode) => {
    mocks.spaceMode = mode;
    setup();
    await screen.findByTestId("editor");
    expect(screen.getByTestId("editor-mode").textContent).toBe("work");
    fireEvent.click(screen.getByRole("button", { name: "Pages library" }));
    await screen.findByText("Library");
    expect(screen.getByTestId("library-mode").textContent).toBe("work");
    fireEvent.click(screen.getByRole("button", { name: "Home" }));
    expect(screen.getByTestId("home-mode").textContent).toBe(mode);
    expect(mocks.spaceMode).toBe(mode);
  });
  it.each(["opencode", "cursor", "claude"] as const)("opens direct Page URLs for %s", async (provider) => {
    mocks.providerVariant = provider;
    setup();
    expect(await screen.findByTestId("editor")).toBeTruthy();
    expect(screen.getByText("Page One")).toBeTruthy();
  });

  it("renders one title with its actions in the shell and leaves the library free of page tabs", async () => {
    setup();
    const title = await screen.findByText("Page One");
    const header = screen.getByTestId("main-header");
    expect(header.contains(title)).toBe(true);
    for (const name of ["Add page to favorites", "Page options"]) {
      expect(header.contains(screen.getByRole("button", { name }))).toBe(true);
    }
    expect(screen.queryByRole("navigation", { name: "Page breadcrumb" })).toBeNull();
    expect(screen.queryByRole("button", { name: "New Atlas page tab" })).toBeNull();
    expect(screen.queryByRole("tablist")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Pages library" }));
    await screen.findByText("Library");
    expect(header.childElementCount).toBe(0);
    fireEvent.click(screen.getByRole("button", { name: "Open Page Two" }));
    expect(await screen.findByText("Page Two")).toBeTruthy();
    expect(screen.queryByText("Page One")).toBeNull();
  });

  it("closes the last open page to All even if another page is in history", async () => {
    const store = setup();
    const close = await screen.findByRole("button", { name: "Close Page One" });
    act(() => { store.dispatch(openAtlasPageTab({ ownerKey, id: "two" })); });
    fireEvent.click(close);
    await screen.findByText("Library");
    expect(mocks.flush).toHaveBeenCalledWith("one");
    expect(screen.getByTestId("route").textContent).toBe("/atlas");
    expect(screen.queryByRole("button", { name: /^Close / })).toBeNull();
  });

  it("saves both editors before promoting a companion, then closes it to All", async () => {
    const prepare = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce("two").mockResolvedValue(null);
    setup("/atlas/one", null, prepare);
    const close = await screen.findByRole("button", { name: "Close Page One" });
    mocks.flush.mockResolvedValueOnce(false);
    await act(async () => { fireEvent.click(close); });
    expect(prepare).not.toHaveBeenCalled();
    await act(async () => { fireEvent.click(close); });
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("route").textContent).toBe("/atlas/one");
    fireEvent.click(close);
    const next = await screen.findByRole("button", { name: "Close Page Two" });
    expect(screen.getByTestId("route").textContent).toBe("/atlas/two");
    fireEvent.click(next);
    await screen.findByText("Library");
    expect(screen.getByTestId("route").textContent).toBe("/atlas");
    expect(mocks.flush).toHaveBeenLastCalledWith("two");
    expect(screen.getByTestId("main-header").textContent).toBe("Atlas");
    expect(screen.queryByRole("button", { name: /^Close / })).toBeNull();
  });

  it("creates a companion in the same project without replacing the primary editor", async () => {
    const open = vi.fn();
    setup("/atlas/one", open);
    const editor = await screen.findByTestId("editor");
    createPage();
    await waitFor(() => expect(open).toHaveBeenCalledExactlyOnceWith({ kind: "page", id: "new-page", title: "Untitled page" }));
    expect(mocks.flush).toHaveBeenCalledWith("one");
    expect(mocks.create).toHaveBeenCalledWith({ accountId: "account-1", title: "Untitled page", collectionId: "project-1" });
    expect(screen.getByTestId("editor")).toBe(editor);
    expect(screen.getByTestId("route").textContent).toBe("/atlas/one");
    expect(screen.queryByRole("tab")).toBeNull();
  });

  it("uses the split for a recent page and leaves the primary editor mounted", async () => {
    const open = vi.fn();
    setup("/atlas/one", open);
    const editor = await screen.findByTestId("editor");
    act(() => requestAtlasPage({ ownerKey, id: "two", title: "Page Two" }));
    expect(open).toHaveBeenCalledWith({ kind: "page", id: "two", title: "Page Two" });
    expect(screen.getByTestId("editor")).toBe(editor);
  });

  it("removes stale trashed and permanently deleted tabs while keeping other owners intact", async () => {
    mocks.items = [...mocks.items, { id: "trashed", title: "Deleted page", kind: "page", trashedAt: "2026-10-07" }];
    const store = setup();
    await screen.findByText("Page One");
    act(() => {
      for (const id of ["trashed", "missing", "two"]) store.dispatch(openAtlasPageTab({ ownerKey: '["local","account-1"]', id }));
      store.dispatch(openAtlasPageTab({ ownerKey: '["remote","account-1"]', id: "missing" }));
    });

    await waitFor(() => expect(store.getState().atlas.byOwner['["local","account-1"]'].tabs.map((tab) => tab.id)).toEqual(["one", "two"]));
    expect(store.getState().atlas.byOwner['["remote","account-1"]'].tabs).toEqual([{ id: "missing" }]);
    expect(screen.getByTestId("editor").textContent).toBe("one");
  });

  it("selects a remaining tab when a mutation removes the active Page tab", async () => {
    const store = setup();
    await screen.findByText("Page One");
    createPage();
    await screen.findByText("Untitled page");

    act(() => {
      mocks.items = mocks.items.map((item) => item.id === "new-page" ? { ...item, trashedAt: "2026-10-07" } : item);
      store.dispatch(closeAtlasPageTab({ ownerKey: '["local","account-1"]', id: "new-page" }));
    });

    await waitFor(() => expect(screen.getByTestId("route").textContent).toBe("/atlas/one"));
    expect(screen.queryByRole("tab", { name: "Untitled page" })).toBeNull();
  });

  it("returns to Pages when the final Page is trashed and can still open it from Trash without a tab", async () => {
    const store = setup();
    await screen.findByText("Page One");
    act(() => {
      mocks.items = mocks.items.map((item) => item.id === "one" ? { ...item, trashedAt: "2026-10-07" } : item);
      store.dispatch(closeAtlasPageTab({ ownerKey: '["local","account-1"]', id: "one" }));
    });
    await waitFor(() => expect(screen.getByTestId("route").textContent).toBe("/atlas?type=page"));
    expect(screen.queryAllByRole("tab")).toHaveLength(0);

    act(() => requestAtlasPage({ ownerKey: '["local","account-1"]', id: "one" }));
    await waitFor(() => expect(screen.getByTestId("editor").textContent).toBe("one"));
    expect(screen.queryAllByRole("tab")).toHaveLength(0);
  });

  it("selects a remaining tab when a refreshed library no longer contains the active Page", async () => {
    const store = setup();
    await screen.findByText("Page One");
    act(() => {
      mocks.items = mocks.items.filter((item) => item.id !== "one");
      store.dispatch(openAtlasPageTab({ ownerKey: '["local","account-1"]', id: "two" }));
    });
    await waitFor(() => expect(screen.getByTestId("route").textContent).toBe("/atlas/two"));
    expect(store.getState().atlas.byOwner['["local","account-1"]'].tabs.map((tab) => tab.id)).toEqual(["two"]);
  });

  it.each(["fetching", "listError"] as const)("retains unknown tabs when the library is %s", async (state) => {
    mocks[state] = true;
    const store = setup();
    await screen.findByText("Page One");
    act(() => store.dispatch(openAtlasPageTab({ ownerKey: '["local","account-1"]', id: "not-loaded-yet" })));
    expect(store.getState().atlas.byOwner['["local","account-1"]'].tabs.map((tab) => tab.id)).toEqual(["one", "not-loaded-yet"]);
    expect(screen.queryByRole("tab")).toBeNull();
  });

  it("waits for saving before switching and keeps the page open if saving fails", async () => {
    setup();
    await screen.findByText("Page One");
    createPage();
    await screen.findByText("Untitled page");
    let finish!: (saved: boolean) => void;
    mocks.flush.mockReturnValue(new Promise<boolean>((resolve) => { finish = resolve; }));
    act(() => requestAtlasPage({ ownerKey, id: "one" }));
    expect(screen.getByTestId("editor").textContent).toBe("new-page");
    await act(async () => finish(false));
    expect(screen.getByTestId("editor").textContent).toBe("new-page");
    mocks.flush.mockResolvedValue(true);
    act(() => requestAtlasPage({ ownerKey, id: "one" }));
    await waitFor(() => expect(screen.getByTestId("editor").textContent).toBe("one"));
  });

  it.each(["select", "create"])("drops a pending %s when the backend changes during saving", async (action) => {
    const store = setup();
    await screen.findByText("Page One");
    act(() => store.dispatch(openAtlasPageTab({ ownerKey: '["local","account-1"]', id: "two" })));
    let finish!: (saved: boolean) => void;
    mocks.flush.mockReturnValueOnce(new Promise<boolean>((resolve) => { finish = resolve; }));
    if (action === "create") createPage();
    else act(() => requestAtlasPage({ ownerKey, id: "two" }));
    await waitFor(() => expect(mocks.flush).toHaveBeenCalledOnce());
    mocks.transport = "backend-b";
    await act(async () => finish(true));
    expect(screen.getByTestId("route").textContent).toBe("/atlas/one");
    expect(store.getState().atlas.byOwner['["local","account-1"]'].tabs.map((tab) => tab.id)).toEqual(["one", "two"]);
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it.each(["backend", "route"])("ignores a late Page creation after its %s owner changes", async (change) => {
    setup();
    await screen.findByText("Page One");
    let finish!: (page: { item: { id: string } }) => void;
    const creation = new Promise((resolve) => { finish = resolve; });
    mocks.create.mockImplementationOnce(() => ({ unwrap: () => creation }));
    createPage();
    createPage();
    await waitFor(() => expect(mocks.create).toHaveBeenCalledOnce());
    if (change === "backend") mocks.transport = "backend-b";
    else fireEvent.click(screen.getByRole("button", { name: "Home" }));
    await act(async () => finish({ item: { id: "new-page" } }));
    expect(screen.getByTestId("route").textContent).toBe(change === "backend" ? "/atlas/one" : "/");
    expect(mocks.create).toHaveBeenCalledOnce();
  });

  it("updates the header and group title without replacing the editor", async () => {
    const store = setup();
    const title = await screen.findByText("Page One");
    fireEvent.click(screen.getByRole("button", { name: "Rename page" }));
    expect(screen.getByText("Edited title")).toBe(title);
    expect(store.getState().atlas.byOwner[ownerKey].tabs[0].title).toBe("Edited title");
  });

  it("performs a sidebar action against the active editor without switching or losing its draft", async () => {
    setup();
    await screen.findByTestId("editor");
    act(() => requestAtlasPage({ ownerKey: '["local","account-1"]', id: "one", action: { type: "copy" } }));
    await waitFor(() => expect(mocks.performAction).toHaveBeenCalledWith("one", { type: "copy" }));
    expect(mocks.flush).not.toHaveBeenCalled();
    expect(screen.getByTestId("route").textContent).toBe("/atlas/one");
  });

  it("waits for saving, opens the requested Page, and consumes its action once", async () => {
    setup();
    await screen.findByTestId("editor");
    let finish!: (saved: boolean) => void;
    mocks.flush.mockReturnValue(new Promise<boolean>((resolve) => { finish = resolve; }));
    act(() => requestAtlasPage({ ownerKey: '["local","account-1"]', id: "two", action: { type: "history" } }));
    expect(mocks.performAction).not.toHaveBeenCalled();
    expect(screen.getByTestId("editor").textContent).toBe("one");
    await act(async () => finish(true));
    await waitFor(() => expect(mocks.performAction).toHaveBeenCalledExactlyOnceWith("two", { type: "history" }));
    expect(screen.getByTestId("pending-action").textContent).toBe("");
    expect(screen.queryByRole("tab")).toBeNull();
  });

  it("keeps the current Page and skips the action if its draft cannot save", async () => {
    setup();
    await screen.findByTestId("editor");
    mocks.flush.mockResolvedValue(false);
    await act(async () => requestAtlasPage({ ownerKey: '["local","account-1"]', id: "two", action: { type: "trash" } }));
    expect(screen.getByTestId("editor").textContent).toBe("one");
    expect(mocks.performAction).not.toHaveBeenCalled();
  });

  it("ignores requests belonging to another account/backend and drops a switch after the transport changes", async () => {
    setup();
    await screen.findByTestId("editor");
    await act(async () => requestAtlasPage({ ownerKey: '["other","account-1"]', id: "two", action: { type: "import" } }));
    expect(mocks.flush).not.toHaveBeenCalled();
    let finish!: (saved: boolean) => void;
    mocks.flush.mockReturnValue(new Promise<boolean>((resolve) => { finish = resolve; }));
    act(() => requestAtlasPage({ ownerKey: '["local","account-1"]', id: "two", action: { type: "import" } }));
    mocks.transport = "backend-b";
    await act(async () => finish(true));
    expect(screen.getByTestId("editor").textContent).toBe("one");
    expect(mocks.performAction).not.toHaveBeenCalled();
  });
});
