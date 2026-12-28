// @vitest-environment jsdom
import { configureStore } from "@reduxjs/toolkit";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createPortal } from "react-dom";
import { Provider } from "react-redux";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CHANNELS } from "@mains/contracts/channels";
import type { TerminalSession } from "@mains/contracts/terminal";
import type { BrowserChatAction } from "../../../../../shared/browser-chat-window";
import { getChatPanelLayout } from "@/lib/layout";
import { useAppSelector } from "@/lib/redux/hooks";
import { baseApi } from "@/lib/redux/api/baseApi";
import { terminalApi } from "@/lib/redux/api/terminalApi";
import terminalReducer, { selectTerminal, terminalWorkspaceKey } from "@/lib/redux/slices/terminalSlice";
import appSettingsReducer, { setSessionPanelOpen } from "@/lib/redux/slices/appSettingsSlice";
import { resetTransport, setTransport, type Transport } from "@/lib/transport";
import { useModeConfig } from "@/hooks/use-mode-config";
import { useRunningServerSessions } from "./use-running-server-sessions";
import { MainContent } from "@/components/layout/main/main-content";
import { useSessionProject } from "./use-session-project";
import { SessionPanel } from "./session-panel";

vi.mock("@/lib/platform", () => ({ useIsMobile: () => false, useCapabilities: () => ({ windowChrome: false }) }));
vi.mock("./git-actions", () => ({
  GitActionsSection: () => createPortal(<button>Confirm change</button>, document.body),
}));
vi.mock("./session-resources-section", () => ({
  SessionResourcesSection: () => <section aria-label="Sources"><h2>Sources</h2></section>,
}));
vi.mock("@/lib/redux/api", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/redux/api")>(),
  useListProjectsQuery: () => ({ data: [{ id: "project", name: "mains", icon: "emoji:🌴" }] }),
}));

function session(id: string, workspaceId = "a", ports = [3000]): TerminalSession {
  return {
    id, workspaceId, workspaceName: workspaceId === "a" ? "Website" : "API", title: "Terminal 1",
    cwd: `/tmp/${workspaceId}`, status: "running", exitCode: null, createdAt: 1,
    servers: ports.map((port) => ({ pid: 10, port, command: "node" })),
  };
}
let sessions: TerminalSession[];
let spaces: { id: string; mode: string; isArchived?: boolean }[];
let activeSpaceId: string;
let testStore: ReturnType<typeof makeStore>;
const events = new Map<string, Set<(payload: unknown) => void>>();
const invoke = vi.fn();
const transport: Transport = {
  kind: "test", invoke, status: () => "connected", onStatusChange: () => () => {},
  subscribe(channel, callback) {
    let listeners = events.get(channel);
    if (!listeners) events.set(channel, listeners = new Set());
    listeners.add(callback);
    return () => listeners!.delete(callback);
  },
};
function changed() { for (const callback of events.get(CHANNELS.terminal.changed) ?? []) callback({}); }
function makeStore() {
  const result = configureStore({
    reducer: {
      [baseApi.reducerPath]: baseApi.reducer, terminal: terminalReducer, appSettings: appSettingsReducer,
      backends: () => ({ activeBackendId: null }), workspace: () => ({ activeWorkspaceId: "a", activeTab: "run-1", previousNonEditorTab: null }),
    },
    middleware: (defaults) => defaults().concat(baseApi.middleware),
  });
  result.dispatch(setSessionPanelOpen(true));
  return result;
}
function Location() { return <span data-testid="location">{useLocation().pathname}</span>; }
const branchName = "feature/session-panel-with-a-long-branch-name";
function PanelHarness({ allowSessionDetails, workspaceId, runId, splitActive }: {
  allowSessionDetails: boolean;
  workspaceId: string | null;
  runId: string | null;
  splitActive: boolean;
}) {
  const mode = useModeConfig();
  const serverSessions = useRunningServerSessions(mode.showSessionPanel, workspaceId);
  const showSessionPanel = mode.showSessionPanel && (allowSessionDetails || serverSessions.length > 0);
  const project = useSessionProject(showSessionPanel && allowSessionDetails && mode.showGitActions && workspaceId
    ? { id: workspaceId, projectId: "project", rootPath: "/repos/feature" } : undefined);
  const sessionPanelOpen = useAppSelector(state => state.appSettings.sessionPanelOpen);
  const { contentInsetRight } = getChatPanelLayout({
    isMobile: false, splitActive, rightEdgeOccupied: false, sessionPanelOpen: showSessionPanel && sessionPanelOpen,
    hasSubagents: false, subagentPanelCollapsed: false,
  });
  return <MainContent
    contentInsetRight={contentInsetRight}
    contentOverlay={showSessionPanel && <SessionPanel allowSessionDetails={allowSessionDetails} runId={runId} serverSessions={serverSessions} project={project} />}
  >
    <Location />
  </MainContent>;
}
function panel({ allowSessionDetails = true, workspaceId = "a", runId = "run-1", path = "/code/a", splitActive = false }: {
  allowSessionDetails?: boolean;
  workspaceId?: string | null;
  runId?: string | null;
  path?: string;
  splitActive?: boolean;
} = {}) {
  return <Provider store={testStore}><MemoryRouter initialEntries={[path]}>
    <PanelHarness allowSessionDetails={allowSessionDetails} workspaceId={workspaceId} runId={runId} splitActive={splitActive} />
  </MemoryRouter></Provider>;
}

