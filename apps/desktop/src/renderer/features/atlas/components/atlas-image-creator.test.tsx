// @vitest-environment jsdom
import { StrictMode, type ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { configureStore } from "@reduxjs/toolkit";
import { Provider } from "react-redux";
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PluginListResponse, SkillInfo } from "@/lib/redux/api/providersApi";
import workspaceReducer, { addContextItem, setComposerContextKey, setConversationSettings, setDraftText } from "@/lib/redux/slices/workspaceSlice";
import { toastStore } from "@/components/ui";
import { clearTransientUploads, getTransientUploadsForOwner, setTransientUploadsForOwner } from "@/features/workspace/hooks/use-transient-uploads";
import { useActiveSpace } from "@/hooks/use-active-space";
import AtlasImageCreator from "./atlas-image-creator";

const mocks = vi.hoisted(() => ({
  getState: vi.fn(), execute: vi.fn(), continue: vi.fn(), abort: vi.fn(), create: vi.fn(), invoke: vi.fn(), serialize: vi.fn(),
  provider: vi.fn(), mode: vi.fn(), selection: undefined as unknown,
  spaces: [
    { id: "claude-chat", accountId: "account", name: "Claude", mode: "chat", providerId: "claude_code" },
    { id: "codex-chat", accountId: "account", name: "Codex", mode: "chat", providerId: "codex" },
  ],
  installed: undefined as PluginListResponse | undefined, catalog: undefined as PluginListResponse | undefined,
  skills: [] as SkillInfo[],
  skillsLoading: false, skillsFetching: false, skillsError: false, refreshSkills: vi.fn(),
  spacesError: false,
  settings: { isEnabled: true, defaultModel: "test-model", config: { modelReasoningEffort: "medium", serviceTier: "" } },
  models: [{ id: "test-model", displayName: "Test Model", supportedEffortLevels: ["low", "medium", "high"] }],
  runMode: "work", runProvider: "codex", runStatus: "succeeded", transport: "backend", error: null as string | null, empty: [],
}));
vi.mock("@/lib/redux", () => ({ store: { getState: () => mocks.getState() } }));
vi.mock("@/lib/redux/api", () => ({
  useGetAccountQuery: () => ({ data: undefined }),
  useGetAppSettingsQuery: () => ({ data: { activeSpaceId: "claude-chat" }, isLoading: false }),
  useGetSpacesQuery: () => ({ data: mocks.spaces, isLoading: false, error: mocks.spacesError, refetch: vi.fn() }),
  useCreateSpaceMutation: () => [mocks.create],
  useGetRunByIdQuery: (id: string) => ({ data: id ? {
    id, accountId: "account", providerId: mocks.runProvider, mode: mocks.runMode,
    spaceId: mocks.runProvider === "cursor" ? "cursor-code" : "codex-chat", collectionId: "project",
    configSnapshot: { atlasImage: true },
  } : undefined }),
  useAbortRunMutation: () => [mocks.abort],
  useGetProviderAccountInfoQuery: () => ({ data: undefined }),
}));
vi.mock("@/lib/redux/api/assistantsApi", () => ({ useAssistantOverviewQuery: () => ({ currentData: undefined }) }));
vi.mock("@/lib/redux/api/accountApi", () => ({ useGetAccountQuery: () => ({}) }));
vi.mock("@/lib/redux/api/atlasApi", () => ({ useAtlasLibraryQuery: () => ({}) }));
vi.mock("@/lib/redux/api/providersApi", () => ({
  useGetProviderInstalledPluginsQuery: () => ({ data: mocks.installed, isLoading: false, refetch: vi.fn() }),
  useGetProviderPluginsQuery: () => ({ data: mocks.catalog }),
  useGetProviderByIdQuery: () => ({ data: mocks.settings, currentData: mocks.settings }),
  useGetProviderAccountInfoQuery: () => ({ data: { account: { type: "cursor" } } }),
  useGetProviderModelsQuery: () => ({ data: mocks.models, currentData: mocks.models }),
  useGetProviderCommandsQuery: () => ({ data: mocks.empty, currentData: mocks.empty }),
  useGetProviderSkillsQuery: () => ({ data: mocks.skills, currentData: mocks.skills, isLoading: mocks.skillsLoading, isFetching: mocks.skillsFetching, error: mocks.skillsError, refetch: mocks.refreshSkills }),
}));
vi.mock("@/features/workspace/hooks/use-workspace-runs", () => ({
  useWorkspaceRuns: (_workspace: unknown, provider: string, mode: string, runId: string, _prefetch: unknown, selection: unknown) => {
    mocks.provider(provider); mocks.mode(useActiveSpace().activeSpace?.mode); mocks.selection = selection;
    const activeRun = runId ? { id: runId, providerId: provider, mode, status: mocks.runStatus,
      spaceId: "codex-chat", goal: "Create an image", configSnapshot: { conversationSettings: { model: "test-model", config: {} } } } : undefined;
    return { runsLoaded: true, activeRun, activeRunId: runId, runs: activeRun ? [activeRun] : mocks.empty,
      currentEvents: mocks.empty, currentTurns: mocks.empty, eventsEndRef: { current: null }, history: undefined,
      isLoading: false, error: mocks.error, executeRun: mocks.execute, continueRun: mocks.continue };
  },
}));
vi.mock("@/lib/transport", () => ({ onTransportChange: () => () => {}, getTransport: () => mocks.transport, appEvents: { providers: { onModelsUpdated: () => () => {} } } }));
vi.mock("@/features/workspace/lib/conversation-settings-writer", () => ({
  persistConversationSettings: (...args: unknown[]) => mocks.invoke(...args),
  waitForConversationSettings: async () => {},
  hasPendingConversationSettings: () => false,
}));
vi.mock("@/features/workspace/lib/run-helpers", () => ({ serializeAttachments: (...args: unknown[]) => mocks.serialize(...args) }));
vi.mock("@/features/workspace/hooks/use-tool-approval", () => ({ useToolApproval: () => ({ pendingApprovals: [], respond: vi.fn() }) }));
vi.mock("@/features/workspace/hooks/use-plugin-logos", () => ({ PluginLogoProvider: ({ children }: { children: ReactNode }) => children }));
vi.mock("@/features/workspace/components/workspace-events", () => ({ WorkspaceEvents: () => <div>Image run conversation</div> }));
vi.mock("@/features/workspace/components/tools/tool-approval-dialog", () => ({ ToolApprovalDialog: () => null }));
vi.mock("@/providers/keyboard-shortcuts-provider", () => ({ useKeyboardShortcut: () => {}, useKeyboardShortcutBinding: () => null }));
vi.mock("@/features/workspace/hooks/use-realtime-voice", () => ({ useRealtimeVoice: () => ({ state: { phase: "idle", runId: null, muted: false } }) }));
vi.mock("@/features/workspace/hooks/use-context-usage", () => ({ useContextUsage: () => null }));
vi.mock("@/features/workspace/hooks/use-open-file-in-editor", () => ({ useOpenFileInEditor: () => vi.fn() }));
vi.mock("@/hooks/use-document-viewer", () => ({ useDocumentViewer: () => ({ open: vi.fn() }) }));
vi.mock("@/features/workspace/components/unified-context-dropdown", () => ({ UnifiedContextDropdown: () => null }));

