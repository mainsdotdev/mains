// @vitest-environment jsdom
import { AssistantCompanion } from "@/features/assistants/components/assistant-companion";
import { EditorToolbarHost } from "@/components/layout/split/editor-toolbar-host";
import { useLayoutEffect, useState, type ReactNode } from "react";
import { configureStore } from "@reduxjs/toolkit";
import { Provider } from "react-redux";
import { Link, MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Assistant, AssistantAssignment, AssistantConversation, AssistantSkill, AssistantTeam, AssistantTeamWork, AssistantWelcome, SetAssistantPinned, UpdateAssistantMcpServers, UpdateAssistantProfile } from "@mains/contracts/assistants";
import type { ToolApprovalRequest } from "@mains/contracts/runs";
import { readMatePackage } from "@mains/contracts/mate-packages";
import type { Pulse } from "@/lib/redux/api/pulseApi";
import type { ModelInfo } from "@/lib/redux/api/providersApi";
import { MainHeaderProvider, useMainHeader } from "@/hooks/use-main-header";
import { installOverlayFrameClock } from "@/lib/overlay-test-fixtures";
import { useAppDispatch } from "@/lib/redux/hooks";
import { downloadText } from "@/lib/download-text";
import appSettingsReducer from "@/lib/redux/slices/appSettingsSlice";
import assistantsReducer, { assistantConversationOwner, reportAssistantAvatar } from "@/lib/redux/slices/assistantsSlice";
import workspaceReducer, { setComposerContextKey } from "@/lib/redux/slices/workspaceSlice";
import previewReducer, { openPreviewTab, setPreviewOpen, type PreviewTab } from "@/lib/redux/slices/previewSlice";
import { composerOwnerKey } from "@/features/workspace/lib/ui-context";
import { runOwnerKey } from "../../shared/ui-state-keys";
import { AssistantsSidebar } from "@/features/assistants/components/assistants-sidebar";
import { SHOW_MATE_PACKAGE_ACTIONS } from "@/features/assistants/lib/mate-package-file";
import AssistantsPage from "./Assistants";

const mocks = vi.hoisted(() => ({ routines: [] as Pulse[], chats: [] as AssistantConversation[], assistants: [] as Assistant[], teams: [] as AssistantTeam[], models: [] as ModelInfo[], savingProfile: false, loadingChats: false, chatsError: undefined as unknown, refetchChats: vi.fn(), websiteChats: [{ id: "website-first", title: "Website announcement", goal: "Page", status: "succeeded", mode: "work", workspaceId: null, workspaceName: null, projectName: null, createdAt: new Date(0), updatedAt: new Date(0) }] }));
const toolsQuery = vi.hoisted(() => ({ loading: false }));
const originalScrollIntoView = HTMLElement.prototype.scrollIntoView;
const runRoutine = vi.hoisted(() => vi.fn());
const createTeam = vi.hoisted(() => vi.fn());
const createMate = vi.hoisted(() => vi.fn());
const updateChat = vi.hoisted(() => vi.fn());
const archiveChat = vi.hoisted(() => vi.fn());
const deleteChat = vi.hoisted(() => vi.fn());
const archiveMate = vi.hoisted(() => vi.fn());
const archiveResult = vi.hoisted(() => ({
  current: {} as {
    originalArgs?: { accountId: string; id: string; archived: boolean };
    isLoading?: boolean;
    isSuccess?: boolean;
    reset?: () => void;
  },
}));
const setPinned = vi.hoisted(() => vi.fn());
const removeMate = vi.hoisted(() => vi.fn());
const updateProfile = vi.hoisted(() => vi.fn());
const setMcpServers = vi.hoisted(() => vi.fn());
const generateSkill = vi.hoisted(() => vi.fn());
const saveSkill = vi.hoisted(() => vi.fn());
const catalogSkills = vi.hoisted(() => [] as AssistantSkill[]);
const lastReplies = vi.hoisted(() => ({ current: {} as Record<string, string> }));
const readTeamWork = vi.hoisted(() => vi.fn());
const readAssignment = vi.hoisted(() => vi.fn());
const assignTask = vi.hoisted(() => vi.fn());
const pendingApprovals = vi.hoisted(() => [] as ToolApprovalRequest[]);
const welcomes = vi.hoisted(() => [] as AssistantWelcome[]);
const assignments = vi.hoisted(() => [] as AssistantAssignment[]);
vi.mock("@/lib/download-text", () => ({ downloadText: vi.fn() }));
vi.mock("@/lib/redux/api", () => ({
  useGetAccountQuery: () => ({ data: { id: "account" } }),
  useGetRunByIdQuery: () => ({}),
  useUpdateRunMutation: () => [updateChat, {}],
  useArchiveRunMutation: () => [archiveChat, {}],
  useDeleteRunMutation: () => [deleteChat, {}],
  useGetProvidersQuery: () => ({ data: [{ id: "codex", isEnabled: true }] }),
  useGetSpacesQuery: () => ({ data: [{ id: "codex", accountId: "account", providerId: "codex", isArchived: false }] }),
  useGetProviderModelsQuery: (_providerId: string, options?: { skip?: boolean }) => ({
    currentData: options?.skip ? undefined : mocks.models, isFetching: false,
  }),
}));
vi.mock("@/lib/redux/api/assistantsApi", () => ({
  useAssistantOverviewQuery: () => ({ currentData: { assistants: mocks.assistants, teams: mocks.teams, assignments, memories: [], welcomes, lastReplyByAssistantId: lastReplies.current }, refetch: vi.fn() }),
  useAssistantSkillCatalogQuery: () => ({ currentData: {
    skills: catalogSkills,
    pluginSkillIds: [],
  } }),
  useGenerateAssistantSkillMutation: () => [generateSkill, {}],
  useSaveAssistantSkillMutation: () => [saveSkill, {}],
  useAssistantTeamWorkQuery: readTeamWork,
  useAssistantAssignmentQuery: readAssignment,
  useAssignAssistantTaskMutation: () => [assignTask, {}],
  useCancelAssistantTaskMutation: () => [vi.fn(), {}],
  useReconcileAssistantTaskMutation: () => [vi.fn(), {}],
  useAssistantConversationsQuery: ({ id }: { id: string }) => ({ currentData: mocks.loadingChats ? undefined : id === "website" ? mocks.websiteChats : mocks.chats, error: mocks.chatsError, refetch: mocks.refetchChats }),
  useArchiveAssistantMutation: () => [archiveMate, archiveResult.current],
  useSetAssistantPinnedMutation: () => [setPinned, {}],
  useRemoveAssistantMutation: () => [removeMate, {}],
  useUpdateAssistantProfileMutation: () => [updateProfile, { isLoading: mocks.savingProfile }],
  useAssistantMcpCatalogQuery: ({ id }: { id: string }) => toolsQuery.loading ? { isFetching: true } : ({ currentData: {
    available: ["analytics", "github"], selected: mocks.assistants.find(mate => mate.id === id)?.mcpServers ?? [],
    integrations: [{ id: "github", status: "connected", readOnly: true, tools: ["get_pr_diff"] },
      { id: "codex:notion@fixture", name: "Notion", iconUrl: "/notion.svg", status: "connected", tools: ["search_pages"] },
      { id: "codex:computer-use@fixture", name: "Computer Use", status: "noTools", tools: [],
        skills: [{ id: "desktop-skill", name: "Use desktop apps", description: "Control a desktop app." }] },
      { id: "codex:workshop@fixture", name: "Workshop", status: "connected", tools: ["list_projects"],
        skills: [{ id: "workshop-skill", name: "Triage projects", description: "Organize the project queue." }] },
      { id: "codex:writing@fixture", name: "Writing", status: "noTools", tools: [] },
      { id: "codex:calendar@fixture", name: "Outlook Calendar", status: "unavailable", tools: [] },
      { id: "codex:mail@fixture", name: "Mail", status: "signInRequired", tools: [] }],
    assignedIntegrations: mocks.assistants.find(mate => mate.id === id)?.integrationIds ?? [],
    assignedSkillPlugins: mocks.assistants.find(mate => mate.id === id)?.skillPluginIds ?? [],
  } }),
  useAssistantCreationCatalogQuery: () => ({ currentData: { skills: [], tools: { available: [], integrations: [] } } }),
  useSetAssistantMcpServersMutation: () => [setMcpServers, {}],
  useCreateAssistantMutation: () => [createMate, {}],
  useImportAssistantPackageMutation: () => [vi.fn(), {}],
  useCreateAssistantTeamMutation: () => [createTeam, {}],
}));
vi.mock("@/lib/redux/api/providersApi", () => ({
  useGetProviderByIdQuery: () => ({ currentData: { config: { approvalMode: "on-request" } } }),
  useGetCodexPermissionsQuery: () => ({ currentData: { profilesSupported: true, profiles: [], allowedSandboxModes: null, allowedApprovalPolicies: null, requiresNamedProfile: false } }),
}));
vi.mock("@/lib/redux/api/pulseApi", () => ({
  useGetRoutineScheduleSupportQuery: () => ({}),
  useGetPulsesQuery: () => ({ currentData: mocks.routines, refetch: vi.fn() }),
  useDeletePulseMutation: () => [vi.fn(), {}], useTogglePulseMutation: () => [vi.fn(), {}], useRunPulseNowMutation: () => [runRoutine, {}],
}));
vi.mock("@/features/assistants/hooks/use-assistant-updates", () => ({ useAssistantUpdates() {} }));
vi.mock("@/features/workspace/hooks/use-tool-approval", () => ({
  useToolApproval: (runs: { id: string }[]) => ({ pendingApprovals: pendingApprovals.filter(item => runs.some(run => run.id === item.runId)) }),
}));
vi.mock("@/hooks/use-mode-config", () => ({ useModeConfig: () => ({ mode: "developer" }) }));
vi.mock("@/features/assistants/components/assistant-chat", () => ({
  AssistantChat: ({ assistant, selectedRunId, animateWelcome, welcomeName, onSelectRun }: {
    assistant: Assistant; selectedRunId: string | null; animateWelcome?: boolean; welcomeName?: ReactNode; onSelectRun(id: string): void;
  }) => {
    const [animateIntro] = useState(animateWelcome);
    const dispatch = useAppDispatch();
    const owner = composerOwnerKey({ backendId: "local", assistantId: assistant.id, spaceId: assistant.spaceId,
      providerId: assistant.providerId, mode: assistant.spaceSnapshot.mode }, selectedRunId);
    useLayoutEffect(() => { dispatch(setComposerContextKey(owner)); }, [dispatch, owner]);
    return <div>
      {welcomeName}
      <output data-testid="conversation" data-animate-welcome={animateIntro}>{selectedRunId ?? "draft"}</output>
      <button onClick={() => {
        mocks.chats = [{ id: "third", title: "Third release", goal: "Third", status: "succeeded", mode: "work", workspaceId: null,
          workspaceName: null, projectName: null, createdAt: new Date(), updatedAt: new Date() }, ...mocks.chats];
        onSelectRun("third");
      }}>Send draft</button>
    </div>;
  },
}));
vi.mock("@/features/assistants/components/assistant-memory", () => ({ AssistantMemoryPanel: () => null }));
vi.mock("@/hooks/use-suppress-browser-view", () => ({ useSuppressBrowserView: () => true }));
const platform = vi.hoisted(() => ({ windowChrome: false, macWindowChrome: false }));
vi.mock("@/lib/platform", () => ({ useIsMobile: () => false, useCapabilities: () => platform }));

function nativeMenus(choice: number | null) {
  const showDropdown = vi.fn().mockResolvedValue({ success: true, data: choice });
  vi.stubGlobal("api", { app: { showDropdown } });
  platform.macWindowChrome = true;
  return showDropdown;
}