beforeEach(() => {
  sessions = [];
  spaces = [{ id: "code", mode: "developer" }];
  activeSpaceId = "code";
  events.clear();
  invoke.mockReset().mockImplementation(async (channel: string, args: unknown[] = []) => {
    if (channel === CHANNELS.workspace.getLatestDiffSummary) return { success: true, data: args[0] === "a"
      ? { stats: { shortstat: "2 files changed, 7100 insertions(+), 3294 deletions(-)" } } : null };
    if (channel === CHANNELS.workspace.listGitStates) return { success: true, data: [
      { workspaceId: "a", branch: branchName, pathExists: true },
      { workspaceId: "b", branch: "release", pathExists: true },
    ] };
    if (channel === CHANNELS.terminal.list) return { success: true, data: structuredClone(sessions) };
    if (channel === CHANNELS.space.getAll) return { success: true, data: structuredClone(spaces) };
    if (channel === CHANNELS.appSettings.get) return { success: true, data: { activeSpaceId } };
    if (channel === CHANNELS.appSettings.update) {
      activeSpaceId = (args[0] as { activeSpaceId: string }).activeSpaceId;
      return { success: true, data: { activeSpaceId } };
    }
    if (channel === CHANNELS.space.update) {
      const [id, patch] = args as [string, { mode: string }];
      const space = spaces.find((item) => item.id === id)!;
      space.mode = patch.mode;
      return { success: true, data: { ...space } };
    }
    if (channel === CHANNELS.terminal.destroy) {
      sessions = sessions.filter((entry) => entry.id !== args[0]);
      changed();
    }
    return { success: true, data: undefined };
  });
  setTransport(transport);
  testStore = makeStore();
});
afterEach(async () => {
  cleanup();
  testStore.dispatch(baseApi.util.resetApiState());
  await Promise.resolve();
  vi.unstubAllGlobals();
  resetTransport();
});

