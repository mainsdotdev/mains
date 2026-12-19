// @vitest-environment jsdom
import { configureStore } from "@reduxjs/toolkit";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Provider } from "react-redux";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CHANNELS } from "@mains/contracts/channels";
import type { TerminalCreateOptions, TerminalSession } from "@mains/contracts/terminal";
import { MemoryRouter } from "react-router-dom";
import { SplitWorkspace } from "@/components/layout/split/split-workspace";
import { useSplitLayout } from "@/components/layout/split/use-split-layout";
import workspaceReducer, { activateWorkspaceView, setActiveTab, setComposerContextKey } from "@/lib/redux/slices/workspaceSlice";
import { composerOwnerKey } from "../lib/ui-context";
import { isTerminalOwnerReady, useTerminalActions, useTerminalPanes } from "@/components/layout/split/terminal-actions";
import { useAppSelector } from "@/lib/redux/hooks";
import preview, { EMPTY_PREVIEW_GROUP } from "@/lib/redux/slices/previewSlice";
import { baseApi } from "@/lib/redux/api/baseApi";
import terminalReducer, { requestTerminal, terminalWorkspaceKey } from "@/lib/redux/slices/terminalSlice";
import appSettingsReducer from "@/lib/redux/slices/appSettingsSlice";
import { resetTransport, setTransport, type Transport } from "@/lib/transport";
vi.mock("@/lib/redux/api/accountApi", async original => ({
  ...await original<typeof import("@/lib/redux/api/accountApi")>(),
  useGetAccountQuery: () => ({ currentData: { id: "account" } }),
}));
vi.mock("@/features/atlas/hooks/use-atlas-tabs", () => ({ useAtlasOwnerKey: () => "account" }));
vi.mock("@/hooks/use-shell-header-chrome", () => ({ useShellHeaderChrome: () => ({}) }));
vi.mock("@/components/layout/split/companion-pane", () => ({ CompanionPane: () => null }));

vi.mock("./xterm-terminal", () => ({ XtermTerminal: ({ id, persistent }: { id: string; persistent: boolean }) => <div data-testid="terminal-view" data-session={id} data-persistent={persistent} /> }));

function session(id: string, workspaceId = "a", title = "Terminal 1"): TerminalSession {
  return { id, workspaceId, workspaceName: workspaceId === "a" ? "Website" : "API", title,
    cwd: `/tmp/${workspaceId}`, status: "running", exitCode: null, createdAt: 1, servers: [] };
}
let sessions: TerminalSession[];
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
  return configureStore({ reducer: { [baseApi.reducerPath]: baseApi.reducer, terminal: terminalReducer,
    preview, workspace: (state = { activeWorkspaceId: "a" }, action) =>
      action.type === "test/switch" ? { activeWorkspaceId: action.payload as string } : state,
    appSettings: appSettingsReducer, backends: () => ({ activeBackendId: null }) },
  middleware: (defaults) => defaults().concat(baseApi.middleware) });
}
function Shell({ enabled }: { enabled: boolean }) {
  const id = useAppSelector(state => state.workspace.activeWorkspaceId)!;
  const group = useAppSelector(state => state.preview.byOwner[id] ?? EMPTY_PREVIEW_GROUP);
  const catalog = useTerminalPanes(enabled ? id : undefined);
  const controller = useSplitLayout(true, {
    group, ownerKey: id, activeTab: null, isOpen: false, canOpen: true, isExpanded: false,
    workspaceScoped: enabled, canExpand: true, reveal: vi.fn(), toggleExpanded: vi.fn(),
    hide: vi.fn(), select: vi.fn(),
  }, catalog.panes);
  const actions = useTerminalActions(enabled ? { id, name: "Website", rootPath: "/tmp/" + id } : undefined, catalog, controller);
  return <>
    {actions && <>
      <button onClick={actions.create}>New terminal</button>
      <button onClick={actions.toggle}>Toggle terminal</button>
    </>}
    <SplitWorkspace left="0px" right="0px" sidebarCollapsed={false} mainTitle="Project"
      controller={controller} previewPanel={null}>Chat</SplitWorkspace>
  </>;
}