const imagegen: SkillInfo = {
  name: "imagegen", displayName: "Image Gen", path: "/codex/skills/.system/imagegen/SKILL.md",
  scope: "system", userInvokable: true, enabled: true,
};
const list = (): PluginListResponse => ({ marketplaces: [], marketplaceLoadErrors: [], remoteSyncError: null, featuredPluginIds: [] });

function Location() {
  const location = useLocation(); const navigate = useNavigate();
  return <><output data-testid="url">{location.pathname}{location.search}</output><button onClick={() => navigate("/plugins")}>Leave creator</button>
    <output data-testid="saved-mode">{useActiveSpace().activeSpace?.mode}</output></>;
}
const owners = new Set<string>();
function setup(initial = "/atlas/images/new?project=project") {
  const store = configureStore({ reducer: { workspace: workspaceReducer, backends: () => ({ activeBackendId: null }) } });
  mocks.getState.mockImplementation(() => store.getState());
  store.dispatch(setComposerContextKey("other-draft"));
  store.dispatch(addContextItem({ kind: "skill", name: "keep-this" }));
  const result = render(<StrictMode><Provider store={store}><MemoryRouter initialEntries={[initial]}><Location /><Routes>
    <Route path="/atlas/images/new" element={<AtlasImageCreator accountId="account" collectionId="project" />} />
    <Route path="/atlas/images/runs/:id" element={<AtlasImageCreator accountId="account" collectionId="project" runId="image-run" />} />
    <Route path="/plugins" element={<div>Plugin catalog</div>} />
  </Routes></MemoryRouter></Provider></StrictMode>);
  const owner = store.getState().workspace.composerContextKey;
  owners.add(owner);
  return { ...result, store, owner };
}
function typePrompt(value: string) {
  const input = screen.getByRole("textbox", { name: "Image prompt" });
  input.textContent = value; fireEvent.input(input);
}
beforeEach(() => {
  vi.clearAllMocks(); mocks.transport = "backend"; mocks.runMode = "work"; mocks.runProvider = "codex"; mocks.error = null;
  mocks.spacesError = false;
  mocks.spaces = [
    { id: "claude-chat", accountId: "account", name: "Claude", mode: "chat", providerId: "claude_code" },
    { id: "codex-chat", accountId: "account", name: "Codex", mode: "chat", providerId: "codex" },
  ];
  mocks.installed = list(); mocks.catalog = list();
  mocks.skills = [imagegen]; mocks.skillsLoading = false; mocks.skillsFetching = false; mocks.skillsError = false;
  mocks.execute.mockResolvedValue("image-run"); mocks.continue.mockResolvedValue(true); mocks.invoke.mockResolvedValue(undefined);
  mocks.runStatus = "succeeded";
  mocks.abort.mockImplementation(() => ({ unwrap: async () => {} }));
  mocks.create.mockImplementation(() => ({ unwrap: async () => ({ ...mocks.spaces[0], id: "new-codex", providerId: "codex", mode: "work" }) }));
  mocks.serialize.mockResolvedValue([{ type: "image", name: "photo.png", content: "base64" }]);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: vi.fn(() => "blob:photo"), revokeObjectURL: vi.fn() }));
});
afterEach(() => { cleanup(); for (const owner of owners) clearTransientUploads(owner); owners.clear(); toastStore.dismissAll(); });

