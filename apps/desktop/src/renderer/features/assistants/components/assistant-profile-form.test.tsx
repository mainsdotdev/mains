// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AssistantTeam } from "@mains/contracts/assistants";
import { MAX_MATE_PACKAGE_BYTES, PR_REVIEWER_PROFILE, makeMatePackage } from "@mains/contracts/mate-packages";
import { downloadText } from "@/lib/download-text";
import { AssistantProfileForm } from "./assistant-profile-form";
const mocks = vi.hoisted(() => ({ create: vi.fn(), importPackage: vi.fn(), createTeam: vi.fn(), teams: [] as AssistantTeam[] }));
const originalScrollIntoView = HTMLElement.prototype.scrollIntoView;
vi.mock("@/lib/download-text", () => ({ downloadText: vi.fn() }));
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
    ] : [{ id: "model", displayName: "Test model", supportedEffortLevels: ["low", "medium", "high"] }],
    isFetching: false,
  }),
}));
vi.mock("@/lib/redux/api/assistantsApi", () => ({
  useCreateAssistantMutation: () => [mocks.create, { isLoading: false }],
  useImportAssistantPackageMutation: () => [mocks.importPackage, { isLoading: false }],
  useCreateAssistantTeamMutation: () => [mocks.createTeam, { isLoading: false }],
  useAssistantOverviewQuery: () => ({ currentData: { teams: mocks.teams }, isFetching: false, refetch: vi.fn() }),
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
  vi.mocked(downloadText).mockClear();
  mocks.createTeam.mockReset().mockImplementation((input: { accountId: string; name: string }) => ({ unwrap: () => Promise.resolve({ ...input, id: "new-team", createdAt: new Date(0) }) }));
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

function packageFile(text: string) {
  const file = new File([text], "pr-reviewer.mate.json", { type: "application/json" });
  return Object.defineProperty(file, "text", { value: async () => text });
}

describe("assistant creation", () => {
  it("downloads the PR Reviewer package and previews it before importing with a local model and team", async () => {
    const user = userEvent.setup(), onCreated = vi.fn();
    render(<AssistantProfileForm accountId="account" onCreated={onCreated} onClose={vi.fn()} />);
    await user.click(screen.getByRole("button", { name: "Download PR Reviewer package" }));
    const [filename, contents, mimeType] = vi.mocked(downloadText).mock.calls[0];
    expect(filename).toBe("pr-reviewer.mate.json");
    expect(mimeType).toBe("application/json");
    expect(JSON.parse(contents)).toEqual(makeMatePackage(PR_REVIEWER_PROFILE, ["github"]));
    await user.upload(screen.getByLabelText("Mate package file"), packageFile(contents));
    const preview = await screen.findByRole("region", { name: "Package preview" });
    expect(within(preview).getByText("Assign GitHub in Mate Details → Tools after importing.")).toBeTruthy();
    expect(within(preview).getByRole<HTMLTextAreaElement>("textbox", { name: "Package instructions" }).value).toBe(PR_REVIEWER_PROFILE.instructions);
    expect(screen.getByRole<HTMLInputElement>("textbox", { name: "Name" }).value).toBe("PR Reviewer");
    expect(mocks.importPackage).not.toHaveBeenCalled();
    await user.click(screen.getByRole("radio", { name: "Claude" }));
    expect(within(preview).getByText("Choose Codex to use the package’s GitHub integration.")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Team" }));
    await user.click(await screen.findByRole("option", { name: "Website" }));
    await user.click(screen.getByRole("button", { name: "Import mate" }));
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith("imported-assistant", "website"));
    expect(mocks.importPackage).toHaveBeenCalledExactlyOnceWith({
      accountId: "account", teamId: "website", spaceId: "claude", model: "opus", effort: "medium",
      requestId: expect.any(String), package: makeMatePackage(PR_REVIEWER_PROFILE, ["github"]),
    });
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it.each([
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
    const submit = screen.getByRole<HTMLButtonElement>("button", { name: "Create mate" });

    expect(submit.disabled).toBe(true);
    await user.type(name, "   ");
    expect(submit.disabled).toBe(true);
    fireEvent.submit(screen.getByRole("form", { name: "Create mate" }));
    expect(mocks.create).not.toHaveBeenCalled();

    await user.type(name, "Trip planner ");
    expect(submit.disabled).toBe(false);
    await user.click(submit);
    expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({ name: "Trip planner" }));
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
    expect(screen.getByRole("button", { name: "Team" }).textContent).toContain("No team");
    await user.click(screen.getByRole("radio", { name: "One-Eye Metal" }));
    await user.click(shapes.getByRole("radio", { name: "Copper" }));
    await fillProfile(user);
    await user.click(screen.getByRole("button", { name: /Test model.*Medium/i }));
    await user.click(screen.getByRole("menuitemradio", { name: "Test model" }));
    await user.click(screen.getByRole("menuitemradio", { name: /^high$/i }));
    await user.click(screen.getByRole("button", { name: "Create mate" }));
    await waitFor(() => expect(created).toHaveBeenCalledWith("created-assistant", null));
    expect(mocks.create).toHaveBeenCalledWith({ accountId: "account", teamId: null, spaceId: "codex", name: "Trip planner", profileSetup: true, model: "model", effort: "high", avatar: { shape: "metal-copper", color: "coral" } });
  });

  it("creates the assistant in an existing selected team", async () => {
    const user = userEvent.setup();
    render(<AssistantProfileForm accountId="account" onCreated={vi.fn()} onClose={vi.fn()} />);
    await user.click(screen.getByRole("button", { name: "Team" }));
    await user.click(await screen.findByRole("option", { name: "Website" }));
    await fillProfile(user);
    await user.click(screen.getByRole("button", { name: "Create mate" }));
    await waitFor(() => expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({ teamId: "website" })));
  });

  it("shows Claude model versions in the picker and submits the selected model id", async () => {
    const user = userEvent.setup();
    render(<AssistantProfileForm accountId="account" onCreated={vi.fn()} onClose={vi.fn()} />);
    const providers = within(screen.getByRole("radiogroup", { name: "Mate provider" }));
    const codex = providers.getByRole("radio", { name: "Codex", checked: true });
    codex.focus();
    await user.keyboard("{ArrowLeft}");
    expect(providers.getByRole("radio", { name: "Claude", checked: true })).toBe(document.activeElement);
    await user.click(screen.getByRole("button", { name: /Opus 5\.5.*Medium/i }));
    expect(screen.getByRole("menuitemradio", { name: "Opus 5.5", checked: true })).toBeTruthy();
    await user.click(screen.getByRole("menuitemradio", { name: "Fable 5.2" }));
    await user.click(screen.getByRole("menuitemradio", { name: /^high$/i }));
    expect(screen.getByRole("button", { name: /Fable 5\.2.*High/i })).toBeTruthy();
    await fillProfile(user);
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
    await user.click(screen.getByRole("button", { name: "Create mate" }));
    await waitFor(() => expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({ avatar: { shape: "metal-moss", color: "lime" } })));
  });

  it("creates and selects a team inline before the overview refresh arrives", async () => {
    const user = userEvent.setup();
    render(<AssistantProfileForm accountId="account" onCreated={vi.fn()} onClose={vi.fn()} />);
    await user.click(screen.getByRole("button", { name: "New team" }));
    expect((screen.getByRole("button", { name: "Create mate" }) as HTMLButtonElement).disabled).toBe(true);
    await user.type(screen.getByLabelText("Team name"), "Launch team{Enter}");
    await waitFor(() => expect(mocks.createTeam).toHaveBeenCalledWith({ accountId: "account", name: "Launch team" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Team" }).textContent).toContain("Launch team"));
    expect(mocks.create).not.toHaveBeenCalled();
    await fillProfile(user);
    await user.click(screen.getByRole("button", { name: "Create mate" }));
    await waitFor(() => expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({ teamId: "new-team" })));
  });

  it("keeps a failed team name available for retry without creating an assistant", async () => {
    mocks.createTeam.mockReturnValueOnce({ unwrap: () => Promise.reject(new Error("Could not create team")) });
    const user = userEvent.setup();
    render(<AssistantProfileForm accountId="account" onCreated={vi.fn()} onClose={vi.fn()} />);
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
    expect(screen.getByRole("button", { name: "Team" }).textContent).toContain("No team");
    expect(within(screen.getByRole("radiogroup", { name: "Mate provider" })).getByRole("radio", { name: "Codex", checked: true })).toBeTruthy();
    await fillProfile(user);
    await user.click(screen.getByRole("button", { name: "Create mate" }));
    await waitFor(() => expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({ teamId: null, profileSetup: true, avatar: { shape: "terminal-amber", color: "amber" } })));
    expect(mocks.createTeam).not.toHaveBeenCalled();
  });
});
