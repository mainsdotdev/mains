// @vitest-environment jsdom
import { AnimatePresence } from "motion/react";
import { configureStore } from "@reduxjs/toolkit";
import { Provider } from "react-redux";
import { MemoryRouter, useLocation, useNavigate } from "react-router-dom";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CHANNELS } from "@mains/contracts/channels";
import { fail, ok, type ServiceResponse } from "@mains/contracts/service-response";
import { WORKSPACE_CLONE_CANCELED, type CancelWorkspaceClonePayload } from "@mains/contracts/workspace-intake";
import { baseApi } from "@/lib/redux/api/baseApi";
import { workspaceApi, useListWorkspacesQuery, type Workspace, type WorkspaceIntakePayload } from "@/lib/redux/api/workspaceApi";
import { accountApi } from "@/lib/redux/api/accountApi";
import appSettingsReducer from "@/lib/redux/slices/appSettingsSlice";
import backendsReducer, { setActiveBackend } from "@/lib/redux/slices/backendsSlice";
import workspaceReducer, { activateWorkspaceView, setActiveTab, setPendingRunId } from "@/lib/redux/slices/workspaceSlice";
import { workspaceViewKey } from "@/features/workspace/lib/ui-context";
import { KeyboardShortcutsProvider } from "@/providers/keyboard-shortcuts-provider";
import { resolveKeyboardShortcut } from "../../shared/keyboard-shortcuts";
import NewButton from "@/components/layout/sidebar/new-button";
import { useSidebarConfig } from "./use-sidebar-config";
import { resetTransport, setTransport, type Transport } from "@/lib/transport";
import { toast } from "@/components/ui";
import AddProjectModal from "@/components/layout/sidebar/add-project-modal";
import { DeveloperChatList } from "@/components/layout/sidebar/developer-chat-list";
import { useSidebarActions } from "./use-sidebar-actions";

vi.mock("@/features/bridge/hooks/use-bridge", () => ({ useBridgeStatus: () => ({ data: undefined }) }));

vi.mock("@/hooks/use-active-space", () => ({
  useRememberMode: () => vi.fn(),
  useActiveSpace: () => ({ spaces: [], activeSpace: { id: "space", providerId: "codex", mode: "developer" } }),
}));
let nativeDialogs = false;
vi.mock("@/lib/platform", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/platform")>(),
  useCapabilities: () => ({ nativeDialogs }),
}));

const jobs: Array<{
  payload: WorkspaceIntakePayload;
  finish: (result: ServiceResponse<unknown>) => void;
}> = [];
const cancellations: Array<{
  payload: CancelWorkspaceClonePayload;
  finish: (result: ServiceResponse<unknown>) => void;
}> = [];
let savedWorkspaces: Workspace[] = [];
let bridgeState: "ready" | "signed-out" = "signed-out";
let resetQueries: (() => void) | undefined;

function makeTransport(workspaces = savedWorkspaces, selectDirectory?: () => Promise<string | null>): Transport {
  return {
    kind: "test",
    invoke: vi.fn(async (channel, args) => {
      if (channel === CHANNELS.account.get) return ok({ id: "account" });
      if (channel === CHANNELS.bridge.getAuthStatus) return ok({ state: bridgeState });
      if (channel === CHANNELS.workspace.list) return ok([...workspaces]);
      if (channel === CHANNELS.projects.list) return ok(workspaces.map((workspace) => ({
        id: workspace.projectId, accountId: "account", name: workspace.name, sortOrder: 0, isArchived: false,
      })));
      if (channel === CHANNELS.runs.listRecent || channel === CHANNELS.runs.listChatSections) return ok([]);
      if (channel === CHANNELS.workspace.selectDirectory && selectDirectory) return ok(await selectDirectory());
      if (channel === CHANNELS.workspace.createFromSource) {
        return new Promise<ServiceResponse<unknown>>((finish) => jobs.push({
          payload: args![0] as WorkspaceIntakePayload, finish,
        }));
      }
      if (channel === CHANNELS.workspace.cancelClone) {
        return new Promise<ServiceResponse<unknown>>((finish) => cancellations.push({
          payload: args![0] as CancelWorkspaceClonePayload, finish,
        }));
      }
      throw new Error(`Unexpected channel: ${channel}`);
    }),
    subscribe: () => () => {},
    status: () => "connected",
    onStatusChange: () => () => {},
  };
}