describe("Atlas image creator", () => {
  it("waits for a skill refresh without claiming the cached enabled skill is disabled", () => {
    mocks.skillsFetching = true;
    setup(); typePrompt("Keep this idea");
    expect(screen.getByText("Checking Image Gen skill…")).toBeTruthy();
    expect(screen.queryByText("Enable the Image Gen skill in Codex, then refresh.")).toBeNull();
    expect((screen.getByRole("button", { name: "Create image" }) as HTMLButtonElement).disabled).toBe(true);
    expect(mocks.execute).not.toHaveBeenCalled();
  });
  it("does not let a cancelled preparation finish or unlock its replacement", async () => {
    const complete: ((value: unknown) => void)[] = [];
    mocks.serialize.mockImplementation(() => new Promise((resolve) => { complete.push(resolve); }));
    setup(); typePrompt("First idea");
    fireEvent.change(screen.getByLabelText("Upload images"), { target: { files: [new File(["pixels"], "photo.png", { type: "image/png" })] } });
    fireEvent.click(screen.getByRole("button", { name: "Create image" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel preparation" }));
    typePrompt("Second idea"); fireEvent.click(screen.getByRole("button", { name: "Create image" }));
    expect(complete).toHaveLength(2);
    await act(async () => { complete[0]([]); });
    expect(mocks.execute).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Cancel preparation" })).toBeTruthy();
    await act(async () => { complete[1]([]); });
    await waitFor(() => expect(mocks.execute).toHaveBeenCalledOnce());
    expect(mocks.execute.mock.calls[0][0]).toBe("$imagegen Second idea");
  });
  it("preserves input after a serialization failure and permits explicit retry", async () => {
    mocks.serialize.mockRejectedValueOnce(new Error("Could not read photo"));
    const { store, owner } = setup(); typePrompt("Keep my photo idea");
    fireEvent.change(screen.getByLabelText("Upload images"), { target: { files: [new File(["pixels"], "photo.png", { type: "image/png" })] } });
    fireEvent.click(screen.getByRole("button", { name: "Create image" }));
    await waitFor(() => expect(toastStore.getSnapshot().some((toast) => toast.message === "Could not read photo")).toBe(true));
    expect(mocks.execute).not.toHaveBeenCalled(); expect(store.getState().workspace.draftTextByKey[owner]).toBe("Keep my photo idea");
    expect(screen.getByRole("img", { name: "photo.png" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Create image" }));
    await waitFor(() => expect(mocks.execute).toHaveBeenCalledOnce());
  });
  it("consumes only the accepted follow-up snapshot, retaining later text, photos and context", async () => {
    let accept!: (result: boolean) => void;
    mocks.continue.mockImplementation(() => new Promise<boolean>((resolve) => { accept = resolve; }));
    const { store, owner } = setup("/atlas/images/runs/image-run"); typePrompt("Original idea");
    act(() => store.dispatch(addContextItem({ kind: "skill", name: "submitted-context" })));
    fireEvent.change(screen.getByLabelText("Upload images"), { target: { files: [new File(["pixels"], "photo.png", { type: "image/png" })] } });
    fireEvent.click(screen.getByRole("button", { name: "Create image" }));
    await waitFor(() => expect(mocks.continue).toHaveBeenCalledOnce());
    act(() => {
      const files = getTransientUploadsForOwner(owner);
      setTransientUploadsForOwner(owner, [...files, { ...files[0], file: new File(["next"], "later.png", { type: "image/png" }), preview: "blob:later" }]);
      store.dispatch(setDraftText({ key: owner, text: "Next idea" }));
      store.dispatch(addContextItem({ kind: "skill", name: "later-context" }));
    });
    await act(async () => { accept(true); });
    expect(store.getState().workspace.draftTextByKey[owner]).toBe("Next idea");
    expect(screen.queryByRole("img", { name: "photo.png" })).toBeNull();
    expect(screen.getByRole("img", { name: "later.png" })).toBeTruthy();
    const remaining = store.getState().workspace.contextItems.map((item) => item.kind === "skill" ? item.name : "");
    expect(remaining).toContain("later-context"); expect(remaining).not.toContain("submitted-context");
  });
  it("retries a failed stop but does not replay a confirmed stop while status lags", async () => {
    mocks.runStatus = "running";
    mocks.abort.mockImplementationOnce(() => ({ unwrap: async () => { throw new Error("Stop rejected"); } }));
    setup("/atlas/images/runs/image-run");
    fireEvent.click(screen.getByRole("button", { name: "Stop run" }));
    await waitFor(() => expect(toastStore.getSnapshot().some((toast) => toast.message === "Stop rejected")).toBe(true));
    fireEvent.click(screen.getByRole("button", { name: "Stop run" }));
    await act(async () => {});
    fireEvent.click(screen.getByRole("button", { name: "Stop run" }));
    expect(mocks.abort).toHaveBeenCalledTimes(2);
  });
  it("does not submit a replaced skill path captured before attachment preparation", async () => {
    let finish!: (value: unknown) => void;
    mocks.serialize.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    const { store, owner } = setup(); typePrompt("A mountain");
    fireEvent.change(screen.getByLabelText("Upload images"), { target: { files: [new File(["pixels"], "photo.png", { type: "image/png" })] } });
    fireEvent.click(screen.getByRole("button", { name: "Create image" }));
    await waitFor(() => expect(mocks.serialize).toHaveBeenCalledOnce());
    mocks.skills = [{ ...imagegen, path: "/new/skill/SKILL.md" }];
    act(() => store.dispatch(setDraftText({ key: owner, text: "A mountain, revised" })));
    await act(async () => { finish([{ type: "image", name: "photo.png", content: "base64" }]); });
    expect(mocks.execute).not.toHaveBeenCalled();
    expect(screen.getByRole("img", { name: "photo.png" })).toBeTruthy();
  });
  it("does not publish a late settings handoff failure after leaving the creator", async () => {
    let accept!: (id: string) => void, fail!: (error: unknown) => void;
    mocks.execute.mockImplementation(() => new Promise<string>((resolve) => { accept = resolve; }));
    mocks.invoke.mockImplementation(() => new Promise((_, reject) => { fail = reject; }));
    const { store, owner } = setup(); typePrompt("A mountain");
    fireEvent.click(screen.getByRole("button", { name: "Create image" }));
    await waitFor(() => expect(mocks.execute).toHaveBeenCalledOnce());
    act(() => store.dispatch(setConversationSettings({ key: owner, settings: { model: "changed-model", config: {} } })));
    await act(async () => { accept("image-run"); });
    await waitFor(() => expect(mocks.invoke).toHaveBeenCalledOnce());
    fireEvent.click(screen.getByRole("button", { name: "Leave creator" }));
    await act(async () => { fail(new Error("Late settings failure")); });
    expect(toastStore.getSnapshot()).toHaveLength(0);
    expect(screen.getByTestId("url").textContent).toBe("/plugins");
    expect(store.getState().workspace.draftTextByKey[owner]).toBe("A mountain");
  });
  it("checks skill readiness again after asynchronous attachment preparation", async () => {
    let finish!: (value: unknown) => void;
    mocks.serialize.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    const { store, owner } = setup(); typePrompt("Keep my idea");
    fireEvent.change(screen.getByLabelText("Upload images"), { target: { files: [new File(["pixels"], "photo.png", { type: "image/png" })] } });
    fireEvent.click(screen.getByRole("button", { name: "Create image" }));
    await waitFor(() => expect(mocks.serialize).toHaveBeenCalledOnce());
    mocks.skillsError = true;
    act(() => store.dispatch(setDraftText({ key: owner, text: "Keep my idea, revised" })));
    await act(async () => { finish([{ type: "image", name: "photo.png", content: "base64" }]); });
    expect(mocks.execute).not.toHaveBeenCalled();
    expect(store.getState().workspace.draftTextByKey[owner]).toBe("Keep my idea, revised");
    expect(screen.getByRole("img", { name: "photo.png" })).toBeTruthy();
  });
  it("does not create a replacement space when space discovery failed", async () => {
    mocks.spaces = [mocks.spaces[0]]; mocks.spacesError = true;
    setup();
    expect(screen.getByRole("alert").textContent).toContain("Could not load your spaces");
    await act(async () => {});
    expect(mocks.create).not.toHaveBeenCalled();
  });
  it("cancels preparation without starting a run or consuming the prompt and photo", async () => {
    let finish!: (value: unknown) => void;
    mocks.serialize.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    const { store, owner } = setup(); typePrompt("Keep my idea");
    fireEvent.change(screen.getByLabelText("Upload images"), { target: { files: [new File(["pixels"], "photo.png", { type: "image/png" })] } });
    fireEvent.click(screen.getByRole("button", { name: "Create image" }));
    await waitFor(() => expect(mocks.serialize).toHaveBeenCalledOnce());
    fireEvent.click(screen.getByRole("button", { name: "Cancel preparation" }));
    await act(async () => { finish([{ type: "image", name: "photo.png", content: "base64" }]); });
    expect(mocks.execute).not.toHaveBeenCalled();
    expect(store.getState().workspace.draftTextByKey[owner]).toBe("Keep my idea");
    expect(screen.getByRole("img", { name: "photo.png" })).toBeTruthy();
    expect((screen.getByRole("button", { name: "Create image" }) as HTMLButtonElement).disabled).toBe(false);
  });
  it("does not submit using cached skills after skill discovery failed", () => {
    mocks.skillsError = true;
    setup(); typePrompt("Keep this image idea");
    expect((screen.getByRole("button", { name: "Create image" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText("Could not check Codex skills.")).toBeTruthy();
    expect(mocks.execute).not.toHaveBeenCalled();
  });
  it("sends one stop request before React commits repeated clicks", async () => {
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => { finish = resolve; });
    mocks.abort.mockImplementation(() => ({ unwrap: () => pending }));
    mocks.runStatus = "running";
    setup("/atlas/images/runs/image-run");
    const stop = screen.getByRole("button", { name: "Stop run" });
    act(() => { fireEvent.click(stop); fireEvent.click(stop); });
    expect(mocks.abort).toHaveBeenCalledOnce();
    await act(async () => { finish(); });
  });
  it("detects the installed Image Gen skill when no Image Gen plugin exists", () => {
    mocks.installed = list(); mocks.catalog = list();
    mocks.skills = [imagegen];
    const { store } = setup();
    expect(store.getState().workspace.contextItems).toEqual([expect.objectContaining({
      kind: "skill", name: "imagegen", scope: "system", path: "/codex/skills/.system/imagegen/SKILL.md",
    })]);
    typePrompt("A mountain");
    expect(screen.queryByText("Install Image Gen to create images with Codex.")).toBeNull();
    expect((screen.getByRole("button", { name: "Create image" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("selects Codex Work and the actual skill path without changing the saved agent or mode", () => {
    const { store } = setup();
    expect(mocks.provider).toHaveBeenLastCalledWith("codex");
    expect(mocks.mode).toHaveBeenLastCalledWith("work");
    expect(mocks.selection).toEqual(expect.objectContaining({ selection: "local", operationIsCurrent: expect.any(Function) }));
    expect(screen.getByTestId("saved-mode").textContent).toBe("chat");
    expect(store.getState().workspace.contextItems).toEqual([expect.objectContaining({ name: "imagegen", scope: "system", path: imagegen.path, mentionPath: undefined })]);
    expect(screen.getByRole("textbox", { name: "Image prompt" }).textContent).toContain("Image Gen");
    expect((screen.getByRole("button", { name: "Create image" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByRole("button", { name: "Start voice chat" })).toBeNull();
    expect(mocks.execute).not.toHaveBeenCalled(); expect(mocks.create).not.toHaveBeenCalled();
  });

  // Re-enable with the temporarily hidden templates section.
  it.skip("replaces the previous template and draft, keeps the skill attached and leaves artwork empty", () => {
    const { store, owner } = setup(); typePrompt("My old idea");
    fireEvent.click(screen.getByRole("button", { name: "Poster template" }));
    expect(store.getState().workspace.draftTextByKey[owner]).toContain("$imagegen Create a poster");
    fireEvent.click(screen.getByRole("button", { name: "Logo template" }));
    const text = store.getState().workspace.draftTextByKey[owner];
    expect(text).toContain("$imagegen Design a distinctive"); expect(text).not.toContain("poster"); expect(text).not.toContain("My old idea");
    expect(store.getState().workspace.contextItems).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Logo template" }).querySelector("img")).toBeNull();
  });

  it.each([false, true])("offers skill guidance and refresh when Image Gen is missing or disabled (present=%s)", (present) => {
    mocks.skills = present ? [{ ...imagegen, enabled: false }] : [];
    setup(); typePrompt("A mountain");
    expect((screen.getByRole("button", { name: "Create image" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(present ? "Enable the Image Gen skill in Codex, then refresh." : "Add the Image Gen skill to Codex, then refresh.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    expect(mocks.refreshSkills).toHaveBeenCalledOnce();
    expect(screen.getByTestId("url").textContent).toBe("/atlas/images/new?project=project");
    expect(mocks.execute).not.toHaveBeenCalled();
  });

  it("waits for skill discovery without showing missing-skill guidance", () => {
    mocks.skills = []; mocks.skillsLoading = true;
    setup(); typePrompt("A mountain");
    expect(screen.getByText("Checking Image Gen skill…")).toBeTruthy();
    expect(screen.queryByText("Add the Image Gen skill to Codex, then refresh.")).toBeNull();
    expect((screen.getByRole("button", { name: "Create image" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("retries a failed skill query", () => {
    mocks.skills = []; mocks.skillsError = true;
    setup();
    expect(screen.getByText("Could not check Codex skills.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(mocks.refreshSkills).toHaveBeenCalledOnce();
  });

  it("uses a direct image-only picker for plus", () => {
    setup();
    const input = screen.getByLabelText("Upload images") as HTMLInputElement;
    const click = vi.spyOn(input, "click");
    fireEvent.click(screen.getByRole("button", { name: "Upload image" }));
    expect(input.accept).toBe("image/*"); expect(click).toHaveBeenCalledOnce();
    const file = new File(["pixels"], "photo.png", { type: "image/png" });
    fireEvent.change(input, { target: { files: [file, new File(["pdf"], "report.pdf", { type: "application/pdf" })] } });
    expect(screen.getByRole("img", { name: "photo.png" })).toBeTruthy();
    expect(screen.queryByText("report.pdf")).toBeNull();
  });

  it("saves a Codex Work run with images, project and structured skill context, then opens its conversation", async () => {
    const { store, owner } = setup();
    typePrompt("A quiet mountain at sunrise");
    fireEvent.change(screen.getByLabelText("Upload images"), { target: { files: [new File(["pixels"], "photo.png", { type: "image/png" })] } });
    fireEvent.click(screen.getByRole("button", { name: "Create image" }));
    await screen.findByText("Image run conversation");
    expect(mocks.execute).toHaveBeenCalledOnce();
    const args = mocks.execute.mock.calls[0];
    expect(args[0]).toBe("$imagegen A quiet mountain at sunrise"); expect(args[2]).toBe("codex");
    expect(args[4]).toEqual([{ type: "image", name: "photo.png", content: "base64" }]);
    expect(args[5]).toEqual([expect.objectContaining({ scope: "system", path: imagegen.path, mentionPath: undefined })]);
    expect(args[6]).toBe("project"); expect(mocks.mode).toHaveBeenLastCalledWith("work");
    expect(screen.getByTestId("url").textContent).toBe("/atlas/images/runs/image-run?project=project");
    expect(store.getState().workspace.draftTextByKey[owner]).toBeUndefined();
    expect(screen.getByTestId("saved-mode").textContent).toBe("chat");
  });

  it("keeps the image draft across provider changes and opens a Cursor run for follow-ups", async () => {
    mocks.spaces.push({ id: "cursor-code", accountId: "account", name: "Cursor", providerId: "cursor", mode: "developer" });
    mocks.runProvider = "cursor";
    const { store, owner } = setup();
    typePrompt("$imagegen A mountain at sunrise");
    fireEvent.change(screen.getByLabelText("Upload images"), {
      target: { files: [new File(["pixels"], "photo.png", { type: "image/png" })] },
    });
    fireEvent.click(screen.getByRole("radio", { name: "Cursor" }));
    expect(screen.getByRole("radio", { name: "Cursor" }).getAttribute("aria-checked")).toBe("true");
    expect(store.getState().workspace.composerContextKey).toBe(owner);
    expect(store.getState().workspace.draftTextByKey[owner]).toBe("A mountain at sunrise");
    expect(store.getState().workspace.contextItems).toEqual([]);
    expect(mocks.selection).toMatchObject({ selection: "local", atlasImage: true });
    expect(screen.getByRole("img", { name: "photo.png" })).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: "Codex" }));
    expect(store.getState().workspace.draftTextByKey[owner]).toBe("$imagegen A mountain at sunrise");
    fireEvent.click(screen.getByRole("radio", { name: "Cursor" }));
    fireEvent.click(screen.getByRole("button", { name: "Create image" }));
    await screen.findByText("Image run conversation");
    expect(mocks.execute).toHaveBeenCalledWith("A mountain at sunrise", undefined, "cursor", expect.any(String),
      [{ type: "image", name: "photo.png", content: "base64" }], [], "project", undefined, expect.anything());
    expect(screen.queryByRole("radiogroup", { name: "Image provider" })).toBeNull();
    expect(screen.getByText("Cursor")).toBeTruthy();
    typePrompt("Make the sky warmer");
    fireEvent.click(screen.getByRole("button", { name: "Create image" }));
    await waitFor(() => expect(mocks.continue).toHaveBeenCalledWith("image-run", "Make the sky warmer",
      expect.any(String), undefined, [], undefined, expect.anything()));
    expect(screen.getByTestId("saved-mode").textContent).toBe("chat");
  });

  it("keeps the prompt and photo after a rejected start", async () => {
    mocks.execute.mockResolvedValue(null);
    const { store, owner } = setup(); typePrompt("Keep my idea");
    fireEvent.change(screen.getByLabelText("Upload images"), { target: { files: [new File(["pixels"], "photo.png", { type: "image/png" })] } });
    fireEvent.click(screen.getByRole("button", { name: "Create image" }));
    await waitFor(() => expect(mocks.execute).toHaveBeenCalledOnce());
    expect(store.getState().workspace.draftTextByKey[owner]).toBe("Keep my idea");
    expect(screen.getByRole("img", { name: "photo.png" })).toBeTruthy();
    expect(screen.getByTestId("url").textContent).toBe("/atlas/images/new?project=project");
  });

  it("accepts images through paste and drop while ignoring documents", () => {
    setup();
    const input = screen.getByRole("textbox", { name: "Image prompt" });
    const pdf = new File(["pdf"], "report.pdf", { type: "application/pdf" });
    fireEvent.paste(input, { clipboardData: { files: [new File(["pixels"], "pasted.png", { type: "image/png" }), pdf] } });
    expect(screen.getByRole("img", { name: "pasted.png" })).toBeTruthy();
    fireEvent.drop(input.closest('[class*="container/composer"]')!, {
      dataTransfer: { types: ["Files"], files: [new File(["pixels"], "dropped.png", { type: "image/png" }), pdf] },
    });
    expect(screen.getByRole("img", { name: "dropped.png" })).toBeTruthy();
    expect(screen.queryByText("report.pdf")).toBeNull();
  });

  it("ignores a late run response from a previous backend", async () => {
    let finish!: (id: string) => void; mocks.execute.mockImplementation(() => new Promise<string>((resolve) => { finish = resolve; }));
    const { store, owner } = setup(); typePrompt("Keep this backend's draft");
    fireEvent.click(screen.getByRole("button", { name: "Create image" }));
    await waitFor(() => expect(mocks.execute).toHaveBeenCalledOnce());
    mocks.transport = "other-backend";
    await act(async () => { finish("image-run"); });
    expect(store.getState().workspace.draftTextByKey[owner]).toBe("Keep this backend's draft");
    expect(screen.getByTestId("url").textContent).toBe("/atlas/images/new?project=project");
  });

  it("does not navigate back when a submission finishes after leaving, and restores the previous composer", async () => {
    let finish!: (id: string) => void; mocks.execute.mockImplementation(() => new Promise<string>((resolve) => { finish = resolve; }));
    const { store } = setup(); typePrompt("A mountain");
    fireEvent.click(screen.getByRole("button", { name: "Create image" }));
    await waitFor(() => expect(mocks.execute).toHaveBeenCalledOnce());
    fireEvent.click(screen.getByRole("button", { name: "Leave creator" }));
    await act(async () => { finish("image-run"); });
    expect(screen.getByTestId("url").textContent).toBe("/plugins");
    expect(store.getState().workspace.composerContextKey).toBe("other-draft");
    expect(store.getState().workspace.contextItems).toEqual([{ kind: "skill", name: "keep-this" }]);
  });

  it("creates a Codex Work Space if none exists while keeping the active Claude Space", async () => {
    mocks.spaces = [mocks.spaces[0]]; setup();
    await screen.findByRole("textbox", { name: "Image prompt" });
    expect(mocks.create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ providerId: "codex", mode: "work" }));
    expect(screen.getByTestId("saved-mode").textContent).toBe("chat");
    expect(mocks.mode).toHaveBeenLastCalledWith("work");
  });

  it("continues an existing image run and rejects a routed Chat run", async () => {
    const view = setup("/atlas/images/runs/image-run"); typePrompt("Make the sky warmer");
    fireEvent.click(screen.getByRole("button", { name: "Create image" }));
    await waitFor(() => expect(mocks.continue).toHaveBeenCalledOnce());
    expect(mocks.continue.mock.calls[0][0]).toBe("image-run"); expect(mocks.execute).not.toHaveBeenCalled();
    view.unmount(); mocks.runMode = "chat"; setup("/atlas/images/runs/image-run");
    expect(screen.getByRole("alert").textContent).toContain("Could not open this image run");
    expect(screen.queryByRole("textbox", { name: "Image prompt" })).toBeNull();
  });
});