describe("session panel in the chat pane", () => {
  it("shows the workspace branch and counts on the collapsed project button", async () => {
    testStore.dispatch(setSessionPanelOpen(false));
    const view = render(panel());
    const trigger = screen.getByRole("button", { name: "Open session details" });
    expect(within(trigger).getByText("🌴")).toBeTruthy();
    const branch = await within(trigger).findByText(`/${branchName}`);
    expect(branch.parentElement?.textContent).toBe(`mains/${branchName}`);
    expect(branch.classList.contains("truncate")).toBe(true);
    expect(branch.getAttribute("aria-hidden")).toBe("false");
    const counts = (await within(trigger).findByText("+7,100")).parentElement!;
    expect(within(counts).getByText("-3,294")).toBeTruthy();
    expect(counts.getAttribute("aria-hidden")).toBe("false");
    expect(trigger.querySelector("svg.rotate-90")).toBeNull();
    expect(trigger.closest("[data-shell-header]")).toBeNull();
    expect(trigger.closest("[data-main-content-surface]")).toBeTruthy();
    const transcript = screen.getByTestId("location").parentElement!;
    expect(transcript.contains(trigger)).toBe(false);
    fireEvent.click(trigger);
    const overlay = screen.getByRole("complementary", { name: "Session panel" });
    expect(within(overlay).getByRole("button", { name: "Close session details" })).toBe(trigger);
    // The header must not acquire its inset a frame before the panel expands.
    expect(overlay.style.flexGrow).toBe("0");
    expect(trigger.classList.contains("mt-1.5")).toBe(false);
    expect(within(overlay).getByRole("region", { name: "mains" })).toBeTruthy();
    expect(transcript.style.getPropertyValue("--content-inset-right")).toContain("var(--session-panel-width)");
    expect(invoke).toHaveBeenCalledWith(CHANNELS.workspace.resyncDiff, ["a"]);
    expect(branch.classList.contains("invisible")).toBe(true);
    expect(branch.getAttribute("aria-hidden")).toBe("true");
    expect(counts.getAttribute("aria-hidden")).toBe("true");
    await waitFor(() => expect(overlay.style.flexGrow).toBe("1"));
    expect(trigger.classList.contains("mt-1.5")).toBe(true);
    expect(trigger.style.transition).toContain("margin");
    fireEvent.click(trigger);
    expect(overlay.style.flexGrow).toBe("0");
    expect(trigger.classList.contains("mt-1.5")).toBe(false);
    expect(trigger.style.transition).toContain("margin");
    expect(transcript.style.getPropertyValue("--content-inset-right")).toBe("0px");
    expect(screen.queryByRole("complementary", { name: "Session panel" })).toBeNull();
    expect(screen.getByRole("button", { name: "Open session details" })).toBe(trigger);

    expect(branch.classList.contains("invisible")).toBe(false);
    expect(counts.getAttribute("aria-hidden")).toBe("false");
    view.rerender(panel({ workspaceId: "b" }));
    expect(within(trigger).queryByText(`/${branchName}`)).toBeNull();
    expect(within(trigger).getByText("/release")).toBeTruthy();
    expect(within(trigger).queryByText("+7,100")).toBeNull();
    for (const count of ["+0", "-0"]) {
      expect(within(trigger).getByText(count).classList.contains("opacity-40")).toBe(true);
    }
    fireEvent.click(trigger);
    expect(invoke).toHaveBeenCalledWith(CHANNELS.workspace.resyncDiff, ["b"]);
    fireEvent.keyDown(trigger, { key: "Escape" });
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    await waitFor(() => expect(screen.queryByText("Sources")).toBeNull());
  });

  it("collapses on an outside press without consuming it or treating panel portals as outside", async () => {
    const clicked = vi.fn();
    render(<>{panel({ splitActive: true })}<button onClick={clicked}>Other pane</button></>);
    const transcript = screen.getByTestId("location").parentElement!;
    expect(transcript.style.getPropertyValue("--content-inset-right")).toBe("0px");
    const overlay = screen.getByRole("complementary", { name: "Session panel" });
    const trigger = within(overlay).getByRole("button", { name: "Close session details" });
    fireEvent.pointerDown(within(overlay).getByText("Sources"));
    fireEvent.pointerDown(screen.getByRole("button", { name: "Confirm change" }));
    expect(trigger.getAttribute("aria-expanded")).toBe("true");

    const outside = screen.getByRole("button", { name: "Other pane" });
    fireEvent.pointerDown(outside);
    fireEvent.click(outside);
    expect(clicked).toHaveBeenCalledOnce();
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(overlay.style.flexGrow).toBe("0");
    expect(overlay.contains(screen.getByText("Sources"))).toBe(true);
    await waitFor(() => expect(screen.queryByText("Sources")).toBeNull());
    expect(screen.getByRole("button", { name: "Open session details" })).toBe(trigger);
  });

  it("also collapses for a click on a native browser page", () => {
    const unsubscribe = vi.fn();
    const onAction = vi.fn((_listener: (action: BrowserChatAction) => void) => unsubscribe);
    vi.stubGlobal("api", { browserChat: { onAction } });
    render(panel());
    const trigger = screen.getByRole("button", { name: "Close session details" });
    const [receive] = onAction.mock.calls[0];
    act(() => receive({ type: "composerHeight", height: 90 }));
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    act(() => receive({ type: "pagePointerDown", tabId: "page-1" }));
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(unsubscribe).toHaveBeenCalledOnce();
  });
});