function SidebarSurface() {
  const { data: workspaces = [], isLoading } = useListWorkspacesQuery();
  const actions = useSidebarActions(workspaces, isLoading);
  const { title, actionPrefix } = useSidebarConfig();
  const navigate = useNavigate();
  const location = useLocation();
  return (
    <>
      <NewButton title={title} actionPrefix={actionPrefix} onClick={() => actions.handleNewChat()} />
      <button onClick={() => actions.handleOpenCloneFor("git@github.com:mainsdotdev/docs.git")}>Clone docs to this device</button>
      <button onClick={() => navigate("/code/other")}>Other workspace</button>
      <output data-testid="route">{location.pathname}</output>
      <DeveloperChatList
        onAddProject={actions.handleOpenAddProjectModal}
        workspaces={workspaces}
        pendingClones={actions.pendingClones}
        onCancelClone={actions.handleCancelClone}
        onRetryClone={actions.handleRetryClone}
        onDismissClone={actions.handleDismissClone}
        gitStateByWorkspaceId={new Map(workspaces.map((workspace) => [workspace.id, { workspaceId: workspace.id, branch: "main", pathExists: true }]))}
        isLoadingWorkspaces={isLoading}
        searchQuery=""
      />
      <AnimatePresence>
        {actions.addProjectDialog && (
          <AddProjectModal
            key={actions.addProjectDialog.id}
            view={actions.addProjectDialog.view}
            onViewChange={actions.handleAddProjectViewChange}
            isAddingLocal={actions.isAddingLocal}
            isCreating={actions.isCreatingProject}
            onAddLocal={actions.handleAddProject}
            onClone={actions.handleCloneRepo}
            cloneUrl={actions.addProjectDialog.cloneUrl}
            onCreate={actions.handleCreateProject}
            onClose={actions.handleCloseAddProjectModal}
          />
        )}
      </AnimatePresence>
    </>
  );
}

function harness(path = "/code/existing") {
  const store = configureStore({
    reducer: { [baseApi.reducerPath]: baseApi.reducer, appSettings: appSettingsReducer, backends: backendsReducer, workspace: workspaceReducer },
    middleware: (getDefault) => getDefault({ serializableCheck: false }).concat(baseApi.middleware),
  });
  resetQueries = () => store.dispatch(baseApi.util.resetApiState());
  const view = render(<Provider store={store}><MemoryRouter initialEntries={[path]}>
    <KeyboardShortcutsProvider><SidebarSurface /></KeyboardShortcutsProvider>
  </MemoryRouter></Provider>);
  return { ...view, store };
}

async function submitClone(user: ReturnType<typeof userEvent.setup>, name = "website") {
  await user.click(screen.getByRole("button", { name: "Add project" }));
  await user.click(screen.getByRole("button", { name: "Clone from URL" }));
  await user.type(screen.getByRole("textbox", { name: "Git URL" }), `https://github.com/mainsdotdev/${name}.git`);
  await user.type(screen.getByRole("textbox", { name: "Clone location" }), "/tmp/projects");
  await user.click(screen.getByRole("button", { name: "Clone" }));
}

function makeWorkspace(name: string, index = 0): Workspace {
  return {
    id: `workspace-${name}`, accountId: "account", projectId: `project-${name}`, name,
    rootPath: `/tmp/projects/${name}`, repoUrl: `https://github.com/mainsdotdev/${name}.git`,
    baseBranch: "main", metadata: null, status: "backlog", isArchived: false,
    sortOrder: index, pinnedAt: null, createdAt: new Date(), updatedAt: new Date(),
  };
}

async function completeClone(index: number, name = "website") {
  const workspace = makeWorkspace(name, index);
  await act(async () => {
    savedWorkspaces.push(workspace);
    jobs[index].finish(ok(workspace));
  });
}