function workspace(enabled = true) {
  return <Provider store={testStore}><MemoryRouter initialEntries={["/code/a"]}><Shell enabled={enabled} /></MemoryRouter></Provider>;
}

beforeEach(() => {
  sessions = [];
  events.clear();
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 1100, 650));
  invoke.mockReset().mockImplementation(async (channel: string, args: unknown[] = []) => {
    if (channel === CHANNELS.terminal.list) return { success: true, data: sessions.map((entry) => ({ ...entry })) };
    if (channel === CHANNELS.terminal.create) {
      const options = args[0] as TerminalCreateOptions;
      const existing = sessions.find((entry) => entry.id === options.id);
      if (existing) return { success: true, data: { session: existing, data: "", sequence: 0 } };
      const created = { ...session(options.id, options.workspaceId), cwd: options.cwd!, instanceId: "process-" + options.id,
        title: `Terminal ${sessions.filter((entry) => entry.workspaceId === options.workspaceId).length + 1}` };
      sessions.push(created);
      changed();
      return { success: true, data: { session: created, data: "", sequence: 0 } };
    }
    if (channel === CHANNELS.terminal.destroy) {
      sessions = sessions.filter((entry) => entry.id !== args[0]);
      changed();
    }
    return { success: true, data: undefined };
  });
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("matchMedia", vi.fn(() => ({
    matches: false, addEventListener() {}, removeEventListener() {},
  })));
  setTransport(transport);
  testStore = makeStore();
});
afterEach(async () => {
  cleanup();
  testStore.dispatch(baseApi.util.resetApiState());
  await Promise.resolve();
  resetTransport();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const terminal = (number: number) => screen.findByRole("region", { name: "Terminal " + number });
const toggle = () => fireEvent.click(screen.getByText("Toggle terminal"));
const create = () => fireEvent.click(screen.getByText("New terminal"));

describe("workspace terminal panes", () => {
  it("waits for the first catalog before handling a shortcut and reuses the existing shell", async () => {
    let finish!: () => void;
    invoke.mockImplementationOnce(() => new Promise(resolve => {
      finish = () => resolve({ success: true, data: [session("existing")] });
    }));
    render(workspace());
    toggle();
    await act(async () => finish());
    expect((await screen.findByTestId("terminal-view")).dataset.session).toBe("existing");
    expect(invoke.mock.calls.some(([channel]) => channel === CHANNELS.terminal.create)).toBe(false);
  });

  it("creates independent workspace shells, lets them move and closes just one process", async () => {
    render(workspace());
    create();
    const first = await terminal(1);
    const view = await within(first).findByTestId("terminal-view");
    expect(view.dataset.persistent).toBe("true");
    create();
    const second = await terminal(2);
    expect(sessions).toHaveLength(2);
    expect(sessions[0].id).not.toBe(sessions[1].id);
    expect(invoke).toHaveBeenCalledWith(CHANNELS.terminal.create, [{
      id: sessions[0].id, cwd: "/tmp/a", workspaceId: "a", workspaceName: "Website",
    }]);
    expect(screen.queryByRole("tablist")).toBeNull();
    fireEvent.keyDown(within(second).getByLabelText("Move pane"), { key: "ArrowLeft", altKey: true });
    expect(testStore.getState().preview.byOwner.a.split?.layout.panes.map(item => item.key))
      .toEqual(["main", "terminal:" + sessions[1].id, "terminal:" + sessions[0].id]);
    const stopped = sessions[1];
    fireEvent.click(within(second).getByLabelText("Close Terminal 2"));
    await waitFor(() => expect(second.isConnected).toBe(false));
    expect(invoke).toHaveBeenCalledWith(CHANNELS.terminal.destroy, [stopped.id, stopped.instanceId]);
    expect(view.isConnected).toBe(true);
    fireEvent.click(within(first).getByLabelText("Close Terminal 1"));
    await waitFor(() => expect(first.isConnected).toBe(false));
    expect(sessions).toHaveLength(0);
  });

  it("toggles the last focused shell and preserves minimized processes across mode and workspace changes", async () => {
    const host = render(workspace());
    create();
    const first = await terminal(1);
    create();
    await terminal(2);
    fireEvent.pointerDown(first);
    toggle();
    expect(screen.getByLabelText("Restore Terminal 1")).toBeTruthy();
    expect(screen.getByLabelText("Close Terminal 2")).toBeTruthy();
    toggle();
    await terminal(1);
    expect(screen.getByLabelText("Close Terminal 2")).toBeTruthy();
    fireEvent.click(within(await terminal(1)).getByLabelText("Minimize pane"));
    host.rerender(workspace(false));
    expect(screen.queryByText("New terminal")).toBeNull();
    expect(screen.queryAllByTestId("terminal-view")).toHaveLength(0);
    host.rerender(workspace());
    act(() => { testStore.dispatch({ type: "test/switch", payload: "b" }); });
    expect(screen.queryByLabelText("Restore Terminal 1")).toBeNull();
    act(() => { testStore.dispatch({ type: "test/switch", payload: "a" }); });
    expect(screen.getByLabelText("Restore Terminal 1")).toBeTruthy();
    expect(invoke.mock.calls.some(([channel]) => [CHANNELS.terminal.destroy, CHANNELS.terminal.destroyIdle].includes(channel))).toBe(false);
    expect(sessions).toHaveLength(2);
  });

  it("waits for the destination chat when navigating to a server in another project", () => {
    const context = { backendId: null, workspaceId: "b", spaceId: "s", providerId: "codex", mode: "developer" };
    const oldOwner = composerOwnerKey({ ...context, workspaceId: "a" }, "first");
    let state = workspaceReducer(undefined, setComposerContextKey(oldOwner));
    state = workspaceReducer(state, activateWorkspaceView({ key: "b", workspaceId: "b", providerId: "codex" }));
    expect(isTerminalOwnerReady(state, "local")).toBe(false);
    state = workspaceReducer(state, setComposerContextKey(composerOwnerKey(context, null)));
    expect(isTerminalOwnerReady(state, "local")).toBe(false);
    state = workspaceReducer(state, setActiveTab("second"));
    expect(isTerminalOwnerReady(state, "local")).toBe(false);
    state = workspaceReducer(state, setComposerContextKey(composerOwnerKey(context, "second")));
    expect(isTerminalOwnerReady(state, "local")).toBe(true);
  });

  it("restores an existing server by id after navigation without starting a shell", async () => {
    sessions = [session("first", "b"), session("server", "b", "Terminal 2")];
    render(workspace());
    act(() => { testStore.dispatch(requestTerminal({ key: terminalWorkspaceKey("local", "b"), id: "server" })); });
    expect(screen.queryByTestId("terminal-view")).toBeNull();
    act(() => { testStore.dispatch({ type: "test/switch", payload: "b" }); });
    expect((await screen.findByTestId("terminal-view")).dataset.session).toBe("server");
    toggle();
    expect(screen.getByLabelText("Restore Terminal 2")).toBeTruthy();
    toggle();
    expect((await screen.findByTestId("terminal-view")).dataset.session).toBe("server");
    expect(invoke.mock.calls.some(([channel]) => channel === CHANNELS.terminal.create)).toBe(false);
  });

  it("resumes sessions from the backend and removes a stopped server from the group", async () => {
    sessions = [session("restored")];
    render(workspace());
    fireEvent.click(await screen.findByLabelText("Restore Terminal 1"));
    expect((await screen.findByTestId("terminal-view")).dataset.session).toBe("restored");
    act(() => { sessions = []; changed(); });
    await waitFor(() => expect(screen.queryByLabelText("Close Terminal 1")).toBeNull());
    toggle();
    expect((await screen.findByTestId("terminal-view")).dataset.session).toBe("terminal-a");
    expect(sessions).toHaveLength(1);
  });
});