describe("session panel running servers", () => {
  it("keeps the shell subscriber stable when the catalog adds an idle terminal", async () => {
    sessions = [session("website")];
    const renderServerCount = vi.fn();
    function ServerCount() {
      const servers = useRunningServerSessions(true, "a");
      renderServerCount();
      return <span>Server terminals {servers.length}</span>;
    }
    render(<Provider store={testStore}><ServerCount /></Provider>);
    await screen.findByText("Server terminals 1");
    const renderCount = renderServerCount.mock.calls.length;

    sessions.push(session("idle", "a", []));
    changed();
    await waitFor(() => {
      const catalog = terminalApi.endpoints.getTerminalSessions.select()(testStore.getState());
      expect(catalog.data?.map((item) => item.id)).toEqual(["website", "idle"]);
    });
    expect(renderServerCount).toHaveBeenCalledTimes(renderCount);
  });

  it("lists each open port before Sources, with current-workspace servers first", async () => {
    sessions = [session("api", "b", [8080]), session("website", "a", [3000, 3001])];
    render(panel());
    const section = await screen.findByRole("region", { name: "Running servers" });
    expect(within(section).getByText("3")).toBeTruthy();
    expect(within(section).getAllByRole("button", { name: /^node/ })
      .map((button) => within(button).getByText(/^:\d+$/).textContent))
      .toEqual([":3000", ":3001", ":8080"]);
    expect(within(section).getAllByText("Website")).toHaveLength(2);
    expect(within(section).getByText("API")).toBeTruthy();
    expect(within(section).queryByText(/Terminal 1/)).toBeNull();
    expect(screen.getAllByRole("heading").map((heading) => heading.textContent))
      .toEqual(["Running servers", "Sources"]);
    expect(screen.getByRole("complementary", { name: "Session panel" }).contains(section)).toBe(true);
  });

  it("opens the Session panel for a companion without opening the primary panel", async () => {
    testStore.dispatch(setSessionPanelOpen(false));
    render(<Provider store={testStore}><MemoryRouter>
      <section aria-label="Primary chat">
        <SessionPanel allowSessionDetails runId="run-1" serverSessions={[]} project={null} />
      </section>
      <section aria-label="Side chat">
        <SessionPanel inCompanionPane allowSessionDetails runId="run-2" serverSessions={[]} project={null} />
      </section>
    </MemoryRouter></Provider>);
    const main = within(screen.getByRole("region", { name: "Primary chat" }));
    const side = within(screen.getByRole("region", { name: "Side chat" }));
    fireEvent.click(side.getByRole("button", { name: "Open session details" }));
    expect(side.getByRole("complementary", { name: "Session panel" })).toBeTruthy();
    expect(main.queryByRole("complementary", { name: "Session panel" })).toBeNull();
    expect(testStore.getState().appSettings.sessionPanelOpen).toBe(false);
    fireEvent.keyDown(side.getByRole("button", { name: "Close session details" }), { key: "Escape" });
    expect(side.getByRole("button", { name: "Open session details" })).toBeTruthy();
  });

  it("opens the owning workspace and selects that server's existing terminal", async () => {
    sessions = [session("api", "b", [8080])];
    render(panel());
    fireEvent.click(await screen.findByRole("button", { name: /^node :8080/ }));
    expect(screen.getByTestId("location").textContent).toBe("/code/b");
    expect(testStore.getState().terminal.pendingByWorkspace[terminalWorkspaceKey("local", "b")]).toEqual(["api"]);
    expect(testStore.getState().appSettings.sessionPanelOpen).toBe(false);
    expect(invoke.mock.calls.some(([channel]) => channel === CHANNELS.terminal.create)).toBe(false);
  });

  it("stops only the chosen terminal and removes all its ports", async () => {
    sessions = [session("website", "a", [3000, 3001]), session("api", "b", [8080])];
    testStore.dispatch(selectTerminal({ key: terminalWorkspaceKey("local", "a"), id: "website" }));
    render(panel());
    const buttons = await screen.findAllByRole("button", { name: "Stop terminal and its servers: Website" });
    fireEvent.click(buttons[0]);
    await waitFor(() => expect(screen.queryByText(":3000")).toBeNull());
    expect(screen.queryByText(":3001")).toBeNull();
    expect(screen.getByText(":8080")).toBeTruthy();
    expect(sessions.map((entry) => entry.id)).toEqual(["api"]);
    expect(invoke).toHaveBeenCalledWith(CHANNELS.terminal.destroy, ["website"]);
    expect(testStore.getState().terminal.selectedByWorkspace[terminalWorkspaceKey("local", "a")]).toBeUndefined();
  });

  it("does not list idle, unverified, exited or provider sign-in terminals", async () => {
    sessions = [session("idle", "a", []), { ...session("unknown"), servers: null },
      { ...session("exited"), status: "exited" }, { ...session("auth"), workspaceId: null }];
    render(panel());
    await waitFor(() => expect(invoke).toHaveBeenCalledWith(CHANNELS.terminal.list, []));
    expect(screen.queryByRole("region", { name: "Running servers" })).toBeNull();
    expect(screen.getByRole("heading", { name: "Sources" })).toBeTruthy();
    act(() => testStore.dispatch(setSessionPanelOpen(false)));
    expect(screen.getByRole("button", { name: "Open session details" }).querySelector('[aria-label="Running servers"]')).toBeNull();
  });

  it("updates live port changes without destroying the shell or changing its selection", async () => {
    sessions = [session("website")];
    testStore.dispatch(selectTerminal({ key: terminalWorkspaceKey("local", "a"), id: "website" }));
    render(panel());
    await screen.findByText(":3000");
    act(() => { sessions[0].servers = []; changed(); });
    await waitFor(() => expect(screen.queryByRole("region", { name: "Running servers" })).toBeNull());
    expect(sessions[0].status).toBe("running");
    expect(testStore.getState().terminal.selectedByWorkspace[terminalWorkspaceKey("local", "a")]).toBe("website");
    act(() => { sessions[0].servers = [{ pid: 11, port: 3001, command: "node" }]; changed(); });
    await screen.findByText(":3001");
    act(() => testStore.dispatch(setSessionPanelOpen(false)));
    expect(screen.queryByRole("complementary", { name: "Session panel" })).toBeNull();
    const trigger = screen.getByRole("button", { name: "Open session details" });
    expect(trigger.querySelector('[aria-label="Running servers"]')).not.toBeNull();
    act(() => { sessions[0].servers = []; changed(); });
    await waitFor(() => expect(trigger.querySelector('[aria-label="Running servers"]')).toBeNull());
    act(() => { sessions[0].servers = [{ pid: 11, port: 3001, command: "node" }]; changed(); });
    await waitFor(() => expect(trigger.querySelector('[aria-label="Running servers"]')).not.toBeNull());
    act(() => testStore.dispatch(setSessionPanelOpen(true)));
    expect(screen.getByText(":3001")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Close session details" }).querySelector('[aria-label="Running servers"]')).toBeNull();
    expect(invoke.mock.calls.some(([channel]) => channel === CHANNELS.terminal.destroy)).toBe(false);
  });

  it.each(["work", "chat"])("hides the session overlay and releases its inset when entering %s", async (mode) => {
    spaces.push({ id: mode, mode });
    sessions = [session("api", "b", [8080])];
    render(panel({ workspaceId: null, path: "/code/runs/run-1" }));
    expect(await screen.findByRole("region", { name: "Running servers" })).toBeTruthy();
    const transcript = screen.getByTestId("location").parentElement!;
    expect(transcript.style.getPropertyValue("--content-inset-right")).toContain("var(--session-panel-width)");

    activeSpaceId = mode;
    act(() => testStore.dispatch(baseApi.util.invalidateTags(["AppSettings"])));
    await waitFor(() => expect(screen.queryByRole("complementary", { name: "Session panel" })).toBeNull());
    expect(screen.queryByRole("button", { name: /session details|running servers/ })).toBeNull();
    expect(transcript.style.getPropertyValue("--content-inset-right")).toBe("0px");
    expect(testStore.getState().appSettings.sessionPanelOpen).toBe(true);
    expect(invoke.mock.calls.some(([channel]) => channel === CHANNELS.terminal.destroy)).toBe(false);
  });

  it("offers a servers-only panel from Mates in Code mode", async () => {
    sessions = [session("api", "b", [8080])];
    testStore.dispatch(setSessionPanelOpen(false));
    render(panel({ allowSessionDetails: false, workspaceId: null, path: "/assistants?assistant=a&run=run-1" }));

    const trigger = await screen.findByRole("button", { name: "Open running servers" });
    expect(trigger.querySelector("svg")?.classList.contains("text-success")).toBe(true);
    fireEvent.click(trigger);
    expect(screen.getAllByRole("heading").map((heading) => heading.textContent)).toEqual(["Running servers"]);
    fireEvent.click(screen.getByRole("button", { name: /^node :8080/ }));
    await waitFor(() => expect(screen.getByTestId("location").textContent).toBe("/code/b"));
    expect(activeSpaceId).toBe("code");
    expect(testStore.getState().terminal.pendingByWorkspace[terminalWorkspaceKey("local", "b")]).toEqual(["api"]);
  });
});
