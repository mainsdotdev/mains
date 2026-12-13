// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AssistantCreationCatalog, AssistantTeam } from "@mains/contracts/assistants";
import { MAX_MATE_PACKAGE_BYTES, PR_REVIEWER_PROFILE, makeMatePackage } from "@mains/contracts/mate-packages";
import { SHOW_MATE_PACKAGE_ACTIONS } from "../lib/mate-package-file";
import { AssistantProfileForm } from "./assistant-profile-form";
const mocks = vi.hoisted(() => ({
  create: vi.fn(), importPackage: vi.fn(), createTeam: vi.fn(), creationCatalog: vi.fn(), teams: [] as AssistantTeam[],
}));
const researchSkill = { id: "a".repeat(64), name: "Travel research", description: "Compare transport" };
const pluginId = "codex:spreadsheets@fixture";
const originalScrollIntoView = HTMLElement.prototype.scrollIntoView;
vi.mock("@/lib/redux/api", () => ({
  useGetProvidersQuery: () => ({ data: [{ id: "codex", isEnabled: true }, { id: "claude_code", isEnabled: true }] }),
  useGetSpacesQuery: () => ({ data: [
    { id: "codex", accountId: "account", providerId: "codex", mode: "developer", isArchived: false },
    { id: "claude", accountId: "account", providerId: "claude_code", mode: "work", isArchived: false },
  ] }),
  useGetProviderModelsQuery: (providerId: string) => ({
    currentData: providerId === "claude_code" ? [
      { id: "opus", displayName: "Opus", description: "Opus 5.5 · Complex work", supportedEffortLevels: ["medium"] },
      { id: "fable", displayName: "Fable", description: "Fable 5.2 · Creative work", supportedEffortLevels: ["low", "high"] },
    ] : [{ id: "model", displayName: "GPT-6.2-Sol", supportedEffortLevels: ["low", "medium", "high"] }],
    isFetching: false,
  }),
}));
vi.mock("@/lib/redux/api/assistantsApi", () => ({
  useCreateAssistantMutation: () => [mocks.create, { isLoading: false }],
  useImportAssistantPackageMutation: () => [mocks.importPackage, { isLoading: false }],
  useCreateAssistantTeamMutation: () => [mocks.createTeam, { isLoading: false }],
  useAssistantOverviewQuery: () => ({ currentData: { teams: mocks.teams }, isFetching: false, refetch: vi.fn() }),
  useAssistantCreationCatalogQuery: (input: { providerId: string }) => mocks.creationCatalog(input),
}));
beforeEach(() => {
  HTMLElement.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("matchMedia", vi.fn(() => ({
    matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn(),
  })));
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  mocks.create.mockReset().mockImplementation(({ teamId }: { teamId: string | null }) =>
    ({ unwrap: () => Promise.resolve({ id: "created-assistant", teamId }) }));
  mocks.importPackage.mockReset().mockImplementation(({ teamId }: { teamId: string | null }) =>
    ({ unwrap: () => Promise.resolve({ id: "imported-assistant", teamId }) }));
  mocks.createTeam.mockReset().mockImplementation((input: { accountId: string; name: string }) => ({ unwrap: () => Promise.resolve({ ...input, id: "new-team", createdAt: new Date(0) }) }));
  mocks.creationCatalog.mockReset().mockImplementation(({ providerId }: { providerId: string }) => ({
    currentData: (providerId === "codex" ? {
      skills: [researchSkill],
      tools: {
        available: ["analytics"],
        integrations: [
          { id: "github", status: "connected", readOnly: true, tools: ["get_pr_diff"] },
          { id: pluginId, name: "Spreadsheets", status: "connected", tools: ["list_sheets"],
            skills: [{ id: "spreadsheet-skill", name: "Spreadsheets", description: "Build spreadsheets" }] },
        ],
      },
    } : {
      skills: [],
      tools: { available: ["claude-reports"], integrations: [{ id: "linear", status: "connected", tools: ["list_issues"] }] },
    }) satisfies AssistantCreationCatalog,
    isFetching: false,
    refetch: vi.fn(),
  }));
  mocks.teams = [
    { id: "mains", accountId: "account", name: "Mains", createdAt: new Date(0) },
    { id: "website", accountId: "account", name: "Website", createdAt: new Date(0) },
  ];
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  if (originalScrollIntoView) HTMLElement.prototype.scrollIntoView = originalScrollIntoView;
  else Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
});

async function fillProfile(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByLabelText("Name"), "Trip planner");
}

async function continueSetup(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: "Continue" }));
}