function HeaderOutlet() {
  const { header, trailingAction } = useMainHeader();
  return <header aria-label="Assistant header">{header}{trailingAction}</header>;
}
function Location() { return <output data-testid="location">{useLocation().search}</output>; }
const releaseChatOwner = runOwnerKey("local", "first");
const browserPreview: PreviewTab = { kind: "browser", id: "browser", title: "New tab", faviconUrl: null, isLoading: false, isCrashed: false };
function setup(initial = "/assistants?assistant=release&run=first", openPreview?: PreviewTab) {
  const store = configureStore({ reducer: {
    appSettings: appSettingsReducer, workspace: workspaceReducer, assistants: assistantsReducer, preview: previewReducer,
    backends: () => ({ activeBackendId: "local" }),
  } });
  if (openPreview) store.dispatch(openPreviewTab({ ownerKey: releaseChatOwner, tab: openPreview }));
  const Wrapper = ({ children }: { children: ReactNode }) => <Provider store={store}><MemoryRouter initialEntries={[initial]}><MainHeaderProvider>{children}</MainHeaderProvider></MemoryRouter></Provider>;
  const tree = () => <Wrapper>
    <Routes>
      <Route path="/assistants" element={<><AssistantsSidebar /><AssistantsPage /></>} />
      <Route path="/plugins" element={<Link to="/assistants">Return to Mates</Link>} />
    </Routes>
    <HeaderOutlet /><Location />
  </Wrapper>;
  const view = render(tree());
  return { store, ...view, refresh: () => view.rerender(tree()) };
}
beforeEach(() => {
  HTMLElement.prototype.scrollIntoView = vi.fn();
  createMate.mockReset();
  updateChat.mockReset().mockImplementation(({ id, payload }: { id: string; payload: { title: string } }) => ({ unwrap: async () => {
    mocks.chats = mocks.chats.map(chat => chat.id === id ? { ...chat, ...payload } : chat);
  } }));
  for (const retire of [archiveChat, deleteChat]) retire.mockReset().mockImplementation((id: string) => ({ unwrap: async () => {
    mocks.chats = mocks.chats.filter(chat => chat.id !== id);
  } }));
  vi.mocked(downloadText).mockClear();
  readTeamWork.mockReset().mockReturnValue({});
  readAssignment.mockReset().mockReturnValue({});
  assignTask.mockReset();
  pendingApprovals.length = 0;
  archiveMate.mockReset().mockReturnValue({ unwrap: async () => undefined });
  archiveResult.current = {};
  setPinned.mockReset().mockReturnValue({ unwrap: async () => undefined });
  removeMate.mockReset().mockReturnValue({ unwrap: async () => undefined });
  welcomes.length = 0;
  assignments.length = 0;
  lastReplies.current = {};
  createTeam.mockReset().mockImplementation((input: Pick<AssistantTeam, "accountId" | "name">) =>
    ({ unwrap: () => Promise.resolve({ ...input, id: "new-team", createdAt: new Date(0) }) }));
  catalogSkills.splice(0, catalogSkills.length, { id: "travel-skill", name: "Travel research", description: "Compare transport" });
  setMcpServers.mockReset().mockImplementation(({ id, servers, integrationChange, skillPluginChange }: UpdateAssistantMcpServers) => ({ unwrap: async () => {
    const mate = mocks.assistants.find(mate => mate.id === id)!;
    mate.mcpServers = servers;
    if (integrationChange) mate.integrationIds = integrationChange.ids;
    if (skillPluginChange) mate.skillPluginIds = skillPluginChange.ids;
    return servers;
  } }));
  updateProfile.mockReset().mockImplementation(({ id, profile, teamChange, modelChange, skillChange }: UpdateAssistantProfile) => ({
    unwrap: async () => {
      const assistant = mocks.assistants.find(assistant => assistant.id === id)!;
      Object.assign(assistant, profile);
      if (teamChange) assistant.teamId = teamChange.teamId;
      if (modelChange) {
        assistant.model = modelChange.model;
        assistant.effort = modelChange.effort;
      }
      if (skillChange) assistant.skills = skillChange.ids.map(id => catalogSkills.find(skill => skill.id === id)!);
      return assistant;
    },
  }));
  mocks.savingProfile = false;
  mocks.models = [
    { id: "model", displayName: "Test model", supportedEffortLevels: ["low", "medium", "high"] },
    { id: "new-model", displayName: "New model", supportedEffortLevels: ["low", "xhigh"] },
  ];
  mocks.routines = [];
  runRoutine.mockReset();
  toolsQuery.loading = false;
  mocks.loadingChats = false;
  mocks.chatsError = undefined;
  mocks.refetchChats.mockReset();
  mocks.teams = [{ id: "team", accountId: "account", name: "Mains", createdAt: new Date(0) }, { id: "website-team", accountId: "account", name: "Website team", createdAt: new Date(0) }, { id: "foreign-team", accountId: "foreign-account", name: "Foreign team", createdAt: new Date(0) }];
  mocks.chats = ["first", "second"].map((id, index) => ({ id, title: index ? "Second release" : "First release", goal: id, status: "succeeded", mode: index ? "work" : "developer", workspaceId: index ? null : "mains-ios", workspaceName: index ? null : "feat/ios", projectName: index ? null : "mains", createdAt: new Date(), updatedAt: new Date(Date.now() - (index + 1) * 60_000) }));
  mocks.assistants = [{ id: "release", accountId: "account", teamId: "team", name: "Release", description: "Own releases", instructions: "Verify the release before distribution.", isArchived: false, providerId: "codex", avatar: { shape: "sphere", color: "blue" }, model: "model", effort: "high", conversationSettings: { model: "model", config: { sandboxMode: "workspace-write" } }, spaceSnapshot: { name: "Codex" } } as Assistant];
  mocks.assistants.push({ ...mocks.assistants[0], id: "website", name: "Website", description: "Own the website" });
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("matchMedia", vi.fn(() => ({
    matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn(),
  })));
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
});
afterEach(() => {
  cleanup();
  platform.macWindowChrome = false;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  if (originalScrollIntoView) HTMLElement.prototype.scrollIntoView = originalScrollIntoView;
  else Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
});