beforeEach(() => {
  nativeDialogs = false;
  bridgeState = "signed-out";
  jobs.length = 0;
  cancellations.length = 0;
  savedWorkspaces = [];
  setTransport(makeTransport());
  vi.spyOn(toast, "success").mockReturnValue("success");
  vi.spyOn(toast, "error").mockReturnValue("error");
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
});
afterEach(async () => {
  cleanup();
  await act(async () => resetQueries?.());
  resetQueries = undefined;
  resetTransport();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("Code sidebar New chat", () => {
  it("keeps the active worktree on Code home and cancels a pending jump to an older chat", async () => {
    const main = makeWorkspace("main");
    const tree = { ...makeWorkspace("feature"), projectId: main.projectId };
    savedWorkspaces.push(main, tree);
    const { store } = harness("/code");
    await screen.findByText("No chats");
    const key = workspaceViewKey({ backendId: null, mode: "developer", workspaceId: tree.id });
    act(() => {
      store.dispatch(activateWorkspaceView({ key, workspaceId: tree.id, providerId: "codex" }));
      store.dispatch(setActiveTab("current"));
      store.dispatch(setPendingRunId("older"));
    });
    await userEvent.setup().click(screen.getByRole("button", { name: "New chat" }));
    expect(store.getState().workspace).toMatchObject({
      activeWorkspaceId: tree.id, workspaceViewKey: key, activeTab: "new-run", pendingRunId: null,
    });
    expect(screen.getByTestId("route").textContent).toBe(`/code/${tree.id}`);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("uses the explicit workspace for the New chat shortcut", async () => {
    const target = makeWorkspace("other");
    savedWorkspaces.push(makeWorkspace("main"), target);
    const { store } = harness(`/code/${target.id}`);
    await screen.findByRole("button", { name: "New chat in other" });
    const metaKey = resolveKeyboardShortcut("app.newItem", {}) === "Command+N";
    fireEvent.keyDown(window, { code: "KeyN", key: "n", metaKey, ctrlKey: !metaKey });
    expect(store.getState().workspace).toMatchObject({ activeWorkspaceId: target.id, activeTab: "new-run" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("offers project setup when there is no workspace for a Code chat", async () => {
    harness("/code");
    await screen.findByText("No projects yet");
    await userEvent.setup().click(screen.getByRole("button", { name: "New chat" }));
    expect(screen.getByRole("dialog", { name: "Add Project" })).toBeTruthy();
  });

  it("does not redirect a read-only chat to an unrelated local project", async () => {
    bridgeState = "ready";
    const replica = { ...makeWorkspace("remote"), isReplica: true };
    savedWorkspaces.push(makeWorkspace("local"), replica);
    const { store } = harness(`/code/${replica.id}`);
    await screen.findByText("remote");
    await userEvent.setup().click(screen.getByRole("button", { name: "New chat" }));
    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining("read-only"));
    expect(store.getState().workspace.activeTab).not.toBe("new-run");
    expect(screen.getByTestId("route").textContent).toBe(`/code/${replica.id}`);
  });
});

describe("project setup", () => {
  it("opens the native picker directly from the chooser and allows retry after cancellation", async () => {
    nativeDialogs = true;
    vi.stubGlobal("api", { platform: { homedir: "/Users/test" } });
    const selectDirectory = vi.fn<() => Promise<string | null>>()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce("/tmp/projects/local-project");
    setTransport(makeTransport(savedWorkspaces, selectDirectory));
    const h = harness();
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "Add project" }));
    const addLocal = screen.getByRole("button", { name: "Add from local" });
    await waitFor(() => expect(document.activeElement).toBe(addLocal));
    await user.keyboard("{Enter}");
    expect(selectDirectory).toHaveBeenCalledTimes(1);
    expect(jobs).toHaveLength(0);
    expect(screen.getByRole("dialog", { name: "Add Project" })).toBeTruthy();

    await user.click(await screen.findByRole("button", { name: "Add from local" }));
    await waitFor(() => expect(jobs[0]?.payload.source).toEqual({
      kind: "folder", path: "/tmp/projects/local-project",
    }));
    await completeClone(0, "local-project");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByTestId("route").textContent).toBe("/code/workspace-local-project");
    h.store.dispatch(baseApi.util.resetApiState());
  });

  it("retains form drafts while returning to the chooser", async () => {
    const h = harness();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Add project" }));
    await user.click(screen.getByRole("button", { name: "Create new project" }));
    const name = screen.getByRole<HTMLInputElement>("textbox", { name: "Project name" });
    expect(document.activeElement).toBe(name);
    await user.type(name, "my-project");
    await user.click(screen.getByRole("button", { name: "Back" }));
    await user.click(screen.getByRole("button", { name: "Create new project" }));
    expect(screen.getByRole<HTMLInputElement>("textbox", { name: "Project name" }).value).toBe("my-project");
    await user.click(screen.getByRole("button", { name: "Create" }));
    expect(jobs[0]?.payload.source).toEqual({ kind: "init", name: "my-project" });
    await completeClone(0, "my-project");
    expect(screen.queryByRole("dialog")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Add project" }));
    await user.click(screen.getByRole("button", { name: "Create new project" }));
    expect(screen.getByRole<HTMLInputElement>("textbox", { name: "Project name" }).value).toBe("");
    h.store.dispatch(baseApi.util.resetApiState());
  });
});

describe("background repository clones", () => {
  it("retires late notifications even when backend swaps are batched back to the original transport", async () => {
    const original = makeTransport(); setTransport(original);
    const h = harness();
    const user = userEvent.setup();
    await submitClone(user);
    act(() => {
      setTransport(makeTransport([])); h.store.dispatch(setActiveBackend("remote"));
      setTransport(original); h.store.dispatch(setActiveBackend(null));
    });
    await completeClone(0);
    expect(toast.success).not.toHaveBeenCalled();
    expect(screen.getByTestId("route").textContent).toBe("/code/existing");
    h.store.dispatch(baseApi.util.resetApiState());
  });

  it("offers only cloning, prefilled, for a repository from another device", async () => {
    harness();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Clone docs to this device" }));
    screen.getByRole("dialog", { name: "Clone to this device" });
    expect((screen.getByRole("textbox", { name: "Git URL" }) as HTMLInputElement).value).toBe("git@github.com:mainsdotdev/docs.git");
    expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
    expect(screen.queryByText("Add from local")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await user.click(screen.getByRole("button", { name: "Add project" }));
    screen.getByRole("dialog", { name: "Add Project" });
    screen.getByRole("button", { name: "Create new project" });
    expect(screen.queryByText("Add from local")).toBeNull();
    expect(screen.queryByRole("textbox", { name: "Git URL" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Clone from URL" }));
    expect((screen.getByRole("textbox", { name: "Git URL" }) as HTMLInputElement).value).toBe("");
  });

  it("closes the modal and replaces the first pending clone with its chat project", async () => {
    const h = harness();
    const user = userEvent.setup();
    await submitClone(user);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByText("No projects yet")).toBeNull();
    expect(screen.getByText("website")).toBeTruthy();
    expect(screen.getByRole("status", { name: "website clone status" }).textContent).toContain("Cloning…");
    expect(screen.getByTestId("route").textContent).toBe("/code/existing");
    await completeClone(0);
    await waitFor(() => expect(screen.queryByText("Cloning…")).toBeNull());
    expect(accountApi.endpoints.getAccount.select()(h.store.getState()).data?.id).toBe(jobs[0].payload.accountId);
    expect(workspaceApi.endpoints.listWorkspaces.select()(h.store.getState()).data?.map((row) => row.id)).toContain("workspace-website");
    expect(await screen.findByRole("button", { name: "New chat in website" })).toBeTruthy();
    expect(screen.queryByRole("status", { name: "website clone status" })).toBeNull();
    expect(screen.getByTestId("route").textContent).toBe("/code/existing");
    const options = vi.mocked(toast.success).mock.calls[0][1]!;
    expect(options.action?.label).toBe("Open");
    act(() => options.action!.onClick());
    expect(screen.getByTestId("route").textContent).toBe("/code/workspace-website");
    h.store.dispatch(baseApi.util.resetApiState());
  });

  it("keeps concurrent clones independent and ignores duplicate submissions", async () => {
    const h = harness();
    const user = userEvent.setup();
    await submitClone(user);
    await submitClone(user);
    expect(jobs).toHaveLength(1);
    await submitClone(user, "mains");
    expect(screen.getAllByText("Cloning…")).toHaveLength(2);
    await completeClone(0);
    expect(screen.getAllByText("Cloning…")).toHaveLength(1);
    expect(screen.getByText("mains")).toBeTruthy();
    await completeClone(1, "mains");
    expect(screen.queryByText("Cloning…")).toBeNull();
    h.store.dispatch(baseApi.util.resetApiState());
  });

  it("retains a failed clone for retry with its original URL and location, then permits dismissal", async () => {
    const h = harness();
    const user = userEvent.setup();
    await submitClone(user);
    await act(async () => jobs[0].finish(fail("Permission denied (publickey)")));
    expect(screen.getByText("Clone failed")).toBeTruthy();
    expect(screen.getByText("Permission denied (publickey)")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Retry cloning website" }));
    expect(jobs[1].payload).toMatchObject({ accountId: jobs[0].payload.accountId, source: {
      kind: "clone", url: (jobs[0].payload.source as { url: string }).url,
      targetPath: (jobs[0].payload.source as { targetPath: string }).targetPath,
      cloneId: (jobs[0].payload.source as { cloneId: string }).cloneId,
    } });
    expect((jobs[1].payload.source as { attemptId: string }).attemptId).not.toBe((jobs[0].payload.source as { attemptId: string }).attemptId);
    expect(screen.getByText("Cloning…")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    await act(async () => jobs[1].finish(fail("Still denied")));
    await user.click(screen.getByRole("button", { name: "Dismiss clone error for website" }));
    expect(screen.queryByText("Clone failed")).toBeNull();
    expect(screen.getByText("No projects yet")).toBeTruthy();
    h.store.dispatch(baseApi.util.resetApiState());
  });

  it("cancels only the selected clone and waits for backend termination before removing its row", async () => {
    const h = harness();
    const user = userEvent.setup();
    await submitClone(user);
    await submitClone(user, "mains");
    await user.click(screen.getByRole("button", { name: "Cancel cloning website" }));
    expect(cancellations[0].payload).toEqual({
      accountId: "account", cloneId: (jobs[0].payload.source as { cloneId: string }).cloneId,
      attemptId: (jobs[0].payload.source as { attemptId: string }).attemptId,
    });
    expect(screen.getByText("Canceling…")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Cancel cloning website" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText("Cloning…")).toBeTruthy();
    await act(async () => {
      jobs[0].finish(fail(WORKSPACE_CLONE_CANCELED));
      cancellations[0].finish(ok(true));
    });
    expect(screen.queryByText("website")).toBeNull();
    expect(screen.getByText("mains")).toBeTruthy();
    expect(toast.error).not.toHaveBeenCalled();
    await completeClone(1, "mains");
    h.store.dispatch(baseApi.util.resetApiState());
  });

  it("keeps the real workspace when clone completion wins a cancellation race", async () => {
    const h = harness();
    const user = userEvent.setup();
    await submitClone(user);
    await user.click(screen.getByRole("button", { name: "Cancel cloning website" }));
    await completeClone(0);
    await act(async () => cancellations[0].finish(ok(false)));
    expect(screen.queryByText("Canceling…")).toBeNull();
    expect(screen.queryByText("Cloning…")).toBeNull();
    expect(await screen.findByRole("button", { name: "New chat in website" })).toBeTruthy();
    h.store.dispatch(baseApi.util.resetApiState());
  });

  it("leaves a newly opened dialog and the current workspace alone when an older clone finishes", async () => {
    const h = harness();
    const user = userEvent.setup();
    await submitClone(user);
    await user.click(screen.getByRole("button", { name: "Other workspace" }));
    await user.click(screen.getByRole("button", { name: "Add project" }));
    await user.click(screen.getByRole("button", { name: "Clone from URL" }));
    await user.type(screen.getByRole("textbox", { name: "Git URL" }), "https://github.com/next/repo.git");
    await completeClone(0);
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect((screen.getByRole("textbox", { name: "Git URL" }) as HTMLInputElement).value).toBe("https://github.com/next/repo.git");
    expect(screen.getByTestId("route").textContent).toBe("/code/other");
    h.store.dispatch(baseApi.util.resetApiState());
  });

  it("isolates pending rows and late results when switching backends", async () => {
    const h = harness();
    const user = userEvent.setup();
    await submitClone(user);
    act(() => {
      setTransport(makeTransport([]));
      h.store.dispatch(setActiveBackend("remote"));
      h.store.dispatch(baseApi.util.resetApiState());
    });
    await waitFor(() => expect(screen.getByText("No projects yet")).toBeTruthy());
    await completeClone(0);
    expect(screen.queryByText("website")).toBeNull();
    expect(toast.success).not.toHaveBeenCalled();
    expect(screen.getByTestId("route").textContent).toBe("/code/existing");
    h.store.dispatch(baseApi.util.resetApiState());
  });
});