function packageFile(text: string) {
  const file = new File([text], "pr-reviewer.mate.json", { type: "application/json" });
  return Object.defineProperty(file, "text", { value: async () => text });
}

describe("assistant creation", () => {
  it.runIf(SHOW_MATE_PACKAGE_ACTIONS)("previews a Mate package before importing with a local model and team", async () => {
    const user = userEvent.setup(), onCreated = vi.fn();
    render(<AssistantProfileForm accountId="account" onCreated={onCreated} onClose={vi.fn()} />);
    expect(screen.queryByRole("button", { name: "Download PR Reviewer package" })).toBeNull();
    const matePackage = makeMatePackage(PR_REVIEWER_PROFILE, ["github"]);
    const input = screen.getByLabelText("Mate package file");
    const chooseFile = vi.spyOn(input, "click");
    const importer = screen.getByRole("button", { name: "Import mate" });
    expect(importer.nextElementSibling).toBe(screen.getByRole("button", { name: "Continue" }));
    await user.click(importer);
    expect(chooseFile).toHaveBeenCalledOnce();
    await user.upload(input, packageFile(JSON.stringify(matePackage)));
    const preview = await screen.findByRole("region", { name: "Package preview" });
    expect(within(preview).getByText("GitHub is requested by this package for Codex.")).toBeTruthy();
    expect(within(preview).getByRole<HTMLTextAreaElement>("textbox", { name: "Package instructions" }).value).toBe(PR_REVIEWER_PROFILE.instructions);
    expect(screen.getByRole<HTMLInputElement>("textbox", { name: "Name" }).value).toBe("PR Reviewer");
    expect(mocks.importPackage).not.toHaveBeenCalled();
    await continueSetup(user);
    await user.click(screen.getByRole("radio", { name: "Claude" }));
    expect(screen.getByText("Choose Codex to use the package’s GitHub integration.")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Team" }));
    await user.click(await screen.findByRole("option", { name: "Website" }));
    await continueSetup(user);
    expect(screen.queryByRole("switch", { name: "Assign GitHub" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Import mate" }));
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith("imported-assistant", "website"));
    expect(mocks.importPackage).toHaveBeenCalledExactlyOnceWith({
      accountId: "account", teamId: "website", spaceId: "claude", model: "opus", effort: "medium",
      requestId: expect.any(String), package: matePackage,
    });
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it.runIf(SHOW_MATE_PACKAGE_ACTIONS).each([
    ["{", "Invalid JSON in this file."],
    [JSON.stringify({ ...makeMatePackage(PR_REVIEWER_PROFILE), version: 2 }), "This Mate package version is unsupported."],
    [" ".repeat(MAX_MATE_PACKAGE_BYTES + 1), "Mate packages must be 128 KB or smaller."],
  ])("leaves the current draft intact when a package is rejected (%#)", async (contents, message) => {
    const user = userEvent.setup();
    render(<AssistantProfileForm accountId="account" onCreated={vi.fn()} onClose={vi.fn()} />);
    await fillProfile(user);
    await user.upload(screen.getByLabelText("Mate package file"), packageFile(contents));
    expect((await screen.findByRole("alert")).textContent).toBe(message);
    expect(screen.getByRole<HTMLInputElement>("textbox", { name: "Name" }).value).toBe("Trip planner");
    expect(screen.queryByRole("region", { name: "Package preview" })).toBeNull();
    expect(mocks.importPackage).not.toHaveBeenCalled();
  });

  it("requires a non-blank name before creating a mate", async () => {
    const user = userEvent.setup();
    render(<AssistantProfileForm accountId="account" onCreated={vi.fn()} onClose={vi.fn()} />);
    const name = screen.getByRole("textbox", { name: "Name" });
    const next = screen.getByRole<HTMLButtonElement>("button", { name: "Continue" });

    expect(next.disabled).toBe(true);
    await user.type(name, "   ");
    expect(next.disabled).toBe(true);
    fireEvent.submit(screen.getByRole("form", { name: "Create mate" }));
    expect(mocks.create).not.toHaveBeenCalled();

    await user.type(name, "Trip planner ");
    expect(next.disabled).toBe(false);
    await continueSetup(user);
    expect(mocks.create).not.toHaveBeenCalled();
    await continueSetup(user);
    expect(mocks.create).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Create mate" }));
    expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({ name: "Trip planner" }));
  });

  it("allows retrying a failure and keeps a successful submission locked until the wizard closes", async () => {
    const user = userEvent.setup(), onCreated = vi.fn();
    mocks.create.mockReturnValueOnce({ unwrap: async () => { throw new Error("Could not create mate."); } });
    render(<AssistantProfileForm accountId="account" onCreated={onCreated} onClose={vi.fn()} />);
    await fillProfile(user);
    await continueSetup(user);
    await continueSetup(user);
    const form = screen.getByRole("form", { name: "Create mate" });
    const submit = within(form).getByRole<HTMLButtonElement>("button", { name: "Create mate" });

    await user.click(submit);
    expect((await within(form).findByRole("alert")).textContent).toBe("Could not create mate.");
    expect(submit.disabled).toBe(false);

    await user.click(submit);
    await waitFor(() => expect(onCreated).toHaveBeenCalledExactlyOnceWith("created-assistant", null));
    fireEvent.submit(form);
    expect(mocks.create).toHaveBeenCalledTimes(2);
    expect(submit.disabled).toBe(true);
  });

  it("offers robot variants and saves the selected preset independently of model settings", async () => {
    const user = userEvent.setup(), created = vi.fn();
    render(<AssistantProfileForm accountId="account" onCreated={created} onClose={vi.fn()} />);
    const shapes = within(screen.getByRole("radiogroup", { name: "Robot variant" }));
    expect(shapes.getAllByRole("radio").map(option => option.getAttribute("aria-label"))).toEqual([
      "Amber", "Teal", "Cherry", "Indigo", "Plum", "Olive", "Frost",
    ]);
    expect(shapes.getByRole("radio", { name: "Amber", checked: true })).toBeTruthy();
    expect(screen.queryByLabelText("Workspace")).toBeNull();
    expect(screen.queryByLabelText("Instructions")).toBeNull();
    expect(screen.queryByRole("button", { name: "Team" })).toBeNull();
    await user.click(screen.getByRole("radio", { name: "One-Eye Metal" }));
    await user.click(shapes.getByRole("radio", { name: "Copper" }));
    await fillProfile(user);
    await continueSetup(user);
    const dialog = within(screen.getByRole("dialog", { name: "Trip planner" }));
    const title = dialog.getByRole("heading", { name: "Trip planner" });
    expect(title.querySelector('[data-avatar-shape="metal-copper"]')).toBeTruthy();
    expect(screen.getByRole("button", { name: "Team" }).textContent).toContain("No team");
    await user.click(screen.getByRole("button", { name: "Effort" }));
    await user.click(await screen.findByRole("option", { name: /^high$/i }));
    await continueSetup(user);
    expect(dialog.getByRole("heading", { name: "Trip planner" })).toBe(title);
    await user.click(screen.getByRole("button", { name: "Create mate" }));
    await waitFor(() => expect(created).toHaveBeenCalledWith("created-assistant", null));
    expect(mocks.create).toHaveBeenCalledWith({ accountId: "account", teamId: null, spaceId: "codex", name: "Trip planner", profileSetup: true, model: "model", effort: "high", avatar: { shape: "metal-copper", color: "coral" } });
  });

  it("creates the assistant in an existing selected team", async () => {
    const user = userEvent.setup();
    render(<AssistantProfileForm accountId="account" onCreated={vi.fn()} onClose={vi.fn()} />);
    await fillProfile(user);
    await continueSetup(user);
    await user.click(screen.getByRole("button", { name: "Team" }));
    await user.click(await screen.findByRole("option", { name: "Website" }));
    await continueSetup(user);
    await user.click(screen.getByRole("button", { name: "Create mate" }));
    await waitFor(() => expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({ teamId: "website" })));
  });

  it("formats Codex and Claude model names and submits the selected model id", async () => {
    const user = userEvent.setup();
    render(<AssistantProfileForm accountId="account" onCreated={vi.fn()} onClose={vi.fn()} />);
    await fillProfile(user);
    await continueSetup(user);
    const modelPicker = screen.getByRole("button", { name: "Model" });
    expect(modelPicker.textContent).toContain("GPT 6.2 Sol");
    await user.click(modelPicker);
    await user.click(await screen.findByRole("option", { name: "GPT 6.2 Sol", selected: true }));
    const providers = within(screen.getByRole("radiogroup", { name: "Mate provider" }));
    const codex = providers.getByRole("radio", { name: "Codex", checked: true });
    codex.focus();
    await user.keyboard("{ArrowLeft}");
    expect(providers.getByRole("radio", { name: "Claude", checked: true })).toBe(document.activeElement);
    await user.click(screen.getByRole("button", { name: "Model" }));
    expect(await screen.findByRole("option", { name: "Opus 5.5", selected: true })).toBeTruthy();
    await user.click(screen.getByRole("option", { name: "Fable 5.2" }));
    await user.click(screen.getByRole("button", { name: "Effort" }));
    await user.click(await screen.findByRole("option", { name: /^high$/i }));
    expect(screen.getByRole("button", { name: "Model" }).textContent).toContain("Fable 5.2");
    expect(screen.getByRole("button", { name: "Effort" }).textContent).toContain("High");
    await continueSetup(user);
    await user.click(screen.getByRole("button", { name: "Create mate" }));
    await waitFor(() => expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({
      spaceId: "claude", model: "fable", effort: "high",
    })));
  });

  it("switches robot styles by keyboard and remembers the chosen variant in each style", async () => {
    const user = userEvent.setup();
    render(<AssistantProfileForm accountId="account" onCreated={vi.fn()} onClose={vi.fn()} />);
    const styles = within(screen.getByRole("radiogroup", { name: "Robot style" }));
    const shapes = within(screen.getByRole("radiogroup", { name: "Robot variant" }));
    await user.click(shapes.getByRole("radio", { name: "Frost" }));
    styles.getByRole("radio", { name: "Retro Terminal" }).focus();
    await user.keyboard("{ArrowRight}");
    expect(styles.getByRole("radio", { name: "One-Eye Metal" })).toBe(document.activeElement);
    expect(shapes.getAllByRole("radio").map(option => option.getAttribute("aria-label"))).toEqual([
      "Silver", "Bronze", "Graphite", "Titanium", "Copper", "Ice Disc", "Moss Shield",
    ]);
    await user.click(shapes.getByRole("radio", { name: "Moss Shield" }));
    await user.click(styles.getByRole("radio", { name: "Retro Terminal" }));
    expect(shapes.getByRole("radio", { name: "Frost", checked: true })).toBeTruthy();
    await user.click(styles.getByRole("radio", { name: "One-Eye Metal" }));
    expect(shapes.getByRole("radio", { name: "Moss Shield", checked: true })).toBeTruthy();
    await fillProfile(user);
    await continueSetup(user);
    await user.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.getByRole("radio", { name: "Moss Shield", checked: true })).toBeTruthy();
    await user.click(screen.getByRole("radio", { name: "Retro Terminal" }));
    expect(screen.getByRole("radio", { name: "Frost", checked: true })).toBeTruthy();
    await user.click(screen.getByRole("radio", { name: "One-Eye Metal" }));
    await continueSetup(user);
    await continueSetup(user);
    await user.click(screen.getByRole("button", { name: "Create mate" }));
    await waitFor(() => expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({ avatar: { shape: "metal-moss", color: "lime" } })));
  });

  it("creates and selects a team inline before the overview refresh arrives", async () => {
    const user = userEvent.setup();
    render(<AssistantProfileForm accountId="account" onCreated={vi.fn()} onClose={vi.fn()} />);
    await fillProfile(user);
    await continueSetup(user);
    await user.click(screen.getByRole("button", { name: "New team" }));
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Continue" }).disabled).toBe(true);
    await user.type(screen.getByLabelText("Team name"), "Launch team{Enter}");
    await waitFor(() => expect(mocks.createTeam).toHaveBeenCalledWith({ accountId: "account", name: "Launch team" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Team" }).textContent).toContain("Launch team"));
    expect(mocks.create).not.toHaveBeenCalled();
    await continueSetup(user);
    await user.click(screen.getByRole("button", { name: "Create mate" }));
    await waitFor(() => expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({ teamId: "new-team" })));
  });

  it("keeps a failed team name available for retry without creating an assistant", async () => {
    mocks.createTeam.mockReturnValueOnce({ unwrap: () => Promise.reject(new Error("Could not create team")) });
    const user = userEvent.setup();
    render(<AssistantProfileForm accountId="account" onCreated={vi.fn()} onClose={vi.fn()} />);
    await fillProfile(user);
    await continueSetup(user);
    await user.click(screen.getByRole("button", { name: "New team" }));
    await user.type(screen.getByLabelText("Team name"), "Launch team");
    await user.click(screen.getByRole("button", { name: "Create team" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Could not create team");
    expect((screen.getByLabelText("Team name") as HTMLInputElement).value).toBe("Launch team");
    expect(mocks.create).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Create team" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Team" }).textContent).toContain("Launch team"));
  });

  it("starts profile setup on a fresh account without creating a team", async () => {
    mocks.teams = [];
    const user = userEvent.setup();
    render(<AssistantProfileForm accountId="account" onCreated={vi.fn()} onClose={vi.fn()} />);
    expect(screen.queryByText("Advanced")).toBeNull();
    await fillProfile(user);
    await continueSetup(user);
    expect(screen.getByRole("button", { name: "Team" }).textContent).toContain("No team");
    expect(within(screen.getByRole("radiogroup", { name: "Mate provider" })).getByRole("radio", { name: "Codex", checked: true })).toBeTruthy();
    await continueSetup(user);
    await user.click(screen.getByRole("button", { name: "Create mate" }));
    await waitFor(() => expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({ teamId: null, profileSetup: true, avatar: { shape: "terminal-amber", color: "amber" } })));
    expect(mocks.createTeam).not.toHaveBeenCalled();
  });

  it("keeps access selections when going back and commits them with the new Mate", async () => {
    const user = userEvent.setup();
    render(<AssistantProfileForm accountId="account" onCreated={vi.fn()} onClose={vi.fn()} />);
    expect(mocks.creationCatalog).not.toHaveBeenCalled();
    await fillProfile(user);
    await continueSetup(user);
    await continueSetup(user);
    expect(mocks.creationCatalog).toHaveBeenCalledWith({ accountId: "account", spaceId: "codex", providerId: "codex" });

    await user.click(screen.getByRole("button", { name: "Add skills" }));
    await user.click(await screen.findByRole("option", { name: /Travel research/ }));
    act(() => {
      fireEvent.click(screen.getByRole("switch", { name: "Assign GitHub" }));
      fireEvent.click(screen.getByRole("switch", { name: "analytics" }));
    });
    await user.click(screen.getByRole("button", { name: "View skills and tools for Spreadsheets" }));
    const plugin = within(await screen.findByRole("dialog", { name: "Spreadsheets skills and tools" }));
    await user.click(plugin.getByRole("switch", { name: "Assign Spreadsheets skills" }));
    expect(plugin.getByRole("switch", { name: "Assign Spreadsheets", checked: false })).toBeTruthy();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Spreadsheets skills and tools" })).toBeNull());
    expect(screen.getByRole("dialog", { name: "Trip planner" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Back" }));
    await continueSetup(user);
    const selectedSkills = screen.getByRole("list", { name: "Selected skills" });
    await user.click(within(selectedSkills).getByRole("button", { name: "Remove Travel research" }));
    expect(screen.queryByRole("list", { name: "Selected skills" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Add skills" }));
    await user.click(await screen.findByRole("option", { name: /Travel research/ }));
    expect(screen.getByRole("switch", { name: "Assign GitHub", checked: true })).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Create mate" }));
    expect(mocks.create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      access: { skillIds: [researchSkill.id], servers: ["analytics"], integrations: ["github"], skillPlugins: [pluginId] },
    }));
  });

  it("offers the selected provider's plugin manager in place of an empty plugin list", async () => {
    const user = userEvent.setup();
    const onManagePlugins = vi.fn();
    mocks.creationCatalog.mockReturnValue({ currentData: { skills: [], tools: { available: [], integrations: [] } }, isFetching: false });
    render(<AssistantProfileForm accountId="account" onCreated={vi.fn()} onClose={vi.fn()} onManagePlugins={onManagePlugins} />);
    await fillProfile(user);
    await continueSetup(user);
    await user.click(screen.getByRole("radio", { name: "Claude" }));
    await continueSetup(user);

    const plugins = within(screen.getByRole("region", { name: "Plugins" }));
    const manage = plugins.getByRole("button", { name: "Manage plugins" });
    expect(plugins.getByText("No connected plugins").nextElementSibling).toBe(manage);
    expect(plugins.getByRole("heading", { name: "Plugins" }).parentElement?.contains(manage)).toBe(false);
    await user.click(manage);
    expect(onManagePlugins).toHaveBeenCalledExactlyOnceWith("claude_code");
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it("uses only the newly selected provider's tool grants after changing providers", async () => {
    const user = userEvent.setup();
    render(<AssistantProfileForm accountId="account" onCreated={vi.fn()} onClose={vi.fn()} />);
    await fillProfile(user);
    await continueSetup(user);
    await continueSetup(user);
    await user.click(screen.getByRole("switch", { name: "analytics" }));
    await user.click(screen.getByRole("button", { name: "Back" }));
    await user.click(screen.getByRole("radio", { name: "Claude" }));
    await continueSetup(user);
    expect(screen.queryByRole("switch", { name: "analytics" })).toBeNull();
    await user.click(screen.getByRole("switch", { name: "Assign Linear" }));
    await user.click(screen.getByRole("button", { name: "Create mate" }));
    expect(mocks.create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      spaceId: "claude", access: { skillIds: [], servers: [], integrations: ["linear"], skillPlugins: [] },
    }));
  });
});