describe("assistant profile and conversation", () => {
  it("keeps the Mates sidebar focused on Mates", () => {
    setup();
    expect(screen.getByRole("navigation", { name: "Mates" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Playbooks" })).toBeNull();
  });

  it("keeps the header, details and sidebar aligned only for the current backend and conversation", async () => {
    mocks.assistants[0].avatar = { shape: "terminal-amber", color: "amber" };
    mocks.assistants[1].avatar = { shape: "specialist-travel", color: "mint" };
    assignments.push({ toAssistantId: "website", status: "queued" } as AssistantAssignment);
    const { store } = setup("/assistants?assistant=release&run=first&tab=profile");
    const panel = await screen.findByRole("complementary", { name: "About Release" });
    const header = document.getElementById("assistant-profile-trigger")!;
    const icon = screen.getByRole("button", { name: "About Release" });
    const ownerKey = assistantConversationOwner("local", "account", "release");
    const other = assistantConversationOwner("remote", "account", "release");
    act(() => { store.dispatch(reportAssistantAvatar({ ownerKey: other, runId: "first", state: "failed" })); });
    expect(header.querySelector("[data-status=failed]")).toBeNull();
    act(() => { store.dispatch(reportAssistantAvatar({ ownerKey, runId: "first", state: "waiting" })); });
    for (const surface of [icon, header, panel]) expect(surface.querySelector("[data-status=waiting]")).toBeTruthy();
    expect(icon.querySelector("canvas")).toBeNull();
    expect(header.querySelector("canvas")).toBeTruthy();
    expect(header.getAttribute("aria-description")).toBe("Waiting for your input");
    expect(screen.getByRole("button", { name: "About Website" }).querySelector("[data-status=queued]")).toBeTruthy();
    act(() => { store.dispatch(reportAssistantAvatar({ ownerKey, runId: "second" })); });
    expect(header.querySelector("[data-status=waiting]")).toBeTruthy();
    act(() => { store.dispatch(reportAssistantAvatar({ ownerKey, runId: "first" })); });
    expect(header.querySelector("[data-status=waiting]")).toBeNull();
  });

  it("hides the plugin list while checking available tools", async () => {
    toolsQuery.loading = true;
    mocks.assistants[0].integrationIds = ["github"];
    const { refresh } = setup("/assistants?assistant=release&run=first&tab=tools");
    const plugins = within(await screen.findByRole("region", { name: "Plugins" }));
    expect(plugins.getByRole("status").textContent).toBe("Checking available tools…");
    expect(plugins.queryByRole("switch")).toBeNull();

    toolsQuery.loading = false;
    refresh();
    expect(plugins.queryByRole("status")).toBeNull();
    expect(plugins.getByRole("switch", { name: "Assign GitHub" }).getAttribute("aria-checked")).toBe("true");
  });

  it("lists native plugins, opens their tools in a dialog, and assigns them to one Mate", async () => {
    mocks.assistants[0].requiredIntegrations = ["github", "codex:calendar@fixture"];
    setup("/assistants?assistant=release&run=first&tab=tools");
    const release = within(await screen.findByRole("complementary", { name: "About Release" }));
    expect(release.getByText("Requested by the Mate package")).toBeTruthy();
    expect(release.queryByRole("switch", { name: "Assign Writing" })).toBeNull();
    expect(release.queryByRole("switch", { name: "Assign Outlook Calendar" })).toBeNull();
    expect(release.getByText("The Mate package requests Outlook Calendar. Check its availability in Plugins.")).toBeTruthy();
    expect(release.getByText("Sign in required")).toBeTruthy();
    expect(release.queryByText("search_pages")).toBeNull();
    fireEvent.click(release.getByRole("button", { name: "View tools for Notion" }));
    const inspection = await screen.findByRole("dialog", { name: "Notion tools" });
    const icon = within(inspection).getByAltText("");
    expect(icon.getAttribute("src")).toBe("/notion.svg");
    expect(icon.nextElementSibling).toBe(within(inspection).getByRole("heading", { name: "Notion tools" }));
    const toolList = within(inspection).getByRole("region", { name: "Available tools" });
    expect(within(toolList).getByText("search_pages")).toBeTruthy();
    fireEvent.click(within(inspection).getByRole("button", { name: "Close" }));
    const notion = release.getByRole("switch", { name: "Assign Notion" });
    expect(notion.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(notion);
    await act(async () => fireEvent.click(release.getByRole("button", { name: "Save" })));
    expect(setMcpServers).toHaveBeenCalledExactlyOnceWith({ accountId: "account", id: "release", servers: [], expectedServers: [],
      integrationChange: { ids: ["codex:notion@fixture"], expectedIds: [] } });
    expect(notion.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "About Website" }));
    const website = within(await screen.findByRole("complementary", { name: "About Website" }));
    fireEvent.click(website.getByRole("tab", { name: "Tools" }));
    expect(website.getByRole("switch", { name: "Assign Notion" }).getAttribute("aria-checked")).toBe("false");
  });

  it("clears the plugin search and restores the list", async () => {
    mocks.assistants[0].integrationIds = ["codex:calendar@fixture", "codex:writing@fixture"];
    setup("/assistants?assistant=release&run=first&tab=tools");
    const plugins = within(await screen.findByRole("region", { name: "Plugins" }));
    const search = plugins.getByRole<HTMLInputElement>("textbox", { name: "Search plugins" });
    expect(plugins.queryByRole("button", { name: "Clear search" })).toBeNull();
    fireEvent.change(search, { target: { value: "notion" } });
    expect(plugins.getByText("Notion")).toBeTruthy();
    expect(plugins.queryByText("GitHub")).toBeNull();
    fireEvent.click(plugins.getByRole("button", { name: "Clear search" }));
    expect(search.value).toBe("");
    expect(document.activeElement).toBe(search);
    expect(plugins.getByText("GitHub")).toBeTruthy();
    expect(plugins.queryByRole("button", { name: "Clear search" })).toBeNull();
  });

  it("keeps an unavailable plugin visible until its saved assignment is removed", async () => {
    mocks.assistants[0].integrationIds = ["codex:calendar@fixture"];
    setup("/assistants?assistant=release&run=first&tab=tools");
    const release = within(await screen.findByRole("complementary", { name: "About Release" }));
    const calendar = release.getByRole("switch", { name: "Assign Outlook Calendar" });
    expect(calendar.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(calendar);
    expect(calendar.getAttribute("aria-checked")).toBe("false");
    await act(async () => fireEvent.click(release.getByRole("button", { name: "Save" })));
    expect(setMcpServers).toHaveBeenCalledExactlyOnceWith({ accountId: "account", id: "release", servers: [], expectedServers: [],
      integrationChange: { ids: [], expectedIds: ["codex:calendar@fixture"] } });
    expect(release.queryByRole("switch", { name: "Assign Outlook Calendar" })).toBeNull();
  });

  it("assigns a skill-only plugin to the selected Mate from Tools", async () => {
    setup("/assistants?assistant=release&run=first&tab=tools");
    const release = within(await screen.findByRole("complementary", { name: "About Release" }));
    fireEvent.click(release.getByRole("button", { name: "View skills for Computer Use" }));
    const skills = within(await screen.findByRole("dialog", { name: "Computer Use skills" }));
    expect(skills.getByText("Use desktop apps")).toBeTruthy();
    fireEvent.click(skills.getByRole("switch", { name: "Assign Computer Use skills" }));
    await act(async () => fireEvent.click(skills.getByRole("button", { name: "Save" })));
    expect(setMcpServers).toHaveBeenCalledExactlyOnceWith({ accountId: "account", id: "release", servers: [], expectedServers: [],
      skillPluginChange: { ids: ["codex:computer-use@fixture"], expectedIds: [] } });
    fireEvent.click(skills.getByRole("button", { name: "Close" }));
    expect(release.getByRole("switch", { name: "Assign Computer Use skills" }).getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "About Website" }));
    const website = within(await screen.findByRole("complementary", { name: "About Website" }));
    fireEvent.click(website.getByRole("tab", { name: "Tools" }));
    expect(website.getByRole("switch", { name: "Assign Computer Use skills" }).getAttribute("aria-checked")).toBe("false");
  });

  it("offers separate skills and tools switches for a mixed plugin", async () => {
    setup("/assistants?assistant=release&run=first&tab=tools");
    fireEvent.click(await screen.findByRole("button", { name: "View skills and tools for Workshop" }));
    const plugin = within(await screen.findByRole("dialog", { name: "Workshop skills and tools" }));
    const skills = plugin.getByRole("switch", { name: "Assign Workshop skills" });
    const tools = plugin.getByRole("switch", { name: "Assign Workshop" });
    fireEvent.click(skills);
    expect(tools.getAttribute("aria-checked")).toBe("false");
    await act(async () => fireEvent.click(plugin.getByRole("button", { name: "Save" })));
    expect(setMcpServers).toHaveBeenCalledExactlyOnceWith({ accountId: "account", id: "release", servers: [], expectedServers: [],
      skillPluginChange: { ids: ["codex:workshop@fixture"], expectedIds: [] } });
  });

  it("assigns GitHub only to the Mate whose Tools tab was saved", async () => {
    setup("/assistants?assistant=release&run=first&tab=profile");
    const release = within(await screen.findByRole("complementary", { name: "About Release" }));
    fireEvent.click(release.getByRole("tab", { name: "Tools" }));
    const github = release.getByRole("switch", { name: "github" });
    expect(github.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(github);
    await act(async () => fireEvent.click(release.getByRole("button", { name: "Save" })));
    expect(setMcpServers).toHaveBeenCalledExactlyOnceWith({ accountId: "account", id: "release", servers: ["github"], expectedServers: [] });
    expect(github.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "About Website" }));
    const website = within(await screen.findByRole("complementary", { name: "About Website" }));
    fireEvent.click(website.getByRole("tab", { name: "Tools" }));
    expect(website.getByRole("switch", { name: "github" }).getAttribute("aria-checked")).toBe("false");
  });

  it("keeps mate hover cards closed and opens pinned mate details from the header", async () => {
    mocks.assistants[1].pinnedAt = new Date(1);
    setup();
    const sidebar = within(screen.getByRole("navigation", { name: "Mates" }));
    const release = sidebar.getByRole("button", { name: /^Release/ });
    const website = sidebar.getByRole("button", { name: "Open Website" });

    vi.useFakeTimers();
    try {
      for (const mate of [release, website]) {
        const row = mate.parentElement!;
        fireEvent.mouseEnter(row);
        act(() => vi.advanceTimersByTime(500));
        expect(screen.queryByRole("dialog", { name: /^(Release|Website)$/ })).toBeNull();
        fireEvent.mouseLeave(row);
      }
    } finally {
      vi.useRealTimers();
    }

    expect(sidebar.queryByRole("button", { name: "About Website" })).toBeNull();
    fireEvent.click(website);
    fireEvent.click(await screen.findByRole("button", { name: "Website profile" }));
    expect(await screen.findByRole("complementary", { name: "About Website" })).toBeTruthy();
  });

  it("puts pinned mates first by pin date and returns an unpinned mate to its team", async () => {
    const [release, website] = mocks.assistants;
    release.pinnedAt = null;
    website.pinnedAt = new Date(1);
    lastReplies.current[release.id] = "The release is ready.";
    mocks.assistants.push({ ...release, id: "retired", name: "Retired", isArchived: true, pinnedAt: new Date(3) });
    setPinned.mockImplementation(({ pinned }: SetAssistantPinned) => ({ unwrap: async () => {
      release.pinnedAt = pinned ? new Date(2) : null;
    } }));
    const { refresh } = setup();
    const sidebar = within(screen.getByRole("navigation", { name: "Mates" }));
    const group = within(sidebar.getByRole("region", { name: "Pinned" }));
    const names = () => group.getAllByRole("button", { name: /^Open / }).map(button => button.getAttribute("aria-label"));
    expect(names()).toEqual(["Open Website"]);
    expect(sidebar.getByText("The release is ready.")).toBeTruthy();

    await act(async () => fireEvent.click(sidebar.getByRole("button", { name: "Pin mate Release" })));
    expect(setPinned).toHaveBeenLastCalledWith({ id: "release", accountId: "account", pinned: true });
    refresh();
    expect(names()).toEqual(["Open Release", "Open Website"]);
    const pinnedRelease = within(group.getByRole("button", { name: "Open Release" }));
    expect(pinnedRelease.getByText("Release")).toBeTruthy();
    expect(pinnedRelease.queryByText("The release is ready.")).toBeNull();
    expect(sidebar.queryByRole("region", { name: "Mains" })).toBeNull();
    fireEvent.click(group.getByRole("button", { name: "Open Website" }));
    await waitFor(() => expect(screen.getByTestId("conversation").textContent).toBe("website-first"));
    expect(group.getByRole("button", { name: "Open Website" }).getAttribute("aria-current")).toBe("page");

    await act(async () => fireEvent.click(group.getByRole("button", { name: "Unpin mate Release" })));
    expect(setPinned).toHaveBeenLastCalledWith({ id: "release", accountId: "account", pinned: false });
    refresh();
    expect(names()).toEqual(["Open Website"]);
    const team = within(sidebar.getByRole("region", { name: "Mains" }));
    expect(team.getByRole("button", { name: "About Release" })).toBeTruthy();
    expect(team.getByText("The release is ready.")).toBeTruthy();
  });

  it("opens a searchable archive from the sidebar and restores a mate from its row", async () => {
    mocks.assistants[1].isArchived = true;
    setup();
    fireEvent.click(screen.getByRole("button", { name: "Archived" }));
    const archive = within(screen.getByRole("menu", { name: "Archived" }));
    const search = archive.getByRole("textbox", { name: "Search archived mates" });
    expect(document.activeElement).toBe(search);
    expect(archive.queryByRole("menuitem", { name: "Open Release" })).toBeNull();
    fireEvent.change(search, { target: { value: "nonmatching" } });
    expect(archive.getByText("No matching mates")).toBeTruthy();
    fireEvent.change(search, { target: { value: "website" } });
    fireEvent.click(archive.getByRole("menuitem", { name: "Restore Website" }));
    await waitFor(() => expect(archiveMate).toHaveBeenCalledExactlyOnceWith({ accountId: "account", id: "website", archived: false }));
  });

  it("opens an archived Mate's saved conversation with a restore action", () => {
    mocks.assistants[1].isArchived = true;
    setup("/assistants?assistant=website&run=website-first");
    expect(screen.getByTestId("conversation").textContent).toBe("website-first");
    const header = screen.getByRole("button", { name: "Website profile" });
    expect(within(header).getByText("Archived")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Restore mate" })).toBeTruthy();
  });

  it("asks before archiving and returns focus to the Archive mate button on cancel", async () => {
    setup("/assistants?assistant=release&run=first&tab=profile");
    const panel = await screen.findByRole("complementary", { name: "About Release" });
    const trigger = within(panel).getByRole("button", { name: "Archive mate" });
    fireEvent.click(trigger);
    const confirmation = await screen.findByRole("alertdialog", { name: "Archive Release?" });
    const cancel = within(confirmation).getByRole("button", { name: /^Cancel/ });
    expect(archiveMate).not.toHaveBeenCalled();
    await waitFor(() => expect(document.activeElement).toBe(cancel));
    fireEvent.click(cancel);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(trigger));
    expect(archiveMate).not.toHaveBeenCalled();
    expect(screen.getByTestId("conversation").textContent).toBe("first");
  });

  it("keeps the outgoing chat hidden until archiving opens the empty Mates screen", async () => {
    let finishArchive!: () => void;
    const pendingArchive = new Promise<void>(resolve => { finishArchive = resolve; });
    archiveMate.mockReturnValueOnce({ unwrap: () => pendingArchive });
    const { refresh } = setup("/assistants?assistant=release&run=first&tab=profile");
    const panel = await screen.findByRole("complementary", { name: "About Release" });
    fireEvent.click(within(panel).getByRole("button", { name: "Archive mate" }));
    const confirmation = await screen.findByRole("alertdialog", { name: "Archive Release?" });
    fireEvent.click(within(confirmation).getByRole("button", { name: "Archive" }));
    const request = { accountId: "account", id: "release", archived: true };
    const reset = vi.fn(() => { archiveResult.current = {}; });
    archiveResult.current = { originalArgs: request, isLoading: true, reset };
    refresh();
    expect(screen.getByText("Archiving mate…")).toBeTruthy();
    expect(screen.queryByTestId("conversation")).toBeNull();
    expect(within(confirmation).getByRole<HTMLButtonElement>("button", { name: /^Cancel/ }).disabled).toBe(true);

    mocks.assistants[0].isArchived = true;
    archiveResult.current = { originalArgs: request, isSuccess: true, reset };
    refresh();
    expect(screen.getByText("Archiving mate…")).toBeTruthy();
    expect(screen.queryByTestId("conversation")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(reset).not.toHaveBeenCalled();

    await act(async () => finishArchive());
    const heading = await screen.findByRole("heading", { name: "Your mates" });
    expect(archiveMate).toHaveBeenCalledExactlyOnceWith(request);
    expect(reset).toHaveBeenCalledOnce();
    expect(screen.queryByTestId("conversation")).toBeNull();
    expect(screen.queryByRole("button", { name: "Release profile" })).toBeNull();
    expect(screen.queryByRole("complementary", { name: "About Release" })).toBeNull();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    const sidebar = within(screen.getByRole("navigation", { name: "Mates" }));
    expect(sidebar.getByRole("button", { name: "About Website" })).toBeTruthy();
    expect(sidebar.queryByRole("button", { name: "About Release" })).toBeNull();

    fireEvent.click(within(heading.parentElement!).getByRole("button", { name: "New mate" }));
    fireEvent.click(within(screen.getByRole("dialog", { name: "New mate" })).getByRole("button", { name: "Close modal" }));
    expect(screen.getByRole("heading", { name: "Your mates" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Archived" }));
    expect(screen.getByRole("menuitem", { name: "Open Release" })).toBeTruthy();
  });

  it("keeps the selected chat and shows the error when archiving fails", async () => {
    archiveMate.mockReturnValueOnce({ unwrap: async () => { throw new Error("Stop the running conversation first."); } });
    setup("/assistants?assistant=release&run=first&tab=profile");
    const panel = within(await screen.findByRole("complementary", { name: "About Release" }));
    fireEvent.click(panel.getByRole("button", { name: "Archive mate" }));
    const confirmation = within(await screen.findByRole("alertdialog", { name: "Archive Release?" }));
    fireEvent.click(confirmation.getByRole("button", { name: "Archive" }));

    expect((await panel.findByRole("alert")).textContent).toBe("Stop the running conversation first.");
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(screen.getByTestId("conversation").textContent).toBe("first");
  });

  it("keeps a different mate selected if an earlier archive request completes", async () => {
    let finishArchive!: () => void;
    const pendingArchive = new Promise<void>(resolve => { finishArchive = resolve; });
    archiveMate.mockReturnValueOnce({ unwrap: () => pendingArchive });
    setup("/assistants?assistant=release&run=first&tab=profile");
    const panel = within(await screen.findByRole("complementary", { name: "About Release" }));
    fireEvent.click(panel.getByRole("button", { name: "Archive mate" }));
    const confirmation = within(await screen.findByRole("alertdialog", { name: "Archive Release?" }));
    fireEvent.click(confirmation.getByRole("button", { name: "Archive" }));

    const sidebar = within(screen.getByRole("navigation", { name: "Mates" }));
    fireEvent.click(sidebar.getByRole("button", { name: /^Website\s*Own the website$/ }));
    await waitFor(() => expect(screen.getByTestId("conversation").textContent).toBe("website-first"));
    await act(async () => finishArchive());
    expect(screen.getByTestId("conversation").textContent).toBe("website-first");
  });

  it("asks before permanent deletion and clears the deleted mate's selection", async () => {
    mocks.assistants[1].isArchived = true;
    removeMate.mockReturnValue({ unwrap: async () => {
      mocks.assistants = mocks.assistants.filter(mate => mate.id !== "website");
    } });
    setup("/assistants?assistant=website");
    fireEvent.click(screen.getByRole("button", { name: "Archived" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete Website permanently" }));
    const confirmation = within(screen.getByRole("alertdialog", { name: "Delete Website permanently?" }));
    expect(confirmation.getByText(/conversations, private memory, routines/)).toBeTruthy();
    expect(removeMate).not.toHaveBeenCalled();
    fireEvent.click(confirmation.getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(removeMate).toHaveBeenCalledExactlyOnceWith({ accountId: "account", id: "website" }));
    await waitFor(() => expect(screen.getByTestId("location").textContent).toContain("assistant=release"));
  });

  it("shows the three robot styles on the empty screen and opens the first mate form", () => {
    mocks.assistants = [];
    const { container } = setup("/assistants");
    const heading = screen.getByRole("heading", { name: "Your mates" });
    const emptyState = heading.parentElement!;
    const avatars = [...emptyState.querySelectorAll('.assistant-avatar--floating[data-avatar-family="robot"]')];
    expect(avatars.map(avatar => avatar.getAttribute("data-avatar-shape"))).toEqual(["terminal-amber", "specialist-travel", "metal-silver"]);
    expect(avatars.every(avatar => avatar.getAttribute("aria-hidden") === "true")).toBe(true);
    fireEvent.click(within(emptyState).getByRole("button", { name: "New mate" }));
    const modal = within(screen.getByRole("dialog", { name: "New mate" }));
    expect(modal.getByRole("form", { name: "Create mate" })).toBeTruthy();
    expect(modal.getByRole("region", { name: "Style" })).toBeTruthy();
    expect(modal.queryByRole("progressbar")).toBeNull();
    expect(modal.queryByText("Style")).toBeNull();
    expect(container.querySelector(".assistant-avatar--floating")).toBeTruthy();
  });

  it("closes creation and opens the first Mate's setup when its overview arrives before the response", async () => {
    const mate = { ...mocks.assistants[0], id: "notion", name: "Notion", description: "", teamId: null };
    const runId = "assistant-welcome-notion";
    mocks.assistants = [];
    let finishCreation!: (assistant: Assistant) => void;
    const response = new Promise<Assistant>(resolve => { finishCreation = resolve; });
    createMate.mockReturnValue({ unwrap: () => response });
    const view = setup("/assistants?new=1");
    const dialog = screen.getByRole("dialog", { name: "New mate" });
    const wizard = within(dialog);
    fireEvent.change(wizard.getByLabelText("Name"), { target: { value: mate.name } });
    fireEvent.click(wizard.getByRole("button", { name: "Continue" }));
    fireEvent.click(wizard.getByRole("button", { name: "Continue" }));
    fireEvent.click(wizard.getByRole("button", { name: "Create mate" }));

    mocks.assistants = [mate];
    welcomes.push({ assistantId: mate.id, runId, state: "ready", answer: null, wasSkipped: false, error: null, createdAt: new Date(),
      question: { header: "Set up", question: "How can I help?", options: [], idleMessage: "Ready", profileSetup: { turns: [] } } });
    view.refresh();
    expect(screen.getByTestId("location").textContent).toBe("?new=1");
    expect(screen.queryByTestId("conversation")).toBeNull();

    await act(async () => finishCreation(mate));
    expect(dialog.isConnected).toBe(false);
    expect(screen.getByTestId("conversation").textContent).toBe(runId);
    expect(screen.getByTestId("conversation").getAttribute("data-animate-welcome")).toBe("true");
    expect(new URLSearchParams(screen.getByTestId("location").textContent ?? "").has("new")).toBe(false);
    expect(createMate).toHaveBeenCalledOnce();
  });

  it("lists the new mate first, plays its welcome, and opens a revisited setup without replaying it", async () => {
    const mate = { ...mocks.assistants[0], id: "new-mate", name: "Travel planner", description: "" };
    lastReplies.current[mate.id] = "**Found two routes.**\n\nThe train is faster.";
    const runId = "assistant-welcome-new-mate";
    createMate.mockReturnValue({ unwrap: async () => {
      mocks.assistants.push(mate);
      welcomes.push({ assistantId: mate.id, runId, state: "ready", answer: null, wasSkipped: false, error: null, createdAt: new Date(),
        question: { header: "Set up", question: "How can I help?", options: [], idleMessage: "Ready", profileSetup: { turns: [] } } });
      return mate;
    } });
    setup();
    const sidebar = within(screen.getByRole("navigation", { name: "Mates" }));
    const team = sidebar.getByRole("button", { name: "Mains" });
    fireEvent.click(team);
    expect(team.getAttribute("aria-expanded")).toBe("false");

    fireEvent.click(screen.getByRole("button", { name: "New mate" }));
    const wizard = within(screen.getByRole("dialog", { name: "New mate" }));
    fireEvent.change(wizard.getByLabelText("Name"), { target: { value: mate.name } });
    fireEvent.click(wizard.getByRole("button", { name: "Continue" }));
    expect(wizard.getByRole("region", { name: "Team & model" })).toBeTruthy();
    fireEvent.click(wizard.getByRole("button", { name: "Team" }));
    fireEvent.click(screen.getByRole("option", { name: "Mains" }));
    fireEvent.click(wizard.getByRole("button", { name: "Continue" }));
    expect(wizard.getByRole("region", { name: "Tools" })).toBeTruthy();
    fireEvent.click(wizard.getByRole("button", { name: "Create mate" }));
    await waitFor(() => expect(screen.getByTestId("conversation").textContent).toBe(runId));
    expect(screen.getByTestId("conversation").getAttribute("data-animate-welcome")).toBe("true");

    expect(team.getAttribute("aria-expanded")).toBe("true");
    expect(sidebar.getAllByRole("button", { name: /^About / }).map(button => button.getAttribute("aria-label")))
      .toEqual(["About Travel planner", "About Website", "About Release"]);
    const setupRow = sidebar.getByRole("button", { name: /^Travel planner\s*Finish setup$/ });
    expect(within(setupRow).getByText("Finish setup").nextElementSibling?.matches('svg[aria-hidden="true"]')).toBe(true);
    fireEvent.click(sidebar.getByRole("button", { name: /^Website/ }));
    await waitFor(() => expect(screen.getByTestId("conversation").textContent).toBe("website-first"));
    fireEvent.click(setupRow);
    await waitFor(() => expect(screen.getByTestId("conversation").textContent).toBe(runId));
    expect(screen.getByTestId("conversation").getAttribute("data-animate-welcome")).toBe("false");

    welcomes[0].question!.profileSetup!.saved = true;
    welcomes[0].state = "skipped";
    mate.description = "Plans trips abroad";
    fireEvent.click(sidebar.getByRole("button", { name: /^Website/ }));
    expect(sidebar.getByRole("button", { name: /^Travel planner\s*Found two routes\. The train is faster\.$/ })).toBeTruthy();
    expect(sidebar.getByRole("button", { name: /^Website\s*Own the website$/ })).toBeTruthy();
    expect(sidebar.queryByText("Finish setup")).toBeNull();
  });

  it("opens a routine's previous and freshly started chats in the same pane", async () => {
    mocks.routines = [{ id: "routine", accountId: "account", assistantId: "release", title: "Daily release check", prompt: "Check the release", frequency: "daily", hour: 9, minute: 0, timezone: "Europe/Istanbul", isActive: true, mode: "work", lastRunId: "second" } as Pulse];
    runRoutine.mockReturnValue({ unwrap: async () => ({ ...mocks.routines[0], lastAssignmentId: "new-task", lastRunId: "new-routine-chat" }) });
    setup("/assistants?assistant=release&run=first&tab=routines");
    const panel = screen.getByRole("tabpanel", { name: "Routines" });
    const routine = within(within(panel).getByRole("article", { name: "Daily release check" }));
    expect(screen.getByTestId("conversation").textContent).toBe("first");
    fireEvent.click(routine.getByRole("button", { name: "Daily release check" }));
    fireEvent.click(routine.getByRole("button", { name: "Open last chat" }));
    await waitFor(() => expect(screen.getByTestId("conversation").textContent).toBe("second"));
    expect(screen.queryByRole("tabpanel")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Release profile" }));
    const reopened = within(screen.getByRole("article", { name: "Daily release check" }));
    fireEvent.click(reopened.getByRole("button", { name: "Daily release check" }));
    fireEvent.click(reopened.getByRole("button", { name: "Run now" }));
    await waitFor(() => expect(screen.getByTestId("conversation").textContent).toBe("new-routine-chat"));
    expect(screen.queryByRole("tabpanel")).toBeNull();
    expect(screen.getByTestId("conversation").closest("[inert]")).toBeNull();
  });
  it("opens compact chat rows with titles and relative activity and returns to the selected conversation", async () => {
    const now = Date.now();
    mocks.chats[0].updatedAt = new Date(now - 8 * 60 * 60 * 1000);
    mocks.chats[1].updatedAt = new Date(now - 24 * 60 * 60 * 1000);
    const { store } = setup();
    fireEvent.click(screen.getByRole("button", { name: "Release profile" }));
    fireEvent.click(await screen.findByRole("tab", { name: "Chats" }));
    const panel = screen.getByRole("tabpanel", { name: "Chats" });
    const first = within(panel).getByRole("button", { name: /^First release/ });
    const second = within(panel).getByRole("button", { name: /^Second release/ });
    expect(first.getAttribute("aria-current")).toBe("page");
    const heading = within(panel).getByRole("heading", { name: "Recent chats" });
    expect(heading.nextElementSibling).toBe(within(panel).getByRole("button", { name: "New chat" }));
    expect(within(first).getByText("8h ago")).toBe(first.querySelector("time"));
    expect(within(second).getByText("1d ago")).toBe(second.querySelector("time"));
    expect(within(first).queryByText("mains / feat/ios")).toBeNull();
    expect(within(second).queryByText("Work")).toBeNull();
    expect(first.querySelector("time")?.getAttribute("datetime")).toBe(mocks.chats[0].updatedAt.toISOString());

    fireEvent.click(second);
    await waitFor(() => expect(screen.getByTestId("conversation").textContent).toBe("second"));
    expect(screen.queryByRole("tabpanel")).toBeNull();
    expect(screen.getByTestId("conversation").closest("[inert]")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Release profile" }));
    const reopened = within(screen.getByRole("tabpanel", { name: "Chats" }));
    expect(reopened.getByRole("button", { name: /^Second release/ }).getAttribute("aria-current")).toBe("page");
    expect(reopened.getByRole("button", { name: /^First release/ }).hasAttribute("aria-current")).toBe(false);
    expect(Object.values(store.getState().assistants.views)[0].activeRunId).toBe("second");
  });

  it("renames a chat from its row menu without opening that chat", async () => {
    const { refresh } = setup("/assistants?assistant=release&run=first&tab=chats");
    fireEvent.click(await screen.findByRole("button", { name: "Chat options for Second release" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Rename" }));
    const dialog = screen.getByRole("dialog", { name: "Rename chat" });
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Chat title" }), { target: { value: "  TestFlight release  " } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));

    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Rename chat" })).toBeNull());
    expect(updateChat).toHaveBeenCalledExactlyOnceWith({ id: "second", payload: { title: "TestFlight release" } });
    refresh();
    expect(screen.getByRole("button", { name: "Chat options for TestFlight release" })).toBeTruthy();
    expect(screen.getByTestId("conversation").textContent).toBe("first");
  });

  it("archives the selected chat and opens the next chat of the same Mate", async () => {
    const { store } = setup("/assistants?assistant=release&run=first&tab=chats");
    fireEvent.click(await screen.findByRole("button", { name: "Chat options for First release" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Archive" }));

    await waitFor(() => expect(screen.getByTestId("conversation").textContent).toBe("second"));
    expect(archiveChat).toHaveBeenCalledExactlyOnceWith("first");
    expect(screen.queryByRole("button", { name: "Chat options for First release" })).toBeNull();
    expect(screen.getByRole("tabpanel", { name: "Chats" })).toBeTruthy();
    expect(Object.values(store.getState().assistants.views)[0].runIds).toEqual(["second"]);
  });

  it("keeps the new Mate selected if a chat archive finishes after switching Mates", async () => {
    let completeArchive!: () => void;
    archiveChat.mockReturnValueOnce({ unwrap: () => new Promise<void>(resolve => { completeArchive = resolve; }) });
    const { store } = setup("/assistants?assistant=release&run=first&tab=chats");
    fireEvent.click(await screen.findByRole("button", { name: "Chat options for First release" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Archive" }));
    fireEvent.click(screen.getByRole("button", { name: /^Website\s*Own the website$/ }));
    await waitFor(() => expect(screen.getByTestId("conversation").textContent).toBe("website-first"));

    await act(async () => completeArchive());

    expect(screen.getByTestId("conversation").textContent).toBe("website-first");
    const owner = assistantConversationOwner("local", "account", "release");
    expect(store.getState().assistants.views[owner].runIds).not.toContain("first");
  });

  it("asks before deleting and opens a fresh draft after the last chat is deleted", async () => {
    mocks.chats = mocks.chats.slice(0, 1);
    setup("/assistants?assistant=release&run=first&tab=chats");
    const options = await screen.findByRole("button", { name: "Chat options for First release" });
    const openDelete = () => {
      fireEvent.click(options);
      fireEvent.click(screen.getByRole("menuitem", { name: "Delete" }));
      return within(screen.getByRole("alertdialog", { name: "Delete First release?" }));
    };
    fireEvent.click(openDelete().getByRole("button", { name: /^Cancel/ }));
    expect(deleteChat).not.toHaveBeenCalled();
    fireEvent.click(openDelete().getByRole("button", { name: /^Delete/ }));

    await waitFor(() => expect(screen.getByTestId("conversation").textContent).toBe("draft"));
    expect(deleteChat).toHaveBeenCalledExactlyOnceWith("first");
    expect(screen.getByRole("tabpanel", { name: "Chats" })).toBeTruthy();
  });

  it("keeps new welcome entries and active work out of chat retirement", async () => {
    mocks.chats[0].status = "running";
    welcomes.push({ assistantId: "release", runId: "second", state: "ready", wasSkipped: false, question: null, answer: null, error: null, createdAt: new Date() });
    setup("/assistants?assistant=release&run=first&tab=chats");
    expect(screen.queryByRole("button", { name: "Chat options for Second release" })).toBeNull();
    fireEvent.click(await screen.findByRole("button", { name: "Chat options for First release" }));
    expect(screen.getByRole<HTMLButtonElement>("menuitem", { name: "Archive" }).disabled).toBe(true);
    expect(screen.getByRole<HTMLButtonElement>("menuitem", { name: "Delete" }).disabled).toBe(true);
  });

  it("opens native actions in Mate details and confirms deletion of the targeted chat", async () => {
    const showDropdown = nativeMenus(2);
    setup("/assistants?assistant=release&run=first&tab=chats");
    fireEvent.click(await screen.findByRole("button", { name: "Chat options for Second release" }));
    await screen.findByRole("alertdialog", { name: "Delete Second release?" });
    expect(showDropdown.mock.calls[0][0].items).toMatchObject([
      { label: "Rename", symbol: "pencil" },
      { label: "Archive", symbol: "archivebox", disabled: false },
      { label: "Delete", symbol: "trash", disabled: false },
    ]);
    expect(screen.queryByRole("menu", { name: "Chat actions" })).toBeNull();
    expect(deleteChat).not.toHaveBeenCalled();
    expect(screen.getByTestId("conversation").textContent).toBe("first");
  });

  it("disables native Archive and Delete while the Mate is responding", async () => {
    const showDropdown = nativeMenus(1);
    mocks.chats[0].status = "running";
    setup("/assistants?assistant=release&run=first&tab=chats");
    fireEvent.click(await screen.findByRole("button", { name: "Chat options for First release" }));
    await waitFor(() => expect(showDropdown).toHaveBeenCalledOnce());
    expect(showDropdown.mock.calls[0][0].items).toMatchObject([
      { label: "Rename" }, { label: "Archive", disabled: true }, { label: "Delete", disabled: true },
      { label: "Stop the active response first.", disabled: true },
    ]);
    expect(archiveChat).not.toHaveBeenCalled();
  });

  it("aligns the native check and plus and puts the pinned Mate controls in opposite corners", async () => {
    const showDropdown = nativeMenus(2);
    mocks.assistants[0].pinnedAt = new Date();
    setup();
    const pinned = within(screen.getByRole("region", { name: "Pinned" }));
    const pin = pinned.getByRole("button", { name: "Unpin mate Release" });
    const trigger = pinned.getByRole("button", { name: "Chats for Release" });
    expect([...pin.classList]).toEqual(expect.arrayContaining(["absolute", "top-1", "left-1"]));
    expect([...trigger.classList]).toEqual(expect.arrayContaining(["absolute", "top-1", "right-1"]));
    await act(async () => { fireEvent.click(trigger); });
    const { items } = showDropdown.mock.calls[0][0];
    expect(items).toMatchObject([
      { label: "New chat", symbol: "plus" }, { separator: true },
      { label: "First release", symbol: "checkmark" }, { label: "Second release", symbol: "bubble.left" },
    ]);
    expect(items[2].selected).toBeUndefined();
    expect(items[3].selected).toBeUndefined();
    expect(screen.getByTestId("conversation").textContent).toBe("second");
  });

  it("opens a native Mate menu on demand and routes to the selected conversation", async () => {
    const showDropdown = nativeMenus(1);
    setup();
    const trigger = screen.getByRole("button", { name: "Chats for Website" });
    await act(async () => { fireEvent.click(trigger); });
    await waitFor(() => expect(showDropdown).toHaveBeenCalledOnce());
    expect(showDropdown.mock.calls[0][0].items).toMatchObject([
      { label: "New chat" }, { separator: true }, { label: "Website announcement", symbol: "bubble.left" },
    ]);
    expect(screen.getByTestId("conversation").textContent).toBe("website-first");
  });

  it("previews the hovered Mate's chats without changing focus and keeps the menu open across the gap", () => {
    vi.useFakeTimers();
    try {
      setup();
      const sidebar = within(screen.getByRole("navigation", { name: "Mates" }));
      const website = sidebar.getByRole("button", { name: /^Website\s*Own the website$/ });
      const send = screen.getByRole("button", { name: "Send draft" });
      send.focus();

      fireEvent.pointerOver(website, { pointerType: "mouse" });
      expect(screen.queryByRole("menu", { name: "Chats for Website" })).toBeNull();
      act(() => vi.advanceTimersByTime(250));
      const menu = screen.getByRole("menu", { name: "Chats for Website" });
      expect(sidebar.queryByRole("button", { name: "Chats for Website" })).toBeNull();
      expect(document.activeElement).toBe(send);
      expect(screen.getByTestId("conversation").textContent).toBe("first");
      expect(within(menu).queryByRole("menuitemradio", { name: /First release/ })).toBeNull();
      expect(within(menu).getByRole("menuitemradio", { name: /Website announcement/ }).querySelector("time")).toBeTruthy();

      fireEvent.pointerOut(website, { pointerType: "mouse" });
      act(() => vi.advanceTimersByTime(80));
      fireEvent.mouseOver(menu);
      act(() => vi.advanceTimersByTime(250));
      expect(screen.getByRole("menu", { name: "Chats for Website" })).toBe(menu);

      fireEvent.mouseOut(menu);
      act(() => vi.advanceTimersByTime(250));
      expect(screen.queryByRole("menu", { name: "Chats for Website" })).toBeNull();

      fireEvent.pointerOver(website, { pointerType: "mouse" });
      act(() => vi.advanceTimersByTime(250));
      fireEvent.click(within(screen.getByRole("menu", { name: "Chats for Website" }))
        .getByRole("menuitemradio", { name: /Website announcement/ }));
      expect(screen.getByTestId("conversation").textContent).toBe("website-first");
      expect(screen.queryByRole("menu", { name: "Chats for Website" })).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("opens the chat menu by keyboard and uses it to switch chats or start a new chat", async () => {
    mocks.assistants[0].pinnedAt = new Date();
    setup("/assistants?assistant=release&run=first&tab=chats");
    const sidebar = within(screen.getByRole("navigation", { name: "Mates" }));
    const trigger = sidebar.getByRole("button", { name: "Open Release" });
    trigger.focus();
    fireEvent.keyDown(trigger, { key: "ArrowRight" });
    const menu = screen.getByRole("menu", { name: "Chats for Release" });
    expect(trigger.getAttribute("aria-controls")).toBe(menu.id);
    expect(within(menu).getByRole("menuitemradio", { name: /First release/, checked: true })).toBeTruthy();
    const newChat = within(menu).getByRole("menuitem", { name: "New chat" });
    expect(document.activeElement).toBe(newChat);
    fireEvent.keyDown(newChat, { key: "Escape" });
    expect(screen.queryByRole("menu", { name: "Chats for Release" })).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(trigger));

    fireEvent.keyDown(trigger, { key: "ArrowRight" });
    const reopened = within(screen.getByRole("menu", { name: "Chats for Release" }));
    fireEvent.click(reopened.getByRole("menuitemradio", { name: /Second release/ }));
    expect(screen.getByTestId("conversation").textContent).toBe("second");
    expect(screen.queryByRole("tabpanel")).toBeNull();
    expect(screen.getByTestId("conversation").closest("[inert]")).toBeNull();

    await waitFor(() => expect(document.activeElement).toBe(trigger));
    fireEvent.keyDown(trigger, { key: "ArrowRight" });
    fireEvent.click(within(screen.getByRole("menu", { name: "Chats for Release" })).getByRole("menuitem", { name: "New chat" }));
    expect(screen.getByTestId("conversation").textContent).toBe("draft");
    expect(screen.queryByRole("tabpanel")).toBeNull();
    expect(screen.getByTestId("conversation").closest("[inert]")).toBeNull();
  });

  it("starts a new chat from Chats and keeps previous conversations accessible after sending", async () => {
    setup("/assistants?assistant=release&run=second&tab=chats");
    const header = within(screen.getByRole("banner", { name: "Assistant header" }));
    fireEvent.click(screen.getByRole("button", { name: "New chat" }));
    expect(screen.getByTestId("conversation").textContent).toBe("draft");
    expect(screen.queryByRole("tabpanel")).toBeNull();
    expect(header.queryByRole("button", { name: "Release profile" })).toBeNull();
    expect(screen.getByRole("button", { name: "Release profile" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Send draft" }));
    await waitFor(() => expect(screen.getByTestId("conversation").textContent).toBe("third"));
    fireEvent.click(header.getByRole("button", { name: "Release profile" }));
    const panel = screen.getByRole("tabpanel", { name: "Chats" });
    expect(within(panel).getByRole("button", { name: /^Third release/ }).getAttribute("aria-current")).toBe("page");
    fireEvent.click(within(panel).getByRole("button", { name: /^Second release/ }));
    expect(screen.getByTestId("conversation").textContent).toBe("second");
  });

  it("can retry the chat list before the first conversation is selected", async () => {
    mocks.loadingChats = true;
    const view = setup("/assistants?assistant=release");
    expect(screen.getByText("Loading conversation…").getAttribute("role")).toBe("status");
    view.unmount();

    mocks.chatsError = { error: "Could not load conversations" };
    setup("/assistants?assistant=release");
    expect(screen.queryByText("Loading conversation…")).toBeNull();
    expect(screen.getByRole("alert").textContent).toBe("Could not load conversations");
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(mocks.refetchChats).toHaveBeenCalledOnce();
  });

  it("shows loading, retry and empty states without mixing them with another assistant’s chats", async () => {
    mocks.loadingChats = true;
    const view = setup("/assistants?assistant=release&run=first&tab=chats");
    expect(within(screen.getByRole("tabpanel", { name: "Chats" })).getByRole("status").textContent).toContain("Loading chats");
    view.unmount();

    mocks.chatsError = { error: "Could not load conversations" };
    const failed = setup("/assistants?assistant=release&run=first&tab=chats");
    expect(screen.getByRole("alert").textContent).toContain("Could not load conversations");
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(mocks.refetchChats).toHaveBeenCalledOnce();
    expect(within(screen.getByRole("tabpanel", { name: "Chats" })).queryByRole("status")).toBeNull();
    failed.unmount();

    mocks.loadingChats = false;
    mocks.chatsError = undefined;
    mocks.chats = [];
    const empty = setup("/assistants?assistant=release&run=new&tab=chats");
    expect(screen.getByText(/No conversations yet/)).toBeTruthy();
    empty.unmount();

    setup("/assistants?assistant=website&run=website-first&tab=chats");
    expect(screen.getByRole("button", { name: /^Website announcement/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^First release/ })).toBeNull();
  });
  it("shows the saved team as text and applies a different team only on Save", async () => {
    setup();
    fireEvent.click(screen.getByRole("button", { name: "Release profile" }));
    const panel = await screen.findByRole("complementary", { name: "About Release" });
    expect(within(panel).getByText("Mains", { exact: true })).toBeTruthy();
    expect(within(panel).queryByRole("button", { name: "Team" })).toBeNull();
    expect(within(panel).queryByRole("button", { name: "New team" })).toBeNull();
    fireEvent.click(within(panel).getByRole("button", { name: "Edit" }));
    const select = within(panel).getByRole("button", { name: "Team" });
    expect(select.textContent).toContain("Mains");
    fireEvent.click(select);
    expect(screen.queryByRole("option", { name: "Foreign team" })).toBeNull();
    fireEvent.click(await screen.findByRole("option", { name: "Website team" }));
    expect(select.textContent).toContain("Website team");
    expect(updateProfile).not.toHaveBeenCalled();
    fireEvent.click(within(panel).getByRole("button", { name: "Save" }));
    expect(updateProfile).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      accountId: "account", id: "release", teamChange: { teamId: "website-team", expectedTeamId: "team" },
    }));
    await waitFor(() => expect(within(panel).queryByRole("button", { name: "Team" })).toBeNull());
    expect(within(panel).getByText("Website team", { exact: true })).toBeTruthy();
    expect(screen.getByTestId("conversation").textContent).toBe("first");
  });

  it.runIf(!SHOW_MATE_PACKAGE_ACTIONS)("hides package actions in the Details panel and creation wizard", async () => {
    setup("/assistants?assistant=release&run=first&tab=profile");
    const panel = within(await screen.findByRole("complementary", { name: "About Release" }));
    expect(panel.queryByRole("button", { name: "Export package" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "New mate" }));
    const wizard = within(screen.getByRole("dialog", { name: "New mate" }));
    expect(wizard.queryByRole("button", { name: "Import mate" })).toBeNull();
    expect(wizard.queryByLabelText("Mate package file")).toBeNull();
    expect(wizard.getByRole("button", { name: "Continue" })).toBeTruthy();
  });

  it.runIf(SHOW_MATE_PACKAGE_ACTIONS)("exports the saved Mate profile from Overview as a portable package", async () => {
    setup("/assistants?assistant=release&run=first&tab=profile");
    const panel = await screen.findByRole("complementary", { name: "About Release" });
    fireEvent.click(within(panel).getByRole("button", { name: "Export package" }));
    const [filename, contents, mimeType] = vi.mocked(downloadText).mock.calls[0];
    expect(filename).toBe("release.mate.json");
    expect(mimeType).toBe("application/json");
    const saved = JSON.parse(contents);
    expect(readMatePackage(saved)).toEqual(saved);
    expect(saved).toEqual({
      format: "mains-mate", version: 1,
      profile: { name: "Release", description: "Own releases", instructions: "Verify the release before distribution.", avatar: { shape: "sphere", color: "blue" } },
    });
  });

  it("edits the Mate profile from the Overview actions", async () => {
    mocks.models = [];
    mocks.assistants[0].spaceSnapshot = { ...mocks.assistants[0].spaceSnapshot, name: "Release space" };
    setup("/assistants?assistant=release&run=first&tab=profile");
    const panel = await screen.findByRole("complementary", { name: "About Release" });
    const header = within(within(panel).getByRole("heading", { name: "Mate details" }).parentElement!);
    expect(header.getByRole("button", { name: "Close mate panel" })).toBeTruthy();
    const overview = within(within(panel).getByRole("tabpanel", { name: "Overview" }));
    const name = overview.getByRole("heading", { name: "Release" });
    expect(name.previousElementSibling?.querySelector("[data-avatar-shape]")?.getAttribute("data-avatar-shape")).toBe("sphere");
    expect(name.nextElementSibling?.textContent).toBe("Own releases");
    const member = overview.getByRole("heading", { name: "Member" });
    expect(member.nextElementSibling?.contains(overview.getByText("Team", { exact: true }))).toBe(true);
    const runtime = overview.getByRole("heading", { name: "Runtime" });
    const provider = overview.getByText("Provider");
    expect(runtime.nextElementSibling?.contains(provider)).toBe(true);
    expect(provider.nextElementSibling?.textContent).toBe("Codex");
    const instructions = overview.getByRole("heading", { name: "Instructions" });
    expect(instructions.nextElementSibling?.textContent).toContain("Verify the release before distribution.");
    const permissions = overview.getByRole("heading", { name: "Permissions" });
    expect(permissions.nextElementSibling?.textContent).toContain("Sandbox or profile");
    const edit = overview.getByRole("button", { name: "Edit" });
    const archive = overview.getByRole("button", { name: "Archive mate" });
    expect(archive.parentElement?.firstElementChild).toBe(archive);
    expect(archive.nextElementSibling?.contains(edit)).toBe(true);
    expect(edit.getAttribute("type")).toBe("button");
    fireEvent.click(edit);
    const form = within(panel).getByRole("form", { name: "Edit mate profile" });
    const save = within(form).getByRole("button", { name: "Save" });
    expect(save.nextElementSibling).toBe(within(form).getByRole("button", { name: "Cancel" }));
    expect(save).not.toBe(edit);
    expect(updateProfile).not.toHaveBeenCalled();
    expect(within(form).getByRole<HTMLButtonElement>("button", { name: "Model" }).disabled).toBe(true);
    fireEvent.change(within(form).getByRole("textbox", { name: "Name" }), { target: { value: "Release bot" } });
    fireEvent.change(within(form).getByRole("textbox", { name: "Description" }), { target: { value: "Checks beta releases" } });
    fireEvent.change(within(form).getByRole("textbox", { name: "Instructions" }), { target: { value: "Verify signing first." } });
    fireEvent.click(within(form).getByRole("radio", { name: "One-Eye Metal" }));
    fireEvent.click(within(form).getByRole("radio", { name: "Copper" }));
    fireEvent.click(save);
    await waitFor(() => expect(within(panel).queryByRole("form", { name: "Edit mate profile" })).toBeNull());
    expect(document.activeElement).toBe(within(panel).getByRole("button", { name: "Edit" }));
    expect(updateProfile).toHaveBeenCalledExactlyOnceWith({
      accountId: "account", id: "release",
      expectedProfile: { name: "Release", description: "Own releases", instructions: "Verify the release before distribution.", avatar: { shape: "sphere", color: "blue" } },
      profile: { name: "Release bot", description: "Checks beta releases", instructions: "Verify signing first.", avatar: { shape: "metal-copper", color: "coral" } },
    });
    expect(within(panel).getByText("Verify signing first.")).toBeTruthy();
    expect(within(panel).getByText("model", { exact: true })).toBeTruthy();
    expect(screen.getByTestId("conversation").textContent).toBe("first");
  });

  it("shows Claude model versions in Overview and saves the selected id and compatible effort", async () => {
    const assistant = mocks.assistants[0];
    assistant.providerId = "claude_code";
    assistant.model = "opus";
    assistant.spaceSnapshot = { ...assistant.spaceSnapshot, name: "Claude" };
    mocks.models = [
      { id: "opus", displayName: "Opus", description: "Opus 5.5 · Complex work", supportedEffortLevels: ["low", "medium", "high"] },
      { id: "fable", displayName: "Fable", description: "Fable 5.2 · Creative work", supportedEffortLevels: ["low", "xhigh"] },
    ];
    setup("/assistants?assistant=release&run=first&tab=profile");
    const panel = await screen.findByRole("complementary", { name: "About Release" });
    expect(within(panel).getByText("Opus 5.5", { exact: true })).toBeTruthy();
    fireEvent.click(within(panel).getByRole("button", { name: "Edit" }));
    const form = within(panel).getByRole("form", { name: "Edit mate profile" });
    const model = within(form).getByRole("button", { name: "Model" });
    const effort = within(form).getByRole("button", { name: "Effort" });
    expect(model.textContent).toContain("Opus 5.5");
    expect(effort.textContent).toContain("High");

    fireEvent.click(model);
    fireEvent.click(await screen.findByRole("option", { name: "Fable 5.2" }));
    expect(effort.textContent).toContain("Extra High");
    fireEvent.click(effort);
    const low = await screen.findByRole("option", { name: "Low" });
    expect(screen.getAllByRole("option").map(option => option.textContent?.trim())).toEqual(["Low", "Extra High"]);
    fireEvent.click(low);
    fireEvent.change(within(form).getByRole("textbox", { name: "Description" }), { target: { value: "Checks signing" } });
    expect(updateProfile).not.toHaveBeenCalled();

    fireEvent.click(within(form).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(within(panel).queryByRole("form", { name: "Edit mate profile" })).toBeNull());
    expect(updateProfile).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      id: "release",
      profile: expect.objectContaining({ description: "Checks signing" }),
      modelChange: { model: "fable", effort: "low", expectedModel: "opus", expectedEffort: "high" },
    }));
    expect(within(panel).getByText("Fable 5.2", { exact: true })).toBeTruthy();
    expect(screen.getByTestId("conversation").textContent).toBe("first");
  });

  it("saves permissions from Overview and library skill assignments from Tools", async () => {
    setup("/assistants?assistant=release&run=first&tab=profile");
    const panel = await screen.findByRole("complementary", { name: "About Release" });
    expect(within(panel).queryByRole("region", { name: "Skills" })).toBeNull();
    fireEvent.click(within(panel).getByRole("button", { name: "Edit" }));
    const form = within(panel).getByRole("form", { name: "Edit mate profile" });
    expect(within(form).queryByRole("region", { name: "Skills" })).toBeNull();
    fireEvent.click(within(form).getByRole("button", { name: "Mate sandbox or profile" }));
    fireEvent.click(await screen.findByRole("option", { name: /Read Only/ }));
    fireEvent.click(within(form).getByRole("button", { name: "Mate approval policy" }));
    fireEvent.click(await screen.findByRole("option", { name: /Untrusted/ }));
    expect(updateProfile).not.toHaveBeenCalled();
    fireEvent.click(within(form).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(within(panel).queryByRole("form", { name: "Edit mate profile" })).toBeNull());
    expect(updateProfile).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      id: "release",
      permissionChange: { mode: "read-only", expectedMode: "workspace-write", approvalMode: "untrusted", expectedApprovalMode: null },
    }));

    fireEvent.click(within(panel).getByRole("tab", { name: "Tools" }));
    const tools = within(await within(panel).findByRole("tabpanel", { name: "Tools" }));
    expect(tools.getAllByRole("region").map(section => section.getAttribute("aria-label"))).toEqual(["Skills", "Plugins", "MCP servers"]);
    expect(tools.getByRole("heading", { name: "Skills" }).nextElementSibling).toBe(tools.getByRole("region", { name: "Skills" }));
    fireEvent.click(tools.getByRole("button", { name: "Setup skills" }));
    const skills = within(await screen.findByRole("dialog", { name: "Skills" }));
    fireEvent.click(skills.getByRole("button", { name: "Add skills" }));
    const travelSkill = await screen.findByRole("option", { name: /Travel research/ });
    expect(screen.queryByRole("searchbox", { name: "Search skills" })).toBeNull();
    fireEvent.click(travelSkill);
    expect(skills.getByText("Travel research")).toBeTruthy();
    expect(updateProfile).toHaveBeenCalledTimes(1);
    fireEvent.click(skills.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Skills" })).toBeNull());
    expect(updateProfile).toHaveBeenLastCalledWith(expect.objectContaining({
      id: "release", skillChange: { ids: ["travel-skill"], expectedIds: [] },
    }));
    expect(within(tools.getByRole("region", { name: "Skills" })).getByText("Travel research")).toBeTruthy();
  });

  it("generates a local skill and saves its assignment from the expanded Skills editor", async () => {
    const draft = { name: "cheap-flight-finder", title: "Cheap flight finder", description: "Find low fares.",
      markdown: "Prefer Skyscanner when available and use another source when needed." };
    generateSkill.mockReturnValueOnce({ unwrap: async () => draft });
    saveSkill.mockReturnValueOnce({ unwrap: async () => {
      const created: AssistantSkill = { id: "new-skill", name: draft.title, description: draft.description, storage: "local" };
      catalogSkills.push(created);
      return created;
    } });
    const { refresh } = setup("/assistants?assistant=release&run=first&tab=tools");
    const panel = await screen.findByRole("complementary", { name: "About Release" });
    const summary = within(panel).getByRole("region", { name: "Skills" });
    expect(within(summary).getByText("No skills assigned")).toBeTruthy();
    expect(summary.classList.contains("glass-card")).toBe(false);
    fireEvent.click(within(summary).getByRole("button", { name: "Setup skills" }));
    const skills = within(await screen.findByRole("dialog", { name: "Skills" }));
    expect(skills.getByRole("heading", { name: "Release Skills" })).toBeTruthy();
    expect(skills.getByText("No skills assigned")).toBeTruthy();
    expect(skills.getByRole("button", { name: "Import SKILL.md" })).toBeTruthy();
    expect(skills.queryByRole("button", { name: /Unavailable skills/ })).toBeNull();
    fireEvent.click(skills.getByRole("button", { name: "Create with Mains" }));
    fireEvent.change(skills.getByRole("textbox", { name: "Skill workflow" }), { target: { value: "Compare cheap flights" } });
    fireEvent.click(skills.getByRole("button", { name: "Generate draft" }));
    await waitFor(() => expect(skills.getByRole<HTMLTextAreaElement>("textbox", { name: "Skill Markdown" }).value).toBe(draft.markdown));
    fireEvent.click(skills.getByRole("button", { name: "Save skill" }));
    expect(await skills.findByText(draft.title)).toBeTruthy();
    expect(saveSkill).toHaveBeenCalledWith({ accountId: "account", id: "release", input: { draft } });
    expect(updateProfile).not.toHaveBeenCalled();
    fireEvent.click(skills.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Skills" })).toBeNull());
    refresh();
    expect(within(screen.getByRole("region", { name: "Skills" })).getByText(draft.title)).toBeTruthy();
    expect(updateProfile).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ skillChange: { ids: ["new-skill"], expectedIds: [] } }));
  });

  it("animates the Skills panel in both directions and keeps its draft when minimizing", async () => {
    const descriptor = Object.getOwnPropertyDescriptor(document, "startViewTransition");
    const start = vi.fn((update: () => void) => ({ finished: Promise.resolve().then(update), skipTransition: vi.fn() }));
    Object.defineProperty(document, "startViewTransition", { configurable: true, value: start });
    try {
      setup("/assistants?assistant=release&run=first&tab=tools");
      const summary = await screen.findByRole("region", { name: "Skills" });
      const expand = within(summary).getByRole("button", { name: "Setup skills" });
      expect(summary.style.viewTransitionName).toBe("mate-skills");
      fireEvent.click(expand);
      const dialog = await screen.findByRole("dialog", { name: "Skills" });
      expect(start).toHaveBeenCalledTimes(1);
      expect(dialog.style.viewTransitionName).toBe("mate-skills");
      await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
      fireEvent.click(within(dialog).getByRole("button", { name: "Create with Mains" }));
      fireEvent.change(within(dialog).getByRole("textbox", { name: "Skill workflow" }), { target: { value: "Check routes" } });
      fireEvent.keyDown(dialog, { key: "Escape" });
      expect(start).toHaveBeenCalledTimes(2);
      await waitFor(() => expect(screen.queryByRole("dialog", { name: "Skills" })).toBeNull());
      await waitFor(() => expect(document.activeElement).toBe(expand));
      fireEvent.click(expand);
      expect((await screen.findByRole<HTMLTextAreaElement>("textbox", { name: "Skill workflow" })).value).toBe("Check routes");
    } finally {
      if (descriptor) Object.defineProperty(document, "startViewTransition", descriptor);
      else Reflect.deleteProperty(document, "startViewTransition");
    }
  });

  it("moves focus into and out of Skills without opening button tooltips", async () => {
    mocks.assistants[0].skills = [catalogSkills[0]];
    setup("/assistants?assistant=release&run=first&tab=tools");
    const expand = await screen.findByRole("button", { name: "Expand Skills" });
    vi.spyOn(HTMLElement.prototype, "getClientRects").mockReturnValue([{}] as unknown as DOMRectList);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const frames = installOverlayFrameClock();
    try {
      fireEvent.click(expand);
      const dialog = screen.getByRole("dialog", { name: "Skills" });
      const minimize = within(dialog).getByRole("button", { name: "Minimize Skills" });
      act(() => frames.flush());
      expect(dialog.contains(document.activeElement)).toBe(true);
      act(() => vi.advanceTimersByTime(100));
      expect(screen.queryByRole("tooltip", { name: "Minimize Skills" })).toBeNull();

      fireEvent.mouseEnter(minimize);
      act(() => vi.advanceTimersByTime(100));
      expect(screen.getByRole("tooltip", { name: "Minimize Skills" })).toBeTruthy();
      fireEvent.click(minimize);
      act(() => frames.flush());
      expect(document.activeElement).toBe(expand);
      act(() => vi.advanceTimersByTime(100));
      expect(screen.queryByRole("tooltip", { name: "Expand Skills" })).toBeNull();

      fireEvent.mouseEnter(expand);
      act(() => vi.advanceTimersByTime(100));
      expect(screen.getByRole("tooltip", { name: "Expand Skills" })).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it("switches the skills section in place from the warning next to New skill", async () => {
    mocks.assistants[0].skills = [...catalogSkills, { id: "missing", name: "Meeting prep", description: "Prepare meetings and follow-ups" }];
    setup("/assistants?assistant=release&run=first&tab=tools");
    fireEvent.click(await screen.findByRole("button", { name: "Expand Skills" }));
    const skills = within(await screen.findByRole("dialog", { name: "Skills" }));
    const modalHeading = skills.getByRole("heading", { name: "Skills" });
    const sectionHeading = skills.getByRole("heading", { name: "Release Skills" });
    expect(skills.getByText("Travel research")).toBeTruthy();
    const newSkill = skills.getByRole("button", { name: "New skill" });
    const unavailable = skills.getByRole("button", { name: "Unavailable skills, 1" });
    expect(unavailable.compareDocumentPosition(newSkill) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(skills.queryByRole("button", { name: "Remove Meeting prep" })).toBeNull();
    fireEvent.click(unavailable);
    expect(skills.getByRole("heading", { name: "Skills" })).toBe(modalHeading);
    expect(skills.getByRole("heading", { name: "Unavailable skills" })).toBe(sectionHeading);
    expect(skills.getByRole("button", { name: "New skill" })).toBe(newSkill);
    expect(skills.queryByText("Travel research")).toBeNull();
    expect(skills.queryByRole("button", { name: "Add skills" })).toBeNull();
    expect(skills.getByRole("list", { name: "Unavailable skill list" }).textContent).toContain("Prepare meetings and follow-ups");

    const back = skills.getByRole("button", { name: "Back to Skills" });
    expect(back).toBe(unavailable);
    expect(document.activeElement).toBe(back);
    fireEvent.click(back);
    const restoredWarning = skills.getByRole("button", { name: "Unavailable skills, 1" });
    expect(document.activeElement).toBe(restoredWarning);
    expect(skills.getByRole("heading", { name: "Release Skills" })).toBe(sectionHeading);
    fireEvent.click(restoredWarning);
    fireEvent.click(skills.getByRole("button", { name: "Remove Meeting prep" }));

    expect(skills.queryByRole("button", { name: /Unavailable skills/ })).toBeNull();
    expect(skills.getByRole("button", { name: "Save changes" })).toBeTruthy();
    expect(updateProfile).not.toHaveBeenCalled();
  });

  it("summarizes additional skills and fades the expanded list while more rows can scroll into view", async () => {
    catalogSkills.push(
      { id: "second", name: "Review notes", description: "Review notes" },
      { id: "third", name: "Plan meetings", description: "Plan meetings" },
      { id: "fourth", name: "Prepare slides", description: "Prepare slides" },
      { id: "fifth", name: "Write summary", description: "Write summary" },
    );
    mocks.assistants[0].skills = [...catalogSkills];
    setup("/assistants?assistant=release&run=first&tab=tools");
    const summary = await screen.findByRole("region", { name: "Skills" });
    expect(summary.textContent).toBe("Travel research, Review notes and 3 more");
    fireEvent.click(within(summary).getByRole("button", { name: "Expand Skills" }));
    const list = await screen.findByRole("list", { name: "Active skills" });
    Object.defineProperties(list, {
      clientHeight: { value: 242 },
      scrollHeight: { get: () => list.childElementCount * 56 + (list.childElementCount - 1) * 6 },
    });
    fireEvent.scroll(list);
    const bottomFade = "mask-[linear-gradient(to_bottom,";
    expect(list.className).toContain(bottomFade);
    expect(list.getAttribute("tabindex")).toBe("0");
    list.scrollTop = 62;
    fireEvent.scroll(list);
    expect(list.className).not.toContain(bottomFade);

    fireEvent.click(within(list).getByRole("button", { name: "Remove Write summary" }));
    expect(list.className).not.toContain(bottomFade);
    expect(list.getAttribute("tabindex")).toBeNull();
  });

  it("keeps the draft on save failure and lets the user cancel it", async () => {
    updateProfile.mockReturnValueOnce({ unwrap: async () => { throw new Error("Stop this assistant’s running conversations before changing teams"); } });
    setup("/assistants?assistant=release&run=first&tab=profile");
    const panel = await screen.findByRole("complementary", { name: "About Release" });
    fireEvent.click(within(panel).getByRole("button", { name: "Edit" }));
    const instructions = within(panel).getByRole<HTMLTextAreaElement>("textbox", { name: "Instructions" });
    fireEvent.change(instructions, { target: { value: "Check signing." } });
    const select = within(panel).getByRole("button", { name: "Team" });
    fireEvent.click(select);
    fireEvent.click(await screen.findByRole("option", { name: "No team" }));
    fireEvent.click(within(panel).getByRole("button", { name: "Save" }));
    expect((await within(panel).findByRole("alert")).textContent).toBe("Stop this mate’s running conversations before changing teams");
    expect(instructions.value).toBe("Check signing.");
    expect(select.textContent).toContain("No team");
    fireEvent.click(within(panel).getByRole("button", { name: "Cancel" }));
    expect(within(panel).queryByRole("textbox", { name: "Instructions" })).toBeNull();
    expect(within(panel).getByText("Mains", { exact: true })).toBeTruthy();
    expect(within(panel).getByText("Verify the release before distribution.")).toBeTruthy();
  });

  it("disables the team, model and effort controls while saving the profile", async () => {
    mocks.savingProfile = true;
    setup();
    fireEvent.click(screen.getByRole("button", { name: "Release profile" }));
    const panel = await screen.findByRole("complementary", { name: "About Release" });
    fireEvent.click(within(panel).getByRole("button", { name: "Edit" }));
    expect(within(panel).getByRole<HTMLButtonElement>("button", { name: "Team" }).disabled).toBe(true);
    expect(within(panel).getByRole<HTMLButtonElement>("button", { name: "New team" }).disabled).toBe(true);
    expect(within(panel).getByRole<HTMLButtonElement>("button", { name: "Model" }).disabled).toBe(true);
    expect(within(panel).getByRole<HTMLButtonElement>("button", { name: "Effort" }).disabled).toBe(true);
  });

  it("can save No team without leaving the conversation", async () => {
    setup();
    fireEvent.click(screen.getByRole("button", { name: "Release profile" }));
    const panel = await screen.findByRole("complementary", { name: "About Release" });
    fireEvent.click(within(panel).getByRole("button", { name: "Edit" }));
    fireEvent.click(within(panel).getByRole("button", { name: "Team" }));
    fireEvent.click(await screen.findByRole("option", { name: "No team" }));
    expect(updateProfile).not.toHaveBeenCalled();
    fireEvent.click(within(panel).getByRole("button", { name: "Save" }));
    expect(updateProfile).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ teamChange: { teamId: null, expectedTeamId: "team" } }));
    await waitFor(() => expect(within(panel).queryByRole("button", { name: "Team" })).toBeNull());
    expect(within(panel).getByText("No team", { exact: true })).toBeTruthy();
    expect(screen.getByTestId("conversation").textContent).toBe("first");
  });

  it("stages a team created in Edit before the team list refreshes", async () => {
    mocks.teams = [];
    mocks.assistants[0].teamId = null;
    setup();
    fireEvent.click(screen.getByRole("button", { name: "Release profile" }));
    const panel = await screen.findByRole("complementary", { name: "About Release" });
    fireEvent.click(within(panel).getByRole("button", { name: "Edit" }));
    expect(within(panel).getByRole("button", { name: "Team" }).textContent).toContain("No team");
    fireEvent.click(within(panel).getByRole("button", { name: "New team" }));
    expect(within(panel).getByRole<HTMLButtonElement>("button", { name: "Save" }).disabled).toBe(true);
    fireEvent.change(within(panel).getByLabelText("Team name"), { target: { value: "Releases" } });
    fireEvent.click(within(panel).getByRole("button", { name: "Create team" }));
    await waitFor(() => expect(within(panel).getByRole("button", { name: "Team" }).textContent).toContain("Releases"));
    expect(createTeam).toHaveBeenCalledExactlyOnceWith({ accountId: "account", name: "Releases" });
    expect(updateProfile).not.toHaveBeenCalled();
    fireEvent.click(within(panel).getByRole("button", { name: "Save" }));
    expect(updateProfile).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ teamChange: { teamId: "new-team", expectedTeamId: null } }));
    await waitFor(() => expect(within(panel).queryByRole("button", { name: "Team" })).toBeNull());
    expect(within(panel).getByText("Releases", { exact: true })).toBeTruthy();
  });

  it("shows the Mate identity in details and returns it to the standalone header on close", () => {
    setup();
    const profile = screen.getByRole("button", { name: "Release profile" });
    expect(screen.queryByRole("button", { name: "Close Release" })).toBeNull();
    fireEvent.click(within(profile).getByText("Release"));
    const details = screen.getByRole("complementary", { name: "About Release" });
    expect(screen.queryByRole("button", { name: "Release profile" })).toBeNull();
    expect(within(details).getByRole("heading", { name: "Release" })).toBeTruthy();
    fireEvent.click(within(details).getByRole("button", { name: "Close mate panel" }));
    expect(screen.queryByRole("complementary", { name: "About Release" })).toBeNull();
    expect(screen.getByRole("button", { name: "Release profile" })).toBe(profile);
    expect(screen.getByTestId("conversation")).toBeTruthy();
  });

  it("opens a neighbouring Mate's details and chats without navigating the primary conversation", () => {
    const store = configureStore({ reducer: { backends: () => ({ activeBackendId: "local" }), workspace: workspaceReducer, appSettings: appSettingsReducer } });
    const toolbar = document.createElement("div");
    const select = vi.fn();
    render(<Provider store={store}><MemoryRouter initialEntries={["/assistants?assistant=website&run=first"]}>
      <EditorToolbarHost.Provider value={toolbar}>
        <AssistantCompanion accountId="account" assistantId="release" runId={null} ownerKey="split"
          onTitle={vi.fn()} onSelectRun={select} onClose={vi.fn()} />
      </EditorToolbarHost.Provider>
      <Location />
    </MemoryRouter></Provider>);
    expect(within(toolbar).queryByRole("button", { name: "Release profile" })).toBeNull();
    const trigger = screen.getByRole("button", { name: "Release profile" });
    const draft = screen.getByTestId("conversation");
    fireEvent.click(trigger);
    expect(trigger.getAttribute("aria-controls")).toBe(screen.getByRole("complementary").id);
    expect(draft.closest("[inert]")).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: "Chats" }));
    fireEvent.click(screen.getByRole("button", { name: /^Second release/ }));
    expect(select).toHaveBeenCalledWith("second");
    expect(screen.queryByRole("complementary")).toBeNull();
    expect(draft.closest("[inert]")).toBeNull();
    expect(screen.getByTestId("location").textContent).toBe("?assistant=website&run=first");
  });

  it("uses the chat column for details without resizing or unmounting the draft", async () => {
    const { container } = setup("/assistants?assistant=release&run=new");
    const column = container.querySelector("[data-assistant-chat-column]")!;
    const draft = screen.getByTestId("conversation");
    const trigger = screen.getByRole("button", { name: "Release profile" });
    expect(column.contains(trigger)).toBe(true);
    fireEvent.click(trigger);
    const details = await screen.findByRole("complementary", { name: "About Release" });
    expect(column.contains(details)).toBe(true);
    expect(draft.closest("[inert]")).toBeTruthy();
    expect(within(details).queryByRole("separator")).toBeNull();
    expect(within(details).getAllByRole("tab").map(tab => tab.textContent)).toEqual([
      "Overview", "Tools", "Chats", "Memory", "Assignments", "Routines",
    ]);
    fireEvent.click(within(details).getByRole("button", { name: "Close mate panel" }));
    expect(screen.getByTestId("conversation")).toBe(draft);
    expect(draft.closest("[inert]")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("opens assistant information from the header profile and keeps the selected chat", async () => {
    setup();
    const header = within(screen.getByRole("banner", { name: "Assistant header" }));
    const trigger = header.getByRole("button", { name: "Release profile" });
    expect(header.getByText("Release")).toBeTruthy();
    expect(screen.queryByRole("tablist", { name: "Assistant conversations" })).toBeNull();
    expect(screen.queryByRole("button", { name: "New mate chat tab" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Closed chats" })).toBeNull();
    fireEvent.click(trigger);
    const panel = await screen.findByRole("complementary", { name: "About Release" });
    expect(header.queryByRole("button", { name: "Release profile" })).toBeNull();
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(trigger.getAttribute("aria-controls")).toBe(panel.id);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(within(panel).getByText("Verify the release before distribution.")).toBeTruthy();
    expect(within(panel).getByText("Test model", { exact: true })).toBeTruthy();
    expect(screen.getByTestId("conversation").closest("[inert]")).toBeTruthy();
    expect(document.activeElement).toBe(within(panel).getByRole("button", { name: "Close mate panel" }));
    fireEvent.click(within(panel).getByRole("tab", { name: "Memory" }));
    expect(screen.getByRole("tabpanel", { name: "Memory" })).toBeTruthy();
    expect(screen.getByTestId("conversation").textContent).toBe("first");
    fireEvent.keyDown(panel, { key: "Escape" });
    expect(screen.queryByRole("complementary", { name: "About Release" })).toBeNull();
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(trigger);
    expect(screen.getByTestId("conversation").textContent).toBe("first");
    fireEvent.click(screen.getByRole("button", { name: "About Release" }));
    await screen.findByRole("tabpanel", { name: "Memory" });
    fireEvent.click(screen.getByRole("button", { name: "Close mate panel" }));
    expect(screen.queryByRole("complementary", { name: "About Release" })).toBeNull();
  });

  it("returns from Manage plugins to the last Mate, chat and Tools tab", async () => {
    setup();
    fireEvent.click(screen.getByRole("button", { name: /^Website\s*Own the website$/ }));
    await waitFor(() => expect(screen.getByTestId("conversation").textContent).toBe("website-first"));
    fireEvent.click(screen.getByRole("button", { name: "Website profile" }));
    const panel = within(await screen.findByRole("complementary", { name: "About Website" }));
    fireEvent.click(panel.getByRole("tab", { name: "Chats" }));
    fireEvent.click(panel.getByRole("button", { name: "New chat" }));
    expect(screen.getByTestId("conversation").textContent).toBe("draft");
    fireEvent.click(screen.getByRole("button", { name: "Website profile" }));
    fireEvent.click(screen.getByRole("tab", { name: "Tools" }));
    fireEvent.click(screen.getByRole("button", { name: "Manage plugins" }));
    const back = await screen.findByRole("link", { name: "Return to Mates" });
    expect(screen.queryByTestId("conversation")).toBeNull();

    fireEvent.click(back);
    const restoredPanel = within(await screen.findByRole("complementary", { name: "About Website" }));
    expect(restoredPanel.getByRole("tabpanel", { name: "Tools" })).toBeTruthy();
    expect(screen.getByTestId("conversation").textContent).toBe("draft");
  });

  it("keeps the panel open state and last tab separate for each Mate", async () => {
    setup("/assistants?assistant=release&run=first&tab=tools");
    await screen.findByRole("tabpanel", { name: "Tools" });
    const sidebar = within(screen.getByRole("navigation", { name: "Mates" }));
    const website = sidebar.getByRole("button", { name: /^Website\s*Own the website$/ });
    const release = sidebar.getByRole("button", { name: /^Release\s*Own releases$/ });
    fireEvent.click(website);
    const trigger = await screen.findByRole("button", { name: "Website profile" });
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(trigger);
    const panel = within(await screen.findByRole("complementary", { name: "About Website" }));
    fireEvent.click(panel.getByRole("tab", { name: "Memory" }));
    fireEvent.click(panel.getByRole("button", { name: "Close mate panel" }));

    fireEvent.click(release);
    await screen.findByRole("tabpanel", { name: "Tools" });
    fireEvent.click(website);
    const restoredTrigger = await screen.findByRole("button", { name: "Website profile" });
    expect(restoredTrigger.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(restoredTrigger);
    await screen.findByRole("tabpanel", { name: "Memory" });
  });

  it("lists assignments addressed to the selected Mate under an unnumbered tab", async () => {
    const own: AssistantAssignment = {
      id: "release-review", accountId: "account", teamId: "team", toAssistantId: "release",
      fromAssistantId: null, fromRunId: null, parentId: null, taskKey: "review", title: "Review the release",
      prompt: "Check the changelog.", status: "running", execution: { mode: "work" }, workerRunId: "first",
      result: null, evidence: [], error: null, createdAt: new Date(0), updatedAt: new Date(0),
    };
    assignments.push(own,
      { ...own, id: "website-task", toAssistantId: "website", title: "Update the website", status: "queued" },
      { ...own, id: "old-review", teamId: "website-team", title: "Review the previous release", status: "completed" },
    );
    setup("/assistants?assistant=release&run=first&tab=tasks");
    const panel = within(await screen.findByRole("complementary", { name: "About Release" }));

    expect(panel.getByRole("tab", { name: "Assignments" })).toBeTruthy();
    const list = within(panel.getByRole("list", { name: "Assignment list" }));
    expect(list.getByRole("article", { name: own.title })).toBeTruthy();
    expect(list.getByRole("article", { name: "Review the previous release" })).toBeTruthy();
    expect(list.queryByRole("article", { name: "Update the website" })).toBeNull();
  });

  it.each([false, true])("returns to the assignment chat with its own preview (saved preview: %s)", async withPreview => {
    assignments.push({
      id: "release-review", accountId: "account", teamId: "team", toAssistantId: "release",
      fromAssistantId: null, fromRunId: null, parentId: null, taskKey: "review", title: "Review the release",
      prompt: "Check the changelog.", status: "completed", execution: { mode: "work" }, workerRunId: "second",
      result: "Changelog reviewed.", evidence: [], error: null, createdAt: new Date(0), updatedAt: new Date(0),
    });
    const { store } = setup("/assistants?assistant=release&run=first&tab=tasks");
    const targetOwner = runOwnerKey("local", "second");
    if (withPreview) act(() => store.dispatch(openPreviewTab({ ownerKey: targetOwner, tab: browserPreview })));

    const panel = await screen.findByRole("complementary", { name: "About Release" });
    const task = within(panel).getByRole("article", { name: "Review the release" });
    fireEvent.click(within(task).getByRole("button", { name: /Review the release/ }));
    const openChat = within(task).getByRole("button", { name: "Open chat" });
    fireEvent.click(openChat);
    expect(screen.getByTestId("conversation").textContent).toBe("second");
    expect(screen.getByTestId("conversation").closest("[inert]")).toBeNull();
    expect(screen.queryByRole("complementary", { name: "About Release" })).toBeNull();
    if (withPreview) expect(store.getState().preview.byOwner[targetOwner]).toMatchObject({ open: true, tabs: [browserPreview] });
  });

  it.each([
    browserPreview,
    { kind: "document", id: "report", doc: { path: "/tmp/report.md", fileName: "Report.md", docType: "md" } },
    { kind: "app", id: "app", title: "Canvas" },
    { kind: "pull-request", id: "pr", title: "PR #1", prRef: { provider: "github", owner: "acme", repo: "app", number: 1 }, url: "https://github.com/acme/app/pull/1" },
  ] satisfies PreviewTab[])("keeps details in the chat pane alongside a $kind preview", tab => {
    const { store } = setup("/assistants?assistant=release&run=first&tab=tasks");
    const panel = screen.getByRole("complementary", { name: "About Release" });
    const conversation = screen.getByTestId("conversation");
    act(() => store.dispatch(openPreviewTab({ ownerKey: releaseChatOwner, tab })));
    expect(screen.getByRole("complementary", { name: "About Release" })).toBe(panel);
    expect(screen.getByRole("tabpanel", { name: "Assignments" })).toBeTruthy();
    expect(store.getState().preview.byOwner[releaseChatOwner].open).toBe(true);
    act(() => store.dispatch(setPreviewOpen({ ownerKey: releaseChatOwner, open: false })));
    expect(screen.getByRole("complementary", { name: "About Release" })).toBe(panel);
    expect(screen.getByTestId("conversation")).toBe(conversation);
  });

  it("keeps an open preview visible when opening Details", async () => {
    const { store } = setup(undefined, browserPreview);
    fireEvent.click(screen.getByRole("button", { name: "Release profile" }));
    await screen.findByRole("complementary", { name: "About Release" });
    expect(store.getState().preview.byOwner[releaseChatOwner]).toMatchObject({ open: true, tabs: [browserPreview] });
  });

  it("honors a Routines link even if that conversation has an open preview", async () => {
    const { store } = setup("/assistants?assistant=release&tab=routines", browserPreview);
    await screen.findByRole("tabpanel", { name: "Routines" });
    expect(store.getState().preview.byOwner[releaseChatOwner].open).toBe(true);
  });

  it("groups active mates by team and keeps the newest mate first", () => {
    const [release, website] = mocks.assistants;
    website.teamId = "website-team";
    mocks.assistants.push(
      { ...release, id: "travel", name: "Travel planner", teamId: null },
      { ...release, id: "review", name: "PR reviewer" },
      { ...release, id: "archived", name: "Archived mate", isArchived: true },
    );
    setup();

    const sidebar = within(screen.getByRole("navigation", { name: "Mates" }));
    expect(sidebar.getAllByRole("button", { expanded: true }).map(button => button.getAttribute("aria-label"))).toEqual(["Mains", "No team", "Website team"]);
    const mains = within(sidebar.getByRole("region", { name: "Mains" }));
    expect(mains.queryByRole("button", { name: "View assignments for Mains" })).toBeNull();
    expect(mains.getAllByRole("button", { name: /^About / }).map(button => button.getAttribute("aria-label")))
      .toEqual(["About PR reviewer", "About Release"]);
    expect(within(sidebar.getByRole("region", { name: "No team" })).getByRole("button", { name: "About Travel planner" })).toBeTruthy();
    const websiteTeam = within(sidebar.getByRole("region", { name: "Website team" }));
    expect(websiteTeam.getByRole("button", { name: "About Website" })).toBeTruthy();
    expect(sidebar.queryByRole("button", { name: "About Archived mate" })).toBeNull();

    fireEvent.click(websiteTeam.getByRole("button", { name: "Website team", expanded: true }));
    expect(websiteTeam.getByRole("button", { name: "Website team", expanded: false })).toBeTruthy();
    expect(websiteTeam.queryByRole("button", { name: "About Website" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Search mates" }));
    const search = screen.getByRole("textbox", { name: "Search mates" });
    fireEvent.change(search, { target: { value: "website" } });
    expect(sidebar.queryByRole("region", { name: "Mains" })).toBeNull();
    expect(websiteTeam.getByRole("button", { name: "About Website" })).toBeTruthy();

    fireEvent.keyDown(search, { key: "Escape" });
    expect(websiteTeam.queryByRole("button", { name: "About Website" })).toBeNull();
    fireEvent.keyDown(websiteTeam.getByRole("button", { name: "Website team", expanded: false }), { key: "Enter" });
    expect(websiteTeam.getByRole("button", { name: "About Website" })).toBeTruthy();
  });

  it("opens Team assignments and links a pending request to its exact Mate conversation", () => {
    const team: AssistantTeamWork = { team: { id: "team", name: "Mains" }, items: [
      { id: "review", kind: "assignment", assistantId: "release", runId: "second", title: "Release review",
        status: "needs_you", pendingKinds: ["ask_user"], pullRequestKey: "github:mains/app#184", updatedAt: new Date() },
      { id: "other", kind: "conversation", assistantId: "website", runId: "website-first", title: "Website announcement",
        status: "running", pendingKinds: [], pullRequestKey: null, updatedAt: new Date() },
    ] };
    pendingApprovals.push(
      { requestId: "secret", runId: "second", kind: "ask_user", toolName: "AskAssistantQuestion", question: "Enter a confidential value", isSecret: true, timestamp: 1 },
      { requestId: "review-question", runId: "second", kind: "ask_user", toolName: "AskAssistantQuestion", question: "Should I review iOS too?", timestamp: 2 },
    );
    readTeamWork.mockReturnValue({ currentData: team });
    setup("/assistants?team=team");

    expect(screen.getByTestId("location").textContent).toBe("?team=team");
    expect(screen.getByRole("heading", { name: "Team assignments" })).toBeTruthy();
    expect(readTeamWork).toHaveBeenCalledWith({ accountId: "account", teamId: "team" }, expect.anything());
    const waiting = within(screen.getByRole("region", { name: "Needs you" }));
    const row = waiting.getByRole("button", { name: /Release review.*Question/ });
    expect(within(row).getByText("mains/app#184")).toBeTruthy();
    fireEvent.click(row);
    const details = within(screen.getByRole("complementary", { name: "Assignment details" }));
    expect(details.getByText("Should I review iOS too?")).toBeTruthy();
    expect(details.queryByText("Enter a confidential value")).toBeNull();
    expect(screen.getByTestId("location").textContent).toBe("?team=team");
    fireEvent.click(details.getByRole("button", { name: "Open chat" }));
    expect(screen.getByTestId("conversation").textContent).toBe("second");
  });

  it("opens assignment details for work without a dispatched conversation", () => {
    readTeamWork.mockReturnValue({ currentData: { team: { id: "team", name: "Mains" }, items: [
      { id: "queued-task", kind: "assignment", assistantId: "release", runId: null, title: "Draft release notes",
        status: "queued", pendingKinds: [], pullRequestKey: null, updatedAt: new Date() },
    ] } satisfies AssistantTeamWork });
    setup("/assistants?team=team");
    fireEvent.click(screen.getByRole("button", { name: /Draft release notes/ }));
    const details = within(screen.getByRole("complementary", { name: "Assignment details" }));
    expect(details.queryByRole("button", { name: "Open chat" })).toBeNull();
    expect(readAssignment).toHaveBeenCalledWith({ accountId: "account", id: "queued-task" }, { skip: false });
    expect(screen.queryByTestId("conversation")).toBeNull();
  });

  it("assigns work to a selected teammate on the team page", async () => {
    readTeamWork.mockReturnValue({ currentData: { team: { id: "team", name: "Mains" }, items: [] } satisfies AssistantTeamWork });
    assignTask.mockReturnValue({ unwrap: async () => ({
      id: "release-notes", toAssistantId: "website", title: "Draft release notes", updatedAt: new Date(),
    }) });
    setup("/assistants?team=team");
    fireEvent.click(screen.getByRole("button", { name: "New assignment" }));
    const form = within(screen.getByRole("form", { name: "New assignment" }));
    expect(form.getByRole<HTMLButtonElement>("button", { name: "Assign task" }).disabled).toBe(true);
    fireEvent.click(form.getByRole("button", { name: "Assign to" }));
    fireEvent.click(screen.getByRole("option", { name: "Website" }));
    fireEvent.change(form.getByLabelText("Assignment title"), { target: { value: "Draft release notes" } });
    fireEvent.change(form.getByLabelText("Scope and completion criteria"), { target: { value: "Summarize the merged PRs." } });
    fireEvent.click(form.getByRole("button", { name: "Assign task" }));

    const details = within(await screen.findByRole("complementary", { name: "Assignment details" }));
    expect(details.getByRole("heading", { name: "Draft release notes" })).toBeTruthy();
    expect(assignTask).toHaveBeenCalledWith(expect.objectContaining({ accountId: "account", toAssistantId: "website",
      expectedTeamId: "team", title: "Draft release notes", prompt: "Summarize the merged PRs.", execution: { mode: "work" } }));
  });

  it("filters only the assistant list without switching the current chat", async () => {
    setup();
    const sidebar = within(screen.getByRole("navigation", { name: "Mates" }));
    const heading = screen.getByRole("heading", { name: "Mates" });
    expect(heading.compareDocumentPosition(screen.getByRole("button", { name: "New mate" })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(sidebar.queryByRole("button", { name: "First release" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Search mates" }));
    const search = screen.getByRole("textbox", { name: "Search mates" });
    expect(document.activeElement).toBe(search);
    fireEvent.change(search, { target: { value: "own the website" } });
    expect(sidebar.queryByRole("button", { name: /^Release/ })).toBeNull();
    expect(sidebar.getByRole("button", { name: /^Website/ })).toBeTruthy();
    expect(screen.getByTestId("conversation").textContent).toBe("first");
    fireEvent.keyDown(search, { key: "Escape" });
    expect(screen.queryByRole("textbox", { name: "Search mates" })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Search mates" }));
    expect(sidebar.getByRole("button", { name: /^Release/ })).toBeTruthy();
  });

  it("keeps the selected conversation and details mounted behind the creation modal", async () => {
    setup("/assistants?assistant=release&run=second&tab=profile");
    await waitFor(() => expect(screen.getByTestId("conversation").textContent).toBe("second"));
    const conversation = screen.getByTestId("conversation");
    const details = screen.getByRole("complementary", { name: "About Release" });
    const trigger = screen.getByRole("button", { name: "New mate" });
    act(() => trigger.focus());
    fireEvent.click(trigger);
    const dialog = screen.getByRole("dialog", { name: "New mate" });
    const form = within(dialog).getByRole("form", { name: "Create mate" });
    expect(screen.getByTestId("conversation")).toBe(conversation);
    expect(screen.getByRole("complementary", { name: "About Release" })).toBe(details);
    const header = screen.getByRole("banner", { name: "Assistant header" });
    expect(within(header).queryByRole("button", { name: "Release profile" })).toBeNull();

    const name = within(form).getByLabelText("Name");
    expect(document.activeElement).toBe(name);
    fireEvent.change(name, { target: { value: "Travel planner" } });
    expect(within(dialog).getByRole("region", { name: "Style" })).toBeTruthy();

    const amber = within(form).getByRole("radio", { name: "Amber" });
    const frost = within(form).getByRole("radio", { name: "Frost" });
    fireEvent.keyDown(amber, { key: "End" });
    expect(document.activeElement).toBe(frost);
    expect(frost.getAttribute("aria-checked")).toBe("true");
    expect(within(form).getByRole("group", { name: "Frost robot preview" })).toBeTruthy();
    fireEvent.click(within(form).getByRole("radio", { name: "Themed Bots" }));
    fireEvent.click(within(form).getByRole("radio", { name: "Color swatches" }));
    expect(within(form).getByRole("group", { name: "Color swatches robot preview" })).toBeTruthy();

    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "New mate" })).toBeNull();
    expect(document.activeElement).toBe(trigger);
    expect(screen.getByTestId("conversation")).toBe(conversation);
    expect(screen.getByRole("complementary", { name: "About Release" })).toBe(details);
    expect(within(header).queryByRole("button", { name: "Release profile" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^Website/ }));
    await waitFor(() => expect(screen.getByTestId("conversation").textContent).toBe("website-first"));
    expect(screen.getByRole("button", { name: "Website profile" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /^Release/ }));
    await waitFor(() => expect(screen.getByTestId("conversation").textContent).toBe("second"));
    const overview = await screen.findByRole("tabpanel", { name: "Overview" });
    expect(within(overview).getByRole("heading", { name: "Release" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Release profile" })).toBeNull();
  });

  it("keeps existing chats when a draft becomes a real conversation", async () => {
    const { store } = setup("/assistants?assistant=release&run=new");
    expect(screen.getByTestId("conversation").textContent).toBe("draft");
    fireEvent.click(screen.getByRole("button", { name: "Send draft" }));
    await waitFor(() => expect(screen.getByTestId("conversation").textContent).toBe("third"));
    expect(mocks.chats.map(chat => chat.id)).toEqual(["third", "first", "second"]);
    expect(Object.values(store.getState().assistants.views)[0].activeRunId).toBe("third");
    expect(within(screen.getByRole("banner", { name: "Assistant header" })).getByRole("button", { name: "Release profile" })).toBeTruthy();
    expect(screen.queryByRole("tablist")).toBeNull();
  });
});
